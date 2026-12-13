//! Image pipeline: a size-limited disk cache, and the `yomu://` protocol that
//! serves covers and reader pages to the webview.
//!
//! Routes:
//! - `/img?s=<source>&u=<encoded PageSource>&w=<thumb width>`: covers
//! - `/page/<chapter id>/<index>`: reader pages (downloaded copy first,
//!   then the image cache, then the source)

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use tauri::http::{Request, Response, StatusCode};

use crate::error::{AppError, AppResult};
use crate::sources::{sniff_mime, PageSource, SourceKind};
use crate::state::AppState;

pub struct ImageCache {
    dir: PathBuf,
    max_bytes: AtomicU64,
    approx_bytes: AtomicU64,
    trimming: AtomicBool,
    locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

impl ImageCache {
    pub fn new(dir: PathBuf, max_bytes: u64) -> Self {
        let _ = std::fs::create_dir_all(&dir);
        Self {
            dir,
            max_bytes: AtomicU64::new(max_bytes),
            approx_bytes: AtomicU64::new(0),
            trimming: AtomicBool::new(false),
            locks: Mutex::new(HashMap::new()),
        }
    }

    pub fn set_max_bytes(&self, max: u64) {
        self.max_bytes.store(max, Ordering::Relaxed);
    }

    fn path_for(&self, key: &str) -> PathBuf {
        let h = format!("{:032x}", xxhash_rust::xxh3::xxh3_128(key.as_bytes()));
        self.dir.join(&h[..2]).join(h)
    }

    pub async fn get(&self, key: &str) -> Option<Vec<u8>> {
        let p = self.path_for(key);
        let bytes = tokio::fs::read(&p).await.ok()?;
        // Refresh the modification time (used as "last used") at most daily.
        tokio::task::spawn_blocking(move || {
            if let Ok(meta) = std::fs::metadata(&p) {
                let stale = meta.modified().ok().and_then(|m| m.elapsed().ok()).map(|e| e > Duration::from_secs(86_400)).unwrap_or(false);
                if stale {
                    if let Ok(f) = std::fs::File::options().write(true).open(&p) {
                        let _ = f.set_modified(SystemTime::now());
                    }
                }
            }
        });
        Some(bytes)
    }

    pub async fn put(self: &Arc<Self>, key: &str, bytes: &[u8]) {
        if self.max_bytes.load(Ordering::Relaxed) == 0 {
            return;
        }
        let p = self.path_for(key);
        if let Some(parent) = p.parent() {
            let _ = tokio::fs::create_dir_all(parent).await;
        }
        let tmp = p.with_extension("tmp");
        if tokio::fs::write(&tmp, bytes).await.is_ok() && tokio::fs::rename(&tmp, &p).await.is_ok() {
            let total = self.approx_bytes.fetch_add(bytes.len() as u64, Ordering::Relaxed) + bytes.len() as u64;
            if total > self.max_bytes.load(Ordering::Relaxed) {
                self.trim_in_background();
            }
        }
    }

    /// One lock per key, so a page requested twice (display + preload) is
    /// only downloaded once.
    pub fn lock_for(&self, key: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self.locks.lock().unwrap();
        if locks.len() > 512 {
            locks.retain(|_, l| Arc::strong_count(l) > 1);
        }
        locks.entry(key.to_string()).or_insert_with(|| Arc::new(tokio::sync::Mutex::new(()))).clone()
    }

