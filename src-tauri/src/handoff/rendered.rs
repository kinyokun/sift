//! Most clipboard image formats hold one bitmap. For a selection, hand out
//! files whose lifetime extends past the pasteboard write and even app exit.

use crate::{commands, protocol, state::AppState};
use sift_core::preview;
use std::collections::HashSet;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

const CACHE: &str = "clipboard-v1";
const INDEX: &str = ".sift-clipboard";
pub(super) const MAX_SHOTS: usize = 100;
const MAX_BYTES: usize = 1 << 30;
const LIFETIME: Duration = Duration::from_secs(24 * 60 * 60);
// Keep the previous copy briefly available to a paste still in progress.
const PREVIOUS: usize = 1;
static RENDER: Mutex<()> = Mutex::new(());

#[derive(serde::Deserialize)]
pub struct Shot {
    pub path: String,
    #[serde(default)]
    pub turn: u8,
    pub look: Option<String>,
    pub ev: Option<f32>,
    pub curve: Option<String>,
    pub crop: Option<commands::Crop>,
}

impl Shot {
    fn checked_crop(&self) -> Result<Option<([f32; 4], f32)>, String> {
        let Some(crop) = self.crop.as_ref() else { return Ok(None) };
        let (rect @ [x, y, w, h], angle) = commands::crop_parts(crop).ok_or("Invalid crop dimensions")?;
        // A malformed shared edit must not turn into a full-frame copy.
        if !angle.is_finite() || !(x.is_finite() && y.is_finite() && w > 0.0 && w <= 1.0 && h > 0.0 && h <= 1.0) {
            return Err("Invalid crop dimensions".into());
        }
        Ok(Some((rect, angle)))
    }

    /// The same full-size picture for single-image and file-list copies.
    pub(super) fn pixels(&self, state: &AppState, path: &Path) -> Result<image::RgbImage, String> {
        let crop = self.checked_crop()?;
        let look = self.look.as_deref();
        let tone = protocol::Tone::new(self.ev.unwrap_or(0.0), self.curve.as_deref());
        let img = if look.is_some_and(|l| !l.is_empty()) || !tone.is_plain() {
            protocol::look_pixels_ev(state, path, look, &tone, 0)?
        } else {
            protocol::pixels(state, path, u32::MAX).map_err(|e| e.to_string())?
        };
        Ok(commands::shaped(img, self.turn, crop))
    }
}

/// Nothing is published until every picture has succeeded. Dropping an
/// uncommitted batch also rolls back a failed system clipboard write.
pub(super) struct Batch {
    dir: PathBuf,
    files: Vec<String>,
    kept: bool,
    // Serialise through publication so pruning cannot race another render.
    _guard: MutexGuard<'static, ()>,
}

impl Batch {
    pub(super) fn files(&self) -> &[String] {
        &self.files
    }

    pub(super) fn keep(mut self) {
        self.kept = true;
        if let Some(root) = self.dir.parent() {
            prune_old(root, Some(&self.dir), SystemTime::now());
        }
    }
}

impl Drop for Batch {
    fn drop(&mut self) {
        if !self.kept && self.dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            for file in &self.files {
                let _ = fs::remove_file(file);
            }
            let _ = fs::remove_file(self.dir.join(INDEX));
            let _ = fs::remove_dir(&self.dir);
        }
    }
}

/// `originals` are prevalidated by the caller. Reserve their names for a
/// mixed paste, but never write into their folders or include them here.
pub(super) fn prepare(state: &AppState, shots: &[Shot], originals: &[String]) -> Result<Batch, String> {
    prepare_with_limit(state, shots, originals, MAX_BYTES)
}

