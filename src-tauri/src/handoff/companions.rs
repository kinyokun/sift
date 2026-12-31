//! Originals are opt-in, even when a RAW was used to render a JPEG. Only
//! consider the selected rows and their explicit companions, never a folder
//! scan for similarly named photos.

use super::rendered::{Shot, MAX_SHOTS};
use crate::{delivery, state::AppState};
use serde::Deserialize;
use sift_core::{formats, live};
use std::collections::HashSet;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
pub struct Request {
    items: Vec<Original>,
    #[serde(default)]
    pair: bool,
    #[serde(default)]
    live: bool,
    #[serde(default)]
    xmp: bool,
}

#[derive(Deserialize)]
struct Original {
    id: String,
    paths: Vec<String>,
    live: Option<String>,
}

/// Refuse links up to and including the opened folder. Even that folder
/// may have been moved and replaced while a batch was rendering.
fn check_parent(state: &AppState, dir: &Path) -> Result<(), String> {
    for parent in dir.ancestors() {
        if !parent.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            break;
        }
        if state.roots.read().unwrap().iter().any(|root| root == parent) {
            return Ok(());
        }
    }
    Err(format!("Not an available photo folder: {}", dir.display()))
}

pub(super) fn checked_photo(state: &AppState, name: &str) -> Result<PathBuf, String> {
    let path = state.check(name)?;
    check_parent(state, path.parent().ok_or("Expected a photo path")?)?;
    if formats::is_supported(&path) && path.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return Ok(path);
    }
    Err(format!("Not an available photo: {name}"))
}

/// Snapshot the already expanded list before and after rendering. Check
/// each containing directory only once per pass, including on network shares.
pub(super) fn snapshot(state: &AppState, names: &[String]) -> Result<Vec<delivery::Identity>, String> {
    let mut checked = HashSet::new();
    let mut stamps = Vec::with_capacity(names.len());
    for name in names {
        let path = state.check(name)?;
        let dir = path.parent().ok_or("Expected a file path")?;
        if checked.insert(dir.to_owned()) {
            check_parent(state, dir)?;
        }
        stamps.push(delivery::identity(&path).ok_or_else(|| format!("File unavailable: {name}"))?);
    }
    Ok(stamps)
}

fn same_shot(primary: &Path, candidate: &Path) -> bool {
    candidate.parent() == primary.parent() && formats::stem_key(candidate) == formats::stem_key(primary)
}

/// Pairing ignores case but the volume may distinguish A.xmp from a.xmp.
/// Check each exact stem once and collapse aliases of the same file.
#[derive(Default)]
struct Sidecars {
    checked: HashSet<PathBuf>,
    #[cfg(unix)]
    seen: HashSet<(PathBuf, u64, u64)>,
    #[cfg(windows)]
    seen: std::collections::HashMap<PathBuf, Vec<PathBuf>>,
}

impl Sidecars {
    // Match the spelling and precedence of sift_core::rating. A missing
    // sidecar is normal, a link, directory or unreadable entry is not.
    fn take(&mut self, photo: &Path) -> Result<Option<PathBuf>, String> {
        if !self.checked.insert(photo.with_extension("")) {
            return Ok(None);
        }
        for ext in ["xmp", "XMP"] {
            let side = photo.with_extension(ext);
            match side.symlink_metadata() {
                Ok(meta) if meta.is_file() => {
                    let key = photo.with_file_name(format!("{}.xmp", formats::stem_key(photo)));
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::MetadataExt;
                        if !self.seen.insert((key, meta.dev(), meta.ino())) {
                            return Ok(None);
                        }
                    }
                    #[cfg(windows)]
                    {
                        // Open handles only for ambiguous spellings in the same folder.
                        let candidates = self.seen.entry(key).or_default();
                        for previous in candidates.iter() {
                            if same_file::is_same_file(previous, &side).map_err(|e| e.to_string())? {
                                return Ok(None);
                            }
                        }
                        candidates.push(side.clone());
                    }
                    return Ok(Some(side));
                }
                Err(e) if e.kind() == ErrorKind::NotFound => continue,
                _ => return Err(format!("Not an available sidecar: {}", side.display())),
            }
        }
        Ok(None)
    }
}

