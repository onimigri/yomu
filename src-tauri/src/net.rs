//! Shared HTTP layer: one connection pool for the whole app, token-bucket rate
//! limiting per API and automatic retries with exponential backoff.

use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use reqwest::{header, Client, Request, Response, StatusCode};
use serde::de::DeserializeOwned;

use crate::error::{AppError, AppResult};

pub const USER_AGENT: &str = concat!("Yomu/", env!("CARGO_PKG_VERSION"), " (Windows desktop manga reader)");
const MAX_RETRIES: u32 = 3;
const MAX_WAIT: Duration = Duration::from_secs(60);

/// Token-bucket rate limiter. `capacity` requests may be made in a burst, and
/// tokens refill continuously at `capacity / period`.
pub struct RateLimiter {
    capacity: f64,
    refill_per_sec: f64,
    state: Mutex<BucketState>,
}

struct BucketState {
    tokens: f64,
    last: Instant,
    blocked_until: Option<Instant>,
}

impl RateLimiter {
    pub fn new(capacity: u32, period: Duration) -> Self {
        let capacity = capacity.max(1) as f64;
        Self {
            capacity,
            refill_per_sec: capacity / period.as_secs_f64().max(0.001),
            state: Mutex::new(BucketState { tokens: capacity, last: Instant::now(), blocked_until: None }),
        }
    }

    /// Wait until a request may be sent.
    pub async fn acquire(&self) {
        loop {
            let wait = {
                let mut s = self.state.lock().unwrap();
                let now = Instant::now();
                if let Some(until) = s.blocked_until {
                    if until > now {
                        Some(until - now)
                    } else {
                        s.blocked_until = None;
                        None
                    }
                } else {
                    None
                }
                .or_else(|| {
                    let elapsed = now.duration_since(s.last).as_secs_f64();
                    s.tokens = (s.tokens + elapsed * self.refill_per_sec).min(self.capacity);
                    s.last = now;
                    if s.tokens >= 1.0 {
                        s.tokens -= 1.0;
                        None
                    } else {
                        Some(Duration::from_secs_f64((1.0 - s.tokens) / self.refill_per_sec))
                    }
                })
            };
            match wait {
                None => return,
                Some(d) => tokio::time::sleep(d.min(MAX_WAIT)).await,
            }
        }
    }

    /// Stop all requests through this limiter for `d` (used after HTTP 429).
    pub fn block_for(&self, d: Duration) {
        let mut s = self.state.lock().unwrap();
        s.tokens = 0.0;
        s.blocked_until = Some(Instant::now() + d.min(MAX_WAIT));
    }
}

#[derive(Clone)]
pub struct Http {
    client: Client,
}

impl Http {
    pub fn new() -> AppResult<Self> {
        let client = Client::builder()
            .user_agent(USER_AGENT)
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(60))
            .pool_idle_timeout(Duration::from_secs(60))
            .pool_max_idle_per_host(6)
            .build()
            .map_err(|e| AppError::Network(e.to_string()))?;
        Ok(Self { client })
    }

    pub fn client(&self) -> &Client {
        &self.client
    }

    /// Execute a request with rate limiting and retries. Retries on connection
    /// errors, timeouts, HTTP 408/429 and 5xx, honouring `Retry-After` and
    /// MangaDex's `X-RateLimit-Retry-After` headers.
    pub async fn execute(&self, req: Request, limiter: Option<&RateLimiter>) -> AppResult<Response> {
        let mut attempt = 0u32;
        loop {
            if let Some(l) = limiter {
                l.acquire().await;
            }
            let r = req
                .try_clone()
                .ok_or_else(|| AppError::msg("request body cannot be retried"))?;
            match self.client.execute(r).await {
                Ok(resp) => {
                    let status = resp.status();
                    if status.is_success() {
                        return Ok(resp);
                    }
                    let retryable = status == StatusCode::TOO_MANY_REQUESTS
                        || status == StatusCode::REQUEST_TIMEOUT
                        || status.is_server_error();
                    if retryable && attempt < MAX_RETRIES {
                        let wait = retry_after(&resp).unwrap_or_else(|| backoff(attempt));
                        if status == StatusCode::TOO_MANY_REQUESTS {
                            if let Some(l) = limiter {
                                l.block_for(wait);
                            }
                        }
                        log::warn!("HTTP {} for {}, retrying in {:?}", status.as_u16(), req.url().host_str().unwrap_or(""), wait);
                        tokio::time::sleep(wait).await;
                        attempt += 1;
                        continue;
                    }
                    let body = resp.text().await.unwrap_or_default();
                    return Err(AppError::Http { status: status.as_u16(), message: error_message(&body, status) });
                }
                Err(e) => {
                    let transient = e.is_timeout() || e.is_connect() || e.is_request() || e.is_body();
                    if transient && attempt < MAX_RETRIES {
                        let wait = backoff(attempt);
                        log::warn!("network error ({e}), retrying in {wait:?}");
                        tokio::time::sleep(wait).await;
                        attempt += 1;
                        continue;
                    }
                    return Err(e.into());
                }
            }
        }
    }

    pub async fn get_json<T: DeserializeOwned>(&self, req: Request, limiter: Option<&RateLimiter>) -> AppResult<T> {
        let resp = self.execute(req, limiter).await?;
        let bytes = resp.bytes().await?;
        serde_json::from_slice(&bytes).map_err(|e| AppError::Network(format!("unexpected response from the server: {e}")))
    }

    pub async fn get_bytes(&self, req: Request, limiter: Option<&RateLimiter>) -> AppResult<(Vec<u8>, Option<String>)> {
        let resp = self.execute(req, limiter).await?;
        let ct = resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());
        let bytes = resp.bytes().await?;
        Ok((bytes.to_vec(), ct))
    }
}

fn jitter_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.subsec_nanos() as u64 % 250).unwrap_or(0)
}

fn backoff(attempt: u32) -> Duration {
    Duration::from_millis(600 * 2u64.pow(attempt) + jitter_ms())
}

fn retry_after(resp: &Response) -> Option<Duration> {
    let h = resp.headers();
    if let Some(ts) = h
        .get("x-ratelimit-retry-after")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok())
    {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs();
        return Some(Duration::from_secs(ts.saturating_sub(now).max(1)).min(MAX_WAIT));
    }
    h.get(header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok())
        .map(|s| Duration::from_secs(s.max(1)).min(MAX_WAIT))
}

/// Pull a readable message out of an API error body.
fn error_message(body: &str, status: StatusCode) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(first) = v.get("errors").and_then(|e| e.as_array()).and_then(|a| a.first()) {
            for key in ["detail", "message", "title"] {
                if let Some(s) = first.get(key).and_then(|s| s.as_str()) {
                    return s.to_string();
                }
            }
        }
        if let Some(s) = v.get("message").and_then(|s| s.as_str()) {
            return s.to_string();
        }
    }
    status.canonical_reason().unwrap_or("request failed").to_string()
}

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn limiter_spaces_requests_after_burst() {
        let l = RateLimiter::new(2, Duration::from_millis(200));
        let start = Instant::now();
        for _ in 0..4 {
            l.acquire().await;
        }
        // 2 burst tokens, then 2 more at 100ms each.
        assert!(start.elapsed() >= Duration::from_millis(180), "{:?}", start.elapsed());
    }
}
