//! What the grid sorts, filters and stacks by ([`meta::Brief`]), for many
//! files at once. On a network share reading a file costs round trips, not
//! work, so files are read by many threads at once; and what was read is
//! kept on disk per folder in a compact binary append-only log, so a folder
//! opened again is laid out at once and incremental updates never rewrite the
//! whole folder index.

use crate::state::{path_hash, AppState, FileStamp};
use sift_core::hdr::Hdr;
use sift_core::io::Src;
use sift_core::{formats, meta, nksc, rating, sidecar, stack};
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::UNIX_EPOCH;

/// Files read at once. Each read waits on the disk or the network far longer
/// than it computes, so this is larger than core count while bounded enough not
/// to thrash NAS spinning disks or starve foreground image loads.
pub const READERS: usize = 32;
/// Gentle concurrency for post-open background XMP/sidecar refreshes so they
/// never compete with visible grid or filmstrip thumbnail decodes over SMB.
pub const BG_READERS: usize = 6;

/// Bump when what is kept changes, so what was kept earlier is read again.
const KIND: &str = "briefs6";
const MAGIC: &[u8; 8] = b"SFTB\x05\x00\x00\x00";

// Only HEIF records prior to primary-item / tile / HEVC colour detection
// need a new read. Keep the log and all other entries in place.
const HEIF_HDR_REV: u8 = 1;

fn is_heif(name: &str) -> bool {
    Path::new(name).extension().is_some_and(|ext| formats::HEIF_EXTS.iter().any(|e| ext.eq_ignore_ascii_case(e)))
}

/// Size and modification time (nanoseconds) of a file.
type Stamp = (u64, u64);

fn stamp(m: &fs::Metadata) -> Stamp {
    let t = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos() as u64);
    (m.len(), t)
}

#[derive(Debug, PartialEq, Clone, Copy, Default)]
struct Exposure {
    aperture: Option<f32>,
    shutter: Option<f64>,
    iso: Option<u32>,
}

/// A brief as kept. Stars, color labels, and keywords are read again from
/// `places` / sidecar when the file is opened; what is stored here lets the
/// folder lay out and filter immediately.
#[derive(Debug, PartialEq)]
struct Entry {
    file: Stamp,
    rating: u8,
    /// None when the result is independent of the RAW+JPEG pairing preference.
    rating_pair: Option<bool>,
    date: Option<String>,
    hdr: Option<Hdr>,
    camera: Option<String>,
    serial: Option<String>,
    lens: Option<String>,
    focal: Option<f32>,
    /// Absent only on older indexes. Keep their fast initial layout.
    exposure: Option<Exposure>,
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
            rating_pair: None,
            date: b.date.clone(),
            hdr: b.hdr,
            camera: b.camera.clone(),
            serial: b.serial.clone(),
            lens: b.lens.clone(),
            focal: b.focal,
            exposure: Some(Exposure { aperture: b.aperture, shutter: b.shutter, iso: b.iso }),
            flag: b.flag,
            subjects: b.subjects.clone(),
            motion_photo: b.motion_photo,
            series: b.series.clone(),
            places: b.places,
        }
    }

    // Layout never uses cached XMP flags and tags. A refresh fills these
    // from a fresh sidecar read, so neither path needs to clone old tags.
    fn layout(&self) -> meta::Brief {
        let exposure = self.exposure.unwrap_or_default();
        meta::Brief {
            rating: self.rating,
            date: self.date.clone(),
            hdr: self.hdr,
            camera: self.camera.clone(),
            serial: self.serial.clone(),
            lens: self.lens.clone(),
            focal: self.focal,
            aperture: exposure.aperture,
            shutter: exposure.shutter,
            iso: exposure.iso,
            flag: None,
            subjects: Vec::new(),
            motion_photo: self.motion_photo,
            series: self.series.clone(),
            places: self.places,
        }
    }
}

#[derive(Default)]
struct FolderCache {
    entries: RwLock<HashMap<String, Arc<Entry>>>,
    // Serializes appends and compaction for this folder only. Readers never
    // take this lock or wait on a write to disk.
    disk_records: Mutex<usize>,
}

#[derive(Default)]
struct Index {
    file: PathBuf,
    folder: OnceLock<FolderCache>,
    retired: AtomicBool,
    rating_revision: AtomicUsize,
}

impl Index {
    fn load(&self) -> &FolderCache {
        self.folder.get_or_init(|| load_folder(&self.file))
    }

    fn entry(&self, name: &str) -> Option<Arc<Entry>> {
        self.load().entries.read().unwrap().get(name).cloned()
    }
}

/// Briefs kept by folder, then by file name. Only folder handles are shared
/// under this lock. Loading a large log leaves other folders available.
#[derive(Default)]
pub struct Kept {
    indexes: Mutex<HashMap<PathBuf, Arc<Index>>>,
    /// A scan is in folder order. Only its last directory can straddle a
    /// batch boundary. Keep it until the next batch of that same scan.
    sidecars: Mutex<BTreeMap<u64, (PathBuf, Arc<Beside>)>>,
}

