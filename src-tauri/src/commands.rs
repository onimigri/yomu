//! Tauri commands: the API the React frontend calls through `invoke`.
//! Every command is async so none of them runs on the UI thread.


use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::db::{self, Category, ChapterRow, ContinueItem, DownloadRow, HistoryEntry, LibraryItem, MangaRow, UpdateEntry};
use crate::downloads::{self, sanitize};
use crate::error::{AppError, AppResult};
use crate::sources::anilist::{AniMedia, AniPage, ANILIST_ID};
use crate::sources::archive::is_archive_name;
use crate::sources::local::LOCAL_ID;
use crate::sources::{is_image_name, FilterDef, Filters, HealthReport, Listing, SourceInfo, SourceKind};
use crate::state::AppState;

type S<'a> = State<'a, Arc<AppState>>;

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceView {
    #[serde(flatten)]
    info: SourceInfo,
    enabled: bool,
    config: Value,
    health: Option<HealthReport>,
}

#[tauri::command]
pub async fn list_sources(state: S<'_>) -> AppResult<Vec<SourceView>> {
    Ok(state
        .sources
        .infos()
        .into_iter()
        .map(|info| SourceView {
            enabled: state.sources.is_enabled(&info.id),
            config: state.sources.config(&info.id),
            health: state.sources.health(&info.id),
            info,
        })
        .collect())
}

#[tauri::command]
pub async fn set_source_enabled(state: S<'_>, id: String, enabled: bool) -> AppResult<()> {
    if !state.sources.infos().iter().any(|i| i.id == id) {
        return Err(AppError::NotFound(format!("source {id}")));
    }
    state.sources.set_enabled(&id, enabled);
    let cfg = state.sources.config(&id);
    state.db.call(|c| db::save_source_settings(c, &id, enabled, &cfg))
}

#[tauri::command]
pub async fn set_source_config(state: S<'_>, id: String, config: Value) -> AppResult<()> {
    if !config.is_object() {
        return Err(AppError::msg("source settings must be an object"));
    }
    state.sources.set_config(&id, config.clone());
    let enabled = state.sources.is_enabled(&id);
    state.db.call(|c| db::save_source_settings(c, &id, enabled, &config))
}

#[tauri::command]
pub async fn check_source_health(state: S<'_>, id: String) -> AppResult<HealthReport> {
    state.sources.check_health(&id).await
}

