mod commands;
mod db;
mod downloads;
mod error;
mod images;
mod library;
mod net;
mod sources;
mod state;

use std::sync::Arc;

use tauri::http::Response;
use tauri::Manager;
use tauri_plugin_log::{Target, TargetKind};
use tauri_plugin_window_state::StateFlags;

use crate::db::Db;
use crate::sources::SourceManager;
use crate::state::{AppPaths, AppState};

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .level_for("tao", log::LevelFilter::Warn)
                .level_for("wry", log::LevelFilter::Warn)
                .targets([Target::new(TargetKind::Stdout), Target::new(TargetKind::LogDir { file_name: Some("yomu".into()) })])
                .max_file_size(2 * 1024 * 1024)
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE & !StateFlags::DECORATIONS)
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol("yomu", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                match app.try_state::<Arc<AppState>>() {
                    Some(state) => {
                        let state = state.inner().clone();
                        responder.respond(images::handle(state, request).await);
                    }
                    None => responder.respond(Response::builder().status(503).body(b"starting".to_vec()).unwrap()),
                }
            });
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let data_dir = app.path().app_data_dir()?;
            let cache_dir = app.path().app_cache_dir()?;
            let documents = app.path().document_dir().unwrap_or_else(|_| data_dir.clone());
            std::fs::create_dir_all(&data_dir)?;
            std::fs::create_dir_all(&cache_dir)?;
            let paths = AppPaths {
                default_downloads: data_dir.join("downloads"),
                default_local: documents.join("Yomu").join("Local"),
                data_dir,
                cache_dir,
            };

            let db = Db::open(&paths.data_dir.join("yomu.db"))?;
            db.call(|c| {
                db::reset_interrupted_downloads(c)?;
                let pruned = db::prune(c)?;
                if pruned > 0 {
                    log::info!("pruned {pruned} unused browse entries");
                }
                Ok(())
            })?;
            let http = net::Http::new()?;
            let sources = SourceManager::new(http, paths.default_local.clone(), paths.cache_dir.clone());
            sources.load(db.call(|c| db::source_settings(c))?);

            let state = Arc::new(AppState::new(db, sources, paths)?);
            app.manage(state.clone());

            downloads::start_worker(state.clone(), handle.clone());
            library::start_scheduler(state.clone(), handle);
            let images = state.images.clone();
            tauri::async_runtime::spawn_blocking(move || images.trim());
            log::info!("Yomu {} started", env!("CARGO_PKG_VERSION"));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_sources,
            commands::set_source_enabled,
            commands::set_source_config,
            commands::check_source_health,
            commands::source_filters,
            commands::browse,
            commands::get_manga,
            commands::get_chapters,
            commands::set_in_library,
            commands::set_manga_categories,
            commands::set_manga_reader_settings,
            commands::mark_chapters_read,
            commands::mark_previous_read,
            commands::set_chapters_bookmark,
            commands::clear_new_chapters,
            commands::anilist_for_manga,
            commands::migrate_manga,
            commands::get_library,
            commands::list_categories,
            commands::create_category,
            commands::rename_category,
            commands::delete_category,
            commands::reorder_categories,
            commands::update_library,
            commands::library_update_status,
            commands::get_updates,
            commands::get_reader_chapter,
            commands::save_progress,
            commands::get_history,
            commands::remove_history,
            commands::clear_history,
            commands::continue_reading,
            commands::anilist_discover,
            commands::anilist_media,
            commands::enqueue_downloads,
            commands::get_downloads,
            commands::delete_downloads,
            commands::retry_downloads,
            commands::set_downloads_paused,
            commands::downloads_paused,
            commands::import_local,
            commands::get_app_settings,
            commands::set_app_settings,
            commands::storage_info,
            commands::clear_image_cache,
            commands::open_folder,
            commands::overview,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Yomu");
}
