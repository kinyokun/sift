//! What the grid sorts, filters and stacks by ([`meta::Brief`]), for many
//! files at once. On a network share reading a file costs round trips, not
//! work, so files are read by many threads at once; and what was read is
//! kept on disk per folder in a compact binary append-only log, so a folder
//! opened again is laid out at once and incremental updates never rewrite the
//! whole folder index.

use crate::state::{path_hash, AppState, FileStamp};
use sift_core::hdr::Hdr;
use sift_core::io::Src;
use sift_core::{meta, nksc, rating, sidecar, stack};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

/// Files read at once. Each read waits on the disk or the network far longer
/// than it computes, so this is larger than core count while bounded enough not
/// to thrash NAS spinning disks or starve foreground image loads.
pub const READERS: usize = 32;
/// Gentle concurrency for post-open background XMP/sidecar refreshes so they
/// never compete with visible grid or filmstrip thumbnail decodes over SMB.
pub const BG_READERS: usize = 6;

/// Bump when what is kept changes, so what was kept earlier is read again.
const KIND: &str = "briefs5";
const MAGIC: &[u8; 8] = b"SFTB\x04\x00\x00\x00";

/// Size and modification time (nanoseconds) of a file.
type Stamp = (u64, u64);

fn stamp(m: &fs::Metadata) -> Stamp {
    let t = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos() as u64);
    (m.len(), t)
}

/// A brief as kept. Stars, color labels, and keywords are read again from
/// `places` / sidecar when the file is opened; what is stored here lets the
/// folder lay out and filter immediately.
#[derive(Clone, Debug, PartialEq)]
struct Entry {
    file: Stamp,
    rating: u8,
    date: Option<String>,
    hdr: Option<Hdr>,
    camera: Option<String>,
    serial: Option<String>,
    lens: Option<String>,
    focal: Option<f32>,
    flag: Option<i8>,
    subjects: Vec<String>,
    motion_photo: bool,
    series: stack::Hint,
    places: rating::Places,
}

impl Entry {
    fn from_brief(file: Stamp, b: &meta::Brief) -> Entry {
        Entry {
            file,
            rating: b.rating,
            date: b.date.clone(),
            hdr: b.hdr,
            camera: b.camera.clone(),
            serial: b.serial.clone(),
            lens: b.lens.clone(),
            focal: b.focal,
            flag: b.flag,
            subjects: b.subjects.clone(),
            motion_photo: b.motion_photo,
            series: b.series.clone(),
            places: b.places,
        }
    }

    fn brief(&self) -> meta::Brief {
        meta::Brief {
            rating: self.rating,
            date: self.date.clone(),
            hdr: self.hdr,
            camera: self.camera.clone(),
            serial: self.serial.clone(),
            lens: self.lens.clone(),
            focal: self.focal,
            flag: self.flag,
            subjects: self.subjects.clone(),
            motion_photo: self.motion_photo,
            series: self.series.clone(),
            places: self.places,
        }
    }
}

#[derive(Default, Clone)]
struct FolderCache {
    entries: HashMap<String, Entry>,
    /// Total records currently in the on-disk binary log (triggers compaction when > 2x unique keys).
    disk_records: usize,
}

/// Briefs kept by folder, then by file name; loaded from disk the first time a folder is asked about.
#[derive(Default)]
pub struct Kept(Mutex<HashMap<PathBuf, FolderCache>>);

impl Kept {
    pub fn clear(&self) {
        self.0.lock().unwrap().clear();
    }

    /// Returns the cached HDR kind of `path` if its folder brief is already in memory,
    /// avoiding a redundant file open on every `sift://screen` / `sift://full` request.
    pub fn known_hdr(&self, path: &Path) -> Option<Option<Hdr>> {
        let (dir, name) = split(path)?;
        let map = self.0.lock().unwrap();
        map.get(dir)?.entries.get(&name).map(|e| e.hdr)
    }
}

fn kept_file(cache_dir: &Path, dir: &Path) -> PathBuf {
    cache_dir.join(KIND).join(format!("{}.bin", path_hash(dir)))
}

