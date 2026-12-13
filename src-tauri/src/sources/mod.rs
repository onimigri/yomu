//! Source extension system.
//!
//! A *source* is anything that can provide a manga catalogue, chapter lists and
//! readable pages: a remote API (MangaDex) or the user's own files (Local).
//! Every source implements the [`Source`] trait and is registered in
//! [`SourceManager::new`]. See `docs/SOURCE_EXTENSIONS.md` for a walkthrough.

pub mod anilist;
pub mod archive;
pub mod local;
pub mod mangadex;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};

// ---------------------------------------------------------------------------
// Metadata about a source
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    /// Online catalogue reached through an authorized API.
    Remote,
    /// Files on this computer.
    Local,
    /// Metadata and discovery only (no chapters).
    Metadata,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Language {
    pub code: String,
    pub name: String,
}

impl Language {
    pub fn new(code: &str, name: &str) -> Self {
        Self { code: code.into(), name: name.into() }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub version: String,
    pub kind: SourceKind,
    pub website: Option<String>,
    /// Languages this source can serve. Empty means "not language specific".
    pub languages: Vec<Language>,
    pub default_languages: Vec<String>,
    pub supports_popular: bool,
    pub supports_latest: bool,
    pub supports_search: bool,
    /// Whether the provider permits chapters to be saved for offline reading.
    pub allows_downloads: bool,
    pub may_contain_nsfw: bool,
    /// Human readable rate limit, shown in the extension manager.
    pub rate_limit: String,
    /// Extra settings rendered by the extension manager.
    pub settings: Vec<SettingDef>,
    /// Whether the source is turned on when Yomu first starts.
    pub enabled_by_default: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opt {
    pub value: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
}

impl Opt {
    pub fn new(value: &str, label: &str) -> Self {
        Self { value: value.into(), label: label.into(), group: None }
    }
}

/// Per-source setting, rendered generically by the UI. Values live in the
/// source's JSON config under `key`.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SettingDef {
    #[serde(rename_all = "camelCase")]
    Toggle { key: String, label: String, description: String, default: bool },
    #[serde(rename_all = "camelCase")]
    Select { key: String, label: String, description: String, options: Vec<Opt>, default: String },
    #[serde(rename_all = "camelCase")]
    MultiSelect { key: String, label: String, description: String, options: Vec<Opt>, default: Vec<String> },
    #[serde(rename_all = "camelCase")]
    FolderList { key: String, label: String, description: String },
}

/// Browse filters a source understands. Values are sent back in
/// [`Filters`] keyed by `id`.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
#[allow(dead_code)] // part of the extension API even when no built-in source uses every variant
pub enum FilterDef {
    #[serde(rename_all = "camelCase")]
    Sort { id: String, label: String, options: Vec<Opt>, default: String },
    #[serde(rename_all = "camelCase")]
    Select { id: String, label: String, options: Vec<Opt>, default: String },
    #[serde(rename_all = "camelCase")]
    Multi { id: String, label: String, options: Vec<Opt>, default: Vec<String> },
    /// Include / exclude chips (tags, genres).
    #[serde(rename_all = "camelCase")]
    TriState { id: String, label: String, options: Vec<Opt> },
}

/// Filter values from the UI: `{ "sort": "followedCount", "status": ["ongoing"],
/// "tags": { "include": [..], "exclude": [..] } }`.
pub type Filters = HashMap<String, Value>;

pub fn filter_str<'a>(f: &'a Filters, id: &str) -> Option<&'a str> {
    f.get(id).and_then(|v| v.as_str()).filter(|s| !s.is_empty())
}

pub fn filter_list(f: &Filters, id: &str) -> Vec<String> {
    f.get(id)
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_default()
}

pub fn filter_tristate(f: &Filters, id: &str) -> (Vec<String>, Vec<String>) {
    let get = |k: &str| {
        f.get(id)
            .and_then(|v| v.get(k))
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
            .unwrap_or_default()
    };
    (get("include"), get("exclude"))
}