impl Kept {
    pub fn clear(&self) {
        self.sidecars.lock().unwrap().clear();
        let old = std::mem::take(&mut *self.indexes.lock().unwrap());
        // A background batch may still own a handle. Stop new writes from
        // those handles and finish any append before the caller clears disk.
        for index in old.into_values() {
            index.retired.store(true, Ordering::Release);
            if let Some(folder) = index.folder.get() {
                drop(folder.disk_records.lock().unwrap());
            }
        }
    }

    fn index(&self, cache_dir: &Path, dir: &Path) -> Arc<Index> {
        let mut kept = self.indexes.lock().unwrap();
        if let Some(index) = kept.get(dir) {
            return Arc::clone(index);
        }
        let index = Arc::new(Index { file: kept_file(cache_dir, dir), ..Default::default() });
        kept.insert(dir.to_path_buf(), Arc::clone(&index));
        index
    }

    /// Returns the cached HDR kind of `path` if its folder brief is already in memory,
    /// avoiding a redundant file open on every `sift://screen` / `sift://full` request.
    pub fn known_hdr(&self, path: &Path) -> Option<Option<Hdr>> {
        let (dir, name) = split(path)?;
        let index = self.indexes.lock().unwrap().get(dir).cloned()?;
        let entries = index.folder.get()?.entries.read().unwrap();
        entries.get(name.as_ref()).map(|e| e.hdr)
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

fn encode_record(name: &str, e: &Entry, rec: &mut Vec<u8>) {
    // Reserve the length word and fill it in once all fields have been
    // appended. A compaction needs only the output buffer, not one per row.
    let start = rec.len();
    put_u32(rec, 0);
    put_str(rec, name);
    put_u64(rec, e.file.0);
    put_u64(rec, e.file.1);
    rec.push(e.rating);
    put_opt_str(rec, &e.date);
    rec.push(match e.hdr {
        None => 0,
        Some(Hdr::Pq) => 1,
        Some(Hdr::Hlg) => 2,
        Some(Hdr::GainMap) => 3,
    });
    put_opt_str(rec, &e.camera);
    put_opt_str(rec, &e.serial);
    put_opt_str(rec, &e.lens);
    put_opt_f32(rec, e.focal);
    rec.push(match e.flag {
        None => 0,
        Some(1) => 1,
        Some(-1) => 2,
        Some(0) => 3,
        Some(_) => 0,
    });
    put_u32(rec, e.subjects.len() as u32);
    for s in &e.subjects {
        put_str(rec, s);
    }
    // stack::Hint
    put_opt_str(rec, &e.series.camera);
    put_opt_i64(rec, e.series.time_ms);
    rec.push(u8::from(e.series.has_subsec));
    put_opt_u32(rec, e.series.series);
    put_opt_u32(rec, e.series.seq);
    rec.push(u8::from(e.series.pixel_shift));
    rec.push(u8::from(e.series.bracket));
    rec.push(u8::from(e.series.merged));
    rec.push(match e.series.continuous {
        None => 0,
        Some(false) => 1,
        Some(true) => 2,
    });
    put_opt_u32(rec, e.series.number);
    // rating::Places
    let (jpeg, xmp, sony) = e.places.raw();
    rec.push(u8::from(jpeg));
    match xmp {
        Some((pos, len)) => {
            rec.push(1);
            put_u64(rec, pos);
            put_u64(rec, len as u64);
        }
        None => rec.push(0),
    }
    match sony {
        Some((pos, le)) => {
            rec.push(1);
            put_u64(rec, pos);
            rec.push(u8::from(le));
        }
        None => rec.push(0),
    }
    // Optional trailing byte (backwards-compatible with earlier briefs4 records).
    rec.push(u8::from(e.motion_photo));
    if is_heif(name) {
        rec.push(HEIF_HDR_REV);
    }
    if let Some(ex) = e.exposure {
        put_opt_f32(rec, ex.aperture);
        put_u64(rec, ex.shutter.unwrap_or_default().to_bits());
        put_opt_u32(rec, ex.iso);
        // Older readers stop at the exposure. Older records always used the
        // paired Nikon fallback, even when the grid showed separate files.
        rec.push(match e.rating_pair { None => 0, Some(true) => 1, Some(false) => 2 });
    }
    let len = (rec.len() - start - 4) as u32;
    rec[start..start + 4].copy_from_slice(&len.to_le_bytes());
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

// A stale HEIF entry is a cache miss, not a broken record. Continue
// scanning so newer appends and unrelated photos stay available.
fn decode_record(buf: &[u8]) -> Option<(String, Option<Entry>)> {
    let mut r = Reader { buf, at: 0 };
    let name = r.str()?;
    // A name alone invalidates that photo, including on the next launch.
    if r.at == buf.len() {
        return Some((name, None));
    }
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
    let has_subsec = r.u8()? != 0;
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
    let pattern = stack::file_pattern(Path::new(&name));
    let series = stack::Hint { camera: series_camera, time_ms, has_subsec, series: series_id, seq, pixel_shift, bracket, merged, continuous, number, pattern };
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
    let current = !is_heif(&name) || r.u8() == Some(HEIF_HDR_REV);
    let exposure = if current && r.at < buf.len() {
        let aperture = r.opt_f32()?;
        let seconds = f64::from_bits(r.u64()?);
        Some(Exposure { aperture, shutter: (seconds > 0.0 && seconds.is_finite()).then_some(seconds), iso: r.opt_u32()? })
    } else {
        None
    };
    let rating_pair = match r.u8() {
        Some(0) => None,
        Some(2) => Some(false),
        _ => Some(true),
    };
    Some((name, current.then_some(Entry { file, rating, rating_pair, date, hdr, camera, serial, lens, focal, exposure, flag, subjects, motion_photo, series, places })))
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
            if let Some(entry) = entry {
                entries.insert(name, Arc::new(entry));
            } else {
                entries.remove(&name);
            }
            disk_records += 1;
        } else {
            break;
        }
        at += len;
    }
    FolderCache { entries: RwLock::new(entries), disk_records: Mutex::new(disk_records) }
}

fn write_compacted(file: &Path, folder: &FolderCache) -> usize {
    let entries = folder.entries.read().unwrap();
    let len = entries.len();
    let mut out = Vec::with_capacity(MAGIC.len() + len * 96);
    out.extend_from_slice(MAGIC);
    for (name, entry) in entries.iter() {
        encode_record(name, entry, &mut out);
    }
    drop(entries);
    crate::state::put_whole(file, &out);
    len
}

#[cfg(test)]
fn persist_changes(index: &Index, delta: Vec<(String, Entry)>) {
    save_batch(index, delta, index.rating_revision.load(Ordering::Acquire));
}

fn save_batch(index: &Index, delta: Vec<(String, Entry)>, revision: usize) {
    let folder = index.load();
    let mut chunk = Vec::with_capacity(delta.len() * 96);
    let count = delta.len();
    for (name, entry) in &delta {
        encode_record(name, entry, &mut chunk);
    }
    let mut records = folder.disk_records.lock().unwrap();
    if index.retired.load(Ordering::Acquire) || index.rating_revision.load(Ordering::Acquire) != revision {
        return;
    }
    let len = {
        let mut entries = folder.entries.write().unwrap();
        entries.extend(delta.into_iter().map(|(name, e)| (name, Arc::new(e))));
        entries.len()
    };
    append_changes(index, folder, &mut records, len, count, &chunk);
}

fn append_changes(index: &Index, folder: &FolderCache, records: &mut usize, len: usize, count: usize, chunk: &[u8]) {
    // A compact write creates the header for a new file or replaces a
    // missing index. Ordinary updates only append the changed records.
    let append = *records > 0 && *records + count <= len * 2 + 64;
    if append && OpenOptions::new().append(true).open(&index.file).and_then(|mut f| f.write_all(chunk)).is_ok() {
        *records += count;
    } else {
        *records = write_compacted(&index.file, folder);
    }
}

/// Ratings can change without changing the file stamp. Drop affected layouts
/// once per folder, and prevent older background reads from putting them back.
pub fn invalidate_ratings<'a>(state: &AppState, paths: impl IntoIterator<Item = &'a str>) {
    let mut changed = HashMap::<PathBuf, Vec<String>>::new();
    for path in paths {
        let Ok(file) = state.check(path) else { continue };
        let Some((dir, name)) = split(&file) else { continue };
        changed.entry(dir.to_owned()).or_default().push(name.into_owned());
    }
    state.briefs.sidecars.lock().unwrap().retain(|_, (dir, _)| !changed.contains_key(dir));
    for (dir, names) in changed {
        let index = state.briefs.index(&state.cache_dir, &dir);
        let folder = index.load();
        let mut records = folder.disk_records.lock().unwrap();
        if index.retired.load(Ordering::Acquire) { continue; }
        index.rating_revision.fetch_add(1, Ordering::AcqRel);
        let mut chunk = Vec::new();
        let mut count = 0;
        let mut entries = folder.entries.write().unwrap();
        for name in names {
            if entries.remove(&name).is_some() {
                put_u32(&mut chunk, (4 + name.len()) as u32);
                put_str(&mut chunk, &name);
                count += 1;
            }
        }
        let len = entries.len();
        drop(entries);
        if count > 0 {
            append_changes(&index, folder, &mut records, len, count, &chunk);
        }
    }
}