// --- Compact binary codec (no extra crate dependency) ---

fn put_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn put_u64(out: &mut Vec<u8>, v: u64) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn put_str(out: &mut Vec<u8>, s: &str) {
    put_u32(out, s.len() as u32);
    out.extend_from_slice(s.as_bytes());
}

fn put_opt_str(out: &mut Vec<u8>, s: &Option<String>) {
    match s {
        Some(v) => {
            out.push(1);
            put_str(out, v);
        }
        None => out.push(0),
    }
}

fn put_opt_u32(out: &mut Vec<u8>, v: Option<u32>) {
    match v {
        Some(x) => {
            out.push(1);
            put_u32(out, x);
        }
        None => out.push(0),
    }
}

fn put_opt_i64(out: &mut Vec<u8>, v: Option<i64>) {
    match v {
        Some(x) => {
            out.push(1);
            out.extend_from_slice(&x.to_le_bytes());
        }
        None => out.push(0),
    }
}

fn put_opt_f32(out: &mut Vec<u8>, v: Option<f32>) {
    match v {
        Some(x) => {
            out.push(1);
            out.extend_from_slice(&x.to_le_bytes());
        }
        None => out.push(0),
    }
}

fn encode_record(name: &str, e: &Entry, out: &mut Vec<u8>) {
    let mut rec = Vec::with_capacity(96);
    put_str(&mut rec, name);
    put_u64(&mut rec, e.file.0);
    put_u64(&mut rec, e.file.1);
    rec.push(e.rating);
    put_opt_str(&mut rec, &e.date);
    rec.push(match e.hdr {
        None => 0,
        Some(Hdr::Pq) => 1,
        Some(Hdr::Hlg) => 2,
        Some(Hdr::GainMap) => 3,
    });
    put_opt_str(&mut rec, &e.camera);
    put_opt_str(&mut rec, &e.serial);
    put_opt_str(&mut rec, &e.lens);
    put_opt_f32(&mut rec, e.focal);
    rec.push(match e.flag {
        None => 0,
        Some(1) => 1,
        Some(-1) => 2,
        Some(0) => 3,
        Some(_) => 0,
    });
    put_u32(&mut rec, e.subjects.len() as u32);
    for s in &e.subjects {
        put_str(&mut rec, s);
    }
    // stack::Hint
    put_opt_str(&mut rec, &e.series.camera);
    put_opt_i64(&mut rec, e.series.time_ms);
    put_opt_u32(&mut rec, e.series.series);
    put_opt_u32(&mut rec, e.series.seq);
    rec.push(u8::from(e.series.pixel_shift));
    rec.push(u8::from(e.series.bracket));
    rec.push(u8::from(e.series.merged));
    rec.push(match e.series.continuous {
        None => 0,
        Some(false) => 1,
        Some(true) => 2,
    });
    put_opt_u32(&mut rec, e.series.number);
    // rating::Places
    let (jpeg, xmp, sony) = e.places.raw();
    rec.push(u8::from(jpeg));
    match xmp {
        Some((pos, len)) => {
            rec.push(1);
            put_u64(&mut rec, pos);
            put_u64(&mut rec, len as u64);
        }
        None => rec.push(0),
    }
    match sony {
        Some((pos, le)) => {
            rec.push(1);
            put_u64(&mut rec, pos);
            rec.push(u8::from(le));
        }
        None => rec.push(0),
    }
    // Optional trailing byte (backwards-compatible with earlier briefs4 records).
    rec.push(u8::from(e.motion_photo));
    put_u32(out, rec.len() as u32);
    out.extend_from_slice(&rec);
}

