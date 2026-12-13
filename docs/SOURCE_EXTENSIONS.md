# Writing a source extension

A source gives Yomu a catalogue to browse, chapter lists and page images. The built-in sources are good references:

| Source | File | What it shows |
| --- | --- | --- |
| MangaDex | `src-tauri/src/sources/mangadex.rs` | A remote JSON API with rate limits, filters loaded from the network, languages, settings and expiring image URLs |
| Local library | `src-tauri/src/sources/local.rs` | Files on disk: archives, folders, `ComicInfo.xml` and path checks |
| AniList | `src-tauri/src/sources/anilist.rs` | A metadata-only provider (charts, ratings, official links). It doesn't implement `Source`. |

## Ground rules

Yomu only reads content through **authorized APIs and permitted access methods**. A source must not:

- get around sign-ins, paywalls, region locks or DRM;
- scrape sites whose terms forbid automated access;
- hide or alter the requests it makes. Requests go through `Http`, which sends Yomu's real user agent.

If a provider publishes licensed manga without a public API, add it as a link instead. Series pages already show "Read officially" links from MangaDex and AniList, and the Sources page lists official services. Set `allows_downloads: false` for any source whose terms don't permit offline copies.

## The trait

```rust
#[async_trait]
pub trait Source: Send + Sync {
    fn info(&self) -> SourceInfo;
    fn configure(&self, config: &Value);
    async fn filters(&self) -> AppResult<Vec<FilterDef>> { Ok(vec![]) }
    async fn list(&self, listing: Listing, query: &str, page: u32, filters: &Filters) -> AppResult<MangaList>;
    async fn details(&self, key: &str) -> AppResult<SManga>;
    async fn chapters(&self, key: &str) -> AppResult<Vec<SChapter>>;
    async fn pages(&self, manga_key: &str, chapter_key: &str) -> AppResult<Vec<PageSource>>;
    async fn fetch_image(&self, src: &PageSource) -> AppResult<ImageData>;
    fn page_list_ttl(&self) -> Duration { Duration::from_secs(30 * 60) }
    async fn health(&self) -> HealthReport;
}
```

What each method has to do:

- **`info`** describes the source: a stable `id` (never change it, because library entries refer to it), name, version, languages, capabilities, settings and a human-readable rate limit. The Sources page is built entirely from this.
- **`configure`** receives the user's settings as JSON: `languages` plus every `key` you declared in `settings`. It's called at startup and after every change. Keep the parsed values in a `RwLock`.
- **`filters`** returns the browse filters. It may hit the network, for example to load a tag list. Cache the result.
- **`list`** handles `Popular`, `Latest` and `Search`. `page` starts at 1. Set `has_next` correctly so infinite scroll stops.
- **`details`** returns the full metadata for one series. `key` is whatever you put in `SManga::key`.
- **`chapters`** returns **every** chapter, **newest first**. Fill in `number` whenever you can: read state is carried across refreshes and migrations by chapter number.
- **`pages`** returns the chapter's page list in reading order. Yomu caches it for `page_list_ttl()`. If image URLs expire, shorten the TTL. When a page fails to load, Yomu asks for a fresh list once on its own.
- **`fetch_image`** loads a page or cover. Check that `PageSource::Url` points at a host you expect, and use your own rate limiter.
- **`health`** does a cheap request and reports `ok`, `degraded` or `down` with a latency. It runs when the user presses "Check connection".

The UI never sees your keys or URLs directly. Pages reach the webview as `http://yomu.localhost/page/{chapterId}/{index}`. The backend resolves them through your source, the image cache and any downloaded copy.

## A complete example

This source reads a fictional public API at `api.example.org`. It shows the pieces every remote source needs.