#[tauri::command]
pub async fn source_filters(state: S<'_>, id: String) -> AppResult<Vec<FilterDef>> {
    state.sources.get(&id)?.filters().await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowseItem {
    id: i64,
    source_id: String,
    key: String,
    title: String,
    cover_url: Option<String>,
    in_library: bool,
    status: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowseResult {
    items: Vec<BrowseItem>,
    has_next: bool,
}

#[tauri::command]
pub async fn browse(
    state: S<'_>,
    source_id: String,
    listing: Listing,
    query: Option<String>,
    page: u32,
    filters: Option<Filters>,
) -> AppResult<BrowseResult> {
    let src = state.sources.get_enabled(&source_id)?;
    let remote = src.info().kind == SourceKind::Remote;
    let list = src.list(listing, query.as_deref().unwrap_or(""), page, &filters.unwrap_or_default()).await?;
    let items = state.db.call(|c| {
        let tx = c.transaction()?;
        let mut out = Vec::with_capacity(list.items.len());
        for m in &list.items {
            let id = db::upsert_browse_manga(&tx, &source_id, m)?;
            // Remote listings carry full details; store them so the detail page opens instantly.
            if remote && (m.description.is_some() || !m.genres.is_empty()) {
                let fetched: Option<i64> = tx.query_row("SELECT details_fetched_at FROM manga WHERE id=?1", [id], |r| r.get(0))?;
                if fetched.is_none() {
                    db::update_manga_details(&tx, id, m)?;
                }
            }
            out.push(id);
        }
        let lib = db::library_flags(&tx, &out)?;
        tx.commit()?;
        Ok(out
            .into_iter()
            .zip(list.items.iter())
            .map(|(id, m)| BrowseItem {
                id,
                source_id: source_id.clone(),
                key: m.key.clone(),
                title: m.title.clone(),
                cover_url: m.cover_url.clone(),
                in_library: lib.contains(&id),
                status: m.status.clone(),
            })
            .collect())
    })?;
    Ok(BrowseResult { items, has_next: list.has_next })
}

// ---------------------------------------------------------------------------
// Manga and chapters
// ---------------------------------------------------------------------------

const STALE_MS: i64 = 6 * 3600 * 1000;

#[tauri::command]
pub async fn get_manga(state: S<'_>, id: i64, refresh: bool) -> AppResult<MangaRow> {
    let m = state.db.call(|c| db::get_manga(c, id))?;
    if refresh || m.details_fetched_at.is_none() {
        let fetched = async { state.sources.get(&m.source_id)?.details(&m.key).await }.await;
        match fetched {
            Ok(d) => state.db.call(|c| db::update_manga_details(c, id, &d))?,
            Err(e) if refresh => return Err(e),
            Err(e) => log::warn!("details for {} unavailable: {e}", m.title),
        }
    }
    state.db.call(|c| db::get_manga(c, id))
}

#[tauri::command]
pub async fn get_chapters(state: S<'_>, id: i64, refresh: bool) -> AppResult<Vec<ChapterRow>> {
    let m = state.db.call(|c| db::get_manga(c, id))?;
    let never = m.chapters_fetched_at.is_none();
    let stale = m.chapters_fetched_at.map(|t| crate::net::now_ms() - t > STALE_MS).unwrap_or(true);
    if refresh || never || stale {
        let fetched = async { state.sources.get(&m.source_id)?.chapters(&m.key).await }.await;
        match fetched {
            Ok(list) => {
                state.db.call(|c| db::sync_chapters(c, id, &list, m.in_library))?;
            }
            Err(e) if refresh || never => return Err(e),
            Err(e) => log::warn!("chapter refresh for {} failed, showing saved list: {e}", m.title),
        }
    }
    state.db.call(|c| db::chapters(c, id))
}

#[tauri::command]
pub async fn set_in_library(state: S<'_>, id: i64, in_library: bool) -> AppResult<()> {
    state.db.call(|c| db::set_in_library(c, id, in_library))
}

#[tauri::command]
pub async fn set_manga_categories(state: S<'_>, manga_ids: Vec<i64>, category_ids: Vec<i64>) -> AppResult<()> {
    state.db.call(|c| db::set_manga_categories(c, &manga_ids, &category_ids))
}

#[tauri::command]
pub async fn set_manga_reader_settings(state: S<'_>, id: i64, settings: Option<Value>) -> AppResult<()> {
    state.db.call(|c| db::set_reader_settings(c, id, settings.as_ref()))
}

#[tauri::command]
pub async fn mark_chapters_read(state: S<'_>, ids: Vec<i64>, read: bool) -> AppResult<()> {
    state.db.call(|c| db::set_read(c, &ids, read))
}

#[tauri::command]
pub async fn mark_previous_read(state: S<'_>, chapter_id: i64) -> AppResult<()> {
    state.db.call(|c| db::mark_previous_read(c, chapter_id))
}

#[tauri::command]
pub async fn set_chapters_bookmark(state: S<'_>, ids: Vec<i64>, bookmark: bool) -> AppResult<()> {
    state.db.call(|c| db::set_bookmark(c, &ids, bookmark))
}

#[tauri::command]
pub async fn clear_new_chapters(state: S<'_>, manga_id: Option<i64>) -> AppResult<()> {
    state.db.call(|c| db::clear_new(c, manga_id))
}

/// AniList metadata for a manga: by the AniList id the source links to, or
/// by title search (not saved, since a title match can be wrong).
#[tauri::command]
pub async fn anilist_for_manga(state: S<'_>, id: i64) -> AppResult<Option<AniMedia>> {
    if !state.sources.is_enabled(ANILIST_ID) {
        return Ok(None);
    }
    let m = state.db.call(|c| db::get_manga(c, id))?;
    let aid = match m.anilist_id {
        Some(a) => a,
        None => match state.sources.anilist.find_by_title(&m.title).await? {
            Some(a) => a,
            None => return Ok(None),
        },
    };
    Ok(Some(state.sources.anilist.media(aid).await?))
}

#[tauri::command]
pub async fn migrate_manga(state: S<'_>, from_id: i64, to_source_id: String, to_key: String, keep_old: bool) -> AppResult<i64> {
    let src = state.sources.get_enabled(&to_source_id)?;
    let details = src.details(&to_key).await?;
    let chapters = src.chapters(&to_key).await?;
    state.db.call(|c| {
        let new_id = db::upsert_browse_manga(c, &to_source_id, &details)?;
        if new_id == from_id {
            return Err(AppError::msg("That is the same entry"));
        }
        db::update_manga_details(c, new_id, &details)?;
        db::sync_chapters(c, new_id, &chapters, false)?;
        db::migrate(c, from_id, new_id, keep_old)?;
        Ok(new_id)
    })
}

// ---------------------------------------------------------------------------
// Library and categories
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn get_library(state: S<'_>) -> AppResult<Vec<LibraryItem>> {
    state.db.call(|c| db::library(c))
}

#[tauri::command]
pub async fn list_categories(state: S<'_>) -> AppResult<Vec<Category>> {
    state.db.call(|c| db::categories(c))
}

#[tauri::command]
pub async fn create_category(state: S<'_>, name: String) -> AppResult<i64> {
    state.db.call(|c| db::create_category(c, &name))
}

#[tauri::command]
pub async fn rename_category(state: S<'_>, id: i64, name: String) -> AppResult<()> {
    state.db.call(|c| db::rename_category(c, id, &name))
}

#[tauri::command]
pub async fn delete_category(state: S<'_>, id: i64) -> AppResult<()> {
    state.db.call(|c| db::delete_category(c, id))
}

#[tauri::command]
pub async fn reorder_categories(state: S<'_>, ids: Vec<i64>) -> AppResult<()> {
    state.db.call(|c| db::reorder_categories(c, &ids))
}

#[tauri::command]
pub async fn update_library(state: S<'_>, app: AppHandle, category_id: Option<i64>) -> AppResult<()> {
    if state.updating.load(Ordering::SeqCst) {
        return Err(AppError::msg("A library update is already running"));
    }
    let st = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = crate::library::update_library(st, app, category_id).await {
            log::warn!("library update: {e}");
        }
    });
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    running: bool,
    last_update: Option<i64>,
}

