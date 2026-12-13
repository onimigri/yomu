//! Offline downloads. A single worker takes chapters from the queue in the
//! database and saves their pages as numbered image files:
//! `<downloads>/<source>/<manga>/<chapter>/0001.jpg`. Only sources whose
//! `allows_downloads` is true can be downloaded from.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use futures_util::stream::{self, StreamExt};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::db::{self, DownloadRow};
use crate::error::{AppError, AppResult};
use crate::sources::{sniff_mime, PageSource};
use crate::state::AppState;

const PAGE_CONCURRENCY: usize = 3;

pub struct DownloadManager {
    notify: tokio::sync::Notify,
    paused: AtomicBool,
    cancelled: Mutex<HashSet<i64>>,
    current: Mutex<Option<i64>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadEvent {
    pub chapter_id: i64,
    pub manga_id: i64,
    pub status: String,
    pub progress: i64,
    pub total: i64,
    pub error: Option<String>,
}

impl DownloadManager {
    pub fn new() -> Self {
        Self {
            notify: tokio::sync::Notify::new(),
            paused: AtomicBool::new(false),
            cancelled: Mutex::new(HashSet::new()),
            current: Mutex::new(None),
        }
    }

    pub fn wake(&self) {
        self.notify.notify_one();
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::SeqCst);
        if !paused {
            self.wake();
        }
    }

    /// Stop a chapter if it is downloading right now.
    pub fn cancel(&self, chapter_id: i64) {
        if *self.current.lock().unwrap() == Some(chapter_id) {
            self.cancelled.lock().unwrap().insert(chapter_id);
        }
    }

    fn should_stop(&self, chapter_id: i64) -> bool {
        self.is_paused() || self.cancelled.lock().unwrap().contains(&chapter_id)
    }
}

impl Default for DownloadManager {
    fn default() -> Self {
        Self::new()
    }
}

pub fn sanitize(name: &str) -> String {
    let mut s: String = name
        .chars()
        .map(|c| if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') { '_' } else { c })
        .collect();
    s = s.trim().trim_end_matches(['.', ' ']).to_string();
    if s.chars().count() > 100 {
        s = s.chars().take(100).collect::<String>().trim_end_matches(['.', ' ']).to_string();
    }
    let upper = s.to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "LPT1", "LPT2", "LPT3"];
    if s.is_empty() || reserved.contains(&upper.as_str()) {
        s = format!("_{s}");
    }
    s
}

fn emit(app: &AppHandle, d: &DownloadRow, status: &str, progress: i64, total: i64, error: Option<String>) {
    let _ = app.emit(
        "download-progress",
        DownloadEvent { chapter_id: d.chapter_id, manga_id: d.manga_id, status: status.into(), progress, total, error },
    );
}

fn ext_for(bytes: &[u8]) -> &'static str {
    match sniff_mime(bytes) {
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/avif" => "avif",
        "image/bmp" => "bmp",
        "image/jxl" => "jxl",
        _ => "jpg",
    }
}

fn existing_page(dir: &Path, index: usize) -> Option<PathBuf> {
    let prefix = format!("{:04}.", index + 1);
    std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).find(|p| {
        p.file_name().map(|n| n.to_string_lossy().starts_with(&prefix)).unwrap_or(false)
    })
}

pub fn start_worker(state: Arc<AppState>, app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            if state.downloads.is_paused() {
                state.downloads.notify.notified().await;
                continue;
            }
            let next = match state.db.call(|c| db::next_queued_download(c)) {
                Ok(n) => n,
                Err(e) => {
                    log::error!("download queue: {e}");
                    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                    continue;
                }
            };
            let Some(d) = next else {
                state.downloads.notify.notified().await;
                continue;
            };
            *state.downloads.current.lock().unwrap() = Some(d.chapter_id);
            let result = download_chapter(&state, &app, &d).await;
            *state.downloads.current.lock().unwrap() = None;
            let was_cancelled = state.downloads.cancelled.lock().unwrap().remove(&d.chapter_id);
            match result {
                Ok(()) => {}
                Err(AppError::Cancelled) if was_cancelled => {
                    emit(&app, &d, "cancelled", 0, 0, None);
                }
                Err(AppError::Cancelled) => {
                    // Paused: back to the queue; finished pages are kept.
                    let _ = state.db.call(|c| db::update_download(c, d.id, "queued", d.progress, d.total, None, None));
                    emit(&app, &d, "queued", d.progress, d.total, None);
                }
                Err(e) => {
                    let msg = e.to_string();
                    log::warn!("download of chapter {} failed: {msg}", d.chapter_id);
                    let _ = state.db.call(|c| db::update_download(c, d.id, "error", 0, d.total, Some(&msg), None));
                    emit(&app, &d, "error", 0, d.total, Some(msg));
                }
            }
        }
    });
}

