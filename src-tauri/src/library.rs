//! Library updates: re-fetch chapter lists of library manga, detect new
//! chapters and (optionally) queue them for download.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use futures_util::stream::{self, StreamExt};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::db;
use crate::error::{AppError, AppResult};
use crate::net::now_ms;
use crate::state::AppState;

#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub running: bool,
    pub current: usize,
    pub total: usize,
    pub title: Option<String>,
    pub new_chapters: usize,
    pub updated_titles: Vec<String>,
    pub errors: Vec<String>,
}

struct RunningGuard<'a>(&'a std::sync::atomic::AtomicBool);
impl Drop for RunningGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

pub async fn update_library(state: Arc<AppState>, app: AppHandle, category: Option<i64>) -> AppResult<UpdateProgress> {
    if state.updating.swap(true, Ordering::SeqCst) {
        return Err(AppError::msg("A library update is already running"));
    }
    let _guard = RunningGuard(&state.updating);

    let only_ongoing = state.setting("updateOnlyOngoing").as_bool().unwrap_or(false);
    let auto_download = state.setting("autoDownloadNew").as_bool().unwrap_or(false);
    let mut targets = state.db.call(|c| db::library_ids(c, category))?;
    if only_ongoing {
        let completed: Vec<i64> = state.db.call(|c| {
            let mut out = Vec::new();
            for (id, ..) in &targets {
                if db::get_manga(c, *id)?.status == "completed" {
                    out.push(*id);
                }
            }
            Ok(out)
        })?;
        targets.retain(|(id, ..)| !completed.contains(id));
    }

    let total = targets.len();
    let progress = std::sync::Mutex::new(UpdateProgress { running: true, total, ..Default::default() });
    let _ = app.emit("library-update", progress.lock().unwrap().clone());

    stream::iter(targets)
        .map(|(manga_id, source_id, key, title)| {
            let state = state.clone();
            let progress = &progress;
            let app = &app;
            async move {
                let result: AppResult<Vec<i64>> = async {
                    let source = state.sources.get(&source_id)?;
                    let chapters = source.chapters(&key).await?;
                    let new_ids = state.db.call(|c| db::sync_chapters(c, manga_id, &chapters, true))?;
                    if auto_download && source.info().allows_downloads && !new_ids.is_empty() {
                        state.db.call(|c| {
                            for id in &new_ids {
                                db::enqueue_download(c, *id)?;
                            }
                            Ok(())
                        })?;
                        state.downloads.wake();
                    }
                    Ok(new_ids)
                }
                .await;
                let mut p = progress.lock().unwrap();
                p.current += 1;
                p.title = Some(title.clone());
                match result {
                    Ok(ids) if !ids.is_empty() => {
                        p.new_chapters += ids.len();
                        p.updated_titles.push(title);
                    }
                    Ok(_) => {}
                    Err(e) => p.errors.push(format!("{title}: {e}")),
                }
                let _ = app.emit("library-update", p.clone());
            }
        })
        .buffer_unordered(3)
        .collect::<Vec<_>>()
        .await;

    let _ = state.db.call(|c| db::set_setting(c, "lastLibraryUpdate", &serde_json::json!(now_ms())));
    let mut done = progress.into_inner().unwrap();
    done.running = false;
    done.title = None;
    let _ = app.emit("library-update", done.clone());
    Ok(done)
}

/// Periodically run library updates according to `autoUpdateHours`.
pub fn start_scheduler(state: Arc<AppState>, app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(20)).await;
        loop {
            let hours = state.setting("autoUpdateHours").as_u64().unwrap_or(12);
            if hours > 0 {
                let last = state.db.call(|c| db::get_setting(c, "lastLibraryUpdate")).ok().flatten().and_then(|v| v.as_i64()).unwrap_or(0);
                let due = now_ms() - last >= (hours as i64) * 3600 * 1000;
                if due && !state.updating.load(Ordering::SeqCst) {
                    log::info!("running scheduled library update");
                    if let Err(e) = update_library(state.clone(), app.clone(), None).await {
                        log::warn!("scheduled library update: {e}");
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(15 * 60)).await;
        }
    });
}
