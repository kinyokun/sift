//! GTK serves the two file-copy formats from one immutable list. Prepare
//! every URI before claiming the clipboard, so a conversion failure cannot
//! silently reduce a selection to the files that happened to convert.

fn payloads(paths: &[String]) -> Result<(String, String), String> {
    if paths.is_empty() {
        return Err("No files selected".into());
    }
    let mut list = String::new();
    let mut gnome = String::from("copy");
    for path in paths {
        if path.contains('\0') {
            return Err("Invalid clipboard path".into());
        }
        // Use the absolute paths checked by the caller. Resolving them
        // again at paste time could substitute a different file.
        let uri = tauri::Url::from_file_path(path).map_err(|_| "Invalid clipboard path")?;
        list.push_str(uri.as_str());
        list.push_str("\r\n");
        gnome.push('\n');
        gnome.push_str(uri.as_str());
    }
    // gtk_selection_data_set takes a signed 32-bit byte count.
    if list.len().max(gnome.len()) > i32::MAX as usize {
        return Err("Clipboard file list is too large".into());
    }
    Ok((list, gnome))
}

/// Called on the same blocking worker that checked the files. Only the GTK
/// operation needs the main thread. GTK retains the closure until ownership
/// changes, including when a file manager requests the list more than once.
#[cfg(target_os = "linux")]
pub(super) fn files(window: &tauri::WebviewWindow, paths: &[String]) -> Result<(), String> {
    let (list, gnome) = payloads(paths)?;
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let ok = claim(list, gnome);
            let _ = tx.send(ok);
        })
        .map_err(|e| e.to_string())?;
    if !rx.recv().map_err(|e| e.to_string())? {
        return Err("Could not claim the file clipboard".into());
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn claim(list: String, gnome: String) -> bool {
    use gtk::{gdk, Clipboard, TargetEntry, TargetFlags};

    let targets = [
        TargetEntry::new("text/uri-list", TargetFlags::empty(), 0),
        TargetEntry::new("x-special/gnome-copied-files", TargetFlags::empty(), 1),
    ];
    let clipboard = Clipboard::get(&gdk::SELECTION_CLIPBOARD);
    clipboard.set_with_data(&targets, move |_, data, info| {
        let bytes = if info == 1 { gnome.as_bytes() } else { list.as_bytes() };
        data.set(&data.target(), 8, bytes);
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_formats_preserve_order_and_escape_each_filename() {
        let root = if cfg!(windows) { "C:/tmp" } else { "/tmp" };
        let paths = [format!("{root}/照片 #1%\n.jpg"), format!("{root}/second.NEF")];
        let (list, gnome) = payloads(&paths).unwrap();
        let uris = list.strip_suffix("\r\n").unwrap().split("\r\n").collect::<Vec<_>>();
        assert_eq!(uris.len(), 2);
        assert!(uris[0].ends_with("/%E7%85%A7%E7%89%87%20%231%25%0A.jpg"));
        assert!(uris[1].ends_with("/second.NEF"));
        assert_eq!(gnome, format!("copy\n{}\n{}", uris[0], uris[1]));
    }

    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "run under a dedicated xvfb-run display"]
    fn gtk_serves_both_formats_on_an_isolated_display() {
        use gtk::{gdk, Clipboard};

        assert_eq!(std::env::var("SIFT_TEST_CLIPBOARD").as_deref(), Ok("xvfb"));
        gtk::init().unwrap();
        let clipboard = Clipboard::get(&gdk::SELECTION_CLIPBOARD);
        let (list, gnome) = payloads(&["/tmp/a 1.jpg".into(), "/tmp/b.NEF".into()]).unwrap();
        assert!(claim(list, gnome.clone()));
        let uris = clipboard.wait_for_uris();
        assert_eq!(uris.iter().map(|s| s.as_str()).collect::<Vec<_>>(), ["file:///tmp/a%201.jpg", "file:///tmp/b.NEF"]);
        let data = clipboard.wait_for_contents(&gdk::Atom::intern("x-special/gnome-copied-files")).unwrap();
        assert_eq!(data.data(), gnome.into_bytes());
    }

    #[test]
    fn invalid_member_aborts_both_formats() {
        let valid = if cfg!(windows) { "C:/tmp/a.jpg" } else { "/tmp/a.jpg" };
        assert!(payloads(&[]).is_err());
        for bad in ["relative.jpg".to_string(), format!("{valid}\0")] {
            assert!(payloads(&[valid.to_string(), bad]).is_err());
        }
    }
}