#[tauri::command]
pub async fn library_update_status(state: S<'_>) -> AppResult<UpdateStatus> {
    let last = state.db.call(|c| db::get_setting(c, "lastLibraryUpdate"))?.and_then(|v| v.as_i64());
    Ok(UpdateStatus { running: state.updating.load(Ordering::SeqCst), last_update: last })
}

#[tauri::command]
pub async fn get_updates(state: S<'_>, limit: Option<i64>) -> AppResult<Vec<UpdateEntry>> {
    state.db.call(|c| db::updates(c, limit.unwrap_or(200)))
}

// ---------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReaderChapter {
    chapter: ChapterRow,
    manga: MangaRow,
    page_count: usize,
    revision: i64,
    downloaded: bool,
    prev_id: Option<i64>,
    next_id: Option<i64>,
}

#[tauri::command]
pub async fn get_reader_chapter(state: S<'_>, chapter_id: i64) -> AppResult<ReaderChapter> {
    let resolved = state.resolve_pages(chapter_id, false).await?;
    state.db.call(|c| {
        let chapter = db::chapter(c, chapter_id)?;
        let manga = db::get_manga(c, chapter.manga_id)?;
        Ok(ReaderChapter {
            prev_id: db::adjacent_chapter(c, chapter_id, false)?,
            next_id: db::adjacent_chapter(c, chapter_id, true)?,
            chapter,
            manga,
            page_count: resolved.pages.len(),
            revision: resolved.resolved_at,
            downloaded: resolved.downloaded,
        })
    })
}

#[tauri::command]
pub async fn save_progress(state: S<'_>, chapter_id: i64, page: i64, page_count: i64, finished: bool) -> AppResult<()> {
    state.db.call(|c| db::save_progress(c, chapter_id, page, page_count, finished))
}

// ---------------------------------------------------------------------------
// History and home
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn get_history(state: S<'_>, limit: i64, offset: i64, query: Option<String>) -> AppResult<Vec<HistoryEntry>> {
    state.db.call(|c| db::history(c, limit, offset, query.as_deref().unwrap_or("")))
}

#[tauri::command]
pub async fn remove_history(state: S<'_>, manga_id: i64) -> AppResult<()> {
    state.db.call(|c| db::delete_history_for_manga(c, manga_id))
}

#[tauri::command]
pub async fn clear_history(state: S<'_>) -> AppResult<()> {
    state.db.call(|c| db::clear_history(c))
}

#[tauri::command]
pub async fn continue_reading(state: S<'_>, limit: Option<i64>) -> AppResult<Vec<ContinueItem>> {
    state.db.call(|c| db::continue_reading(c, limit.unwrap_or(12)))
}

// ---------------------------------------------------------------------------
// AniList discovery
// ---------------------------------------------------------------------------

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverArgs {
    sort: Option<String>,
    page: Option<u32>,
    search: Option<String>,
    genre: Option<String>,
    country: Option<String>,
    status: Option<String>,
}

