//! A read-only export preview and a short-lived receipt for the last delivery.
//! The webview never gets permission to read the output folder or nominate
//! arbitrary files to open or copy. Only successful, unchanged outputs qualify.
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use sift_core::export::{self, CopyReport};
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;
use tauri::{AppHandle, Manager};

pub fn destination(root: &str, subdir: &str) -> Result<PathBuf, String> {
    let base = Path::new(root);
    if !base.is_absolute() || base.components().any(|c| c == Component::ParentDir) {
        return Err("exportDestination".into());
    }
    if subdir.is_empty() {
        return Ok(base.to_owned());
    }
    if subdir.contains(['/', '\\', ':']) || !matches!(Path::new(subdir).components().collect::<Vec<_>>()[..], [Component::Normal(_)]) {
        return Err("exportPresetName".into());
    }
    let folder = base.join(subdir);
    if folder.symlink_metadata().is_ok_and(|m| !m.is_dir()) {
        return Err("exportDestination".into());
    }
    Ok(folder)
}

#[derive(Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Copy,
    Jpeg,
    Share,
    Frame,
}

#[derive(Deserialize)]
pub struct Draft {
    mode: Mode,
    kind: export::Kind,
    shots: Vec<Vec<String>>,
    subdir: String,
    folders: Vec<export::TagFolder>,
    rename: Option<export::Rename>,
}

#[derive(Default, Serialize)]
pub struct Counts {
    files: usize,
    conflicts: usize,
}

/// No directory creation, rendering or writes here. Use the very same name,
/// tag-folder and sidecar expansion as the actual jobs.
pub fn inspect(state: &AppState, dest: &str, drafts: &[Draft]) -> Result<Vec<Counts>, String> {
    let mut taken = HashSet::new();
    let mut totals = Vec::new();
    for draft in drafts {
        let root = destination(dest, &draft.subdir)?;
        let photos = draft
            .shots
            .iter()
            .map(|s| s.iter().map(|p| state.check(p)).collect::<Result<Vec<_>, _>>())
            .collect::<Result<Vec<_>, _>>()?;
        let mut c = Counts::default();
        for part in export::parts(&root, &draft.folders, draft.rename.as_ref(), photos.len()) {
            let shots: Vec<_> = part.shots.iter().map(|i| photos[*i].clone()).collect();
            let targets: Vec<PathBuf> = if draft.mode == Mode::Copy {
                let stems = export::stems(&shots, part.rename.as_ref());
                export::copy_jobs(&shots, &stems, &part.dir, draft.kind)
                    .into_iter()
                    .map(|(_, target)| target)
                    .collect()
            } else {
                let suffix = if draft.mode == Mode::Frame && part.rename.is_none() {
                    "_framed.jpg"
                } else {
                    ".jpg"
                };
                export::jpeg_stems(&shots, part.rename.as_ref())
                    .iter()
                    .map(|stem| part.dir.join(format!("{stem}{suffix}")))
                    .collect()
            };
            for target in targets {
                c.files += 1;
                let path = target.to_string_lossy();
                let key = if cfg!(any(windows, target_vendor = "apple")) {
                    path.to_lowercase()
                } else {
                    path.into_owned()
                };
                if !taken.insert(key) {
                    c.conflicts += 1;
                } else {
                    match target.symlink_metadata() {
                        Ok(_) => c.conflicts += 1,
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                        Err(_) => return Err("exportDestination".into()),
                    }
                }
            }
        }
        totals.push(c);
    }
    Ok(totals)
}

#[tauri::command]
pub async fn export_preflight(app: AppHandle, dest: String, drafts: Vec<Draft>) -> Result<Vec<Counts>, String> {
    tauri::async_runtime::spawn_blocking(move || inspect(&app.state::<AppState>(), &dest, &drafts))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(PartialEq)]
pub(crate) struct Identity {
    pub(crate) size: u64,
    pub(crate) modified: SystemTime,
    #[cfg(unix)]
    inode: (u64, u64),
    #[cfg(windows)]
    created: SystemTime,
}