async fn download_chapter(state: &Arc<AppState>, app: &AppHandle, d: &DownloadRow) -> AppResult<()> {
    let (chapter, manga) = state.db.call(|c| Ok((db::chapter(c, d.chapter_id)?, db::get_manga(c, d.manga_id)?)))?;
    let source = state.sources.get(&manga.source_id)?;
    let info = source.info();
    if !info.allows_downloads {
        return Err(AppError::Unsupported(format!("{} does not allow downloads", info.name)));
    }
    state.db.call(|c| db::update_download(c, d.id, "downloading", 0, 0, None, None))?;
    emit(app, d, "downloading", 0, 0, None);

    let pages = source.pages(&manga.key, &chapter.key).await?;
    let total = pages.len() as i64;
    let final_dir = state
        .downloads_dir()
        .join(sanitize(&info.name))
        .join(sanitize(&manga.title))
        .join(sanitize(&format!("{} [{}]", chapter.name, chapter.id)));
    let part_dir = final_dir.with_extension("part");
    tokio::fs::create_dir_all(&part_dir).await?;

    let done = std::sync::atomic::AtomicI64::new(0);
    let results: Vec<AppResult<()>> = stream::iter(pages.into_iter().enumerate())
        .map(|(i, page): (usize, PageSource)| {
            let part_dir = part_dir.clone();
            let source = source.clone();
            let source_id = manga.source_id.clone();
            let done = &done;
            async move {
                if state.downloads.should_stop(d.chapter_id) {
                    return Err(AppError::Cancelled);
                }
                if existing_page(&part_dir, i).is_none() {
                    let key = page.cache_key(&source_id);
                    let bytes = match state.images.get(&key).await {
                        Some(b) => b,
                        None => source.fetch_image(&page).await?.bytes,
                    };
                    if sniff_mime(&bytes) == "application/octet-stream" {
                        return Err(AppError::Network(format!("page {} is not an image", i + 1)));
                    }
                    let file = part_dir.join(format!("{:04}.{}", i + 1, ext_for(&bytes)));
                    tokio::fs::write(&file, &bytes).await?;
                }
                let n = done.fetch_add(1, Ordering::SeqCst) + 1;
                let _ = state.db.call(|c| db::update_download(c, d.id, "downloading", n, total, None, None));
                emit(app, d, "downloading", n, total, None);
                Ok(())
            }
        })
        .buffer_unordered(PAGE_CONCURRENCY)
        .collect()
        .await;

    if state.downloads.cancelled.lock().unwrap().contains(&d.chapter_id) {
        let _ = tokio::fs::remove_dir_all(&part_dir).await;
        return Err(AppError::Cancelled);
    }
    if let Some(err) = results.into_iter().find_map(|r| r.err()) {
        return Err(err);
    }
    if final_dir.exists() {
        tokio::fs::remove_dir_all(&final_dir).await?;
    }
    tokio::fs::rename(&part_dir, &final_dir).await?;
    let path = final_dir.to_string_lossy().to_string();
    state.db.call(|c| db::update_download(c, d.id, "done", total, total, None, Some(&path)))?;
    state.forget_pages(d.chapter_id);
    emit(app, d, "done", total, total, None);
    Ok(())
}

/// Delete downloaded files for chapters and drop them from the queue.
pub async fn delete_downloads(state: &Arc<AppState>, chapter_ids: &[i64]) -> AppResult<()> {
    for id in chapter_ids {
        state.downloads.cancel(*id);
        let path = state.db.call(|c| db::delete_download(c, *id))?;
        if let Some(p) = path {
            let p = PathBuf::from(p);
            // Only ever delete inside the downloads folder.
            if p.starts_with(state.downloads_dir()) || p.starts_with(&state.paths.default_downloads) {
                let _ = tokio::fs::remove_dir_all(&p).await;
                let _ = tokio::fs::remove_dir_all(p.with_extension("part")).await;
                // Remove the manga folder when it is empty.
                if let Some(parent) = p.parent() {
                    let _ = tokio::fs::remove_dir(parent).await;
                }
            }
        }
        state.forget_pages(*id);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::sanitize;

    #[test]
    fn names_are_windows_safe() {
        assert_eq!(sanitize("Re:Zero / Part 2?"), "Re_Zero _ Part 2_");
        assert_eq!(sanitize("CON"), "_CON");
        assert_eq!(sanitize("Title..."), "Title");
        assert_eq!(sanitize(""), "_");
    }
}