struct Reader<'a> {
    buf: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let end = self.at.checked_add(n)?;
        let slice = self.buf.get(self.at..end)?;
        self.at = end;
        Some(slice)
    }
    fn u8(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }
    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
    fn u64(&mut self) -> Option<u64> {
        Some(u64::from_le_bytes(self.take(8)?.try_into().ok()?))
    }
    fn i64(&mut self) -> Option<i64> {
        Some(i64::from_le_bytes(self.take(8)?.try_into().ok()?))
    }
    fn f32(&mut self) -> Option<f32> {
        Some(f32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
    fn str(&mut self) -> Option<String> {
        let len = self.u32()? as usize;
        std::str::from_utf8(self.take(len)?).ok().map(str::to_string)
    }
    fn opt_str(&mut self) -> Option<Option<String>> {
        match self.u8()? {
            0 => Some(None),
            1 => Some(Some(self.str()?)),
            _ => None,
        }
    }
    fn opt_u32(&mut self) -> Option<Option<u32>> {
        match self.u8()? {
            0 => Some(None),
            1 => Some(Some(self.u32()?)),
            _ => None,
        }
    }
    fn opt_i64(&mut self) -> Option<Option<i64>> {
        match self.u8()? {
            0 => Some(None),
            1 => Some(Some(self.i64()?)),
            _ => None,
        }
    }
    fn opt_f32(&mut self) -> Option<Option<f32>> {
        match self.u8()? {
            0 => Some(None),
            1 => Some(Some(self.f32()?)),
            _ => None,
        }
    }
}

fn decode_record(buf: &[u8]) -> Option<(String, Entry)> {
    let mut r = Reader { buf, at: 0 };
    let name = r.str()?;
    let file = (r.u64()?, r.u64()?);
    let rating = r.u8()?;
    let date = r.opt_str()?;
    let hdr = match r.u8()? {
        0 => None,
        1 => Some(Hdr::Pq),
        2 => Some(Hdr::Hlg),
        3 => Some(Hdr::GainMap),
        _ => return None,
    };
    let camera = r.opt_str()?;
    let serial = r.opt_str()?;
    let lens = r.opt_str()?;
    let focal = r.opt_f32()?;
    let flag = match r.u8()? {
        0 => None,
        1 => Some(1),
        2 => Some(-1),
        3 => Some(0),
        _ => return None,
    };
    let subj_len = r.u32()? as usize;
    if subj_len > 4096 {
        return None;
    }
    let mut subjects = Vec::with_capacity(subj_len);
    for _ in 0..subj_len {
        subjects.push(r.str()?);
    }
    let series_camera = r.opt_str()?;
    let time_ms = r.opt_i64()?;
    let series_id = r.opt_u32()?;
    let seq = r.opt_u32()?;
    let pixel_shift = r.u8()? != 0;
    let bracket = r.u8()? != 0;
    let merged = r.u8()? != 0;
    let continuous = match r.u8()? {
        0 => None,
        1 => Some(false),
        2 => Some(true),
        _ => return None,
    };
    let number = r.opt_u32()?;
    let series = stack::Hint { camera: series_camera, time_ms, series: series_id, seq, pixel_shift, bracket, merged, continuous, number };
    let jpeg = r.u8()? != 0;
    let xmp = match r.u8()? {
        0 => None,
        1 => Some((r.u64()?, r.u64()? as usize)),
        _ => return None,
    };
    let sony = match r.u8()? {
        0 => None,
        1 => Some((r.u64()?, r.u8()? != 0)),
        _ => return None,
    };
    let places = rating::Places::from_raw(jpeg, xmp, sony);
    let motion_photo = r.u8().is_some_and(|v| v != 0);
    Some((name, Entry { file, rating, date, hdr, camera, serial, lens, focal, flag, subjects, motion_photo, series, places }))
}

fn load_folder(file: &Path) -> FolderCache {
    let Ok(bytes) = fs::read(file) else { return FolderCache::default() };
    if bytes.len() < MAGIC.len() || &bytes[..MAGIC.len()] != MAGIC {
        return FolderCache::default();
    }
    let mut at = MAGIC.len();
    let mut entries = HashMap::new();
    let mut disk_records = 0usize;
    while at + 4 <= bytes.len() {
        let len = u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
        at += 4;
        if at + len > bytes.len() {
            break;
        }
        if let Some((name, entry)) = decode_record(&bytes[at..at + len]) {
            entries.insert(name, entry);
            disk_records += 1;
        } else {
            break;
        }
        at += len;
    }
    FolderCache { entries, disk_records }
}

fn write_compacted(file: &Path, folder: &mut FolderCache) {
    let mut out = Vec::with_capacity(MAGIC.len() + folder.entries.len() * 96);
    out.extend_from_slice(MAGIC);
    for (name, entry) in &folder.entries {
        encode_record(name, entry, &mut out);
    }
    crate::state::put_whole(file, &out);
    folder.disk_records = folder.entries.len();
}

fn persist_changes(file: &Path, folder: &mut FolderCache, delta: &[(String, Entry)]) {
    let should_compact = !file.is_file() || folder.disk_records + delta.len() > folder.entries.len() * 2 + 64;
    if should_compact {
        write_compacted(file, folder);
        return;
    }
    let mut chunk = Vec::with_capacity(delta.len() * 96);
    for (name, entry) in delta {
        encode_record(name, entry, &mut chunk);
    }
    if let Some(dir) = file.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let appended = OpenOptions::new().append(true).open(file).and_then(|mut f| f.write_all(&chunk)).is_ok();
    if appended {
        folder.disk_records += delta.len();
    } else {
        write_compacted(file, folder);
    }
}

/// What sits beside the photos of one folder: Nikon's sidecars, Capture One
/// `.cos`, DxO `.dop`, and `.xmp` files, from one listing of `dir`.
struct Beside {
    nksc: Option<nksc::Sidecars>,
    sidecars: sidecar::Sidecars,
    /// `.xmp` files by name.
    xmp: HashMap<String, PathBuf>,
}

impl Beside {
    fn of(dir: &Path) -> Beside {
        let mut xmp = HashMap::new();
        let mut dop = HashMap::new();
        for e in fs::read_dir(dir).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if Path::new(&name).extension().is_some_and(|x| x.eq_ignore_ascii_case("xmp")) {
                xmp.insert(name, e.path());
            } else if let Some(photo) = name.to_lowercase().strip_suffix(".dop") {
                dop.insert(photo.to_string(), e.path());
            }
        }
        Beside { nksc: nksc::Sidecars::of(dir), sidecars: sidecar::Sidecars::of(dir, dop), xmp }
    }

    /// The `.xmp` sidecar of `photo`, as `rating::sidecar_path` finds it.
    fn sidecar(&self, photo: &Path) -> Option<&Path> {
        let stem = photo.file_stem()?.to_string_lossy();
        ["xmp", "XMP"].iter().find_map(|ext| self.xmp.get(&format!("{stem}.{ext}"))).map(PathBuf::as_path)
    }
}

