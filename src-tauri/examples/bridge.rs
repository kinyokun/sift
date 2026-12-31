//! Development bridge: serves the app's commands and images over HTTP so the
//! web UI can run in an ordinary browser (see `src/dev/mock.ts`). It binds to
//! loopback only and is never part of a release build.
//!
//! cargo run -p sift --example bridge

use axum::body::Bytes;
use axum::extract::{Path as UrlPath, State};
use axum::http::{header, HeaderValue, Method, Request, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use serde_json::{json, Value};
use sift_lib::commands;
use sift_lib::protocol;
use sift_lib::state::AppState;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;

type Ctx = State<Arc<AppState>>;

static OPENED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

fn arg<T: serde::de::DeserializeOwned>(args: &Value, key: &str) -> Result<T, String> {
    serde_json::from_value(args.get(key).cloned().unwrap_or(Value::Null)).map_err(|e| format!("{key}: {e}"))
}

fn run(state: &AppState, cmd: &str, args: &Value) -> Result<Response, String> {
    let ok = |v: Value| Ok(([(header::CONTENT_TYPE, "application/json")], v.to_string()).into_response());
    let json = |v: &dyn erased::Json| ok(v.to_value());
    match cmd {
        "release_render_memory" => ok(json!(state.release_render_memory())),
        "photo_workspace_size" => ok(json!(0)),
        "cache_size" => ok(json!(sift_lib::state::cache_size(&state.cache_dir))),
        "app_info" => ok(json!({
            "platform": std::env::consts::OS, "mobile": false, "version": env!("CARGO_PKG_VERSION"),
            "library": null,
            "nikon_supported": sift_core::nikon::SUPPORTED, "nikon_sdk": state.nikon().is_some(),
            "live_photo": sift_core::live::EXPORT, "save_to_photos": false, "apple_photos": cfg!(target_os = "macos"), "updater": false,
            "trash": sift_core::remove::TRASH,
        })),
        "scan_folder" => {
            let dir = PathBuf::from(arg::<String>(args, "path")?);
            if !dir.is_dir() {
                return Err(format!("not a folder: {}", dir.display()));
            }
            state.allow(&dir);
            json(&commands::scan_with_state(Some(state), &dir, arg(args, "pair")?, arg(args, "preferRaw")?, arg::<Option<bool>>(args, "deep")?.unwrap_or(false))?)
        }
        "folder_changes" => json(&commands::changes_of(state, &state.check(&arg::<String>(args, "path")?)?, arg(args, "deep")?, arg::<Option<bool>>(args, "shared")?.unwrap_or(true))?),
        "read_meta" => json(&sift_core::meta::read(&state.check(&arg::<String>(args, "path")?)?).map_err(|e| e.to_string())?),
        "warm_thumbs" => {
            let run = state.warming.fetch_add(1, Ordering::Relaxed) + 1;
            protocol::warm_thumbs(state, &arg::<Vec<String>>(args, "paths")?, arg(args, "edge")?, || state.warming.load(Ordering::Relaxed) != run);
            ok(Value::Null)
        }
        "kept_briefs" => json(&commands::kept_of_with(state, &arg::<Vec<String>>(args, "paths")?, arg::<Option<bool>>(args, "pair")?.unwrap_or(true))),
        "read_briefs" => json(&commands::briefs_of_with(
            state,
            &arg::<Vec<String>>(args, "paths")?,
            arg::<Option<bool>>(args, "fresh")?.unwrap_or(false),
            arg::<Option<bool>>(args, "background")?.unwrap_or(false),
            arg(args, "batch")?,
            arg::<Option<bool>>(args, "pair")?.unwrap_or(true),
        )),
        "group_shots" => json(&commands::stacks_of(state, &arg::<Vec<String>>(args, "paths")?)),
        "live_photo_pace" => json(&commands::live_pace(state, &arg::<Vec<String>>(args, "frames")?)),
        "save_live_photo" => json(&commands::live_photo(state, &arg::<Vec<String>>(args, "frames")?, arg(args, "key")?, arg::<Option<u8>>(args, "turn")?.unwrap_or(0), arg::<Option<bool>>(args, "heif")?.unwrap_or(false), &arg::<Option<Vec<commands::LiveFrame>>>(args, "edits")?.unwrap_or_default(), arg::<Option<bool>>(args, "raw")?.unwrap_or(false), |_| {})?),
        "set_ratings" => json(&commands::rate_all(state, &arg::<Vec<commands::Rated>>(args, "shots")?, arg::<Option<bool>>(args, "rawSidecar")?.unwrap_or(false))),
        "sync_xmp" => json(&commands::write_edits(state, &arg::<Vec<commands::XmpEdit>>(args, "edits")?)),
        "unlock_photos" => json(&commands::unlock_shots(state, &arg::<Vec<Vec<String>>>(args, "shots")?)?),
        "delete_photos" => json(&commands::delete_shots(state, &arg::<Vec<Vec<String>>>(args, "shots")?, arg(args, "forGood")?)?),
        "compare_sharpness" => json(&sift_lib::sharpest::compare(state, &arg::<Vec<String>>(args, "paths")?)?),
        "cancel_sharpness" => {
            sift_lib::sharpest::cancel();
            ok(Value::Null)
        }
        "locate_eyes" => json(&commands::eyes_of(state, arg(args, "path")?, &arg::<Vec<sift_core::af::AfBox>>(args, "af")?)?),
        "load_session" => ok(commands::session_of(state, &arg::<String>(args, "folder")?)),
        "save_session" => json(&commands::store_session(state, &arg::<String>(args, "folder")?, arg(args, "session")?, arg::<Option<Vec<String>>>(args, "dirs")?.as_deref(), arg::<Option<bool>>(args, "settle")?.unwrap_or(false))?),
        "last_session" => json(&commands::last_folder(state)),
        "set_last_session" => {
            commands::remember_folder(state, &arg::<String>(args, "folder")?)?;
            ok(Value::Null)
        }
        "clear_last_session" => {
            commands::forget_last(state)?;
            ok(Value::Null)
        }
        "preview_export" => {
            let options = arg::<Option<sift_core::frame::FrameOptions>>(args, "options")?;
            let crop = arg::<Option<commands::Crop>>(args, "crop")?;
            let look = arg::<Option<String>>(args, "look")?;
            let tone = protocol::Tone::new(arg::<Option<f32>>(args, "ev")?.unwrap_or(0.0), arg::<Option<String>>(args, "curve")?.as_deref());
            let jpeg = commands::export_preview(state, &arg::<String>(args, "path")?, options.as_ref(), &arg(args, "output")?, arg(args, "turn")?, crop.as_ref(), look.as_deref(), &tone)?;
            Ok(([(header::CONTENT_TYPE, "image/jpeg")], jpeg).into_response())
        }
        "set_watermark" => {
            let data = match arg::<Option<Vec<u8>>>(args, "data")? {
                Some(data) => data,
                None => std::fs::read(arg::<String>(args, "source")?).map_err(|e| e.to_string())?,
            };
            json(&commands::keep_watermark(state, &data)?)
        }
        "read_svg" => ok(Value::String(std::fs::read_to_string(arg::<String>(args, "source")?).map_err(|e| e.to_string())?)),
        "watermark" => Ok(([(header::CONTENT_TYPE, "image/png")], commands::watermark_png(state, &arg::<String>(args, "id")?).unwrap_or_default()).into_response()),
        "export_preflight" => json(&sift_lib::delivery::inspect(state, &arg::<String>(args, "dest")?, &arg::<Vec<sift_lib::delivery::Draft>>(args, "drafts")?)?),
        // Resolve and validate exactly as the native commands do. A headless
        // test never opens a real folder or modifies the system clipboard.
        "export_clipboard" => {
            sift_lib::delivery::files(state, &arg::<String>(args, "receipt")?)?;
            ok(Value::Null)
        }
        "open_export_folder" => {
            sift_lib::delivery::directory(state, &arg::<String>(args, "receipt")?)?;
            ok(Value::Null)
        }
        "export_files" => {
            let plan = arg(args, "plan")?;
            json(&commands::export_shots(state, &arg::<Vec<Vec<String>>>(args, "shots")?, &arg::<String>(args, "dest")?, &plan, |_| {})?)
        }
        "list_looks" => json(&commands::looks_of(state)),
        "save_camera_look" => json(&commands::keep_camera_look(state, &arg::<String>(args, "path")?)?),
        "add_preset_looks" => {
            commands::add_presets(state, &arg::<Vec<String>>(args, "keys")?)?;
            json(&commands::looks_of(state))
        }
        "remove_look" => json(&commands::remove_looks_of(state, &[arg::<String>(args, "id")?])),
        "remove_looks" => json(&commands::remove_looks_of(state, &arg::<Vec<String>>(args, "ids")?)),
        "histogram" => json(&commands::histogram_of(
            state,
            &arg::<String>(args, "path")?,
            arg::<Option<String>>(args, "look")?.as_deref(),
            arg(args, "edge")?,
            arg(args, "crop")?,
            &protocol::Tone::new(arg::<Option<f32>>(args, "ev")?.unwrap_or(0.0), arg::<Option<String>>(args, "curve")?.as_deref()),
        )?),
        "raw_clip_stats" => json(&commands::raw_clip_of(state, &arg::<String>(args, "path")?)?),
        "import_looks" => {
            for src in arg::<Vec<String>>(args, "sources")? {
                let data = std::fs::read(&src).map_err(|e| e.to_string())?;
                commands::add_look(state, &src, &data)?;
            }
            json(&commands::looks_of(state))
        }
        "export_names" => json(&commands::names_preview(state, &arg::<Vec<Vec<String>>>(args, "shots")?, &arg(args, "rename")?)?),
        "rename_photos" => json(&commands::rename_shots(state, &arg::<Vec<Vec<String>>>(args, "shots")?, &arg(args, "rename")?)?),
        "undo_rename" => json(&commands::unrename(state, &arg::<Vec<(String, String)>>(args, "moves")?)?),
        "find_raws" => {
            state.cancel.store(false, Ordering::Relaxed);
            let (picked, raws, dest) = (arg::<String>(args, "picked")?, arg::<String>(args, "raws")?, arg::<String>(args, "dest")?);
            let report = sift_core::export::find_raws(Path::new(&picked), Path::new(&raws), Path::new(&dest), arg(args, "loose")?, true, &state.cancel, |_| {});
            json(&report.map_err(|e| e.to_string())?)
        }
        // Forget all saved progress, so scripted runs start from a clean slate.
        "dev_reset" => {
            for entry in std::fs::read_dir(&state.data_dir).into_iter().flatten().flatten() {
                let _ = std::fs::remove_dir_all(entry.path()).or_else(|_| std::fs::remove_file(entry.path()));
            }
            state.looks.lock().unwrap().clear();
            state.shared.forget();
            ok(Value::Null)
        }
        // Files the system would have asked Sift to open: `dev_open` hands one over, as a double click in Finder would.
        "take_opened" => ok(json!(std::mem::take(&mut *OPENED.lock().unwrap()))),
        "dev_open" => {
            OPENED.lock().unwrap().push(arg::<String>(args, "path")?);
            ok(Value::Null)
        }
        "open_target" => json(&sift_lib::opened::target_of(Path::new(&arg::<String>(args, "path")?))?),
        // Nothing is opened, dragged or copied from here; what would have been is printed.
        "copy_text" | "import_key_profile" => ok(Value::Null),
        "export_key_profile" => ok(json!(false)),
        "copy_files" | "copy_rendered_files" => ok(json!(0)),
        "open_with" | "drag_out" | "copy_image" => {
            println!("{cmd} {}", serde_json::to_string(args).unwrap_or_default());
            ok(Value::Null)
        }
        "set_menu_language" => {
            let _ = arg::<sift_lib::menu::MenuLabels>(args, "labels")?;
            ok(Value::Null)
        }
        "clear_cache" | "cancel_task" | "transfer_stop" | "develop_raw" | "quit_progress" => ok(Value::Null),
        "list_albums" => ok(json!([])),
        "export_framed" => json(&commands::frame_files(state, &arg(args, "request")?, |_| {})?),
        "transfer_start" => {
            let folder = state.check(&arg::<String>(args, "folder")?)?;
            let files = arg::<Vec<String>>(args, "files")?.iter().map(|f| state.check(f)).collect::<Result<Vec<_>, _>>()?;
            let on_received = Box::new(|path: String| println!("received {path}"));
            let started = tokio::runtime::Handle::current().block_on(sift_lib::transfer::start(state.cache_dir.clone(), on_received, folder, files))?;
            // The bridge keeps sharing until it exits.
            std::mem::forget(started.0);
            json(&started.1)
        }
        other => Err(format!("command not available in the bridge: {other}")),
    }
}

mod erased {
    pub trait Json {
        fn to_value(&self) -> serde_json::Value;
    }
    impl<T: serde::Serialize> Json for T {
        fn to_value(&self) -> serde_json::Value {
            serde_json::to_value(self).unwrap_or(serde_json::Value::Null)
        }
    }
}

async fn invoke(State(state): Ctx, UrlPath(cmd): UrlPath<String>, body: Bytes) -> Response {
    let args: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let done = tokio::task::spawn_blocking(move || run(&state, &cmd, &args)).await;
    match done {
        Ok(Ok(response)) => response,
        Ok(Err(message)) => (StatusCode::BAD_REQUEST, message).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

async fn image(State(state): Ctx, uri: Uri) -> Response {
    if let Some(hit) = protocol::mem_hit(&state, &uri) {
        return hit.map(axum::body::Body::from);
    }
    let fast_state = state.clone();
    let fast_uri = uri.clone();
    if let Ok(Some(hit)) = tokio::task::spawn_blocking(move || protocol::fast_hit(&fast_state, &fast_uri)).await {
        return hit.map(axum::body::Body::from);
    }
    let priority = protocol::priority_of(&uri);
    let Some(_permit) = state.images.acquire(priority).await else {
        return protocol::busy_response().map(axum::body::Body::from);
    };
    let sim_ms: u64 = std::env::var("SIFT_SIMULATE_NAS_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(0);
    let made = tokio::task::spawn_blocking(move || {
        if sim_ms > 0 {
            std::thread::sleep(std::time::Duration::from_millis(sim_ms));
        }
        protocol::respond(&state, &uri)
    })
    .await;
    match made {
        Ok(response) => response.map(axum::body::Body::from),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

async fn cors(request: Request<axum::body::Body>, next: Next) -> Response {
    let mut response = if request.method() == Method::OPTIONS { StatusCode::NO_CONTENT.into_response() } else { next.run(request).await };
    let headers = response.headers_mut();
    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("*"));
    response
}

fn main() {
    let port: u16 = std::env::args().nth(1).and_then(|p| p.parse().ok()).unwrap_or(4777);
    let work = std::env::temp_dir().join("sift-bridge");
    let state = Arc::new(AppState::new(work.join("cache"), work.join("data")));
    let router = Router::new()
        .route("/invoke/{cmd}", post(invoke))
        .nest("/img", Router::new().route("/{kind}", get(image)))
        .layer(middleware::from_fn(cors))
        .with_state(state);
    let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("runtime");
    runtime.block_on(async {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.expect("bind");
        println!("bridge on http://127.0.0.1:{port}");
        axum::serve(listener, router).await.expect("serve");
    });
}