#[tauri::command]
pub async fn anilist_discover(state: S<'_>, args: DiscoverArgs) -> AppResult<AniPage> {
    if !state.sources.is_enabled(ANILIST_ID) {
        return Err(AppError::msg("AniList is not installed. Install it in Sources to see charts."));
    }
    state
        .sources
        .anilist
        .discover(
            args.sort.as_deref().unwrap_or("TRENDING_DESC"),
            args.page.unwrap_or(1),
            args.search.as_deref(),
            args.genre.as_deref(),
            args.country.as_deref(),
            args.status.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn anilist_media(state: S<'_>, id: i64) -> AppResult<AniMedia> {
    state.sources.anilist.media(id).await
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn enqueue_downloads(state: S<'_>, chapter_ids: Vec<i64>) -> AppResult<usize> {
    let mut added = 0;
    for id in &chapter_ids {
        let (chapter, manga) = state.db.call(|c| {
            let ch = db::chapter(c, *id)?;
            let m = db::get_manga(c, ch.manga_id)?;
            Ok((ch, m))
        })?;
        let info = state.sources.get(&manga.source_id)?.info();
        if !info.allows_downloads {
            return Err(AppError::Unsupported(format!("{} chapters cannot be downloaded", info.name)));
        }
        if chapter.external_url.is_some() && chapter.page_count.unwrap_or(0) == 0 {
            continue;
        }
        if state.db.call(|c| db::enqueue_download(c, *id))? {
            added += 1;
        }
    }
    state.downloads.wake();
    Ok(added)
}

#[tauri::command]
pub async fn get_downloads(state: S<'_>) -> AppResult<Vec<DownloadRow>> {
    state.db.call(|c| db::downloads(c))
}

#[tauri::command]
pub async fn delete_downloads(state: S<'_>, chapter_ids: Vec<i64>) -> AppResult<()> {
    downloads::delete_downloads(state.inner(), &chapter_ids).await
}

#[tauri::command]
pub async fn retry_downloads(state: S<'_>, chapter_ids: Vec<i64>) -> AppResult<()> {
    state.db.call(|c| {
        for id in &chapter_ids {
            db::enqueue_download(c, *id)?;
        }
        Ok(())
    })?;
    state.downloads.wake();
    Ok(())
}

#[tauri::command]
pub async fn set_downloads_paused(state: S<'_>, paused: bool) -> AppResult<()> {
    state.downloads.set_paused(paused);
    Ok(())
}

#[tauri::command]
pub async fn downloads_paused(state: S<'_>) -> AppResult<bool> {
    Ok(state.downloads.is_paused())
}

// ---------------------------------------------------------------------------
// Local imports
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    manga_ids: Vec<i64>,
    files: usize,
    skipped: usize,
}

fn copy_tree(from: &Path, to: &Path, files: &mut usize) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)?.flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        if p.is_dir() {
            copy_tree(&p, &to.join(&name), files)?;
        } else if is_image_name(&name) || is_archive_name(&name) || name.eq_ignore_ascii_case("details.json") {
            std::fs::copy(&p, to.join(&name))?;
            *files += 1;
        }
    }
    Ok(())
}

/// Copy archives, image folders or images into the local library.
/// With `series_name`, everything becomes chapters of that one series;
/// otherwise each folder or archive becomes its own series.
#[tauri::command]
pub async fn import_local(state: S<'_>, paths: Vec<String>, series_name: Option<String>) -> AppResult<ImportResult> {
    if !state.sources.is_enabled(LOCAL_ID) {
        return Err(AppError::msg("The local library is not installed. Install it in Sources first."));
    }
    let root = state.sources.local.primary_root();
    let series_name = series_name.map(|s| sanitize(&s)).filter(|s| !s.is_empty() && s != "_");
    let (series_paths, files, skipped) = tokio::task::spawn_blocking(move || -> AppResult<(Vec<PathBuf>, usize, usize)> {
        std::fs::create_dir_all(&root)?;
        let mut series: Vec<PathBuf> = Vec::new();
        let mut files = 0usize;
        let mut skipped = 0usize;
        let add = |p: PathBuf, series: &mut Vec<PathBuf>| {
            if !series.contains(&p) {
                series.push(p);
            }
        };
        for raw in paths {
            let src = PathBuf::from(&raw);
            let name = src.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let stem = src.file_stem().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            if src.is_dir() {
                let dest = match &series_name {
                    Some(s) => root.join(s).join(sanitize(&name)),
                    None => root.join(sanitize(&name)),
                };
                if src.starts_with(&root) {
                    skipped += 1;
                    continue;
                }
                copy_tree(&src, &dest, &mut files)?;
                add(series_name.as_ref().map(|s| root.join(s)).unwrap_or(dest), &mut series);
            } else if src.is_file() && (is_archive_name(&name) || is_image_name(&name)) {
                let folder = match &series_name {
                    Some(s) => root.join(s),
                    None if is_archive_name(&name) => root.join(sanitize(&stem)),
                    None => root.join(sanitize(&src.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "Imported".into()))),
                };
                std::fs::create_dir_all(&folder)?;
                std::fs::copy(&src, folder.join(&name))?;
                files += 1;
                add(folder, &mut series);
            } else {
                skipped += 1;
            }
        }
        Ok((series, files, skipped))
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))??;

    let mut ids = Vec::new();
    for p in series_paths {
        let key = p.to_string_lossy().to_string();
        let details = state.sources.local.clone();
        let m = crate::sources::Source::details(details.as_ref(), &key).await?;
        let id = state.db.call(|c| {
            let id = db::upsert_browse_manga(c, LOCAL_ID, &m)?;
            db::update_manga_details(c, id, &m)?;
            Ok(id)
        })?;
        ids.push(id);
    }
    Ok(ImportResult { manga_ids: ids, files, skipped })
}

