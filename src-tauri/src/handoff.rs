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
    let path = window.state::<AppState>().check(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<AppState>();
        let tone = crate::protocol::Tone::new(ev.unwrap_or(0.0), curve.as_deref());
        let img = if look.as_deref().is_some_and(|l| !l.is_empty()) || !tone.is_plain() {
            crate::protocol::look_pixels_ev(&state, &path, look.as_deref(), &tone, 0)?
        } else {
            crate::protocol::pixels(&state, &path, u32::MAX).map_err(|e| e.to_string())?
        };
        let img = crate::commands::shaped(img, turn, crop.as_ref().and_then(crate::commands::crop_parts));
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
    let mut clipboard = CLIPBOARD.lock().unwrap();
    if clipboard.is_none() {
        *clipboard = Some(arboard::Clipboard::new().map_err(|e| e.to_string())?);
    }
    let data = arboard::ImageData { width, height, bytes: rgba.into_raw().into() };
    clipboard.as_mut().unwrap().set_image(data).map_err(|e| e.to_string())
}

#[cfg(windows)]
#[tauri::command]
pub async fn copy_text(window: tauri::WebviewWindow, text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || win_clipboard::text(window.hwnd().map_err(|e| e.to_string())?.0, &text))
        .await
        .map_err(|e| e.to_string())?
}

/// Only an explicit file copy may put the originals (including metadata)
/// on the clipboard. Validate the entire selection before replacing it.
#[cfg(windows)]
#[tauri::command]
pub async fn copy_files(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<AppState>();
        for path in &paths {
            let file = state.check(path)?;
            if !sift_core::formats::is_supported(&file) || !file.is_file() {
                return Err(format!("Not an available photo: {path}"));
            }
        }
        win_clipboard::files(window.hwnd().map_err(|e| e.to_string())?.0, &paths)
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
        #[cfg(windows)]
        return win_clipboard::files(window.hwnd().map_err(|e| e.to_string())?.0, &files);
        #[cfg(not(windows))]
        {
            let mut clip = CLIPBOARD.lock().unwrap();
            if clip.is_none() {
                *clip = Some(arboard::Clipboard::new().map_err(|e| e.to_string())?);
            }
            clip.as_mut().unwrap().set().file_list(&files).map_err(|e| e.to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(mobile)]
#[tauri::command]
pub async fn export_clipboard() -> Result<(), String> {
    Err("exportClipboard".into())
}