pub(crate) fn identity(path: &Path) -> Option<Identity> {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    let m = path.symlink_metadata().ok()?;
    if !m.is_file() {
        return None;
    }
    Some(Identity {
        size: m.len(),
        modified: m.modified().ok()?,
        #[cfg(unix)]
        inode: (m.dev(), m.ino()),
        #[cfg(windows)]
        created: m.created().ok()?,
    })
}

pub struct Receipt {
    id: String,
    root: PathBuf,
    files: Vec<(PathBuf, Option<Identity>)>,
}

pub fn record(state: &AppState, dest: &str, prior: Option<&str>, mut report: CopyReport) -> CopyReport {
    let root = PathBuf::from(dest);
    let files = report
        .created
        .drain(..)
        .map(|path| {
            let stamp = identity(&path);
            (path, stamp)
        })
        .collect::<Vec<_>>();
    let mut current = state.completed_export.lock().unwrap();
    if !current.as_ref().is_some_and(|r| Some(r.id.as_str()) == prior && r.root == root) {
        *current = Some(Receipt {
            id: format!("{:032x}", rand::random::<u128>()),
            root,
            files: vec![],
        });
    }
    let entry = current.as_mut().unwrap();
    entry.files.extend(files);
    report.receipt = Some(entry.id.clone());
    report
}

pub fn files(state: &AppState, id: &str) -> Result<Vec<String>, String> {
    let current = state.completed_export.lock().unwrap();
    let r = current.as_ref().filter(|r| r.id == id && !r.files.is_empty()).ok_or("exportExpired")?;
    r.files
        .iter()
        .map(|(path, expected)| {
            if expected.is_none() || &identity(path) != expected {
                return Err("exportChanged".into());
            }
            Ok(path.to_string_lossy().into_owned())
        })
        .collect()
}