    pub fn trim_in_background(self: &Arc<Self>) {
        if self.trimming.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            me.trim();
            me.trimming.store(false, Ordering::SeqCst);
        });
    }

    /// Delete least recently used files until the cache is at 85% of its limit.
    pub fn trim(&self) {
        let max = self.max_bytes.load(Ordering::Relaxed);
        let mut files = Vec::new();
        let mut total = 0u64;
        walk(&self.dir, &mut |p, meta| {
            total += meta.len();
            files.push((p.to_path_buf(), meta.len(), meta.modified().unwrap_or(SystemTime::UNIX_EPOCH)));
        });
        if total > max {
            files.sort_by_key(|f| f.2);
            let target = max / 100 * 85;
            for (p, len, _) in files {
                if total <= target {
                    break;
                }
                if std::fs::remove_file(&p).is_ok() {
                    total -= len;
                }
            }
        }
        self.approx_bytes.store(total, Ordering::Relaxed);
    }

    pub fn size(&self) -> u64 {
        let mut total = 0;
        walk(&self.dir, &mut |_, m| total += m.len());
        self.approx_bytes.store(total, Ordering::Relaxed);
        total
    }

    pub fn clear(&self) {
        let _ = std::fs::remove_dir_all(&self.dir);
        let _ = std::fs::create_dir_all(&self.dir);
        self.approx_bytes.store(0, Ordering::Relaxed);
    }
}

pub fn walk(dir: &Path, f: &mut dyn FnMut(&Path, &std::fs::Metadata)) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        match e.metadata() {
            Ok(m) if m.is_dir() => walk(&p, f),
            Ok(m) => f(&p, &m),
            Err(_) => {}
        }
    }
}

/// Downscale an image to `width` pixels wide and encode it as JPEG.
pub fn make_thumbnail(bytes: &[u8], width: u32) -> Option<Vec<u8>> {
    let img = image::load_from_memory(bytes).ok()?;
    if img.width() <= width {
        return None;
    }
    let height = (img.height() as f64 * width as f64 / img.width() as f64).round() as u32;
    let thumb = img.thumbnail(width, height.max(1)).to_rgb8();
    let mut out = std::io::Cursor::new(Vec::new());
    let enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 86);
    thumb.write_with_encoder(enc).ok()?;
    Some(out.into_inner())
}

// ---------------------------------------------------------------------------
// Protocol handler
// ---------------------------------------------------------------------------

fn respond(status: StatusCode, mime: &str, body: Vec<u8>, cache: bool) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", mime)
        .header("Access-Control-Allow-Origin", "*")
        .header("Cache-Control", if cache { "max-age=86400" } else { "no-store" })
        .body(body)
        .unwrap()
}

fn error_response(e: &AppError) -> Response<Vec<u8>> {
    let status = match e {
        AppError::NotFound(_) => StatusCode::NOT_FOUND,
        AppError::Unsupported(_) => StatusCode::UNPROCESSABLE_ENTITY,
        _ => StatusCode::BAD_GATEWAY,
    };
    respond(status, "text/plain; charset=utf-8", e.to_string().into_bytes(), false)
}

pub async fn handle(state: Arc<AppState>, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let uri = req.uri();
    let path = uri.path().to_string();
    let query: HashMap<String, String> = uri
        .query()
        .map(|q| url::form_urlencoded::parse(q.as_bytes()).into_owned().collect())
        .unwrap_or_default();
    let result = if path == "/img" {
        serve_img(&state, &query).await
    } else if let Some(rest) = path.strip_prefix("/page/") {
        let mut parts = rest.split('/');
        match (parts.next().and_then(|s| s.parse::<i64>().ok()), parts.next().and_then(|s| s.parse::<usize>().ok())) {
            (Some(ch), Some(idx)) => serve_page(&state, ch, idx).await,
            _ => Err(AppError::NotFound("bad page address".into())),
        }
    } else {
        Err(AppError::NotFound(path.clone()))
    };
    match result {
        Ok(bytes) => {
            let mime = sniff_mime(&bytes);
            respond(StatusCode::OK, mime, bytes, true)
        }
        Err(e) => {
            log::debug!("image request {path} failed: {e}");
            error_response(&e)
        }
    }
}