```rust
// src-tauri/src/sources/example.rs
use std::sync::RwLock;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use serde_json::Value;

use super::*;
use crate::error::{AppError, AppResult};
use crate::net::{Http, RateLimiter};

pub const EXAMPLE_ID: &str = "example";
const API: &str = "https://api.example.org/v1";

pub struct Example {
    http: Http,
    api: RateLimiter,
    images: RateLimiter,
    lang: RwLock<Vec<String>>,
}

impl Example {
    pub fn new(http: Http) -> Self {
        Self {
            http,
            // Stay inside the provider's published limits.
            api: RateLimiter::new(2, Duration::from_secs(1)),
            images: RateLimiter::new(8, Duration::from_secs(1)),
            lang: RwLock::new(vec!["en".into()]),
        }
    }

    async fn get(&self, path: &str, query: &[(&str, String)]) -> AppResult<Value> {
        let req = self.http.client().get(format!("{API}{path}")).query(query).build()?;
        // Retries with backoff on 429, 5xx and timeouts, honouring Retry-After.
        self.http.get_json(req, Some(&self.api)).await
    }

    fn to_manga(v: &Value) -> SManga {
        SManga {
            key: v["id"].as_str().unwrap_or_default().into(),
            title: v["title"].as_str().unwrap_or("Untitled").into(),
            cover_url: v["cover"].as_str().map(|u| PageSource::Url(u.into()).encode()),
            status: v["status"].as_str().unwrap_or("unknown").into(),
            ..Default::default()
        }
    }
}

#[async_trait]
impl Source for Example {
    fn info(&self) -> SourceInfo {
        SourceInfo {
            id: EXAMPLE_ID.into(),
            name: "Example Comics".into(),
            description: "Public-domain comics from the Example archive.".into(),
            version: "1.0.0".into(),
            kind: SourceKind::Remote,
            website: Some("https://example.org".into()),
            languages: vec![Language::new("en", "English")],
            default_languages: vec!["en".into()],
            supports_popular: true,
            supports_latest: true,
            supports_search: true,
            allows_downloads: true,
            may_contain_nsfw: false,
            rate_limit: "2 requests per second".into(),
            settings: vec![],
            enabled_by_default: false,
        }
    }

    fn configure(&self, config: &Value) {
        let langs = config["languages"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect());
        *self.lang.write().unwrap() = langs.unwrap_or_default();
    }

    async fn list(&self, listing: Listing, query: &str, page: u32, _filters: &Filters) -> AppResult<MangaList> {
        let sort = match listing {
            Listing::Popular => "popular",
            Listing::Latest => "updated",
            Listing::Search => "relevance",
        };
        let v = self.get("/series", &[("q", query.into()), ("sort", sort.into()), ("page", page.to_string())]).await?;
        let items = v["data"].as_array().map(|a| a.iter().map(Self::to_manga).collect()).unwrap_or_default();
        Ok(MangaList { items, has_next: v["next"].is_string() })
    }

    async fn details(&self, key: &str) -> AppResult<SManga> {
        let v = self.get(&format!("/series/{key}"), &[]).await?;
        let mut m = Self::to_manga(&v);
        m.description = v["summary"].as_str().map(String::from);
        m.authors = v["authors"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
        m.url = Some(format!("https://example.org/series/{key}"));
        Ok(m)
    }

    async fn chapters(&self, key: &str) -> AppResult<Vec<SChapter>> {
        let v = self.get(&format!("/series/{key}/chapters"), &[]).await?;
        let mut out: Vec<SChapter> = v["data"]
            .as_array()
            .ok_or_else(|| AppError::msg("unexpected chapter list"))?
            .iter()
            .map(|c| SChapter {
                key: c["id"].as_str().unwrap_or_default().into(),
                name: c["title"].as_str().unwrap_or_default().into(),
                number: c["number"].as_f64(),
                language: Some("en".into()),
                uploaded_at: c["published"].as_i64().map(|s| s * 1000),
                page_count: c["pages"].as_i64(),
                ..Default::default()
            })
            .collect();
        out.sort_by(|a, b| b.number.unwrap_or(0.0).total_cmp(&a.number.unwrap_or(0.0))); // newest first
        Ok(out)
    }

    async fn pages(&self, _manga_key: &str, chapter_key: &str) -> AppResult<Vec<PageSource>> {
        let v = self.get(&format!("/chapters/{chapter_key}/pages"), &[]).await?;
        Ok(v["images"].as_array().into_iter().flatten().filter_map(|u| u.as_str()).map(|u| PageSource::Url(u.into())).collect())
    }

    async fn fetch_image(&self, src: &PageSource) -> AppResult<ImageData> {
        let PageSource::Url(url) = src else {
            return Err(AppError::Unsupported("Example only loads web images".into()));
        };
        let host = url::Url::parse(url).ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_default();
        if !host.ends_with("example.org") {
            return Err(AppError::msg("refusing to load an image from an unexpected host"));
        }
        let req = self.http.client().get(url).build()?;
        let (bytes, content_type) = self.http.get_bytes(req, Some(&self.images)).await?;
        Ok(ImageData { bytes, content_type })
    }

    async fn health(&self) -> HealthReport {
        let start = Instant::now();
        match self.get("/status", &[]).await {
            Ok(_) => HealthReport::from_latency(start.elapsed(), "API is responding"),
            Err(e) => HealthReport::down(e.to_string()),
        }
    }
}
```

