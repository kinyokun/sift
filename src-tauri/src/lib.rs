pub mod briefs;
mod bundle;
pub mod commands;
pub mod delivery;
pub mod handoff;
#[cfg(desktop)]
mod key_profiles;
pub mod menu;
pub mod opened;
pub mod photos;
pub mod protocol;
pub mod quit;
pub mod results;
pub mod sharpest;
pub mod state;
pub mod transfer;
pub mod update;

use state::AppState;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager, State};

/// Starts sharing `files` (and an inbox inside `folder`) on the local network.
#[tauri::command]
async fn transfer_start(app: AppHandle, folder: String, files: Vec<String>) -> Result<transfer::Info, String> {
    let (root, list) = {
        let state = app.state::<AppState>();
        let root = state.check(&folder)?;
        (root, files.iter().map(|f| state.check(f)).collect::<Result<Vec<PathBuf>, _>>()?)
    };
    let cache_dir = app.state::<AppState>().cache_dir.clone();
    let notify = app.clone();
    let on_received = Box::new(move |path: String| {
        let _ = notify.emit("transfer-received", path);
    });
    let (handle, info) = transfer::start(cache_dir, on_received, root, list).await?;
    if let Some(old) = app.state::<AppState>().transfer.lock().unwrap().replace(handle) {
        old.stop();
    }
    Ok(info)
}

#[tauri::command]
fn transfer_stop(state: State<AppState>) {
    if let Some(handle) = state.transfer.lock().unwrap().take() {
        handle.stop();
    }
}

/// Gives the keyboard back to the page whenever the window may have taken it.
/// Leaving full screen makes tao hand it to its own view, which wry has taken
/// out of the window, so no key reaches the page until a click (tao 0.37 still
/// does). Tao queues that on the main queue before it reports the resize; this
/// goes in the queue behind it, as run straight away it loses now and then.
#[cfg(target_os = "macos")]
fn keep_keys_on_webview(window: &tauri::WebviewWindow) {
    let webview: tauri::Webview = window.as_ref().clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Focused(true) | tauri::WindowEvent::Resized(_)) {
            let webview = webview.clone();
            dispatch2::DispatchQueue::main().exec_async(move || {
                let _ = webview.set_focus();
            });
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Opening a photo from Explorer or a file manager starts the program again; the copy already
    // running shows it instead. (macOS hands it to the running app itself: `RunEvent::Opened`.)
    #[cfg(any(windows, target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        opened::receive(app, opened::from_args(args.into_iter().skip(1), std::path::Path::new(&cwd)));
    }));
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init());
    #[cfg(desktop)]
    let builder = update::attach(builder);
    builder
        .setup(|app| {
            let cache = app.path().app_cache_dir()?;
            let data = app.path().app_data_dir()?;
            std::fs::create_dir_all(&cache)?;
            std::fs::create_dir_all(&data)?;
            let prune_dir = cache.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(15));
                state::prune_cache(&prune_dir, state::DEFAULT_CACHE_CAP);
                #[cfg(desktop)]
                handoff::rendered::prune(&prune_dir);
            });
            app.manage(AppState::new(cache, data));
            menu::restore(app.handle());
            #[cfg(desktop)]
            if let Ok(cwd) = std::env::current_dir() {
                opened::receive(app.handle(), opened::from_args(std::env::args().skip(1), &cwd));
            }
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                keep_keys_on_webview(&window);
            }
            quit::attach(app.handle());
            #[cfg(desktop)]
            update::startup(app.handle());
            #[cfg(all(desktop, debug_assertions))]
            update::unattended(app.handle());
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("sift", |ctx, request, responder| {
            let uri = request.uri().clone();
            let app = ctx.app_handle().clone();
            // Serve hot in-memory LRU hits immediately without spawning a blocking task.
            if let Some(hit) = protocol::mem_hit(&app.state::<AppState>(), &uri) {
                responder.respond(hit);
                return;
            }
            tauri::async_runtime::spawn(async move {
                let fast_app = app.clone();
                let fast_uri = uri.clone();
                if let Ok(Some(hit)) = tauri::async_runtime::spawn_blocking(move || protocol::fast_hit(&fast_app.state::<AppState>(), &fast_uri)).await {
                    responder.respond(hit);
                    return;
                }
                let priority = protocol::priority_of(&uri);
                let Some(_permit) = app.state::<AppState>().images.acquire(priority).await else {
                    responder.respond(protocol::busy_response());
                    return;
                };
                let worker = app.clone();
                let response = tauri::async_runtime::spawn_blocking(move || protocol::respond(&worker.state::<AppState>(), &uri)).await;
                responder.respond(response.unwrap_or_else(|_| protocol::busy_response()));
            });
        })
        .invoke_handler(tauri::generate_handler![
            commands::scan_folder,
            commands::folder_changes,
            commands::read_meta,
            commands::read_briefs,
            commands::kept_briefs,
            commands::warm_thumbs,
            commands::group_shots,
            commands::live_photo_pace,
            commands::save_live_photo,
            commands::set_ratings,
            commands::sync_xmp,
            commands::delete_photos,
            commands::unlock_photos,
            commands::locate_eyes,
            commands::compare_sharpness,
            commands::cancel_sharpness,
            commands::develop_raw,
            commands::cancel_task,
            commands::export_files,
            delivery::export_preflight,
            delivery::open_export_folder,
            handoff::export_clipboard,
            commands::export_names,
            commands::rename_photos,
            commands::undo_rename,
            commands::list_looks,
            commands::save_camera_look,
            commands::raw_clip_stats,
            commands::import_looks,
            commands::remove_look,
            commands::remove_looks,
            commands::add_preset_looks,
            commands::histogram,
            commands::export_framed,
            commands::preview_export,
            commands::set_watermark,
            commands::watermark,
            commands::read_svg,
            commands::find_raws,
            commands::load_session,
            commands::save_session,
            commands::last_session,
            commands::set_last_session,
            commands::clear_last_session,
            commands::app_info,
            commands::cache_size,
            commands::photo_workspace_size,
            commands::release_render_memory,
            commands::clear_cache,
            commands::list_albums,
            commands::import_files,
            commands::save_to_photos,
            commands::apple_photos_albums,
            commands::apple_photos_open,
            commands::apple_photos_open_settings,
            update::update_check,
            update::update_download,
            update::update_install,
            update::update_cancel,
            update::update_discard,
            transfer_start,
            transfer_stop,
            menu::set_menu_language,
            quit::quit_progress,
            handoff::open_with,
            handoff::drag_out,
            handoff::copy_image,
            #[cfg(desktop)]
            handoff::copy_rendered_files,
            #[cfg(desktop)]
            key_profiles::import_key_profile,
            #[cfg(desktop)]
            key_profiles::export_key_profile,
            #[cfg(desktop)]
            handoff::copy_text,
            #[cfg(desktop)]
            handoff::copy_files,
            opened::take_opened,
            opened::open_target,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Sift")
        .run(|app, event| {
            #[cfg(desktop)]
            if let tauri::RunEvent::Exit = event {
                update::on_exit(app);
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                opened::receive(app, urls.iter().filter_map(|url| url.to_file_path().ok()).collect());
            }
            let _ = (app, event);
        });
}