/// What sits beside the photos of one folder: Nikon's sidecars, Capture One
/// `.cos`, DxO `.dop`, and `.xmp` files, from one listing of `dir`.
struct Beside {
    nksc: Option<nksc::Sidecars>,
    sidecars: sidecar::Sidecars,
    raw_stems: HashSet<String>,
    /// `.xmp` files by name.
    xmp: HashMap<String, PathBuf>,
}

impl Beside {
    fn of(dir: &Path, pair: bool) -> Beside {
        let mut xmp = HashMap::new();
        let mut dop = HashMap::new();
        let mut raw_stems = HashSet::new();
        for e in fs::read_dir(dir).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if Path::new(&name).extension().is_some_and(|x| x.eq_ignore_ascii_case("xmp")) {
                if e.file_type().is_ok_and(|t| t.is_file()) { xmp.insert(name, e.path()); }
            } else if let Some(photo) = name.to_lowercase().strip_suffix(".dop") {
                if e.file_type().is_ok_and(|t| t.is_file()) { dop.insert(photo.to_string(), e.path()); }
            } else if !pair && formats::is_raw(Path::new(&name)) && e.file_type().is_ok_and(|t| t.is_file()) {
                raw_stems.insert(formats::stem_key(Path::new(&name)));
            }
        }
        Beside { nksc: nksc::Sidecars::of(dir), sidecars: sidecar::Sidecars::of(dir, dop), raw_stems, xmp }
    }

    /// The `.xmp` sidecar of `photo`, as `rating::sidecar_path` finds it.
    fn sidecar(&self, photo: &Path) -> Option<&Path> {
        let stem = photo.file_stem()?.to_string_lossy();
        ["xmp", "XMP"].iter().find_map(|ext| self.xmp.get(&format!("{stem}.{ext}"))).map(PathBuf::as_path)
    }
}