### Register it

In `src-tauri/src/sources/mod.rs`:

```rust
pub mod example;

// in SourceManager::new
let sources: Vec<Arc<dyn Source>> = vec![
    Arc::new(mangadex::MangaDex::new(http.clone())),
    Arc::new(example::Example::new(http.clone())),
    local.clone(),
];
```

That's the whole integration. The Sources page lists the new source with an Install button, because `enabled_by_default` is `false`. Search, browse, the library, downloads, migration and the reader work with it without further changes.

## Settings

Declare settings in `SourceInfo::settings`. The Sources page draws them for you:

| Variant | Stored value | Example |
| --- | --- | --- |
| `Toggle { key, label, description, default }` | `bool` | MangaDex data saver |
| `Select { key, label, description, options, default }` | `string` | Cover quality |
| `MultiSelect { key, label, description, options, default }` | `string[]` | Content ratings |
| `FolderList { key, label, description }` | `string[]` of paths | Local library folders |

Read them in `configure`, and fall back to your default when a key is missing.

If `languages` is non-empty, the Sources page shows a searchable language picker. The selection arrives as `config["languages"]`, and you should apply it to listings and chapter feeds.

## Filters

`filters()` returns `FilterDef`s. The browse drawer draws them and sends the values back in `Filters`:

```json
{
  "sort": "followedCount",
  "status": ["ongoing", "completed"],
  "tags": { "include": ["<tag id>"], "exclude": ["<tag id>"] }
}
```

Read the values with the helpers `filter_str`, `filter_list` and `filter_tristate`. Filters are remembered per source and only sent when the user has changed something.

## Rate limits and retries

- Create one `RateLimiter::new(capacity, period)` per bucket the provider documents, such as API calls, page-list lookups and images. Pass it to `Http::get_json`, `get_bytes` or `execute`.
- `Http` retries up to three times on 408, 429, 5xx, timeouts and connection errors. It uses exponential backoff and respects `Retry-After` and `X-RateLimit-Retry-After`. It also blocks the limiter for the requested time, so other requests wait too.
- Don't build your own retry loop around these calls.

## Images and caching

- Encode remote image URLs with `PageSource::Url(url).encode()` in `SManga::cover_url`. Covers then reach the UI through the protected image route.
- The disk cache is keyed by `PageSource::cache_key`, which ignores the URL host. CDN mirrors therefore share cache entries.
- Downloads call `pages` and `fetch_image` like the reader does, three pages at a time, inside your rate limits.

## Testing

Unit-test parsing with saved JSON (see `mangadex.rs` tests). Put live network tests behind `#[ignore]` so CI stays offline:

```rust
#[tokio::test]
#[ignore]
async fn live_search() {
    let src = Example::new(Http::new().unwrap());
    let list = src.list(Listing::Search, "test", 1, &Filters::new()).await.unwrap();
    assert!(!list.items.is_empty());
}
```

Run them with `cargo test -- --ignored`.

## Checklist

- [ ] The provider's terms allow API access, and offline copies if `allows_downloads` is true
- [ ] Stable `id`; chapters newest first, with chapter numbers filled in
- [ ] Rate limiters match the published limits
- [ ] `fetch_image` only loads from hosts you expect
- [ ] `health` makes a cheap request
- [ ] Offline unit tests, plus live tests marked `#[ignore]`