pub(super) fn collect(state: &AppState, shots: &[Shot], originals: &Option<Request>) -> Result<Vec<String>, String> {
    let Some(request) = originals else { return Ok(Vec::new()) };
    if shots.len() > MAX_SHOTS {
        return Err("copyTooMany".into());
    }
    if shots.len() != request.items.len() {
        return Err("Originals do not match the selection".into());
    }
    for (shot, item) in shots.iter().zip(&request.items) {
        let (primary, source) = (Path::new(&item.id), Path::new(&shot.path));
        if shot.path != item.id && !(formats::is_raw(source) && same_shot(primary, source) && item.paths.contains(&shot.path)) {
            return Err("Original does not match the rendered photo".into());
        }
    }
    files_of(state, request)
}

/// The original files on their own: the photo of each selected row, and its
/// companions only when they were asked for. All of them, or none.
pub(super) fn originals(state: &AppState, paths: &[String], request: &Option<Request>) -> Result<Vec<String>, String> {
    if paths.is_empty() {
        return Err("No photos selected".into());
    }
    if let Some(request) = request {
        if !request.items.iter().map(|item| &item.id).eq(paths) {
            return Err("Originals do not match the selection".into());
        }
        return files_of(state, request);
    }
    for path in paths {
        checked_photo(state, path)?;
    }
    Ok(paths.to_vec())
}

