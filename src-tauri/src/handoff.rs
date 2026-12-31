//! Handing photos to other programs: opening them in an editor the user
//! chose, dragging their files out of the window, and copying their pictures.

use crate::state::AppState;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// Opens `paths` (files of opened folders) in the program at `app`: an
/// `.app` bundle on macOS, an `.exe` on Windows.
#[tauri::command]
pub fn open_with(app: AppHandle, paths: Vec<String>, program: String) -> Result<(), String> {
    let state = app.state::<AppState>();
    let files = paths.iter().map(|p| state.check(p)).collect::<Result<Vec<PathBuf>, _>>()?;
    if files.is_empty() {
        return Ok(());
    }
    launch(Path::new(&program), &files).map_err(|e| format!("{program}: {e}"))
}

#[cfg(target_os = "macos")]
fn launch(program: &Path, files: &[PathBuf]) -> std::io::Result<()> {
    if program.extension().is_none_or(|e| e != "app") || !program.is_dir() {
        return Err(std::io::Error::other("not an application"));
    }
    let status = std::process::Command::new("/usr/bin/open").arg("-a").arg(program).arg("--").args(files).status()?;
    if status.success() { Ok(()) } else { Err(std::io::Error::other("could not open the files")) }
}

#[cfg(windows)]
fn launch(program: &Path, files: &[PathBuf]) -> std::io::Result<()> {
    if program.extension().is_none_or(|e| !e.eq_ignore_ascii_case("exe")) || !program.is_file() {
        return Err(std::io::Error::other("not a program"));
    }
    std::process::Command::new(program).args(files).spawn().map(|_| ())
}

#[cfg(not(any(target_os = "macos", windows)))]
fn launch(program: &Path, files: &[PathBuf]) -> std::io::Result<()> {
    if !program.is_file() {
        return Err(std::io::Error::other("not a program"));
    }
    std::process::Command::new(program).args(files).spawn().map(|_| ())
}

/// Long edge of the picture that follows the pointer while files are dragged out.
#[cfg(any(target_os = "macos", windows))]
const DRAG_ICON_EDGE: u32 = 128;

/// Starts dragging `paths` out of the window, shown as a small picture of
/// `icon` turned by `turn` quarter turns. Called while the mouse button is
/// down; the system takes the drag from there.
#[cfg(any(target_os = "macos", windows))]
#[tauri::command]
pub async fn drag_out(window: tauri::WebviewWindow, paths: Vec<String>, icon: String, turn: u8) -> Result<(), String> {
    let (files, picture) = {
        let state = window.state::<AppState>();
        let files = paths.iter().map(|p| state.check(p)).collect::<Result<Vec<PathBuf>, _>>()?;
        let icon = state.check(&icon)?;
        let app = window.app_handle().clone();
        let picture = tauri::async_runtime::spawn_blocking(move || {
            let img = crate::protocol::pixels(&app.state::<AppState>(), &icon, DRAG_ICON_EDGE).ok()?;
            let img = sift_core::edit::shrink(sift_core::edit::turn(img, turn), DRAG_ICON_EDGE);
            sift_core::preview::encode_jpeg(&img, 85).ok()
        })
        .await
        .ok()
        .flatten();
        (files, picture)
    };
    if files.is_empty() {
        return Ok(());
    }
    // A plain grey square when the photo gives no picture.
    let picture = picture.unwrap_or_else(|| {
        sift_core::preview::encode_jpeg(&image::RgbImage::from_pixel(64, 64, image::Rgb([128, 128, 128])), 85).unwrap_or_default()
    });
    let (tx, rx) = std::sync::mpsc::channel();
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let started = drag::start_drag(&target, drag::DragItem::Files(files), drag::Image::Raw(picture), |_, _| {}, drag::Options::default());
            let _ = tx.send(started.map_err(|e| e.to_string()));
        })
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || rx.recv().map_err(|e| e.to_string())?).await.map_err(|e| e.to_string())?
}

/// Elsewhere files cannot be dragged out; the window does not start a drag.
#[cfg(not(any(target_os = "macos", windows)))]
#[tauri::command]
pub async fn drag_out() -> Result<(), String> {
    Err("dragging files out is not available here".into())
}

#[cfg(any(windows, test))]
mod win_clipboard;
#[cfg(all(desktop, any(target_os = "linux", test)))]
mod linux_clipboard;
#[cfg(desktop)]
mod companions;
#[cfg(desktop)]
pub(crate) mod rendered;

/// The clipboard, kept for as long as the app runs: on Linux what was copied
/// is only there while the clipboard that copied it is.
#[cfg(all(desktop, not(windows)))]
static CLIPBOARD: std::sync::Mutex<Option<arboard::Clipboard>> = std::sync::Mutex::new(None);

