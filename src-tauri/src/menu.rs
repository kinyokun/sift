//! The menu bar on macOS. The one Tauri makes on its own comes in English
//! only; this is the same menu in the language the app is shown in. The
//! window says which that is once it knows (`set_menu_language`), and it is
//! remembered for the next launch, so the bar is right from the start.

use tauri::AppHandle;

/// Only labels cross the bridge. Native menu roles, selectors and keyboard
/// shortcuts are fixed by the app. The webview resolves missing labels first.
#[derive(Clone, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuLabels {
    about: String,
    services: String,
    hide: String,
    hide_others: String,
    show_all: String,
    quit: String,
    file: String,
    close_window: String,
    edit: String,
    undo: String,
    redo: String,
    cut: String,
    copy: String,
    paste: String,
    select_all: String,
    view: String,
    full_screen: String,
    window: String,
    minimize: String,
    zoom: String,
    help: String,
}

#[cfg(target_os = "macos")]
mod bar {
    use super::MenuLabels;
    use crate::state::AppState;
    use std::path::PathBuf;
    use std::sync::Mutex;
    use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID};
    use tauri::{AppHandle, Manager};

    /// Keep the last labels, so updated translations of a language are picked up too.
    static SHOWN: Mutex<Option<MenuLabels>> = Mutex::new(None);

    fn remembered(app: &AppHandle) -> PathBuf {
        app.state::<AppState>().data_dir.join("menu-labels.json")
    }

    fn build(app: &AppHandle, labels: &MenuLabels) -> tauri::Result<Menu<tauri::Wry>> {
        let name = app.package_info().name.clone();
        let named = |template: &str| template.replace("{app}", &name);
        let about = AboutMetadata {
            name: Some(name.clone()),
            version: Some(app.package_info().version.to_string()),
            copyright: app.config().bundle.copyright.clone(),
            ..Default::default()
        };
        let separator = || PredefinedMenuItem::separator(app);
        Menu::with_items(
            app,
            &[
                &Submenu::with_items(
                    app,
                    &name,
                    true,
                    &[
                        &PredefinedMenuItem::about(app, Some(&named(&labels.about)), Some(about))?,
                        &separator()?,
                        &PredefinedMenuItem::services(app, Some(labels.services.as_str()))?,
                        &separator()?,
                        &PredefinedMenuItem::hide(app, Some(&named(&labels.hide)))?,
                        &PredefinedMenuItem::hide_others(app, Some(labels.hide_others.as_str()))?,
                        &PredefinedMenuItem::show_all(app, Some(labels.show_all.as_str()))?,
                        &separator()?,
                        &PredefinedMenuItem::quit(app, Some(&named(&labels.quit)))?,
                    ],
                )?,
                &Submenu::with_items(app, labels.file.as_str(), true, &[&PredefinedMenuItem::close_window(app, Some(labels.close_window.as_str()))?])?,
                &Submenu::with_items(
                    app,
                    labels.edit.as_str(),
                    true,
                    &[
                        &PredefinedMenuItem::undo(app, Some(labels.undo.as_str()))?,
                        &PredefinedMenuItem::redo(app, Some(labels.redo.as_str()))?,
                        &separator()?,
                        &PredefinedMenuItem::cut(app, Some(labels.cut.as_str()))?,
                        &PredefinedMenuItem::copy(app, Some(labels.copy.as_str()))?,
                        &PredefinedMenuItem::paste(app, Some(labels.paste.as_str()))?,
                        &PredefinedMenuItem::select_all(app, Some(labels.select_all.as_str()))?,
                    ],
                )?,
                &Submenu::with_items(app, labels.view.as_str(), true, &[&PredefinedMenuItem::fullscreen(app, Some(labels.full_screen.as_str()))?])?,
                // By these names macOS knows the two menus it adds to itself.
                &Submenu::with_id_and_items(
                    app,
                    WINDOW_SUBMENU_ID,
                    labels.window.as_str(),
                    true,
                    &[
                        &PredefinedMenuItem::minimize(app, Some(labels.minimize.as_str()))?,
                        &PredefinedMenuItem::maximize(app, Some(labels.zoom.as_str()))?,
                    ],
                )?,
                &Submenu::with_id_and_items(app, HELP_SUBMENU_ID, labels.help.as_str(), true, &[])?,
            ],
        )
    }

    pub fn show(app: &AppHandle, labels: MenuLabels) {
        let mut shown = SHOWN.lock().unwrap();
        if shown.as_ref() == Some(&labels) {
            return;
        }
        if build(app, &labels).and_then(|menu| app.set_menu(menu)).is_ok() {
            if let Ok(bytes) = serde_json::to_vec(&labels) {
                let _ = std::fs::write(remembered(app), bytes);
            }
            *shown = Some(labels);
        }
    }

    pub fn restore(app: &AppHandle) {
        let Some(labels) = std::fs::read(remembered(app)).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()) else { return };
        show(app, labels);
    }
}

/// Puts up the menu bar of the last launch; a first launch keeps Tauri's until the window has spoken.
pub fn restore(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    bar::restore(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Apply the native menu text from the current language pack.
#[tauri::command]
pub fn set_menu_language(app: AppHandle, labels: MenuLabels) {
    #[cfg(target_os = "macos")]
    bar::show(&app, labels);
    #[cfg(not(target_os = "macos"))]
    let _ = (app, labels);
}