/// Runs `f` on every item on up to `threads` threads, each taking the next
/// item when it is done, so a slow file holds up no others. Results in input order.
pub fn each<I: Sync, T: Send + Default>(items: &[I], threads: usize, f: impl Fn(&I) -> T + Sync) -> Vec<T> {
    let next = AtomicUsize::new(0);
    let done = Mutex::new(Vec::with_capacity(items.len()));
    std::thread::scope(|s| {
        for _ in 0..threads.clamp(1, items.len().max(1)) {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(item) = items.get(i) else { break };
                let out = f(item);
                done.lock().unwrap().push((i, out));
            });
        }
    });
    let mut out: Vec<T> = (0..items.len()).map(|_| T::default()).collect();
    for (i, v) in done.into_inner().unwrap() {
        out[i] = v;
    }
    out
}

/// The folders `files` are in, each once.
fn dirs_of(files: &[Option<PathBuf>]) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = files.iter().flatten().filter_map(|f| f.parent().map(Path::to_path_buf)).collect();
    dirs.sort();
    dirs.dedup();
    dirs
}

/// What is kept about the files of `dirs`, by folder.
fn known_of(state: &AppState, dirs: &[PathBuf]) -> HashMap<PathBuf, HashMap<String, Entry>> {
    let mut kept = state.briefs.0.lock().unwrap();
    dirs.iter()
        .map(|dir| {
            let folder = kept.entry(dir.clone()).or_insert_with(|| load_folder(&kept_file(&state.cache_dir, dir)));
            (dir.clone(), folder.entries.clone())
        })
        .collect()
}