#[derive(Clone, Copy, serde::Deserialize)]
pub struct Batch {
    pass: u64,
    last: bool,
}

fn sidecars_for<'a>(kept: &Kept, dirs: &[&'a Path], threads: usize, batch: Option<Batch>, pair: bool) -> HashMap<&'a Path, Arc<Beside>> {
    let previous = batch.and_then(|b| kept.sidecars.lock().unwrap().remove(&b.pass));
    let mut found = HashMap::new();
    let missing = dirs.iter().copied().filter(|dir| {
        if let Some((_, index)) = previous.as_ref().filter(|(path, _)| path == dir) {
            found.insert(*dir, Arc::clone(index));
            false
        } else {
            true
        }
    }).collect::<Vec<_>>();
    if !missing.is_empty() {
        let loaded = each(&missing, threads, |d| Some(Arc::new(Beside::of(d, pair))));
        found.extend(missing.into_iter().zip(loaded).filter_map(|(dir, index)| Some((dir, index?))));
    }
    if let Some(b) = batch.filter(|b| !b.last) {
        if let Some(dir) = dirs.last() {
            let mut pending = kept.sidecars.lock().unwrap();
            pending.insert(b.pass, (dir.to_path_buf(), Arc::clone(&found[dir])));
            // Abandoned scans (folder changes or a webview reload) have no last batch.
            while pending.len() > 4 {
                pending.pop_first();
            }
        }
    }
    found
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

/// The folders `files` are in, each once. Keep the actual last directory
/// last, even if natural filename order differs from path order.
fn dirs_of(files: &[Option<PathBuf>]) -> Vec<&Path> {
    let mut seen = HashSet::new();
    let mut dirs: Vec<&Path> = files.iter().rev().flatten().filter_map(|f| f.parent()).filter(|dir| seen.insert(*dir)).collect();
    dirs.reverse();
    dirs
}

/// Load each folder once, outside the stat-cache lock. The batch retains
/// only cheap folder handles. Look up individual entries as they are used.
fn known_of<'a>(state: &AppState, dirs: &[&'a Path]) -> HashMap<&'a Path, Arc<Index>> {
    dirs.iter()
        .map(|&dir| {
            let index = state.briefs.index(&state.cache_dir, dir);
            index.load();
            (dir, index)
        })
        .collect()
}

fn split(f: &Path) -> Option<(&Path, Cow<'_, str>)> {
    Some((f.parent()?, f.file_name()?.to_string_lossy()))
}