// ---------------------------------------------------------------------------
// Content types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalLink {
    pub name: String,
    pub url: String,
    /// `official` (licensed reading site), `store`, `tracker` or `raw`.
    pub kind: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SManga {
    pub key: String,
    pub title: String,
    pub cover_url: Option<String>,
    pub alt_titles: Vec<String>,
    pub description: Option<String>,
    pub authors: Vec<String>,
    pub artists: Vec<String>,
    pub genres: Vec<String>,
    /// ongoing | completed | hiatus | cancelled | unknown
    pub status: String,
    pub url: Option<String>,
    pub content_rating: Option<String>,
    pub links: Vec<ExternalLink>,
    pub anilist_id: Option<i64>,
    pub year: Option<i32>,
    pub original_language: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SChapter {
    pub key: String,
    /// Display name, e.g. "Vol. 2 Ch. 14 - The Journey".
    pub name: String,
    pub number: Option<f64>,
    pub volume: Option<String>,
    pub title: Option<String>,
    pub scanlator: Option<String>,
    pub language: Option<String>,
    /// Milliseconds since the Unix epoch.
    pub uploaded_at: Option<i64>,
    pub page_count: Option<i64>,
    /// Chapters hosted on an official site that can only be read there.
    pub external_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MangaList {
    pub items: Vec<SManga>,
    pub has_next: bool,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Listing {
    Popular,
    Latest,
    Search,
}

/// Where a page image (or cover) comes from. Encoded to a string so it can be
/// stored in the database and carried in image URLs.
#[derive(Debug, Clone, PartialEq)]
pub enum PageSource {
    Url(String),
    File(PathBuf),
    Archive { path: PathBuf, entry: String },
    /// Cover of a local series, resolved lazily.
    LocalCover(PathBuf),
}

impl PageSource {
    pub fn encode(&self) -> String {
        match self {
            PageSource::Url(u) => u.clone(),
            PageSource::File(p) => format!("file:{}", p.display()),
            PageSource::Archive { path, entry } => format!("arc:{}::{}", path.display(), entry),
            PageSource::LocalCover(p) => format!("lcover:{}", p.display()),
        }
    }

    pub fn decode(s: &str) -> PageSource {
        if let Some(rest) = s.strip_prefix("file:") {
            PageSource::File(PathBuf::from(rest))
        } else if let Some(rest) = s.strip_prefix("arc:") {
            // Windows paths never contain "::", so the first one separates path and entry.
            match rest.split_once("::") {
                Some((p, e)) => PageSource::Archive { path: PathBuf::from(p), entry: e.to_string() },
                None => PageSource::File(PathBuf::from(rest)),
            }
        } else if let Some(rest) = s.strip_prefix("lcover:") {
            PageSource::LocalCover(PathBuf::from(rest))
        } else {
            PageSource::Url(s.to_string())
        }
    }

    /// Cache key that stays stable when a CDN host changes (MangaDex@Home
    /// nodes rotate, but the path of an image never changes).
    pub fn cache_key(&self, source_id: &str) -> String {
        match self {
            PageSource::Url(u) => match url::Url::parse(u) {
                Ok(parsed) => format!("{source_id}|{}{}", parsed.path(), parsed.query().map(|q| format!("?{q}")).unwrap_or_default()),
                Err(_) => format!("{source_id}|{u}"),
            },
            other => format!("{source_id}|{}", other.encode()),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthReport {
    /// ok | degraded | down
    pub status: String,
    pub latency_ms: Option<u64>,
    pub message: String,
    pub checked_at: i64,
}

impl HealthReport {
    pub fn from_latency(latency: Duration, message: impl Into<String>) -> Self {
        let ms = latency.as_millis() as u64;
        Self {
            status: if ms > 2500 { "degraded" } else { "ok" }.into(),
            latency_ms: Some(ms),
            message: message.into(),
            checked_at: crate::net::now_ms(),
        }
    }
    pub fn down(message: impl Into<String>) -> Self {
        Self { status: "down".into(), latency_ms: None, message: message.into(), checked_at: crate::net::now_ms() }
    }
}

/// Image bytes plus an optional content type hint.
#[allow(dead_code)]
pub struct ImageData {
    pub bytes: Vec<u8>,
    pub content_type: Option<String>,
}

// ---------------------------------------------------------------------------
// The extension trait
// ---------------------------------------------------------------------------

#[async_trait]
pub trait Source: Send + Sync {
    fn info(&self) -> SourceInfo;

    /// Apply the user's settings (selected languages and the keys declared
    /// in `SourceInfo::settings`). Called at startup and whenever they change.
    fn configure(&self, config: &Value);

    /// Browse filters. May hit the network (e.g. to load a tag list).
    async fn filters(&self) -> AppResult<Vec<FilterDef>> {
        Ok(vec![])
    }

    /// Popular / latest / search listings. `page` starts at 1.
    async fn list(&self, listing: Listing, query: &str, page: u32, filters: &Filters) -> AppResult<MangaList>;

    /// Full details for one manga.
    async fn details(&self, key: &str) -> AppResult<SManga>;

    /// All chapters, newest first.
    async fn chapters(&self, key: &str) -> AppResult<Vec<SChapter>>;

    /// Page images of a chapter, in reading order.
    async fn pages(&self, manga_key: &str, chapter_key: &str) -> AppResult<Vec<PageSource>>;

    /// Load one image (page or cover).
    async fn fetch_image(&self, src: &PageSource) -> AppResult<ImageData>;

    /// How long a page list from [`Source::pages`] stays valid.
    fn page_list_ttl(&self) -> Duration {
        Duration::from_secs(30 * 60)
    }

    async fn health(&self) -> HealthReport;
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

pub struct SourceManager {
    sources: Vec<Arc<dyn Source>>,
    pub anilist: Arc<anilist::AniList>,
    pub local: Arc<local::LocalSource>,
    enabled: RwLock<HashSet<String>>,
    configs: RwLock<HashMap<String, Value>>,
    health: RwLock<HashMap<String, HealthReport>>,
}

impl SourceManager {
    pub fn new(http: crate::net::Http, local_default_root: PathBuf, cache_dir: PathBuf) -> Self {
        let local = Arc::new(local::LocalSource::new(local_default_root, cache_dir));
        // Register built-in sources here. Order is the display order.
        let sources: Vec<Arc<dyn Source>> = vec![
            Arc::new(mangadex::MangaDex::new(http.clone())),
            local.clone(),
        ];
        Self {
            sources,
            local,
            anilist: Arc::new(anilist::AniList::new(http)),
            enabled: RwLock::new(HashSet::new()),
            configs: RwLock::new(HashMap::new()),
            health: RwLock::new(HashMap::new()),
        }
    }

    /// Load persisted enable flags and configs (from the database).
    pub fn load(&self, stored: Vec<(String, bool, Value)>) {
        let stored: HashMap<String, (bool, Value)> = stored.into_iter().map(|(id, e, c)| (id, (e, c))).collect();
        let mut enabled = self.enabled.write().unwrap();
        let mut configs = self.configs.write().unwrap();
        let all_infos = self.sources.iter().map(|s| s.info()).chain(std::iter::once(self.anilist.info()));
        for info in all_infos {
            let (on, mut cfg) = stored
                .get(&info.id)
                .cloned()
                .unwrap_or((info.enabled_by_default, Value::Object(Default::default())));
            if !cfg.is_object() {
                cfg = Value::Object(Default::default());
            }
            if cfg.get("languages").is_none() && !info.default_languages.is_empty() {
                cfg["languages"] = Value::from(info.default_languages.clone());
            }
            if on {
                enabled.insert(info.id.clone());
            }
            if let Some(src) = self.sources.iter().find(|s| s.info().id == info.id) {
                src.configure(&cfg);
            } else if info.id == anilist::ANILIST_ID {
                self.anilist.configure(&cfg);
            }
            configs.insert(info.id.clone(), cfg);
        }
    }


    pub fn get(&self, id: &str) -> AppResult<Arc<dyn Source>> {
        self.sources
            .iter()
            .find(|s| s.info().id == id)
            .cloned()
            .ok_or_else(|| AppError::NotFound(format!("source \"{id}\" is not available")))
    }

    pub fn get_enabled(&self, id: &str) -> AppResult<Arc<dyn Source>> {
        let src = self.get(id)?;
        if !self.is_enabled(id) {
            return Err(AppError::msg(format!("{} is not installed. Install it in Sources to use it.", src.info().name)));
        }
        Ok(src)
    }

    pub fn is_enabled(&self, id: &str) -> bool {
        self.enabled.read().unwrap().contains(id)
    }

    pub fn set_enabled(&self, id: &str, on: bool) {
        let mut e = self.enabled.write().unwrap();
        if on {
            e.insert(id.to_string());
        } else {
            e.remove(id);
        }
    }

    pub fn config(&self, id: &str) -> Value {
        self.configs.read().unwrap().get(id).cloned().unwrap_or(Value::Object(Default::default()))
    }

    pub fn set_config(&self, id: &str, cfg: Value) {
        if let Ok(src) = self.get(id) {
            src.configure(&cfg);
        } else if id == anilist::ANILIST_ID {
            self.anilist.configure(&cfg);
        }
        self.configs.write().unwrap().insert(id.to_string(), cfg);
    }

    pub fn set_health(&self, id: &str, report: HealthReport) {
        self.health.write().unwrap().insert(id.to_string(), report);
    }

    pub fn health(&self, id: &str) -> Option<HealthReport> {
        self.health.read().unwrap().get(id).cloned()
    }

    /// Infos of every extension, including the AniList metadata provider.
    pub fn infos(&self) -> Vec<SourceInfo> {
        self.sources.iter().map(|s| s.info()).chain(std::iter::once(self.anilist.info())).collect()
    }

    pub async fn check_health(&self, id: &str) -> AppResult<HealthReport> {
        let report = if id == anilist::ANILIST_ID {
            self.anilist.health().await
        } else {
            self.get(id)?.health().await
        };
        self.set_health(id, report.clone());
        Ok(report)
    }
}

/// Sniff an image MIME type from its first bytes.
pub fn sniff_mime(b: &[u8]) -> &'static str {
    if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if b.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if b.starts_with(b"GIF8") {
        "image/gif"
    } else if b.len() > 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        "image/webp"
    } else if b.len() > 12 && &b[4..8] == b"ftyp" && (&b[8..12] == b"avif" || &b[8..12] == b"avis") {
        "image/avif"
    } else if b.starts_with(b"BM") {
        "image/bmp"
    } else if b.starts_with(&[0xFF, 0x0A]) || (b.len() > 12 && &b[4..8] == b"JXL ") {
        "image/jxl"
    } else {
        "application/octet-stream"
    }
}

pub const IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "avif", "bmp", "jxl"];

pub fn is_image_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    IMAGE_EXTENSIONS.iter().any(|ext| lower.ends_with(&format!(".{ext}")))
}

/// Natural ordering: "page2" < "page10".
pub fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let (mut ai, mut bi) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (ai.peek().copied(), bi.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let mut na = String::new();
                while let Some(c) = ai.peek().copied().filter(|c| c.is_ascii_digit()) {
                    na.push(c);
                    ai.next();
                }
                let mut nb = String::new();
                while let Some(c) = bi.peek().copied().filter(|c| c.is_ascii_digit()) {
                    nb.push(c);
                    bi.next();
                }
                let ta = na.trim_start_matches('0');
                let tb = nb.trim_start_matches('0');
                let ord = ta.len().cmp(&tb.len()).then_with(|| ta.cmp(tb));
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (Some(x), Some(y)) => {
                let ord = x.to_lowercase().cmp(y.to_lowercase());
                if ord != Ordering::Equal {
                    return ord;
                }
                ai.next();
                bi.next();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn natural_sort_orders_numbers() {
        let mut v = vec!["p10.jpg", "p2.jpg", "p1.jpg", "P03.jpg"];
        v.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(v, vec!["p1.jpg", "p2.jpg", "P03.jpg", "p10.jpg"]);
    }

    #[test]
    fn page_source_roundtrip() {
        let cases = vec![
            PageSource::Url("https://x.org/a.jpg".into()),
            PageSource::File(PathBuf::from(r"C:\manga\a.png")),
            PageSource::Archive { path: PathBuf::from(r"C:\m\v1.cbz"), entry: "sub/01.jpg".into() },
            PageSource::LocalCover(PathBuf::from(r"D:\Local\Series")),
        ];
        for c in cases {
            assert_eq!(PageSource::decode(&c.encode()), c);
        }
    }

    #[test]
    fn cache_key_ignores_host() {
        let a = PageSource::Url("https://a.mangadex.network/data/h/1.jpg".into()).cache_key("md");
        let b = PageSource::Url("https://b.mangadex.network/data/h/1.jpg".into()).cache_key("md");
        assert_eq!(a, b);
    }
}