fn split(f: &Path) -> Option<(&Path, String)> {
    Some((f.parent()?, f.file_name()?.to_string_lossy().into_owned()))
}

/// The series each file belongs to is kept for `stacks_of`, which needs the whole folder at once.
fn note_series<'a>(state: &AppState, read: impl Iterator<Item = (&'a String, &'a meta::Brief)>) {
    let mut series = state.series.lock().unwrap();
    if series.len() > 50_000 {
        series.clear();
    }
    for (path, brief) in read {
        series.insert(path.clone(), brief.series.clone());
    }
}

/// Briefs as they were read before, of the files that have not changed
/// since, without opening any: what a folder opened again is laid out by
/// at once, before [`briefs_of`] reads the stars/XMP again. `None` for a file
/// that has to be read.
///
/// Reuses `state.stat_cache` populated milliseconds earlier by `scan_folder`
/// so opening a cached NAS folder avoids repeating thousands of SMB `stat()` calls.
pub fn kept_of(state: &AppState, paths: &[String]) -> Vec<Option<meta::Brief>> {
    let files: Vec<Option<PathBuf>> = paths.iter().map(|p| state.check(p).ok()).collect();
    let known = known_of(state, &dirs_of(&files));

    // Fast path: match against in-memory `stat_cache` under a single read lock.
    let mut out: Vec<Option<meta::Brief>> = vec![None; files.len()];
    let mut need_stat: Vec<(usize, &Path, &Entry)> = Vec::new();
    {
        let stats = state.stat_cache.read().unwrap();
        for (i, f) in files.iter().enumerate() {
            let Some(f) = f.as_ref() else { continue };
            let Some((dir, name)) = split(f) else { continue };
            let Some(e) = known.get(dir).and_then(|k| k.get(&name)) else { continue };
            if let Some(cached) = stats.get(f) {
                if (cached.len, cached.mtime_ns as u64) == e.file {
                    let mut b = e.brief();
                    b.flag = None;
                    b.subjects.clear();
                    out[i] = Some(b);
                }
            } else {
                need_stat.push((i, f.as_path(), e));
            }
        }
    }

    // Fallback for files not yet in `stat_cache` (e.g. direct calls without prior `scan_folder`).
    if !need_stat.is_empty() {
        let fetched = each(&need_stat, READERS, |&(_, f, e)| {
            let md = fs::metadata(f).ok()?;
            state.remember_stat(f, FileStamp::from_meta(&md));
            (stamp(&md) == e.file).then(|| {
                let mut b = e.brief();
                b.flag = None;
                b.subjects.clear();
                b
            })
        });
        for ((i, _, _), brief) in need_stat.into_iter().zip(fetched) {
            out[i] = brief;
        }
    }

    note_series(state, paths.iter().zip(&out).filter_map(|(p, b)| Some((p, b.as_ref()?))));
    out
}

/// Rating, XMP label/tags, EXIF filter fields, and capture time for many files
/// at once, in input order. `fresh` reads every file whole again.
pub fn briefs_of(state: &AppState, paths: &[String], fresh: bool) -> Vec<meta::Brief> {
    briefs_of_with(state, paths, fresh, false)
}