/// Puts the picture of `path` on the clipboard, upright and turned by `turn`
/// quarter turns, at the size of the largest picture the file has, applying
/// any chosen look, exposure compensation, tone curve and confirmed crop.
#[cfg(desktop)]
#[tauri::command]
pub async fn copy_image(
    window: tauri::WebviewWindow,
    path: String,
    turn: u8,
    look: Option<String>,
    ev: Option<f32>,
    curve: Option<String>,
    crop: Option<crate::commands::Crop>,
) -> Result<(), String> {
    let source = window.state::<AppState>().check(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let shot = rendered::Shot { path, turn, look, ev, curve, crop };
        let img = shot.pixels(&window.state::<AppState>(), &source)?;
        #[cfg(windows)]
        return win_clipboard::image(window.hwnd().map_err(|e| e.to_string())?.0, img);
        #[cfg(not(windows))]
        put_image(img)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(mobile)]
#[tauri::command]
pub async fn copy_image() -> Result<(), String> {
    Err("copying pictures is not available here".into())
}

#[cfg(all(desktop, not(windows)))]
fn put_image(img: image::RgbImage) -> Result<(), String> {
    let rgba = image::DynamicImage::ImageRgb8(img).into_rgba8();
    let (width, height) = (rgba.width() as usize, rgba.height() as usize);
    let data = arboard::ImageData { width, height, bytes: rgba.into_raw().into() };
    with_clipboard(|clip| clip.set_image(data))
}

#[cfg(all(desktop, not(windows)))]
fn with_clipboard(write: impl FnOnce(&mut arboard::Clipboard) -> Result<(), arboard::Error>) -> Result<(), String> {
    let mut clipboard = CLIPBOARD.lock().unwrap_or_else(|e| e.into_inner());
    if clipboard.is_none() {
        *clipboard = Some(arboard::Clipboard::new().map_err(|e| e.to_string())?);
    }
    write(clipboard.as_mut().unwrap()).map_err(|e| e.to_string())
}

#[cfg(desktop)]
#[tauri::command]
pub async fn copy_text(window: tauri::WebviewWindow, text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        return win_clipboard::text(window.hwnd().map_err(|e| e.to_string())?.0, &text);
        #[cfg(not(windows))]
        {
            let _ = window;
            with_clipboard(|clip| clip.set_text(text))
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Only an explicit file copy may put the originals (including metadata)
/// on the clipboard. Validate the entire selection before replacing it.
#[cfg(desktop)]
#[tauri::command]
pub async fn copy_files(
    window: tauri::WebviewWindow,
    paths: Vec<String>,
    originals: Option<companions::Request>,
) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<AppState>();
        let files = companions::originals(&state, &paths, &originals)?;
        let before = companions::snapshot(&state, &files)?;
        publish_originals(&state, &files, &before, || put_files(&window, &files))?;
        Ok(files.len())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A disconnected volume, changed sidecar or newly introduced link must
/// abort the whole batch while the previous clipboard still belongs to its owner.
#[cfg(desktop)]
fn publish_originals(
    state: &AppState,
    originals: &[String],
    expected: &[crate::delivery::Identity],
    publish: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    if companions::snapshot(state, originals)? != expected {
        return Err("Original files changed while copying".into());
    }
    publish()
}

#[cfg(target_os = "macos")]
fn mac_files(files: &[String]) -> Result<(), String> {
    use std::ffi::{c_char, CString};
    extern "C" {
        fn sift_copy_file_urls(paths: *const *const c_char, count: usize) -> i32;
    }
    let names = files.iter().map(|name| CString::new(name.as_str()).map_err(|e| e.to_string())).collect::<Result<Vec<_>, _>>()?;
    let paths: Vec<_> = names.iter().map(|s| s.as_ptr()).collect();
    // SAFETY: both the array and its NUL-terminated strings live until
    // the synchronous call returns. AppKit only keeps the NSURL objects.
    match unsafe { sift_copy_file_urls(paths.as_ptr(), paths.len()) } {
        1 => Ok(()),
        _ => Err("Could not copy the file list".into()),
    }
}

/// Never use a lossy list conversion. Check even temporary renditions before
/// publishing, then pass already-absolute paths to the OS in selection order.
#[cfg(desktop)]
fn put_files(window: &tauri::WebviewWindow, files: &[String]) -> Result<(), String> {
    if files.is_empty() || files.iter().any(|p| !Path::new(p).is_absolute() || p.contains('\0')) {
        return Err("Invalid clipboard file list".into());
    }
    #[cfg(windows)]
    return win_clipboard::files(window.hwnd().map_err(|e| e.to_string())?.0, files);
    #[cfg(target_os = "linux")]
    return linux_clipboard::files(window, files);
    #[cfg(target_os = "macos")]
    {
        let _ = window;
        mac_files(files)
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        let _ = window;
        with_clipboard(|clip| clip.set().file_list(files))
    }
}

/// Rendered JPEGs are a file list, not a fallback to original photos. Only
/// an explicit request can include unedited pixels and original metadata.
#[cfg(desktop)]
#[tauri::command]
pub async fn copy_rendered_files(
    window: tauri::WebviewWindow,
    shots: Vec<rendered::Shot>,
    originals: Option<companions::Request>,
) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<AppState>();
        let originals = companions::collect(&state, &shots, &originals)?;
        let before = companions::snapshot(&state, &originals)?;
        let batch = rendered::prepare(&state, &shots, &originals)?;
        let count = batch.files().len() + originals.len();
        publish_originals(&state, &originals, &before, || {
            let mut files = batch.files().to_vec();
            files.extend_from_slice(&originals);
            put_files(&window, &files)
        })?;
        batch.keep();
        Ok(count)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// File clipboard for a completed export. A receipt is not a folder grant.
#[cfg(desktop)]
#[tauri::command]
pub async fn export_clipboard(window: tauri::WebviewWindow, receipt: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let files = crate::delivery::files(&window.state::<AppState>(), &receipt)?;
        put_files(&window, &files)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(mobile)]
#[tauri::command]
pub async fn export_clipboard() -> Result<(), String> {
    Err("exportClipboard".into())
}