fn prepare_with_limit(state: &AppState, shots: &[Shot], originals: &[String], mut left: usize) -> Result<Batch, String> {
    if shots.is_empty() {
        return Err("No photos selected".into());
    }
    if shots.len() > MAX_SHOTS {
        return Err("copyTooMany".into());
    }
    let mut paths = Vec::with_capacity(shots.len());
    for shot in shots {
        let path = super::companions::checked_photo(state, &shot.path)?;
        shot.checked_crop()?;
        paths.push(path);
    }

    let guard = RENDER.lock().unwrap_or_else(|e| e.into_inner());
    let root = state.cache_dir.join(CACHE);
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.recursive(true).create(&root).map_err(|e| e.to_string())?;
    if !root.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Err("Invalid clipboard cache".into());
    }
    let dir = root.join(format!("{:032x}", rand::random::<u128>()));
    dir.to_str().ok_or("Invalid clipboard path")?;
    builder.recursive(false).create(&dir).map_err(|e| e.to_string())?;
    let mut batch = Batch { dir, files: Vec::with_capacity(shots.len()), kept: false, _guard: guard };
    let mut index = fs::File::create_new(batch.dir.join(INDEX)).map_err(|e| e.to_string())?;
    let mut taken: HashSet<_> = originals.iter().filter_map(|p| Path::new(p).file_name()?.to_str()).map(str::to_lowercase).collect();
    for (shot, src) in shots.iter().zip(paths) {
        // Encode directly from pixels, with no source EXIF, XMP or GPS.
        // Drop the full-size pixels before writing and starting the next shot.
        let jpeg = preview::encode_jpeg(&shot.pixels(state, &src)?, 95).map_err(|e| e.to_string())?;
        left = left.checked_sub(jpeg.len()).ok_or("copyTooLarge")?;
        let (name, mut file) = reserve(&batch.dir, &src, &mut taken).map_err(|e| e.to_string())?;
        let path = batch.dir.join(&name);
        batch.files.push(path.to_string_lossy().into_owned());
        file.write_all(&jpeg).map_err(|e| e.to_string())?;
        drop(file);
        let modified = path.symlink_metadata().and_then(|m| m.modified()).map_err(|e| e.to_string())?;
        let record = serde_json::to_vec(&(name, jpeg.len() as u64, modified)).map_err(|e| e.to_string())?;
        index.write_all(&record).map_err(|e| e.to_string())?;
    }
    Ok(batch)
}

fn reserve(dir: &Path, src: &Path, taken: &mut HashSet<String>) -> io::Result<(String, fs::File)> {
    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("Photo").trim_start_matches('.');
    // Leave room for the suffix and a sequence number, also on byte-limited volumes.
    let stem = &stem[..stem.floor_char_boundary(200)];
    let mut n = 0;
    loop {
        n += 1;
        let name = if n == 1 { format!("{stem}_edited.jpg") } else { format!("{stem}_edited_{n}.jpg") };
        if !taken.insert(name.to_lowercase()) {
            continue;
        }
        match fs::File::create_new(dir.join(&name)) {
            Ok(file) => return Ok((name, file)),
            // The volume may also equate different Unicode normalisations.
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
}

pub(crate) fn prune(cache_dir: &Path) {
    let _guard = RENDER.lock().unwrap_or_else(|e| e.into_inner());
    prune_old(&cache_dir.join(CACHE), None, SystemTime::now());
}

fn prune_old(root: &Path, published: Option<&Path>, now: SystemTime) {
    if !root.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else { return };
    let mut batches = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        if !name.to_str().is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())) {
            continue;
        }
        let path = entry.path();
        if Some(path.as_path()) == published || !entry.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        let Ok(meta) = path.join(INDEX).symlink_metadata() else { continue };
        if meta.is_file() && meta.len() <= 128 * 1024 {
            if let Ok(modified) = meta.modified() {
                batches.push((modified, path));
            }
        }
    }
    batches.sort_unstable_by_key(|(modified, _)| std::cmp::Reverse(*modified));
    for (index, (modified, path)) in batches.into_iter().enumerate() {
        if now.duration_since(modified).is_ok_and(|age| age >= LIFETIME) || (published.is_some() && index >= PREVIOUS) {
            let _ = remove_batch(&path);
        }
    }
}