/// Like [`briefs_of`], with optional `background` throttling so post-open XMP
/// re-checks yield to foreground image loads over slow network shares.
pub fn briefs_of_with(state: &AppState, paths: &[String], fresh: bool, background: bool) -> Vec<meta::Brief> {
    let files: Vec<Option<PathBuf>> = paths.iter().map(|p| state.check(p).ok()).collect();
    let dirs = dirs_of(&files);
    let threads = if background { BG_READERS } else { READERS };
    let beside: HashMap<&Path, Beside> = dirs.iter().map(PathBuf::as_path).zip(each(&dirs, threads, |d| Some(Beside::of(d)))).filter_map(|(d, b)| Some((d, b?))).collect();
    let known = known_of(state, &dirs);
    let read = each(&files, threads, |f| -> Option<(meta::Brief, Option<Entry>)> {
        if background {
            // Briefly yield when the user is actively loading visible thumbnails or viewer photos.
            for _ in 0..8 {
                if !state.images.has_pressure() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
        }
        let f = f.as_ref()?;
        let (dir, name) = split(f)?;
        let around = beside.get(dir)?;
        // The size and time come with opening the file, where asking for them costs a round trip of their own.
        let open = fs::File::open(f).ok()?;
        let md = open.metadata().ok()?;
        let file = stamp(&md);
        state.remember_stat(f, FileStamp::from_meta(&md));
        let src = Src::file(open, file.0);
        let sidecar = around.sidecar(f);
        let was = known.get(dir).and_then(|k| k.get(&name)).filter(|e| !fresh && e.file == file);
        let again = was.and_then(|e| Some((e, rating::read_xmp_at(&src, &e.places, sidecar)?)));
        let mut brief = match &again {
            Some((e, xmp)) => meta::Brief {
                rating: xmp.rating,
                flag: xmp.flag,
                subjects: xmp.subjects.clone(),
                ..e.brief()
            },
            None => meta::brief_beside(&src, f, sidecar),
        };
        // Stars given in Nikon's software are only in its sidecar, so they are the newer word.
        if let Some(given) = around.nksc.as_ref().and_then(|n| n.rating(f)) {
            brief.rating = given;
        } else if brief.rating == 0 {
            if let Some(given) = around.sidecars.rating(f) {
                brief.rating = given;
            }
        }
        let entry = match again {
            Some((e, _)) if e.rating == brief.rating && e.flag == brief.flag && e.subjects == brief.subjects => None,
            _ => Some(Entry::from_brief(file, &brief)),
        };
        Some((brief, entry))
    });
    let mut out = Vec::with_capacity(read.len());
    let mut changed: HashMap<PathBuf, Vec<(String, Entry)>> = HashMap::new();
    for (f, r) in files.iter().zip(read) {
        let (brief, entry) = r.unwrap_or_default();
        if let (Some((dir, name)), Some(e)) = (f.as_deref().and_then(split), entry) {
            changed.entry(dir.to_path_buf()).or_default().push((name, e));
        }
        out.push(brief);
    }
    if !changed.is_empty() {
        let mut kept = state.briefs.0.lock().unwrap();
        for (dir, entries) in changed {
            let folder = kept.entry(dir.clone()).or_default();
            for (name, e) in &entries {
                folder.entries.insert(name.clone(), e.clone());
            }
            persist_changes(&kept_file(&state.cache_dir, &dir), folder, &entries);
        }
    }
    note_series(state, paths.iter().zip(&out));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn brief(state: &AppState, file: &Path, fresh: bool) -> meta::Brief {
        briefs_of(state, &[file.to_string_lossy().into_owned()], fresh).remove(0)
    }

    #[test]
    fn what_is_kept_is_read_again_only_for_xmp_and_appends_incrementally() {
        let root = std::env::temp_dir().join(format!("sift-briefs-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (dir, cache) = (root.join("photos"), root.join("cache"));
        fs::create_dir_all(&dir).unwrap();
        let jpg = dir.join("a.jpg");
        let mut data = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut data).encode(&[128u8; 16 * 16 * 3], 16, 16, image::ExtendedColorType::Rgb8).unwrap();
        fs::write(&jpg, data).unwrap();
        let heic = dir.join("b.heic");
        fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("../crates/sift-core/assets/pq.heic"), &heic).unwrap();
        rating::write(&jpg, 2).unwrap();
        rating::write_flag(&jpg, 1).unwrap();
        rating::write_subjects(&jpg, &["人像".to_string()]).unwrap();
        let opened = || {
            let state = AppState::new(cache.clone(), root.join("data"));
            state.allow(&dir);
            state
        };

        let state = opened();
        let a0 = brief(&state, &jpg, false);
        let b0 = brief(&state, &heic, false);
        assert_eq!((a0.rating, a0.flag, a0.subjects.as_slice(), b0.hdr), (2, Some(1), &["人像".to_string()][..], Some(Hdr::Pq)));
        let kept = kept_file(&cache, &dir);
        assert!(kept.is_file());
        let len_after_initial = fs::metadata(&kept).unwrap().len();

        // Update rating in place (same file size & mtime); incremental append writes only the delta.
        let size = fs::metadata(&jpg).unwrap().len();
        rating::write(&jpg, 5).unwrap();
        rating::write(&heic, 3).unwrap();
        assert_eq!(fs::metadata(&jpg).unwrap().len(), size);
        let state = opened();
        let (a, b) = (brief(&state, &jpg, false), brief(&state, &heic, false));
        assert_eq!((a.rating, a.flag, a.subjects.as_slice(), b.rating, b.hdr), (5, Some(1), &["人像".to_string()][..], 3, Some(Hdr::Pq)));
        assert!(fs::metadata(&kept).unwrap().len() > len_after_initial, "incremental update should append to binary log");

        let state = opened();
        let paths = [&jpg, &heic, &dir.join("c.jpg")].map(|p| p.to_string_lossy().into_owned());
        let kept_list: Vec<_> = kept_of(&state, &paths).into_iter().map(|b| b.map(|b| (b.rating, b.flag, b.subjects.is_empty(), b.hdr))).collect();
        assert_eq!(kept_list, [Some((5, None, true, None)), Some((3, None, true, Some(Hdr::Pq))), None], "kept briefs return layout fields without stale XMP flags/tags");
        assert_eq!(brief(&state, &heic, true).hdr, Some(Hdr::Pq), "a refresh that was asked for reads the file whole");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn briefs_reads_and_syncs_capture_one_cos_and_dxo_dop_ratings() {
        let root = std::env::temp_dir().join(format!("sift-briefs-sidecars-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (dir, cache) = (root.join("photos"), root.join("cache"));
        let c1 = dir.join("CaptureOne/Settings160");
        fs::create_dir_all(&c1).unwrap();

        let mut jpg_bytes = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut jpg_bytes)
            .encode(&[128u8; 16 * 16 * 3], 16, 16, image::ExtendedColorType::Rgb8)
            .unwrap();
        let a = dir.join("a.jpg");
        let b = dir.join("b.jpg");
        fs::write(&a, &jpg_bytes).unwrap();
        fs::write(&b, &jpg_bytes).unwrap();
        fs::write(c1.join("a.jpg.cos"), "<IMG><VAR><MD><AL><E K=\"Rating\" V=\"4\" /></AL></MD></VAR></IMG>").unwrap();
        fs::write(dir.join("b.jpg.dop"), "Sidecar = {\n\tSource = {\n\t\tItems = {\n\t\t\t{\n\t\t\t\tRank = 2,\n\t\t\t},\n\t\t},\n\t},\n}\n").unwrap();

        let state = AppState::new(cache, root.join("data"));
        state.allow(&dir);
        assert_eq!(brief(&state, &a, false).rating, 4);
        assert_eq!(brief(&state, &b, false).rating, 2);

        // Writing a new rating updates embedded XMP AND syncs .cos / .dop sidecars.
        rating::write(&a, 5).unwrap();
        rating::write(&b, 0).unwrap();
        assert_eq!(sift_core::sidecar::read_rating(&a), Some(5));
        assert_eq!(sift_core::sidecar::read_rating(&b), None);
        assert_eq!(brief(&state, &a, false).rating, 5);
        assert_eq!(brief(&state, &b, false).rating, 0);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn each_keeps_the_order() {
        let items: Vec<u64> = (0..500).collect();
        let out = each(&items, 16, |&i| {
            std::thread::sleep(std::time::Duration::from_micros((500 - i) % 7 * 50));
            i * 2
        });
        assert_eq!(out, items.iter().map(|i| i * 2).collect::<Vec<_>>());
    }
}