/// The series each file belongs to is kept for `stacks_of`, which needs the whole folder at once.
fn note_series(state: &AppState, paths: &[String], briefs: &[Option<meta::Brief>]) {
    let mut series = state.series.lock().unwrap();
    if series.len() > 50_000 {
        series.clear();
    }
    for (path, brief) in paths.iter().zip(briefs) {
        let Some(brief) = brief else {
            // A failed read must not reuse the previous file's burst at this path.
            series.remove(path);
            continue;
        };
        // Embedded Motion Photos are detected after the scan. Like paired
        // Live Photos they stand alone, even on the first layout.
        let hint = if brief.motion_photo {
            stack::Hint { time_ms: brief.series.time_ms, ..Default::default() }
        } else {
            brief.series.clone()
        };
        series.insert(path.clone(), hint);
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
    kept_of_with(state, paths, true)
}

pub fn kept_of_with(state: &AppState, paths: &[String], pair: bool) -> Vec<Option<meta::Brief>> {
    let files: Vec<Option<PathBuf>> = paths.iter().map(|p| state.check(p).ok()).collect();
    let known = known_of(state, &dirs_of(&files));

    // Let foreground requests update the stat cache between groups even
    // when the initial layout asks for tens of thousands of files at once.
    const GROUP: usize = 256;
    let mut out: Vec<Option<meta::Brief>> = vec![None; files.len()];
    let mut need_stat: Vec<(usize, &Path, Arc<Entry>)> = Vec::new();
    for (group, chunk) in files.chunks(GROUP).enumerate() {
        let stats = state.stat_cache.read().unwrap();
        for (offset, f) in chunk.iter().enumerate() {
            let i = group * GROUP + offset;
            let Some(f) = f.as_ref() else { continue };
            let Some((dir, name)) = split(f) else { continue };
            let Some(e) = known.get(dir).and_then(|k| k.entry(&name)) else { continue };
            if e.rating_pair.is_some_and(|mode| mode != pair) {
                continue;
            }
            if let Some(cached) = stats.get(f) {
                if (cached.len, cached.mtime_ns as u64) == e.file {
                    out[i] = Some(e.layout());
                }
            } else {
                need_stat.push((i, f.as_path(), e));
            }
        }
    }

    // Fallback for files not yet in `stat_cache` (e.g. direct calls without prior `scan_folder`).
    if !need_stat.is_empty() {
        let fetched = each(&need_stat, READERS, |(_, f, e)| {
            let md = fs::metadata(f).ok()?;
            state.remember_stat(f, FileStamp::from_meta(&md));
            (stamp(&md) == e.file).then(|| e.layout())
        });
        for ((i, _, _), brief) in need_stat.into_iter().zip(fetched) {
            out[i] = brief;
        }
    }

    note_series(state, paths, &out);
    out
}

/// Rating, XMP label/tags, EXIF filter fields, and capture time for many files
/// at once, in input order. `fresh` reads every file whole again.
pub fn briefs_of(state: &AppState, paths: &[String], fresh: bool) -> Vec<meta::Brief> {
    briefs_of_with(state, paths, fresh, false, None, true).into_iter().map(Option::unwrap_or_default).collect()
}

/// Like [`briefs_of`], with optional `background` throttling so post-open XMP
/// re-checks yield to foreground image loads over slow network shares.
pub fn briefs_of_with(state: &AppState, paths: &[String], fresh: bool, background: bool, batch: Option<Batch>, pair: bool) -> Vec<Option<meta::Brief>> {
    let files: Vec<Option<PathBuf>> = paths.iter().map(|p| state.check(p).ok()).collect();
    let dirs = dirs_of(&files);
    let threads = if background { BG_READERS } else { READERS };
    let known = known_of(state, &dirs);
    let revisions: HashMap<_, _> = known.iter().map(|(&dir, index)| (dir, index.rating_revision.load(Ordering::Acquire))).collect();
    let beside = sidecars_for(&state.briefs, &dirs, threads, batch, pair);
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
        // Refresh pre-caption records once in the existing background pass.
        let was = if fresh { None } else { known.get(dir)?.entry(&name).filter(|e| e.file == file && e.exposure.is_some()) };
        let again = was.as_deref().and_then(|e| Some((e, rating::read_xmp_at(&src, &e.places, sidecar)?)));
        let (mut brief, reused) = match again {
            Some((e, xmp)) => (meta::Brief { rating: xmp.rating, flag: xmp.flag, subjects: xmp.subjects, ..e.layout() }, Some(e)),
            None => (meta::brief_beside(&src, f, sidecar), None),
        };
        let jpeg_sidecar = sidecar.is_some() && formats::is_jpeg(f);
        let rating_pair = (around.nksc.is_some() || jpeg_sidecar).then_some(pair);
        // A writable, separately displayed JPEG owns its embedded stars.
        // Preserve all flags and keywords from the normal XMP read.
        if !pair && jpeg_sidecar && around.raw_stems.contains(&formats::stem_key(f)) && !sift_core::lock::is_locked(&md) {
            if let Some(own) = rating::read_at(&src, &brief.places, None) {
                brief.rating = own;
            }
        }
        // Nikon's own rating outranks XMP. Borrow a sibling's only for paired shots.
        if let Some(given) = around.nksc.as_ref().and_then(|n| n.rating_for(f, pair)) {
            brief.rating = given;
        } else if brief.rating == 0 {
            if let Some(given) = around.sidecars.rating(f) {
                brief.rating = given;
            }
        }
        let entry = match reused {
            Some(e) if e.rating == brief.rating && e.rating_pair == rating_pair && e.flag == brief.flag && e.subjects == brief.subjects => None,
            _ => Some(Entry { rating_pair, ..Entry::from_brief(file, &brief) }),
        };
        Some((brief, entry))
    });
    let mut out = Vec::with_capacity(read.len());
    let mut changed: HashMap<&Path, Vec<(String, Entry)>> = HashMap::new();
    for (f, r) in files.iter().zip(read) {
        let Some((brief, entry)) = r else {
            out.push(None);
            continue;
        };
        if let (Some((dir, name)), Some(e)) = (f.as_deref().and_then(split), entry) {
            changed.entry(dir).or_default().push((name.into_owned(), e));
        }
        out.push(Some(brief));
    }
    for (dir, entries) in changed {
        save_batch(&known[dir], entries, revisions[dir]);
    }
    note_series(state, paths, &out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn brief(state: &AppState, file: &Path, fresh: bool) -> meta::Brief {
        briefs_of(state, &[file.to_string_lossy().into_owned()], fresh).remove(0)
    }

    #[test]
    fn ten_thousand_shots_reuse_one_sidecar_index_only_within_their_pass() {
        let root = std::env::temp_dir().join(format!("sift-beside-{}", rand::random::<u64>()));
        fs::create_dir(&root).unwrap();
        let dir = root.as_path();
        let kept = Kept::default();
        let load = |pass, last| sidecars_for(&kept, &[dir], 6, Some(Batch { pass, last }), true)[dir].clone();
        let first = load(1, false);
        // A separate refresh started halfway through must see a new name.
        let photo = root.join("a.nef");
        let xmp = root.join("a.xmp");
        fs::write(&xmp, []).unwrap();
        assert_eq!(load(2, true).sidecar(&photo), Some(xmp.as_path()));
        for batch in 1..84 {
            assert!(Arc::ptr_eq(&first, &load(1, batch == 83)));
        }
        assert!(kept.sidecars.lock().unwrap().is_empty());
        assert_eq!(load(3, true).sidecar(&photo), Some(xmp.as_path()));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn an_unreadable_photo_does_not_look_like_a_successful_zero_star_refresh() {
        let root = std::env::temp_dir().join(format!("sift-no-read-{}", rand::random::<u64>()));
        let state = AppState::new(root.join("cache"), root.join("data"));
        state.allow(&root);
        let missing = root.join("missing.nef").to_string_lossy().into_owned();
        state.series.lock().unwrap().insert(missing.clone(), stack::Hint::default());
        assert!(briefs_of_with(&state, std::slice::from_ref(&missing), false, true, None, true)[0].is_none());
        assert!(!state.series.lock().unwrap().contains_key(&missing));
        if root.exists() {
            fs::remove_dir_all(root).unwrap();
        }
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
    fn separate_ratings_never_borrow_a_paired_nikon_rating_or_cached_result() {
        let root = std::env::temp_dir().join(format!("sift-briefs-unpaired-{}", rand::random::<u64>()));
        let dir = root.join("photos");
        let nikon = dir.join("NKSC_PARAM");
        fs::create_dir_all(&nikon).unwrap();
        let jpeg = sift_core::preview::encode_jpeg(&image::RgbImage::new(16, 16), 90).unwrap();
        let mut paths = Vec::new();
        for stem in ["a", "b", "c"] {
            let raw = dir.join(format!("{stem}.NeF"));
            let jpg = dir.join(format!("{stem}.JPG"));
            fs::write(&raw, b"II\x2A\x00\x08\x00\x00\x00\x00\x00\x00\x00\x00\x00").unwrap();
            fs::write(&jpg, &jpeg).unwrap();
            if stem != "c" {
                rating::write(&jpg, 2).unwrap();
            }
            fs::write(raw.with_extension("xmp"), sift_core::xmp::minimal_packet_with(5, Some("Green"), &["keep".into()])).unwrap();
            paths.extend([raw, jpg].map(|p| p.to_string_lossy().into_owned()));
        }
        fs::write(nikon.join("a.JPG.nksc"), "<nine:Rating>2</nine:Rating>").unwrap();
        fs::write(nikon.join("b.NeF.nksc"), "<nine:Rating>5</nine:Rating>").unwrap();
        let open = || {
            let state = AppState::new(root.join("cache"), root.join("data"));
            state.allow(&dir);
            state
        };
        let read = |state: &AppState, pair, fresh| {
            let got = briefs_of_with(state, &paths, fresh, false, None, pair);
            let no_stars = got[5].as_ref().unwrap();
            assert_eq!(no_stars.flag, Some(1));
            assert_eq!(no_stars.subjects, ["keep"]);
            got.into_iter().map(|b| b.unwrap().rating).collect::<Vec<_>>()
        };
        let paired = [2, 2, 5, 5, 5, 5];
        let separate = [5, 2, 5, 2, 5, 0];
        let state = open();
        assert_eq!(read(&state, true, true), paired);
        assert!(kept_of_with(&state, &paths, false).iter().all(Option::is_none));
        assert_eq!(read(&state, false, false), separate);
        let reopened = open();
        assert_eq!(kept_of_with(&reopened, &paths, false).into_iter().map(|b| b.unwrap().rating).collect::<Vec<_>>(), separate);
        assert!(kept_of(&reopened, &paths).iter().all(Option::is_none));
        assert_eq!(read(&reopened, false, true), separate);
        assert_eq!(read(&reopened, true, false), paired);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rating_changes_invalidate_only_the_written_layouts_across_restarts() {
        let root = std::env::temp_dir().join(format!("sift-briefs-rate-{}", rand::random::<u64>()));
        let dir = root.join("photos");
        fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.NEF");
        let b = dir.join("b.NEF");
        let paths = [&a, &b].map(|p| p.to_string_lossy().into_owned());
        for file in [&a, &b] {
            fs::write(file, b"II\x2A\x00\x08\x00\x00\x00\x00\x00\x00\x00\x00\x00").unwrap();
            rating::write_to(file, 2, true).unwrap();
        }
        let open = || {
            let state = AppState::new(root.join("cache"), root.join("data"));
            state.allow(&dir);
            state
        };
        let state = open();
        let prior = briefs_of(&state, &paths, true);
        let index = state.briefs.index(&state.cache_dir, &dir);
        let old = index.rating_revision.load(Ordering::Acquire);
        let stamp_before = stamp(&fs::metadata(&a).unwrap());
        rating::write_to(&a, 4, true).unwrap();
        assert_eq!(stamp(&fs::metadata(&a).unwrap()), stamp_before);
        invalidate_ratings(&state, [paths[0].as_str()]);
        // A read started before the edit cannot republish the old cached rating.
        save_batch(&index, vec![("a.NEF".into(), Entry::from_brief(stamp_before, &prior[0]))], old);
        for check in [&state, &open()] {
            let kept = kept_of(check, &paths);
            assert!(kept[0].is_none());
            assert_eq!(kept[1].as_ref().unwrap().rating, 2);
        }
        assert_eq!(brief(&open(), &a, false).rating, 4);
        assert_eq!(kept_of(&open(), &paths)[0].as_ref().unwrap().rating, 4);
        fs::remove_dir_all(root).unwrap();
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
    fn a_small_batch_shares_the_index_and_keeps_same_named_files_distinct() {
        let root = std::env::temp_dir().join(format!("sift-briefs-batch-{}", rand::random::<u64>()));
        fs::create_dir(&root).unwrap();
        let state = AppState::new(root.join("cache"), root.join("data"));
        state.allow(&root);
        let (large, other) = (root.join("large"), root.join("other"));
        let first = state.briefs.index(&state.cache_dir, &large);
        let second = state.briefs.index(&state.cache_dir, &other);
        let entry = |rating| Arc::new(Entry::from_brief((1, 2), &meta::Brief { rating, subjects: vec!["untouched".into()], ..Default::default() }));
        first.load().entries.write().unwrap().extend((0..12_000).map(|i| (format!("{i}.jpg"), entry(1))));
        second.load().entries.write().unwrap().insert("0.jpg".into(), entry(5));
        let untouched = first.entry("11999.jpg").unwrap();
        let batch = known_of(&state, &[&large, &other]);
        assert!(Arc::ptr_eq(&batch[large.as_path()], &first));
        assert!(Arc::ptr_eq(&batch[other.as_path()], &second));
        assert_eq!(Arc::strong_count(&untouched), 2, "no batch-wide copy of the entry map");
        let mut paths: Vec<_> = (0..120).map(|i| large.join(format!("{i}.jpg"))).collect();
        paths.extend([other.join("0.jpg"), large.join("missing.jpg"), large.join("0.jpg")]);
        for path in &paths {
            state.remember_stat(path, FileStamp { len: 1, mtime_ns: 2, mtime_ms: 0 });
        }
        let paths: Vec<_> = paths.iter().map(|p| p.to_string_lossy().into_owned()).collect();
        let cached = kept_of(&state, &paths);
        assert!(cached[..120].iter().all(|v| v.as_ref().is_some_and(|b| b.rating == 1 && b.subjects.is_empty())));
        assert_eq!(cached[120..].iter().map(|b| b.as_ref().map(|b| b.rating)).collect::<Vec<_>>(), [Some(5), None, Some(1)]);
        assert_eq!(Arc::strong_count(&untouched), 2);
        // The initial layout can ask for the whole list at once.
        let all = kept_of(&state, &paths.iter().cycle().take(3 * paths.len()).cloned().collect::<Vec<_>>());
        assert_eq!(all[2 * paths.len() + 120].as_ref().unwrap().rating, 5);
        state.briefs.clear();
        persist_changes(&first, vec![("stale.jpg".to_string(), Entry::from_brief((1, 2), &meta::Brief::default()))]);
        assert!(!first.file.exists(), "an older background batch must not repopulate a cleared cache");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cached_burst_hints_keep_subsecond_precision_and_exclude_motion_photos() {
        let root = std::env::temp_dir().join(format!("sift-motion-{}", rand::random::<u64>()));
        let state = AppState::new(root.join("cache"), root.join("data"));
        let paths = ["still.jpg", "motion.jpg", "whole.jpg"].map(String::from);
        let briefs = paths.each_ref().map(|name| {
            let series = stack::Hint { camera: Some("Phone".into()), time_ms: Some(1000), has_subsec: name != "whole.jpg", ..Default::default() };
            let brief = meta::Brief { series, motion_photo: name == "motion.jpg", ..Default::default() };
            let mut record = Vec::new();
            encode_record(name, &Entry::from_brief((10, 20), &brief), &mut record);
            let cached = decode_record(&record[4..]).unwrap().1.unwrap().layout();
            assert_eq!(cached.series, brief.series);
            Some(cached)
        });
        note_series(&state, &paths, &briefs);
        assert!(crate::commands::stacks_of(&state, &paths).is_empty());
        assert_eq!(state.series.lock().unwrap()[&paths[1]].time_ms, Some(1000));
    }

    #[test]
    fn thumbnail_exposure_is_cached_without_discarding_older_layouts() {
        let brief = meta::Brief { rating: 5, aperture: Some(2.8), shutter: Some(1.0 / 320.0), iso: Some(640), ..Default::default() };
        for name in ["day.nef", "night.heic"] {
            let mut entry = Entry::from_brief((10, 20), &brief);
            let mut current = Vec::new();
            encode_record(name, &entry, &mut current);
            let cached = decode_record(&current[4..]).unwrap().1.unwrap().layout();
            assert_eq!((cached.aperture, cached.shutter, cached.iso), (brief.aperture, brief.shutter, brief.iso));
            entry.exposure = None;
            let mut legacy = Vec::new();
            encode_record(name, &entry, &mut legacy);
            let old = decode_record(&legacy[4..]).unwrap().1.unwrap();
            assert_eq!(old.layout().rating, 5);
            assert!(old.exposure.is_none());
        }
    }

    #[test]
    fn old_heif_records_refresh_once_without_rebuilding_the_rest_of_the_log() {
        let root = std::env::temp_dir().join(format!("sift-briefs-heif-{}", rand::random::<u64>()));
        fs::create_dir(&root).unwrap();
        let dir = root.join("photos");
        fs::create_dir(&dir).unwrap();
        let (heic, jpg) = (dir.join("a.HEIC"), dir.join("b.jpg"));
        fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("../crates/sift-core/assets/pq.heic"), &heic).unwrap();
        fs::write(&jpg, b"layout should reuse this entry").unwrap();
        let state = AppState::new(root.join("cache"), root.join("data"));
        state.allow(&dir);
        let file = kept_file(&state.cache_dir, &dir);
        let cached = |path: &Path| Entry::from_brief(stamp(&fs::metadata(path).unwrap()), &meta::Brief { rating: 4, ..Default::default() });
        let mut old = MAGIC.to_vec();
        encode_record("a.HEIC", &Entry { exposure: None, ..cached(&heic) }, &mut old);
        assert_eq!(old.pop(), Some(HEIF_HDR_REV));
        let old_len = (old.len() - MAGIC.len() - 4) as u32;
        old[MAGIC.len()..MAGIC.len() + 4].copy_from_slice(&old_len.to_le_bytes());
        encode_record("b.jpg", &cached(&jpg), &mut old);
        crate::state::put_whole(&file, &old);
        let paths = [&heic, &jpg].map(|p| p.to_string_lossy().into_owned());
        let initial = kept_of(&state, &paths);
        assert!(initial[0].is_none());
        assert!(state.briefs.known_hdr(&heic).is_none());
        assert_eq!(initial[1].as_ref().unwrap().rating, 4);
        assert_eq!(brief(&state, &heic, false).hdr, Some(Hdr::Pq));
        let updated = fs::read(&file).unwrap();
        assert!(updated.starts_with(&old) && updated.len() > old.len());
        state.briefs.clear();
        let reopened = kept_of(&state, &paths);
        assert_eq!(reopened[0].as_ref().unwrap().hdr, Some(Hdr::Pq));
        assert_eq!(state.briefs.known_hdr(&heic), Some(Some(Hdr::Pq)));
        assert_eq!(reopened[1].as_ref().unwrap().rating, 4);
        assert_eq!(brief(&state, &heic, false).hdr, Some(Hdr::Pq));
        assert_eq!(fs::read(&file).unwrap(), updated);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn concurrent_batches_keep_latest_entries_across_compaction() {
        let root = std::env::temp_dir().join(format!("sift-briefs-compact-{}", rand::random::<u64>()));
        fs::create_dir(&root).unwrap();
        let index = Index { file: root.join("log.bin"), ..Default::default() };
        std::thread::scope(|scope| {
            for i in 0..4 {
                let index = &index;
                scope.spawn(move || {
                    for j in 0..20 {
                        let entry = Entry::from_brief((i, j), &meta::Brief::default());
                        persist_changes(index, vec![(format!("{i}.jpg"), entry)]);
                    }
                });
            }
        });
        let disk = load_folder(&index.file);
        assert!(*disk.disk_records.lock().unwrap() < 80, "the log was compacted");
        let current = disk.entries.read().unwrap();
        assert_eq!(*current, *index.load().entries.read().unwrap());
        for i in 0..4 {
            assert_eq!(current[&format!("{i}.jpg")].file, (i, 19));
        }
        fs::remove_dir_all(root).unwrap();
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