async fn serve_img(state: &Arc<AppState>, q: &HashMap<String, String>) -> AppResult<Vec<u8>> {
    let source_id = q.get("s").ok_or_else(|| AppError::NotFound("missing source".into()))?;
    let raw = q.get("u").ok_or_else(|| AppError::NotFound("missing image".into()))?;
    let width: Option<u32> = q.get("w").and_then(|w| w.parse().ok()).filter(|w| (64..=2048).contains(w));
    let src = PageSource::decode(raw);
    let mut key = src.cache_key(source_id);
    if let Some(w) = width {
        key.push_str(&format!("|w{w}"));
    }

    if let Some(hit) = state.images.get(&key).await {
        return Ok(hit);
    }
    let lock = state.images.lock_for(&key);
    let _guard = lock.lock().await;
    if let Some(hit) = state.images.get(&key).await {
        return Ok(hit);
    }

    let (data, is_local) = if source_id == crate::sources::anilist::ANILIST_ID {
        let PageSource::Url(u) = &src else { return Err(AppError::msg("AniList images must be URLs")) };
        (state.sources.anilist.fetch_image(u).await?, false)
    } else {
        let source = state.sources.get(source_id)?;
        let local = source.info().kind == SourceKind::Local;
        (source.fetch_image(&src).await?, local)
    };
    let mut bytes = data.bytes;
    if let Some(w) = width {
        let input = bytes.clone();
        if let Ok(Some(thumb)) = tokio::task::spawn_blocking(move || make_thumbnail(&input, w)).await {
            bytes = thumb;
        }
    }
    // Local originals are already on disk; only their thumbnails are cached.
    if !is_local || width.is_some() {
        state.images.put(&key, &bytes).await;
    }
    Ok(bytes)
}

async fn serve_page(state: &Arc<AppState>, chapter_id: i64, index: usize) -> AppResult<Vec<u8>> {
    let resolved = state.resolve_pages(chapter_id, false).await?;
    let page = resolved.pages.get(index).cloned().ok_or_else(|| AppError::NotFound(format!("page {}", index + 1)))?;
    if resolved.downloaded {
        let PageSource::File(p) = &page else { return Err(AppError::msg("bad download entry")) };
        return Ok(tokio::fs::read(p).await?);
    }
    let source = state.sources.get(&resolved.source_id)?;
    let remote = source.info().kind == SourceKind::Remote;
    if !remote {
        return Ok(source.fetch_image(&page).await?.bytes);
    }

    let key = page.cache_key(&resolved.source_id);
    if let Some(hit) = state.images.get(&key).await {
        return Ok(hit);
    }
    let lock = state.images.lock_for(&key);
    let _guard = lock.lock().await;
    if let Some(hit) = state.images.get(&key).await {
        return Ok(hit);
    }
    let bytes = match source.fetch_image(&page).await {
        Ok(d) => d.bytes,
        Err(first_err) => {
            // Image server URLs can expire or a node can fail: get a fresh
            // page list (possibly a different server) and try once more.
            log::info!("page {index} of chapter {chapter_id} failed ({first_err}), refreshing page list");
            let fresh = state.resolve_pages(chapter_id, true).await?;
            let page = fresh.pages.get(index).cloned().ok_or(first_err)?;
            source.fetch_image(&page).await?.bytes
        }
    };
    if sniff_mime(&bytes) == "application/octet-stream" {
        return Err(AppError::Network("the image server returned something that is not an image".into()));
    }
    state.images.put(&key, &bytes).await;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thumbnails_shrink_large_images() {
        let img = image::RgbImage::from_pixel(1200, 1800, image::Rgb([10, 120, 200]));
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Png).unwrap();
        let thumb = make_thumbnail(out.get_ref(), 300).unwrap();
        let decoded = image::load_from_memory(&thumb).unwrap();
        assert_eq!(decoded.width(), 300);
        assert_eq!(decoded.height(), 450);
        assert!(make_thumbnail(&thumb, 600).is_none(), "small images are left alone");
    }

    #[tokio::test]
    async fn cache_trims_oldest_files() {
        let dir = std::env::temp_dir().join(format!("yomu-cache-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let cache = Arc::new(ImageCache::new(dir.clone(), 10_000));
        for i in 0..5 {
            cache.put(&format!("k{i}"), &vec![0u8; 3000]).await;
            std::thread::sleep(Duration::from_millis(20));
        }
        cache.trim();
        assert!(cache.size() <= 10_000);
        assert!(cache.get("k4").await.is_some(), "newest entry survives");
        assert!(cache.get("k0").await.is_none(), "oldest entry is evicted");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