// ---------------------------------------------------------------------------
// Settings, cache, folders
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn get_app_settings(state: S<'_>) -> AppResult<Value> {
    Ok(state.settings.read().unwrap().clone())
}

#[tauri::command]
pub async fn set_app_settings(state: S<'_>, settings: Value) -> AppResult<()> {
    if !settings.is_object() {
        return Err(AppError::msg("settings must be an object"));
    }
    if let Some(mb) = settings["imageCacheMb"].as_u64() {
        state.images.set_max_bytes(mb * 1024 * 1024);
        state.images.trim_in_background();
    }
    state.db.call(|c| db::set_setting(c, "app", &settings))?;
    *state.settings.write().unwrap() = settings;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    image_cache_bytes: u64,
    downloads_bytes: u64,
    downloads_dir: String,
    local_folders: Vec<String>,
    data_dir: String,
    cache_dir: String,
    version: String,
}

#[tauri::command]
pub async fn storage_info(state: S<'_>) -> AppResult<StorageInfo> {
    let images = state.images.clone();
    let downloads_dir = state.downloads_dir();
    let dl = downloads_dir.clone();
    let (cache_bytes, dl_bytes) = tokio::task::spawn_blocking(move || {
        let mut d = 0u64;
        crate::images::walk(&dl, &mut |_, m| d += m.len());
        (images.size(), d)
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))?;
    Ok(StorageInfo {
        image_cache_bytes: cache_bytes,
        downloads_bytes: dl_bytes,
        downloads_dir: downloads_dir.to_string_lossy().to_string(),
        local_folders: state.sources.local.roots().iter().map(|p| p.to_string_lossy().to_string()).collect(),
        data_dir: state.paths.data_dir.to_string_lossy().to_string(),
        cache_dir: state.paths.cache_dir.to_string_lossy().to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    })
}

#[tauri::command]
pub async fn clear_image_cache(state: S<'_>) -> AppResult<()> {
    let images = state.images.clone();
    let local = state.sources.local.clone();
    tokio::task::spawn_blocking(move || {
        images.clear();
        local.clear_rar_cache();
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))?;
    Ok(())
}

/// Open one of Yomu's folders in Explorer.
#[tauri::command]
pub async fn open_folder(state: S<'_>, app: AppHandle, kind: String) -> AppResult<()> {
    let path = match kind.as_str() {
        "downloads" => state.downloads_dir(),
        "local" => state.sources.local.primary_root(),
        "data" => state.paths.data_dir.clone(),
        "logs" => tauri::Manager::path(&app).app_log_dir()?,
        other => return Err(AppError::msg(format!("unknown folder {other}"))),
    };
    std::fs::create_dir_all(&path)?;
    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| AppError::msg(e.to_string()))
}

/// Stats for the Home screen header.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    library: i64,
    unread: i64,
    chapters_read: i64,
    downloads: i64,
}

#[tauri::command]
pub async fn overview(state: S<'_>) -> AppResult<Overview> {
    state.db.call(|c| {
        let q = |sql: &str| -> AppResult<i64> { Ok(c.query_row(sql, [], |r| r.get(0))?) };
        Ok(Overview {
            library: q("SELECT COUNT(*) FROM manga WHERE in_library=1")?,
            unread: q("SELECT COUNT(*) FROM chapter ch JOIN manga m ON m.id=ch.manga_id WHERE m.in_library=1 AND ch.read=0")?,
            chapters_read: q("SELECT COUNT(*) FROM chapter WHERE read=1")?,
            downloads: q("SELECT COUNT(*) FROM download WHERE status='done'")?,
        })
    })
}