fn files_of(state: &AppState, request: &Request) -> Result<Vec<String>, String> {
    if request.items.is_empty() {
        return Err("No photos selected".into());
    }
    let mut names = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |file: &Path| {
        if seen.insert(file.to_owned()) {
            names.push(file.to_string_lossy().into_owned());
        }
    };
    let mut sides = Sidecars::default();
    let mut paired = Vec::new();
    for item in &request.items {
        let primary = checked_photo(state, &item.id)?;
        if item.paths.first() != Some(&item.id) {
            return Err(format!("Not the primary file of its photo: {}", item.id));
        }
        add(&primary);
        paired.clear();
        if request.pair {
            for name in item.paths.iter().skip(1) {
                let p = Path::new(name);
                if !same_shot(&primary, p) || !formats::is_supported(p) {
                    return Err(format!("Unrelated photo: {name}"));
                }
                // Sift groups *all* formats by stem. Only the other half
                // of a RAW + camera still is a requested companion.
                let still = |p: &Path| formats::is_jpeg(p) || formats::is_heif(p);
                if (formats::is_raw(&primary) && still(p)) || (still(&primary) && formats::is_raw(p)) {
                    let path = checked_photo(state, name)?;
                    add(&path);
                    if request.xmp {
                        paired.push(path);
                    }
                }
            }
        }
        // An embedded Motion Photo has live == id. No second file exists.
        if let Some(name) = item.live.as_ref().filter(|name| request.live && *name != &item.id) {
            let movie = state.check(name)?;
            if !same_shot(&primary, &movie)
                || formats::ext_of(&movie) != "mov"
                || !movie.symlink_metadata().is_ok_and(|m| m.is_file())
                || live::movie_of(&primary, &movie).is_none()
            {
                return Err(format!("Not a matching Live Photo movie: {name}"));
            }
            add(&movie);
        }
        if request.xmp {
            for photo in std::iter::once(&primary).chain(&paired) {
                if let Some(side) = sides.take(photo)? {
                    add(&side);
                }
            }
        }
    }
    Ok(names)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::fs;

    fn folder(run: impl FnOnce(&AppState, &Path)) {
        let dir = std::env::temp_dir().join(format!("sift-companions-{}", rand::random::<u64>()));
        fs::create_dir(&dir).unwrap();
        let state = AppState::new(dir.join("cache"), dir.join("data"));
        state.allow(&dir);
        run(&state, &dir);
        fs::remove_dir_all(dir).unwrap();
    }

    fn copy(state: &AppState, sources: &[&Path], request: Value) -> Result<Vec<String>, String> {
        let shots = sources.iter().map(|path| serde_json::from_value(json!({ "path": path })).unwrap()).collect::<Vec<_>>();
        collect(state, &shots, &serde_json::from_value(request).unwrap())
    }

    #[test]
    fn a_late_missing_or_replaced_file_leaves_the_clipboard_alone() {
        folder(|state, dir| {
            let paths = [dir.join("a.jpg"), dir.join("b.jpg")];
            for path in &paths {
                fs::write(path, b"data").unwrap();
            }
            let request = paths.iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>();
            let files = originals(state, &request, &None).unwrap();
            let before = snapshot(state, &files).unwrap();
            let published = std::cell::Cell::new(false);
            let publish = || {
                super::super::publish_if_unchanged(state, &files, &before, || {
                    published.set(true);
                    Ok(())
                })
            };
            fs::remove_file(&paths[0]).unwrap();
            assert!(publish().is_err());
            fs::write(&paths[0], b"another photo").unwrap();
            assert!(publish().is_err());
            assert!(!published.get());
        });
    }

    #[test]
    fn a_raw_render_only_shares_the_displayed_photo_until_companions_are_enabled() {
        folder(|state, dir| {
            let (jpg, raw, png, xmp) = (dir.join("a.jpg"), dir.join("a.NEF"), dir.join("a.png"), dir.join("a.xmp"));
            for file in [&jpg, &raw, &png, &xmp] {
                fs::write(file, b"data").unwrap();
            }
            let items = json!([{ "id": jpg, "paths": [jpg, raw, png], "live": jpg }]);
            assert!(copy(state, &[&raw], Value::Null).unwrap().is_empty());
            let ordinary = copy(state, &[&raw], json!({ "items": items })).unwrap();
            assert_eq!(ordinary, [jpg.to_string_lossy()]);
            let paired = copy(state, &[&raw], json!({ "items": items, "pair": true, "live": true })).unwrap();
            assert_eq!(paired, [jpg.to_string_lossy(), raw.to_string_lossy()]);
            let side_only = copy(state, &[&raw], json!({ "items": items, "xmp": true })).unwrap();
            assert_eq!(side_only, [jpg.to_string_lossy(), xmp.to_string_lossy()]);
        });
    }

    #[test]
    fn originals_on_their_own_bring_companions_only_when_asked_and_all_files_or_none() {
        folder(|state, dir| {
            let (jpg, raw, xmp, other) = (dir.join("a.jpg"), dir.join("a.NEF"), dir.join("a.xmp"), dir.join("b.jpg"));
            for file in [&jpg, &raw, &xmp, &other] {
                fs::write(file, b"data").unwrap();
            }
            let text = |files: &[&Path]| files.iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>();
            let paths = text(&[&jpg, &other]);
            let items = json!([{ "id": jpg, "paths": [jpg, raw] }, { "id": other, "paths": [other] }]);
            let copy = |request: Value| originals(state, &paths, &serde_json::from_value(request).unwrap());
            assert_eq!(copy(Value::Null).unwrap(), paths);
            assert_eq!(copy(json!({ "items": items })).unwrap(), paths);
            assert_eq!(copy(json!({ "items": items, "pair": true })).unwrap(), text(&[&jpg, &raw, &other]));
            assert_eq!(copy(json!({ "items": items, "xmp": true })).unwrap(), text(&[&jpg, &xmp, &other]));
            assert!(copy(json!({ "items": [items[0]], "pair": true })).is_err(), "not the selection that was asked for");
            fs::remove_file(&raw).unwrap();
            assert!(copy(json!({ "items": items, "pair": true })).is_err());
            assert_eq!(copy(json!({ "items": items })).unwrap(), paths, "a companion nobody asked for may be missing");
            fs::remove_file(&other).unwrap();
            assert!(copy(Value::Null).is_err());
            assert!(copy(json!({ "items": items })).is_err());
        });
    }

    #[test]
    fn sidecars_follow_only_the_included_pair_members_with_their_actual_case() {
        folder(|state, dir| {
            let (jpg, raw, side) = (dir.join("IMG.JPG"), dir.join("img.NEF"), dir.join("img.XMP"));
            for path in [&jpg, &raw, &side] {
                fs::write(path, b"data").unwrap();
            }
            let paths = [jpg.to_string_lossy().into_owned()];
            let items = json!([{ "id": jpg, "paths": [jpg, raw] }]);
            let request = json!({ "items": items, "pair": true, "xmp": true });
            let files = originals(state, &paths, &serde_json::from_value(request.clone()).unwrap()).unwrap();
            assert_eq!(files, copy(state, &[&raw], request.clone()).unwrap());
            assert_eq!(files.len(), 3);
            assert_eq!(files[0], jpg.to_string_lossy());
            assert_eq!(files[1], raw.to_string_lossy());
            assert!(files[2].eq_ignore_ascii_case(&side.to_string_lossy()));
            assert_eq!(copy(state, &[&raw], json!({ "items": items, "pair": true })).unwrap(), files[..2]);

            let primary_side = dir.join("IMG.xmp");
            if !primary_side.exists() {
                // On a case-sensitive volume the RAW's sidecar stays private
                // when it was only used for rendering.
                assert_eq!(copy(state, &[&raw], json!({ "items": items, "xmp": true })).unwrap(), paths);
                assert_eq!(files[2], side.to_string_lossy());
                fs::write(&primary_side, b"data").unwrap();
                let both = copy(state, &[&raw], request).unwrap();
                assert_eq!(both, [jpg, raw, primary_side, side].map(|p| p.to_string_lossy().into_owned()));
            }
        });
    }

    #[test]
    fn aliases_are_deduplicated_and_unselected_siblings_do_not_add_sidecars() {
        folder(|state, dir| {
            let (raw, jpg, png) = (dir.join("Ab.NEF"), dir.join("ab.JPG"), dir.join("AB.png"));
            let (side, alias, unrelated) = (dir.join("Ab.xmp"), dir.join("ab.xmp"), dir.join("AB.xmp"));
            for path in [&raw, &jpg, &png, &side] {
                fs::write(path, b"data").unwrap();
            }
            if !alias.exists() {
                fs::hard_link(&side, &alias).unwrap();
                fs::write(&unrelated, b"private").unwrap();
            }
            let items = json!([{ "id": raw, "paths": [raw, jpg, png] }]);
            let files = copy(state, &[&raw], json!({ "items": items, "pair": true, "xmp": true })).unwrap();
            assert_eq!(files, [raw, jpg, side].map(|p| p.to_string_lossy().into_owned()));
        });
    }

    #[test]
    fn empty_file_selections_are_rejected_before_publication() {
        folder(|state, _| {
            assert!(originals(state, &[], &None).is_err());
            let request = json!({ "items": [], "xmp": true });
            assert!(originals(state, &[], &serde_json::from_value(request.clone()).unwrap()).is_err());
            assert!(copy(state, &[], request).is_err());
        });
    }

    #[test]
    fn independent_selections_share_one_sidecar_without_recruiting_other_siblings() {
        folder(|state, dir| {
            let (raw, jpg) = (dir.join("a.NEF"), dir.join("a.jpg"));
            for file in [&raw, &jpg, &dir.join("a.HEIC"), &dir.join("a.XMP")] {
                fs::write(file, b"data").unwrap();
            }
            let items = json!([{ "id": raw, "paths": [raw] }, { "id": jpg, "paths": [jpg] }]);
            let files = copy(state, &[&raw, &jpg], json!({ "items": items, "pair": true, "xmp": true })).unwrap();
            assert_eq!(files.len(), 3);
            assert_eq!(files[0], raw.to_string_lossy());
            assert!(files[1].eq_ignore_ascii_case(&dir.join("a.XMP").to_string_lossy()));
            assert_eq!(files[2], jpg.to_string_lossy());
        });
    }

    #[test]
    fn movies_require_a_live_photo_identifier_match_and_explicit_permission() {
        folder(|state, dir| {
            let (jpg, mov) = (dir.join("live.jpg"), dir.join("live.MOV"));
            let id = "58813388-F52F-4098-9F81-35A7A9D1CF94";
            fs::write(&jpg, id).unwrap();
            let items = json!([{ "id": jpg, "paths": [jpg], "live": mov }]);
            let request = json!({ "items": items, "live": true });
            assert_eq!(copy(state, &[&jpg], json!({ "items": items })).unwrap().len(), 1);
            assert!(copy(state, &[&jpg], request.clone()).is_err());
            fs::write(&mov, b"unrelated").unwrap();
            assert!(copy(state, &[&jpg], request.clone()).is_err());
            let index = format!("moovcom.apple.quicktime.content.identifier {id}");
            let len = (index.len() as u32 + 4).to_be_bytes();
            fs::write(&mov, [&len[..], index.as_bytes()].concat()).unwrap();
            assert_eq!(copy(state, &[&jpg], request).unwrap(), [jpg.to_string_lossy(), mov.to_string_lossy()]);
        });
    }

    #[test]
    fn reject_changed_selections_missing_pairs_and_unrelated_paths_as_a_whole() {
        folder(|state, dir| {
            let (jpg, raw, other) = (dir.join("a.jpg"), dir.join("a.NEF"), dir.join("other.NEF"));
            fs::write(&jpg, b"data").unwrap();
            fs::write(&other, b"data").unwrap();
            let request = |p: &Path| json!({ "items": [{ "id": jpg, "paths": [jpg, p] }], "pair": true });
            assert!(copy(state, &[&jpg], request(&raw)).is_err());
            assert!(copy(state, &[&jpg], request(&other)).is_err());
            assert!(copy(state, &[&other], request(&other)).is_err());
            assert!(copy(state, &[&jpg, &other], request(&raw)).is_err());
            fs::create_dir(dir.join("a.xmp")).unwrap();
            assert!(copy(state, &[&jpg], json!({ "items": [{ "id": jpg, "paths": [jpg] }], "xmp": true })).is_err());
            assert!(checked_photo(state, &dir.join("../a.jpg").to_string_lossy()).is_err());
        });
    }

    #[cfg(unix)]
    #[test]
    fn links_at_either_level_are_rejected() {
        folder(|state, dir| {
            let jpg = dir.join("a.jpg");
            fs::write(&jpg, b"data").unwrap();
            std::os::unix::fs::symlink(&jpg, dir.join("a.xmp")).unwrap();
            std::os::unix::fs::symlink(dir, dir.join("alias")).unwrap();
            assert!(copy(state, &[&jpg], json!({ "items": [{ "id": jpg, "paths": [jpg] }], "xmp": true })).is_err());
            assert!(checked_photo(state, &dir.join("alias/a.jpg").to_string_lossy()).is_err());
            let other = dir.join("A.NEF");
            fs::write(&other, b"data").unwrap();
            let items = json!([{ "id": other, "paths": [other, jpg] }]);
            assert!(copy(state, &[&other], json!({ "items": items, "pair": true })).is_ok());
            assert!(copy(state, &[&other], json!({ "items": items, "pair": true, "xmp": true })).is_err());
        });
    }

    #[test]
    fn rendering_must_not_publish_replaced_or_missing_attachments() {
        folder(|state, dir| {
            let files = ["a.jpg", "a.NEF", "a.MOV", "a.xmp"].map(|name| dir.join(name).to_string_lossy().into_owned());
            for file in &files {
                fs::write(file, b"original").unwrap();
            }
            for file in &files {
                let before = snapshot(state, &files).unwrap();
                assert!(before == snapshot(state, &files).unwrap());
                fs::remove_file(file).unwrap();
                assert!(snapshot(state, &files).is_err());
                fs::write(file, b"changed").unwrap();
                assert!(before != snapshot(state, &files).unwrap());
            }
        });
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_the_unchanged_original_is_still_a_replacement() {
        folder(|state, dir| {
            let source = dir.join("source");
            let moved = dir.join("moved");
            fs::create_dir(&source).unwrap();
            fs::write(source.join("a.xmp"), b"original").unwrap();
            let names = [source.join("a.xmp").to_string_lossy().into_owned()];
            snapshot(state, &names).unwrap();
            fs::rename(&source, &moved).unwrap();
            std::os::unix::fs::symlink(&moved, &source).unwrap();
            assert!(snapshot(state, &names).is_err());
            fs::remove_file(&source).unwrap();
            fs::create_dir(&source).unwrap();
            std::os::unix::fs::symlink(moved.join("a.xmp"), &names[0]).unwrap();
            assert!(snapshot(state, &names).is_err());
        });
    }
}
