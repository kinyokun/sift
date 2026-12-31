//! Shortcut files leave and enter through the native picker. The webview
//! receives just the selected profile, without a path or a new folder grant.
use serde::Deserialize;
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{ErrorKind, Read, Write};
use std::path::Path;
use tauri_plugin_dialog::DialogExt;

const LIMIT: usize = 64 * 1024;
type Outcome<T> = Result<T, &'static str>;

// Keep unrelated JSON on disk. The action list, key grammar and collision
// checks live with the shortcut definitions in keyProfiles.ts.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Profile {
    format: String,
    version: u32,
    name: String,
    keys: BTreeMap<String, String>,
    alternate_keys: BTreeMap<String, String>,
}

fn validate(text: &str) -> Outcome<()> {
    if text.len() > LIMIT {
        return Err("invalid");
    }
    let p: Profile = serde_json::from_str(text).map_err(|_| "invalid")?;
    if p.format != "sift.shortcuts"
        || p.version != 1
        || p.name.trim().is_empty()
        || p.keys.is_empty()
        || !p.alternate_keys.keys().all(|a| p.keys.contains_key(a))
    {
        return Err("invalid");
    }
    Ok(())
}

fn check_name(path: &Path) -> Outcome<()> {
    let name = path.file_name().ok_or("invalid")?;
    if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("json")) || name.eq_ignore_ascii_case(crate::results::FILE) {
        return Err("invalid");
    }
    #[cfg(windows)]
    if name.to_string_lossy().contains(':') {
        return Err("invalid");
    }
    Ok(())
}

fn load(path: &Path) -> Outcome<String> {
    check_name(path)?;
    let info = fs::symlink_metadata(path).map_err(|_| "io")?;
    if !info.is_file() || info.len() > LIMIT as u64 {
        return Err("invalid");
    }
    let file = File::open(path).map_err(|_| "io")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let opened = file.metadata().map_err(|_| "io")?;
        if opened.nlink() != 1 || opened.dev() != info.dev() || opened.ino() != info.ino() {
            return Err("invalid");
        }
    }
    let mut text = String::new();
    file.take(LIMIT as u64 + 1).read_to_string(&mut text).map_err(|_| "invalid")?;
    validate(&text)?;
    Ok(text)
}

fn save(path: &Path, text: &str) -> Outcome<()> {
    validate(text)?;
    check_name(path)?;
    // Claim the name atomically, even if another process created it while
    // the picker was open. Never follow a link or truncate a user's file.
    let mut file = File::create_new(path).map_err(|e| if e.kind() == ErrorKind::AlreadyExists { "exists" } else { "io" })?;
    if file.write_all(text.as_bytes()).and_then(|_| sift_core::io::sync(&file)).is_err() {
        drop(file);
        let _ = fs::remove_file(path);
        return Err("io");
    }
    Ok(())
}

#[tauri::command]
pub async fn import_key_profile(window: tauri::Window) -> Outcome<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let picker = window.dialog().file().add_filter("JSON", &["json"]);
        #[cfg(any(windows, target_os = "macos"))]
        let picker = picker.set_parent(&window);
        let Some(file) = picker.blocking_pick_file() else { return Ok(None) };
        load(&file.into_path().map_err(|_| "invalid")?).map(Some)
    })
    .await
    .map_err(|_| "io")?
}

#[tauri::command]
pub async fn export_key_profile(window: tauri::Window, text: String) -> Outcome<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        let picker = window.dialog().file().add_filter("JSON", &["json"]).set_file_name("Sift-shortcuts.json");
        #[cfg(any(windows, target_os = "macos"))]
        let picker = picker.set_parent(&window);
        let Some(file) = picker.blocking_save_file() else { return Ok(false) };
        save(&file.into_path().map_err(|_| "invalid")?, &text)?;
        Ok(true)
    })
    .await
    .map_err(|_| "io")?
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROFILE: &str =
        r#"{"format":"sift.shortcuts","version":1,"name":"旅行","keys":{"copy":"Mod+C"},"alternateKeys":{"copy":"SideBack"}}"#;

    fn in_folder(test: impl FnOnce(&Path)) {
        let root = std::env::temp_dir().join(format!("sift-key-profile-{}", rand::random::<u64>()));
        fs::create_dir(&root).unwrap();
        test(&root);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn round_trip_only_new_json_files() {
        in_folder(|root| {
            let path = root.join("Reise.JSON");
            save(&path, PROFILE).unwrap();
            assert_eq!(load(&path).unwrap(), PROFILE);
            let existing = root.join("other.json");
            fs::write(&existing, "{}").unwrap();
            assert_eq!(save(&existing, PROFILE), Err("exists"));
            assert_eq!(fs::read_to_string(&existing).unwrap(), "{}");
            assert_eq!(load(&existing), Err("invalid"));
            for name in ["image.jpg", ".SIFT.json", "profile"] {
                let path = root.join(name);
                assert_eq!(save(&path, PROFILE), Err("invalid"));
                assert!(!path.exists());
            }
        });
    }

    #[test]
    fn rejects_large_and_unrelated_data_before_writing() {
        in_folder(|root| {
            let path = root.join("bad.json");
            let oversized = format!("{PROFILE}{}", " ".repeat(LIMIT));
            let extra = PROFILE.replace("旅行\"", "旅行\",\"folder\":\"private\"");
            for text in ["{}", &oversized, &extra] {
                assert_eq!(save(&path, text), Err("invalid"));
                assert!(!path.exists());
                fs::write(&path, text).unwrap();
                assert_eq!(load(&path), Err("invalid"));
                fs::remove_file(&path).unwrap();
            }
        });
    }

    #[cfg(unix)]
    #[test]
    fn links_are_neither_imported_nor_followed_on_save() {
        in_folder(|root| {
            let target = root.join("profile.json");
            let path = root.join("alias.json");
            std::os::unix::fs::symlink(&target, &path).unwrap();
            assert_eq!(save(&path, PROFILE), Err("exists"));
            assert!(!target.exists());
            save(&target, PROFILE).unwrap();
            assert_eq!(load(&path), Err("invalid"));
            fs::remove_file(&path).unwrap();
            fs::hard_link(&target, &path).unwrap();
            assert_eq!(load(&path), Err("invalid"));
        });
    }
}
