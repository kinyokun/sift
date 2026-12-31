//! Files the system asks Sift to open: double-clicked in Finder or Explorer,
//! chosen under "Open With", dropped on the app's icon, or named on the
//! command line. They wait here until the window takes them (`take_opened`);
//! ones that come while the window is up are announced with `opened`.

use serde::Serialize;
use sift_core::formats;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// Handed over before the window asked for them; macOS can do so before the window exists.
static WAITING: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

/// The files and folders among command-line arguments (the program's own path left out).
/// Relative paths are taken from `cwd`, the directory the command was given in.
pub fn from_args(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<PathBuf> {
    args.into_iter().filter(|a| !a.starts_with('-')).map(|a| cwd.join(a)).filter(|p| p.exists()).collect()
}

/// Keeps `paths` for the window, tells it, and brings it to the front.
pub fn receive<R: Runtime>(app: &AppHandle<R>, paths: Vec<PathBuf>) {
    if paths.is_empty() {
        return;
    }
    WAITING.lock().unwrap().extend(paths);
    let _ = app.emit("opened", ());
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Paths handed over since the last call, oldest first.
pub fn take() -> Vec<String> {
    std::mem::take(&mut *WAITING.lock().unwrap()).into_iter().map(|p| p.to_string_lossy().into_owned()).collect()
}

#[tauri::command]
pub fn take_opened() -> Vec<String> {
    take()
}

/// What opening a path comes to: a folder, or a photo in a folder.
#[derive(Serialize, Debug, PartialEq)]
pub struct Target {
    pub folder: String,
    /// The photo to show, as its path inside `folder`.
    pub file: Option<String>,
}

/// Errors are toast codes the window words: `notImage:<name>`, `notFound:<path>`, `photosLibrary`.
pub fn target_of(path: &Path) -> Result<Target, String> {
    if path
        .components()
        .any(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase().ends_with(".photoslibrary"))
    {
        return Err("photosLibrary".into());
    }
    if path.is_dir() {
        // macOS ends a folder's URL with a slash; the same folder must not go by two names.
        return Ok(Target { folder: path.components().as_path().to_string_lossy().into_owned(), file: None });
    }
    let (Some(folder), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(format!("notFound:{}", path.display()));
    };
    if !path.is_file() {
        return Err(format!("notFound:{}", path.display()));
    }
    if !formats::is_supported(path) {
        return Err(format!("notImage:{}", name.to_string_lossy()));
    }
    // Put together the way a listing of the folder names its files, so the two match.
    Ok(Target { folder: folder.to_string_lossy().into_owned(), file: Some(folder.join(name).to_string_lossy().into_owned()) })
}

#[tauri::command]
pub fn open_target(path: String) -> Result<Target, String> {
    target_of(Path::new(&path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_photo_opens_its_folder_and_anything_else_is_refused() {
        let dir = std::env::temp_dir().join(format!("sift-opened-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["a.JPG", "b.txt"] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        let folder = dir.to_string_lossy().into_owned();
        assert_eq!(target_of(&dir.join("a.JPG")), Ok(Target { folder: folder.clone(), file: Some(dir.join("a.JPG").to_string_lossy().into_owned()) }));
        assert_eq!(target_of(&dir), Ok(Target { folder: folder.clone(), file: None }));
        assert_eq!(target_of(&dir.join("")), Ok(Target { folder, file: None }), "with a slash at the end");
        assert_eq!(target_of(&dir.join("b.txt")), Err("notImage:b.txt".into()));
        assert!(target_of(&dir.join("gone.jpg")).unwrap_err().starts_with("notFound:"));
        let args = ["-flag".to_string(), "a.JPG".into(), "missing.jpg".into(), dir.join("b.txt").to_string_lossy().into_owned()];
        assert_eq!(from_args(args, &dir), vec![dir.join("a.JPG"), dir.join("b.txt")]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