pub fn directory(state: &AppState, id: &str) -> Result<String, String> {
    let current = state.completed_export.lock().unwrap();
    let r = current.as_ref().filter(|r| r.id == id && r.root.is_dir()).ok_or("exportExpired")?;
    Ok(r.root.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn open_export_folder(app: AppHandle, receipt: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let root = directory(&app.state::<AppState>(), &receipt)?;
    app.opener().open_path(root, None::<String>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::{export_shots, ExportPlan};
    use serde_json::json;
    use std::fs;

    fn fixture() -> (PathBuf, AppState) {
        let root = std::env::temp_dir().join(format!("sift-delivery-{}", rand::random::<u64>()));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("in")).unwrap();
        let state = AppState::new(root.join("cache"), root.join("data"));
        state.allow(&root.join("in"));
        (root, state)
    }

    #[test]
    fn preview_counts_sidecars_movies_and_tag_fanout_without_writes() {
        let (root, state) = fixture();
        let src = root.join("in");
        for file in ["a.JPG", "a.NEF", "a.xmp", "a.MOV", "b.NEF"] {
            fs::write(src.join(file), file).unwrap();
        }
        let out = root.join("out");
        let dest = out.to_str().unwrap();
        let shots = vec![vec![src.join("a.JPG"), src.join("a.NEF"), src.join("a.MOV")], vec![src.join("b.NEF")]];
        let drafts: Vec<Draft> = serde_json::from_value(json!([
            {"mode":"copy", "shots":shots, "kind":"all","folders":[],"subdir":"originals"},
            {"mode":"jpeg", "shots":shots, "kind":"all","folders":[{"tag":"a","shots":[0,1]},{"tag":"b","shots":[0]}],"subdir":"client"},
            {"mode":"copy", "shots":shots, "kind":"jpeg","folders":[],"subdir":"non-raw"}
        ]))
        .unwrap();
        let result = inspect(&state, dest, &drafts).unwrap();
        assert_eq!(result.iter().map(|c| c.files).collect::<Vec<_>>(), [5, 3, 2]);
        assert!(!out.exists());
        fs::create_dir_all(out.join("client/a")).unwrap();
        fs::write(out.join("client/a/a.jpg"), "do not replace").unwrap();
        assert_eq!(inspect(&state, dest, &drafts).unwrap()[1].conflicts, 1);
        assert!(destination(dest, "../other").is_err());
        assert!(destination(dest, "..").is_err());
        assert!(destination(dest, "a\\b").is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn receipts_authorize_only_fresh_outputs_and_expire_at_the_next_run() {
        let (root, state) = fixture();
        let src = root.join("in");
        let out = root.join("out");
        fs::create_dir(&out).unwrap();
        fs::write(src.join("a.jpg"), "source").unwrap();
        fs::write(src.join("b.jpg"), "another").unwrap();
        fs::write(out.join("a.jpg"), "unrelated").unwrap();
        let shots = ["a.jpg", "b.jpg"].map(|s| vec![src.join(s).to_string_lossy().into_owned()]);
        let dest = out.to_str().unwrap();
        let mut plan: ExportPlan = serde_json::from_value(json!({"output":{"originals":true}})).unwrap();
        let report = export_shots(&state, &shots, dest, &plan, |_| {}).unwrap();
        assert_eq!((report.copied, report.skipped), (1, 1));
        let id = report.receipt.unwrap();
        assert!(files(&state, "invalid").is_err());
        assert_eq!(directory(&state, &id).unwrap(), dest);
        assert_eq!(files(&state, &id).unwrap(), [out.join("b.jpg").to_str().unwrap()]);
        assert!(state.check(out.join("b.jpg").to_str().unwrap()).is_err());
        assert_eq!(fs::read(out.join("a.jpg")).unwrap(), b"unrelated");
        plan.output.subdir = "batch".into();
        plan.output.receipt = Some(id.clone());
        export_shots(&state, &shots, dest, &plan, |_| {}).unwrap();
        assert_eq!(files(&state, &id).unwrap().len(), 3);
        fs::write(out.join("b.jpg"), "changed after export").unwrap();
        assert_eq!(files(&state, &id).unwrap_err(), "exportChanged");
        plan.output.receipt = None;
        export_shots(&state, &shots, dest, &plan, |_| {}).unwrap();
        assert_eq!(files(&state, &id).unwrap_err(), "exportExpired");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn jpeg_jobs_separate_stem_collisions_and_never_append_originals_or_movies() {
        let (root, state) = fixture();
        let src = root.join("in");
        let out = root.join("out");
        let image = image::RgbImage::new(80, 60);
        image.save(src.join("same.png")).unwrap();
        image.save(src.join("same.jpg")).unwrap();
        fs::write(src.join("same.mov"), b"movie").unwrap();
        fs::write(src.join("same.nef"), b"RAW").unwrap();
        let shots = vec![vec!["same.jpg", "same.nef", "same.mov"], vec!["same.png"]]
            .into_iter()
            .map(|shot| shot.into_iter().map(|f| src.join(f).to_string_lossy().into_owned()).collect::<Vec<_>>())
            .collect::<Vec<_>>();
        let draft: Draft = serde_json::from_value(json!({"mode":"jpeg","shots":shots,"kind":"all","folders":[],"subdir":""})).unwrap();
        let dest = out.to_str().unwrap();
        let counts = inspect(&state, dest, &[draft]).unwrap();
        assert_eq!((counts[0].files, counts[0].conflicts), (2, 0));
        let plan: ExportPlan =
            serde_json::from_value(json!({"output":{"render_jpeg":true,"watermark":{"kind":"picture","picture":"0123456789abcdef"}}})).unwrap();
        let done = export_shots(&state, &shots, dest, &plan, |_| {}).unwrap();
        assert!(done.watermark_omitted);
        assert_eq!((done.copied, done.skipped, done.failed), (2, 0, vec![]));
        assert_eq!(fs::read_dir(&out).unwrap().count(), 2);
        for name in ["same.jpg", "same_2.jpg"] {
            assert_eq!(image::image_dimensions(out.join(name)).unwrap(), (80, 60));
        }
        fs::remove_dir_all(root).unwrap();
    }
}