/// Even inside a batch, leave unknown and subsequently edited files alone.
fn remove_batch(dir: &Path) -> io::Result<()> {
    let index = dir.join(INDEX);
    let bytes = fs::read(&index)?;
    for record in serde_json::Deserializer::from_slice(&bytes).into_iter::<(String, u64, SystemTime)>() {
        let (name, len, modified) = record?;
        if !name.ends_with(".jpg") || Path::new(&name).file_name().is_none_or(|part| part != name.as_str()) {
            continue;
        }
        let path = dir.join(name);
        if let Ok(m) = path.symlink_metadata() {
            if m.is_file() && m.len() == len && m.modified()? == modified {
                fs::remove_file(path)?;
            }
        }
    }
    fs::remove_file(index)?;
    fs::remove_dir(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Photos {
        root: PathBuf,
        state: AppState,
    }

    impl Photos {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("sift-clipboard-{}", rand::random::<u64>()));
            fs::create_dir(&root).unwrap();
            let state = AppState::new(root.join("cache"), root.join("data"));
            fs::create_dir(root.join("in")).unwrap();
            state.allow(&root.join("in"));
            Self { root, state }
        }

        fn shot(&self, name: &str) -> Shot {
            let path = self.root.join("in").join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            let rgb = image::RgbImage::from_fn(64, 32, |x, y| image::Rgb([x as u8 * 4, y as u8 * 8, 77]));
            let jpeg = preview::encode_jpeg(&rgb, 94).unwrap();
            let xmp = b"http://ns.adobe.com/xap/1.0/\0<GPS>private</GPS>";
            let mut bytes = vec![0xff, 0xd8, 0xff, 0xe1];
            bytes.extend_from_slice(&((xmp.len() + 2) as u16).to_be_bytes());
            bytes.extend_from_slice(xmp);
            bytes.extend_from_slice(&jpeg[2..]);
            fs::write(&path, bytes).unwrap();
            serde_json::from_value(serde_json::json!({"path": path})).unwrap()
        }
    }

    impl Drop for Photos {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.root).unwrap();
        }
    }

    #[test]
    fn invalid_shared_crop_never_falls_back_to_a_full_frame_copy() {
        let photos = Photos::new();
        let mut shot = photos.shot("private.jpg");
        for crop in [vec![0.1, 0.2], vec![0.0, 0.0, 25.0, 1.0, 1.0], vec![0.0, 0.0, 0.0, 0.0]] {
            shot.crop = Some(crop);
            assert!(shot.pixels(&photos.state, Path::new(&shot.path)).is_err());
            assert!(prepare(&photos.state, std::slice::from_ref(&shot), &[]).is_err());
        }
    }

    #[test]
    fn edited_selection_has_full_size_pixels_unique_names_and_no_source_metadata() {
        let photos = Photos::new();
        let state = &photos.state;
        let mut first = photos.shot("a/图.JPG");
        let second = photos.shot("b/图.jpg");
        let reserved = photos.shot("图_EDITED.JPG");
        let original = fs::read(&first.path).unwrap();
        let cube = b"LUT_3D_SIZE 2\n0 0 0\n0.5 0 0\n0 0.5 0\n0.5 0.5 0\n0 0 0.5\n0.5 0 0.5\n0 0.5 0.5\n0.5 0.5 0.5";
        fs::create_dir_all(state.looks_dir()).unwrap();
        fs::write(state.looks_dir().join("dim.cube"), cube).unwrap();
        first.look = Some("dim.cube".into());
        first.turn = 1;
        first.crop = Some(vec![0.25, 0.0, 0.5, 1.0, 0.0]);
        first.ev = Some(0.6);
        first.curve = Some("0,0,128,155,255,255".into());

        let tone = protocol::Tone::new(0.6, first.curve.as_deref());
        let rendered = protocol::look_pixels_ev(state, Path::new(&first.path), Some("dim.cube"), &tone, 0).unwrap();
        let expected = commands::shaped(rendered, 1, Some(([0.25, 0.0, 0.5, 1.0], 0.0)));
        assert_eq!(expected.dimensions(), (16, 64));
        let shots = [first, second];
        let batch = prepare(state, &shots, std::slice::from_ref(&reserved.path)).unwrap();
        assert_eq!(batch.files().len(), 2);
        assert!(batch.files()[0].ends_with("图_edited_2.jpg"));
        assert!(batch.files()[1].ends_with("图_edited_3.jpg"));
        let first = fs::read(&batch.files()[0]).unwrap();
        let second = fs::read(&batch.files()[1]).unwrap();
        assert_eq!(first, preview::encode_jpeg(&expected, 95).unwrap());
        assert_eq!(preview::decode_jpeg(&second, u32::MAX).unwrap().dimensions(), (64, 32));
        for jpeg in [first, second] {
            assert!(!jpeg.windows(7).any(|w| w == b"private"));
        }
        assert_eq!(fs::read(&shots[0].path).unwrap(), original);
        assert_eq!(fs::read(&reserved.path).unwrap(), original);
    }

    #[test]
    fn failures_restore_the_previous_batch_and_remove_partial_files() {
        let photos = Photos::new();
        let state = &photos.state;
        let shots = [photos.shot("a.jpg"), photos.shot("b.jpg")];
        let published = prepare(state, &shots, &[]).unwrap();
        let first = published.files()[0].clone();
        let size = fs::metadata(&first).unwrap().len() as usize;
        published.keep();
        // A failed clipboard write drops an otherwise complete batch.
        drop(prepare(state, &shots, &[]).unwrap());
        assert_eq!(prepare_with_limit(state, &shots, &[], size).err().as_deref(), Some("copyTooLarge"));
        fs::write(&shots[1].path, b"broken").unwrap();
        assert!(prepare(state, &shots, &[]).is_err());
        assert!(Path::new(&first).is_file());
        assert_eq!(fs::read_dir(state.cache_dir.join(CACHE)).unwrap().count(), 1);
    }

    #[test]
    fn preflight_checks_the_whole_selection_before_creating_output() {
        let photos = Photos::new();
        let state = &photos.state;
        let mut shots = [photos.shot("a.jpg"), photos.shot("b.jpg")];
        let too_many: Vec<Shot> =
            (0..=MAX_SHOTS).map(|_| serde_json::from_value(serde_json::json!({"path": shots[0].path})).unwrap()).collect();
        assert_eq!(prepare(state, &too_many, &[]).err().as_deref(), Some("copyTooMany"));
        assert!(prepare(state, &[], &[]).is_err());
        shots[1].crop = Some(vec![0.0, 0.0, 1e8, 1e8, 5.0]);
        assert!(prepare(state, &shots, &[]).is_err());
        shots[1].crop = None;
        shots[1].path = photos.root.join("outside.jpg").to_string_lossy().into_owned();
        fs::copy(&shots[0].path, &shots[1].path).unwrap();
        assert!(prepare(state, &shots, &[]).is_err());
        assert!(!state.cache_dir.join(CACHE).exists());
    }

    #[test]
    fn pruning_removes_only_unchanged_outputs_from_a_recorded_batch() {
        let photos = Photos::new();
        let state = &photos.state;
        let shots = [photos.shot("a.jpg"), photos.shot("b.jpg")];
        let publish = || {
            let batch = prepare(state, &shots, &[]).unwrap();
            let dir = batch.dir.clone();
            batch.keep();
            dir
        };
        let first = publish();
        let foreign = first.join("other_edited.jpg");
        fs::write(&foreign, b"unrelated").unwrap();
        fs::write(first.join("b_edited.jpg"), b"changed").unwrap();
        let second = publish();
        assert!(first.join("a_edited.jpg").is_file());
        let third = publish();
        assert_eq!([&first, &second, &third].iter().filter(|d| d.join("a_edited.jpg").is_file()).count(), 2);
        let cache = state.cache_dir.join(CACHE);
        let lookalike = cache.join("f".repeat(32));
        fs::create_dir(&lookalike).unwrap();
        fs::write(lookalike.join("a_edited.jpg"), b"unrelated").unwrap();
        prune_old(&cache, None, SystemTime::now() + LIFETIME);
        assert!(lookalike.join("a_edited.jpg").is_file());
        assert!(!first.join("a_edited.jpg").exists());
        assert_eq!(fs::read(foreign).unwrap(), b"unrelated");
        assert_eq!(fs::read(first.join("b_edited.jpg")).unwrap(), b"changed");
        assert!(!second.exists() && !third.exists());
    }
}
