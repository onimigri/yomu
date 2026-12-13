use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::db::{self, Db};
use crate::downloads::DownloadManager;
use crate::error::{AppError, AppResult};
use crate::images::ImageCache;
use crate::sources::{natural_cmp, is_image_name, PageSource, SourceManager};

pub struct AppPaths {
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub default_downloads: PathBuf,
    pub default_local: PathBuf,
}

#[derive(Clone)]
pub struct ResolvedPages {
    pub source_id: String,
    pub pages: Vec<PageSource>,
    pub downloaded: bool,
    pub resolved_at: i64,
}

pub struct AppState {
    pub db: Db,
    pub sources: SourceManager,
    pub images: Arc<ImageCache>,
    pub downloads: DownloadManager,
    pub paths: AppPaths,
    pub settings: RwLock<Value>,
    pub updating: AtomicBool,
    page_lists: Mutex<HashMap<i64, (Instant, Duration, ResolvedPages)>>,
}

pub const DEFAULT_CACHE_MB: u64 = 1024;

impl AppState {
    pub fn new(db: Db, sources: SourceManager, paths: AppPaths) -> AppResult<Self> {
        let settings = db.call(|c| db::get_setting(c, "app"))?.unwrap_or(Value::Object(Default::default()));
        let cache_mb = settings["imageCacheMb"].as_u64().unwrap_or(DEFAULT_CACHE_MB);
        let images = Arc::new(ImageCache::new(paths.cache_dir.join("images"), cache_mb * 1024 * 1024));
        Ok(Self {
            db,
            sources,
            images,
            downloads: DownloadManager::new(),
            paths,
            settings: RwLock::new(settings),
            updating: AtomicBool::new(false),
            page_lists: Mutex::new(HashMap::new()),
        })
    }

    pub fn setting(&self, key: &str) -> Value {
        self.settings.read().unwrap().get(key).cloned().unwrap_or(Value::Null)
    }

    pub fn downloads_dir(&self) -> PathBuf {
        match self.setting("downloadDir").as_str() {
            Some(s) if !s.trim().is_empty() => PathBuf::from(s),
            _ => self.paths.default_downloads.clone(),
        }
    }

    pub fn forget_pages(&self, chapter_id: i64) {
        self.page_lists.lock().unwrap().remove(&chapter_id);
    }

    /// Page list of a chapter: the downloaded copy if there is one, otherwise
    /// the source's list (cached for the source's TTL).
    pub async fn resolve_pages(&self, chapter_id: i64, refresh: bool) -> AppResult<ResolvedPages> {
        if !refresh {
            if let Some((at, ttl, r)) = self.page_lists.lock().unwrap().get(&chapter_id) {
                if at.elapsed() < *ttl {
                    return Ok(r.clone());
                }
            }
        }
        let (chapter, manga, download) = self.db.call(|c| {
            let ch = db::chapter(c, chapter_id)?;
            let m = db::get_manga(c, ch.manga_id)?;
            let d = db::download_for_chapter(c, chapter_id)?;
            Ok((ch, m, d))
        })?;

        if let Some(d) = download.filter(|d| d.status == "done") {
            if let Some(dir) = d.path.map(PathBuf::from).filter(|p| p.is_dir()) {
                let files = tokio::task::spawn_blocking(move || {
                    let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
                        .map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.is_file() && is_image_name(&p.to_string_lossy())).collect())
                        .unwrap_or_default();
                    files.sort_by(|a, b| natural_cmp(&a.to_string_lossy(), &b.to_string_lossy()));
                    files
                })
                .await
                .map_err(|e| AppError::msg(e.to_string()))?;
                if !files.is_empty() {
                    let r = ResolvedPages {
                        source_id: manga.source_id.clone(),
                        pages: files.into_iter().map(PageSource::File).collect(),
                        downloaded: true,
                        resolved_at: crate::net::now_ms(),
                    };
                    self.page_lists.lock().unwrap().insert(chapter_id, (Instant::now(), Duration::from_secs(3600), r.clone()));
                    return Ok(r);
                }
            }
        }

        if let Some(url) = &chapter.external_url {
            if chapter.page_count.unwrap_or(0) == 0 {
                return Err(AppError::Unsupported(format!("this chapter is published on an official site: {url}")));
            }
        }
        let source = self.sources.get(&manga.source_id)?;
        let pages = source.pages(&manga.key, &chapter.key).await?;
        let r = ResolvedPages { source_id: manga.source_id.clone(), pages, downloaded: false, resolved_at: crate::net::now_ms() };
        let mut lists = self.page_lists.lock().unwrap();
        if lists.len() > 64 {
            lists.retain(|_, (at, ttl, _)| at.elapsed() < *ttl);
        }
        lists.insert(chapter_id, (Instant::now(), source.page_list_ttl(), r.clone()));
        Ok(r)
    }
}
