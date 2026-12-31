//! Star ratings (`xmp:Rating`, Sony MakerNote Rating), color labels
//! (`xmp:Label`), and keywords (`dc:subject`).
//!
//! Writes never move image data. RAW containers are never rewritten for tags or
//! labels (and for ratings are only ever patched with same-length bytes); when
//! in-place patching is impossible, metadata goes to a `.xmp` sidecar. JPEG
//! metadata segments may be resized, which rewrites the file through a temp
//! file and an atomic rename. A locked photo ([`crate::lock`]) is not written
//! at all: what it is given goes to its sidecar, which is then read first.

use crate::container::{self, Format, Parsed};
use crate::io::Src;
use crate::xmp::{self, Patch};
use crate::{formats, jpeg, Error, Result};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

const SONY_RATING: u16 = 0x2002;
/// A JPEG marker segment holds at most 65533 payload bytes.
const MAX_APP1_BODY: usize = 65533;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Stored {
    /// Written into the image file itself.
    Embedded,
    /// Written to a `.xmp` sidecar next to the image.
    Sidecar,
}

/// XMP metadata read alongside star rating: rating (0-5), optional pick/reject
/// flag mapped from `xmp:Label` (1 = picked / Green, -1 = rejected / Red),
/// and keywords from `dc:subject`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct XmpMeta {
    pub rating: u8,
    pub flag: Option<i8>,
    pub subjects: Vec<String>,
}

/// Existing sidecar for `path`, or the name a new one should get.
pub fn sidecar_path(path: &Path) -> PathBuf {
    existing_sidecar(path).unwrap_or_else(|| path.with_extension("xmp"))
}

fn existing_sidecar(path: &Path) -> Option<PathBuf> {
    checked_sidecar(path).ok().flatten()
}

// Never follow a link or replace a directory when looking for a sidecar.
// An unreadable entry must stop a write, not be treated as a missing packet.
fn checked_sidecar(path: &Path) -> std::io::Result<Option<PathBuf>> {
    for ext in ["xmp", "XMP"] {
        let p = path.with_extension(ext);
        match p.symlink_metadata() {
            Ok(meta) if meta.is_file() => return Ok(Some(p)),
            Ok(_) => return Err(std::io::Error::other("expected a regular XMP file")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(None)
}

/// Absolute position of the Sony MakerNote Rating value (a u32 stored inline).
fn sony_rating_pos(p: &Parsed) -> Option<(u64, bool)> {
    let (t, ifd) = container::sony_maker_ifd(p)?;
    let e = ifd.entries.into_iter().find(|e| e.tag == SONY_RATING && e.typ == 4 && e.count == 1)?;
    Some((e.pos + 8, t.le))
}

pub fn read(src: &Src, p: &Parsed, path: &Path) -> u8 {
    let r = read_beside(src, p, existing_sidecar(path).as_deref());
    if r > 0 { r } else { crate::sidecar::read_rating(path).unwrap_or(0) }
}

/// [`read`] with the sidecar already found (`None`: there is none), as one
/// listing of the folder tells for all its photos: on a network share,
/// looking for it costs a round trip or three per photo.
pub fn read_beside(src: &Src, p: &Parsed, sidecar: Option<&Path>) -> u8 {
    read_places(src, &Places::of(p), sidecar)
}

/// Reads rating, `xmp:Label` pick/reject flag, and `dc:subject` keywords in one pass.
pub fn read_xmp_beside(src: &Src, p: &Parsed, sidecar: Option<&Path>) -> XmpMeta {
    read_xmp_places(src, &Places::of(p), sidecar)
}

/// Where a file keeps its stars. Stars are written in place, in as many bytes
/// as before, or else the file is written anew in another size; so a file of
/// the size it had can have them read again from here, without being parsed.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Places {
    pub(crate) jpeg: bool,
    pub(crate) xmp: Option<(u64, usize)>,
    pub(crate) sony: Option<(u64, bool)>,
}

pub type RawPlaces = (bool, Option<(u64, usize)>, Option<(u64, bool)>);

impl Places {
    pub fn of(p: &Parsed) -> Places {
        Places { jpeg: p.format == Format::Jpeg, xmp: p.xmp.map(|r| (r.pos, r.len.min(1 << 20))), sony: sony_rating_pos(p) }
    }

    pub fn from_raw(jpeg: bool, xmp: Option<(u64, usize)>, sony: Option<(u64, bool)>) -> Places {
        Places { jpeg, xmp, sony }
    }

    pub fn raw(&self) -> RawPlaces {
        (self.jpeg, self.xmp, self.sony)
    }
}

/// The rating read at `at`, as [`read_beside`] finds it; `None` when no
/// XMP packet is where there was one, and the file has to be parsed.
pub fn read_at(src: &Src, at: &Places, sidecar: Option<&Path>) -> Option<u8> {
    Some(read_xmp_at(src, at, sidecar)?.rating)
}

/// Like [`read_at`], returning rating, `xmp:Label` flag, and `dc:subject` tags.
pub fn read_xmp_at(src: &Src, at: &Places, sidecar: Option<&Path>) -> Option<XmpMeta> {
    let embedded = match at.xmp {
        Some((pos, len)) => {
            let bytes = src.read(pos, len)?;
            crate::io::find(&bytes, b"xmpmeta")?;
            Some(bytes)
        }
        None => None,
    };
    Some(read_xmp_with_embedded(src, at, embedded.as_deref(), sidecar))
}

fn read_places(src: &Src, at: &Places, sidecar: Option<&Path>) -> u8 {
    read_xmp_places(src, at, sidecar).rating
}

fn read_xmp_places(src: &Src, at: &Places, sidecar: Option<&Path>) -> XmpMeta {
    let embedded = at.xmp.and_then(|(pos, len)| src.read(pos, len));
    read_xmp_with_embedded(src, at, embedded.as_deref(), sidecar)
}

fn read_xmp_with_embedded(src: &Src, at: &Places, embedded: Option<&[u8]>, sidecar: Option<&Path>) -> XmpMeta {
    let side = sidecar.and_then(|p| fs::read(p).ok());
    let sony = || {
        let (pos, le) = at.sony?;
        let v = crate::io::u32_at(&src.read(pos, 4)?, 0, le)?;
        (1..=5).contains(&v).then_some(v as u8)
    };
    // A locked JPEG has had what it was given written beside it.
    let (primary, secondary) = if at.jpeg && !(side.is_some() && src.locked()) {
        (embedded, side.as_deref())
    } else {
        (side.as_deref(), embedded)
    };
    let rating = primary
        .and_then(xmp::read_rating)
        .or_else(|| secondary.and_then(xmp::read_rating))
        .or_else(|| if at.jpeg { None } else { sony() })
        .unwrap_or(0);
    let flag = primary
        .and_then(xmp::read_flag)
        .or_else(|| secondary.and_then(xmp::read_flag));
    let subjects = primary
        .map(xmp::read_subjects)
        .filter(|v| !v.is_empty())
        .or_else(|| secondary.map(xmp::read_subjects))
        .unwrap_or_default();
    XmpMeta { rating, flag, subjects }
}

/// Owns only the staging file we created. A failed preflight drops it
/// without publishing anything, even if it was for another file of the pair.
struct Replacement {
    path: PathBuf,
    tmp: Option<PathBuf>,
}

impl Drop for Replacement {
    fn drop(&mut self) {
        if let Some(tmp) = &self.tmp {
            let _ = fs::remove_file(tmp);
        }
    }
}

impl Replacement {
    fn stage(path: &Path, parts: &[&[u8]], mtime: Option<SystemTime>) -> std::io::Result<Self> {
        let permissions = match path.symlink_metadata() {
            Ok(meta) if !meta.is_file() || crate::lock::is_locked(&meta) => {
                return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "protected metadata target"));
            }
            Ok(meta) => Some(meta.permissions()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && mtime.is_none() => None,
            Err(e) => return Err(e),
        };
        let tmp = path.with_extension(format!("{}.sift-tmp", path.extension().and_then(|e| e.to_str()).unwrap_or("")));
        let handle = fs::File::create_new(&tmp)?;
        let staged = Self { path: path.to_owned(), tmp: Some(tmp) };
        // Drop the handle before the guard tries to clean up on Windows.
        let mut f = handle;
        for part in parts {
            f.write_all(part)?;
        }
        if let Some(time) = mtime {
            f.set_modified(time)?;
        }
        if let Some(perm) = permissions {
            f.set_permissions(perm)?;
        }
        crate::io::sync(&f)?;
        Ok(staged)
    }

    fn publish(mut self) -> std::io::Result<()> {
        fs::rename(self.tmp.as_ref().unwrap(), &self.path)?;
        self.tmp = None;
        Ok(())
    }
}

pub(crate) fn replace_file(path: &Path, parts: &[&[u8]]) -> std::io::Result<()> {
    Replacement::stage(path, parts, None)?.publish()
}

enum Change {
    Keep,
    Replace(Replacement),
    Remove(PathBuf),
    Patch { file: fs::File, mtime: SystemTime, edits: Vec<(u64, Vec<u8>)> },
}

impl Change {
    /// Open for writing during preflight. RAW files only take in-place, same-size edits.
    fn patch(path: &Path, edits: Vec<(u64, Vec<u8>)>) -> Result<Self> {
        let file = OpenOptions::new().write(true).open(path)?;
        let mtime = file.metadata()?.modified()?;
        Ok(Self::Patch { file, mtime, edits })
    }

    fn apply(self) -> std::io::Result<()> {
        match self {
            Self::Keep => Ok(()),
            Self::Replace(staged) => staged.publish(),
            Self::Remove(path) => fs::remove_file(path),
            Self::Patch { mut file, mtime, edits } => {
                let result = edits.into_iter().try_for_each(|(pos, bytes)| {
                    file.seek(SeekFrom::Start(pos))?;
                    file.write_all(&bytes)
                });
                let _ = file.set_modified(mtime);
                result?;
                crate::io::sync(&file)
            }
        }
    }
}

#[derive(Clone, Copy)]
enum XmpOp<'a> {
    Rating(u8),
    Flag(i8),
    Subjects(&'a [String]),
    Exposure(f32),
    Curve(Option<&'a crate::curve::Curve>),
}

impl XmpOp<'_> {
    fn patch(&self, old: &[u8]) -> Option<Patch> {
        match *self {
            XmpOp::Rating(r) => xmp::set_rating(old, r),
            XmpOp::Flag(f) => xmp::set_label(old, xmp::flag_to_label(f)),
            XmpOp::Subjects(s) => xmp::set_subjects(old, s),
            XmpOp::Exposure(ev) => xmp::set_exposure(old, ev),
            XmpOp::Curve(c) => xmp::set_curve(old, c),
        }
    }

    fn is_clearing(&self) -> bool {
        match *self {
            XmpOp::Rating(r) => r == 0,
            XmpOp::Flag(f) => xmp::flag_to_label(f).is_none(),
            XmpOp::Subjects(s) => s.iter().all(|t| t.trim().is_empty()),
            XmpOp::Exposure(ev) => !ev.is_finite() || (ev * 10.0).round() == 0.0,
            XmpOp::Curve(c) => c.is_none_or(|c| c.is_identity()),
        }
    }

    fn fresh_packet(&self, seed: Option<&[u8]>) -> Vec<u8> {
        if let Some(base) = seed {
            if let Some(Patch::Same(v) | Patch::Resized(v)) = self.patch(base) {
                return v;
            }
        }
        match *self {
            XmpOp::Rating(r) => xmp::minimal_packet_with(r, None, &[]),
            XmpOp::Flag(f) => xmp::minimal_packet_with(0, xmp::flag_to_label(f), &[]),
            XmpOp::Subjects(s) => xmp::minimal_packet_with(0, None, s),
            XmpOp::Exposure(_) | XmpOp::Curve(_) => {
                let base = xmp::minimal_packet_with(0, None, &[]);
                match self.patch(&base) {
                    Some(Patch::Same(v) | Patch::Resized(v)) => v,
                    None => base,
                }
            }
        }
    }
}

/// Choose the destination once for each file, not for the entire RAW+JPEG
/// pair. Both the XMP packet and Sony's separate rating field are governed
/// by this decision. A settings policy can narrow the RAW rating case here.
#[derive(Debug, PartialEq, Eq)]
enum Destination {
    Jpeg,
    PatchIfPossible,
    Sidecar,
}

fn destination(raw: bool, jpeg: bool, locked: bool, op: XmpOp<'_>) -> Destination {
    if locked || (raw && (jpeg || !matches!(op, XmpOp::Rating(_)))) {
        Destination::Sidecar
    } else if jpeg && !raw {
        Destination::Jpeg
    } else {
        Destination::PatchIfPossible
    }
}

/// Updating a writable photo, falling back, and deliberately overriding
/// embedded metadata have different rules for missing and empty sidecars.
#[derive(Clone, Copy, PartialEq, Eq)]
enum SidecarUse {
    MirrorExisting { keep_zero: bool },
    Fallback,
    Override,
}

/// A shot can have more than one original but just one matching XMP.
/// Build every change before publishing the sidecars, then touch the originals.
#[derive(Default)]
struct Plan {
    sidecars: HashMap<PathBuf, (Option<Vec<u8>>, Change)>,
    photos: Vec<Change>,
}

impl Plan {
    fn apply(self) -> Result<()> {
        // Preparing another member (notably a large JPEG) takes time. Do not
        // replace or discard a sidecar another editor just saved in that gap.
        for (side, (old, _)) in &self.sidecars {
            let current = checked_sidecar(side)?.map(fs::read).transpose()?;
            if current != *old {
                return Err(Error::Unsupported("XMP changed during the write; refresh and try again"));
            }
        }
        for (_, change) in self.sidecars.into_values() {
            change.apply()?;
        }
        for change in self.photos {
            change.apply()?;
        }
        Ok(())
    }
}

fn prepare_sidecar(plan: &mut Plan, path: &Path, existing: Option<PathBuf>, op: XmpOp<'_>, usage: SidecarUse, seed: Option<&[u8]>) -> Result<bool> {
    let (side, old) = match existing {
        Some(side) => {
            let bytes = fs::read(&side)?;
            (side, Some(bytes))
        }
        None => (path.with_extension("xmp"), None),
    };
    if let Some((_, first)) = plan.sidecars.get(&side) {
        // Clearing a writable RAW can make its own sidecar redundant, but
        // the locked JPEG of the same shot still needs the explicit zero.
        if usage != SidecarUse::Override || !matches!(first, Change::Remove(_)) {
            return Ok(true);
        }
    }
    let data = if let Some(old) = &old {
        // Do not replace unrecognized metadata with a fresh Sift packet.
        match op.patch(old).ok_or(Error::Malformed)? {
            Patch::Same(bytes) | Patch::Resized(bytes) => bytes,
        }
    } else {
        if matches!(usage, SidecarUse::MirrorExisting { .. }) || (usage == SidecarUse::Fallback && op.is_clearing()) {
            return Ok(false);
        }
        let fresh = op.fresh_packet(seed);
        // A Sony rating can live outside XMP. Never infer that a RAW
        // rating is already clear just because the XMP seed is missing.
        let raw_rating = formats::is_raw(path) && matches!(op, XmpOp::Rating(_));
        if usage == SidecarUse::Override && !raw_rating && seed.map_or(op.is_clearing(), |s| s == fresh.as_slice()) {
            return Ok(false);
        }
        fresh
    };
    // When rating beside a RAW, its JPEG must leave even an explicit zero in
    // place. Don't probe every possible RAW extension on the network share.
    let keep = usage == SidecarUse::Override
        || (matches!(usage, SidecarUse::MirrorExisting { keep_zero: true }) && xmp::read_rating(&data) == Some(0));
    // The original has not been patched yet. Do not mistake its previous
    // embedded stars for stars that will still need masking after this write.
    let cleared = formats::is_raw(path) && matches!(usage, SidecarUse::MirrorExisting { .. }) && matches!(op, XmpOp::Rating(0));
    let remove = !keep && xmp::disposable_packet(&data) && (cleared || !masks_raw_rating(path, &data));
    if remove && old.is_none() {
        return Ok(false);
    }
    if remove || old.as_deref() != Some(data.as_slice()) {
        if remove && crate::lock::locked(&side) {
            return Err(Error::Unsupported("XMP sidecar is locked"));
        }
        let change = if remove { Change::Remove(side.clone()) } else { Change::Replace(Replacement::stage(&side, &[&data], None)?) };
        plan.sidecars.insert(side, (old, change));
    } else if usage == SidecarUse::Override {
        plan.sidecars.insert(side, (old, Change::Keep));
    }
    Ok(true)
}

/// Whether the zero in this sidecar is all that keeps the stars inside a RAW
/// from showing. A pair shares one sidecar, so the RAW may be the other file.
fn masks_raw_rating(path: &Path, sidecar: &[u8]) -> bool {
    if xmp::read_rating(sidecar) != Some(0) {
        return false;
    }
    if formats::is_raw(path) {
        return match Src::open(path) {
            Ok(src) => read_beside(&src, &container::parse(&src), None) > 0,
            Err(_) => true,
        };
    }
    // Only check for a possible companion. Never open an unselected file
    // (or follow a link) merely to decide whether to discard a zero.
    let possible = |raw: PathBuf| !matches!(raw.symlink_metadata(), Err(e) if e.kind() == std::io::ErrorKind::NotFound);
    formats::RAW_EXTS.iter().any(|ext| possible(path.with_extension(ext)) || possible(path.with_extension(ext.to_uppercase())))
}

/// `xmp` is the file's XMP packet, where it is and what it says, read before the file was closed.
/// Returns `Ok(true)` when written embedded, `Ok(false)` when the JPEG APP1 limit would be exceeded.
fn prepare_jpeg(plan: &mut Plan, path: &Path, info: &jpeg::JpegInfo, xmp: Option<(u64, usize, Vec<u8>)>, op: XmpOp<'_>, explicit_zero: bool) -> Result<bool> {
    if let Some((pos, len, old)) = xmp {
        match op.patch(&old) {
            Some(Patch::Same(v)) => {
                plan.photos.push(Change::patch(path, vec![(pos, v)])?);
                return Ok(true);
            }
            Some(Patch::Resized(v)) if v.len() + jpeg::XMP_HEADER.len() <= MAX_APP1_BODY => {
                let file = fs::read(path)?;
                let seg_start = (pos as usize) - jpeg::XMP_HEADER.len() - 4;
                let seg_len = ((v.len() + jpeg::XMP_HEADER.len() + 2) as u16).to_be_bytes();
                plan.photos.push(Change::Replace(Replacement::stage(
                    path,
                    &[&file[..seg_start + 2], &seg_len, jpeg::XMP_HEADER, &v, &file[pos as usize + len..]],
                    Some(fs::metadata(path)?.modified()?),
                )?));
                return Ok(true);
            }
            Some(Patch::Resized(_)) => return Ok(false),
            None => return Err(Error::Unsupported("XMP packet cannot be updated")),
        }
    }
    if op.is_clearing() && !explicit_zero {
        return Ok(true);
    }
    // No XMP yet: add a segment after the leading APP0/APP1 block.
    let at = info
        .segments
        .iter()
        .take_while(|s| matches!(s.marker, 0xE0 | 0xE1))
        .last()
        .map_or(2, |s| s.pos as usize + s.len as usize);
    let packet = op.fresh_packet(None);
    if packet.len() + jpeg::XMP_HEADER.len() > MAX_APP1_BODY {
        return Ok(false);
    }
    let seg_len = ((packet.len() + jpeg::XMP_HEADER.len() + 2) as u16).to_be_bytes();
    let file = fs::read(path)?;
    let parts: &[&[u8]] = &[&file[..at], &[0xFF, 0xE1], &seg_len, jpeg::XMP_HEADER, &packet, &file[at..]];
    plan.photos.push(Change::Replace(Replacement::stage(path, parts, Some(fs::metadata(path)?.modified()?))?));
    Ok(true)
}

/// How long to wait, one after the other, for a photo that something has open
/// for a moment (decoding it, Explorer, a virus scanner) before giving up.
const BUSY_WAITS: [u64; 5] = [50, 100, 200, 400, 800];

/// The file is open elsewhere in a way that keeps it from being written or replaced.
fn busy(e: &Error) -> bool {
    let Error::Io(e) = e else { return false };
    if cfg!(windows) {
        // Access denied (what replacing an open file gives), sharing and lock violations.
        matches!(e.raw_os_error(), Some(5 | 32 | 33))
    } else {
        e.kind() == std::io::ErrorKind::ResourceBusy
    }
}

fn write_op(path: &Path, op: XmpOp<'_>) -> Result<Stored> {
    retry_busy(|| {
        let mut plan = Plan::default();
        let result = prepare_file(&mut plan, path, op, &RatingBatch::default(), false)?;
        plan.apply()?;
        Ok(result)
    })
}

fn retry_busy(mut op: impl FnMut() -> Result<Stored>) -> Result<Stored> {
    let mut stored = op();
    for wait in BUSY_WAITS {
        if !stored.as_ref().is_err_and(busy) {
            break;
        }
        std::thread::sleep(Duration::from_millis(wait));
        stored = op();
    }
    stored
}

/// Writes a 0..=5 rating for `path`, keeping the file's modification time.
pub fn write(path: &Path, rating: u8) -> Result<Stored> {
    write_to(path, rating, false)
}

/// [`write`], where `raw_sidecar` keeps the rating of a RAW out of the RAW: it
/// goes to the `.xmp` beside it or fails, and the RAW is only ever read, its
/// modification time included. Other files are written as always.
pub fn write_to(path: &Path, rating: u8, raw_sidecar: bool) -> Result<Stored> {
    RatingBatch::new(raw_sidecar).write_shot(&[path], rating)
}

/// The RAW owns a shared XMP rating. Only list a folder if the JPEG could
/// affect its companion, and reuse that listing for the rest of this batch.
#[derive(Default)]
pub struct RatingBatch {
    raw_sidecar: bool,
    raw_stems: Mutex<HashMap<PathBuf, HashSet<String>>>,
}

impl RatingBatch {
    pub fn new(raw_sidecar: bool) -> Self {
        Self { raw_sidecar, ..Self::default() }
    }

    fn has_raw(&self, path: &Path) -> Result<bool> {
        let dir = path.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
        let mut by_dir = self.raw_stems.lock().unwrap();
        let stem = formats::stem_key(path);
        if let Some(stems) = by_dir.get(dir) {
            return Ok(stems.contains(&stem));
        }
        let mut stems = HashSet::new();
        for entry in fs::read_dir(dir)? {
            let file = entry?.path();
            if formats::is_raw(&file) {
                stems.insert(formats::stem_key(&file));
            }
        }
        let found = stems.contains(&stem);
        by_dir.insert(dir.to_owned(), stems);
        Ok(found)
    }

    pub fn write_shot<P: AsRef<Path>>(&self, paths: &[P], rating: u8) -> Result<Stored> {
        if rating > 5 || paths.is_empty() {
            return Err(Error::Unsupported("expected photos and a rating from 0 to 5"));
        }
        let stored = retry_busy(|| {
            let mut plan = Plan::default();
            let mut stored = Stored::Embedded;
            for photo in paths {
                let path = photo.as_ref();
                let paired = !formats::is_raw(path) && paths.iter().any(|p| {
                    let other = p.as_ref();
                    formats::is_raw(other) && path.parent() == other.parent() && formats::stem_key(path) == formats::stem_key(other)
                });
                if prepare_file(&mut plan, path, XmpOp::Rating(rating), self, paired)? == Stored::Sidecar {
                    stored = Stored::Sidecar;
                }
            }
            plan.apply()?;
            Ok(stored)
        })?;
        // A Nikon sidecar belonging to either member can win on refresh.
        // Attempt both even if the first one failed, then report the failure.
        let mut outcome = Ok(stored);
        for path in paths {
            if let Err(e) = sync_rating(path.as_ref(), rating) {
                outcome = Err(e);
            }
        }
        outcome
    }
}

fn sync_rating(path: &Path, rating: u8) -> Result<()> {
    let nikon = crate::nksc::sync(path, rating);
    let others = crate::sidecar::sync(path, rating);
    // Existing Nikon stars outrank XMP on refresh. Capture One and DxO
    // supply stars only when Sift otherwise reads zero. Keep a failed
    // write retryable if the old rating would overrule the user's choice.
    if let Err(e) = nikon {
        let old = crate::nksc::path(path).and_then(|p| fs::read(p).ok());
        if old.as_deref().and_then(crate::nksc::rating).is_some_and(|r| r != rating) {
            return Err(e.into());
        }
    }
    if let Err(e) = others {
        if rating == 0 && crate::sidecar::read_rating(path).is_some() {
            return Err(e.into());
        }
    }
    Ok(())
}

/// Writes Sift's pick/reject flag as standard `xmp:Label` (`1` -> `Green`,
/// `-1` -> `Red`, `0` -> cleared). RAW files are never modified; they
/// write to a `.xmp` sidecar instead.
pub fn write_flag(path: &Path, flag: i8) -> Result<Stored> {
    write_op(path, XmpOp::Flag(flag))
}

/// Writes tags as standard `dc:subject` keywords. RAW files are never modified;
/// they write to a `.xmp` sidecar instead.
pub fn write_subjects(path: &Path, subjects: &[String]) -> Result<Stored> {
    write_op(path, XmpOp::Subjects(subjects))
}

/// Writes Adobe Camera Raw `crs:Exposure2012` to the `.xmp` sidecar (never modifying RAW files).
pub fn write_exposure(path: &Path, ev: f32) -> Result<Stored> {
    write_op(path, XmpOp::Exposure(ev))
}

/// Writes Adobe Camera Raw `crs:ToneCurvePV2012` (none clears it) to the `.xmp` sidecar (never modifying RAW files).
pub fn write_curve(path: &Path, curve: Option<&crate::curve::Curve>) -> Result<Stored> {
    write_op(path, XmpOp::Curve(curve))
}

/// What a photo with a sidecar says about itself: as it is read, or (`alone`) without the sidecar.
fn beside_of(path: &Path, alone: bool) -> Option<XmpMeta> {
    let side = existing_sidecar(path)?;
    let src = Src::open(path).ok()?;
    let p = container::parse(&src);
    Some(read_xmp_beside(&src, &p, (!alone).then_some(side.as_path())))
}

/// Unlocks a photo ([`crate::lock::unlock`]). What a locked JPEG was given went
/// to its sidecar; it now goes into the photo, where it would have gone.
pub fn unlock(path: &Path) -> Result<()> {
    let given = if formats::is_jpeg(path) { beside_of(path, false) } else { None };
    crate::lock::unlock(path)?;
    let (Some(given), Some(now)) = (given, beside_of(path, true)) else { return Ok(()) };
    if now.rating != given.rating {
        write(path, given.rating)?;
    }
    if now.flag != given.flag {
        write_flag(path, given.flag.unwrap_or(0))?;
    }
    if now.subjects != given.subjects {
        write_subjects(path, &given.subjects)?;
    }
    Ok(())
}

fn prepare_file(plan: &mut Plan, path: &Path, op: XmpOp<'_>, batch: &RatingBatch, paired: bool) -> Result<Stored> {
    let existing = checked_sidecar(path)?;
    let src = Src::open(path)?;
    let p = container::parse(&src);
    let jpeg = p.format == Format::Jpeg;
    let raw = formats::is_raw(path);
    let target = destination(raw, jpeg, (raw && batch.raw_sidecar) || src.locked(), op);
    let mirror = SidecarUse::MirrorExisting { keep_zero: !raw && !matches!(op, XmpOp::Rating(_)) };
    if jpeg {
        let info = p.jpeg.clone().ok_or(Error::Malformed)?;
        let xmp = match info.xmp {
            Some((pos, len)) => Some((pos, len, src.read(pos, len).ok_or(Error::Malformed)?)),
            None => None,
        };
        let seed = xmp.as_ref().map(|(_, _, v)| v.clone());
        // Windows may prevent replacing a JPEG while this handle is open.
        drop(p);
        drop(src);
        let rating = matches!(op, XmpOp::Rating(_)) && !raw;
        let shared = paired || (rating && (existing.is_some() || op.is_clearing() || target != Destination::Jpeg) && batch.has_raw(path)?);
        if target != Destination::Jpeg {
            if shared && !paired {
                return Err(Error::Unsupported("unlock the JPEG to rate it separately from its RAW"));
            }
            prepare_sidecar(plan, path, existing, op, SidecarUse::Override, seed.as_deref())?;
            return Ok(Stored::Sidecar);
        }
        let embedded = prepare_jpeg(plan, path, &info, xmp, op, shared && op.is_clearing())?;
        if embedded && shared {
            return Ok(Stored::Embedded);
        }
        if !embedded && rating && !paired && batch.has_raw(path)? {
            return Err(Error::Unsupported("JPEG rating cannot fit independently of its RAW"));
        }
        let usage = if embedded { mirror } else { SidecarUse::Fallback };
        prepare_sidecar(plan, path, existing, op, usage, seed.as_deref())?;
        return Ok(if embedded { Stored::Embedded } else { Stored::Sidecar });
    }

    let packet = p.xmp.filter(|r| r.len <= 1 << 20).and_then(|r| src.read(r.pos, r.len).map(|v| (r.pos, v)));
    let seed = packet.as_ref().map(|(_, v)| v.as_slice());
    let embedded = target == Destination::PatchIfPossible && prepare_patch(plan, path, &p, packet.as_ref(), op)?;
    // For HEIF/TIFF and other non-JPEG companions, XMP outranks embedded
    // metadata. Do not claim to have stored two independent grades in one field.
    if !raw && !paired && matches!(op, XmpOp::Rating(_)) && (!embedded || existing.is_some()) && batch.has_raw(path)? {
        return Err(Error::Unsupported("this file shares the RAW sidecar; rate the pair together"));
    }
    let usage = if embedded {
        mirror
    } else if target == Destination::Sidecar && matches!(op, XmpOp::Rating(_)) {
        SidecarUse::Override
    } else {
        SidecarUse::Fallback
    };
    let written = prepare_sidecar(plan, path, existing, op, usage, seed)?;
    Ok(if embedded || !written { Stored::Embedded } else { Stored::Sidecar })
}

/// Nothing here can grow a container. Only patch fields already present.
fn prepare_patch(plan: &mut Plan, path: &Path, p: &Parsed, packet: Option<&(u64, Vec<u8>)>, op: XmpOp<'_>) -> Result<bool> {
    let mut edits = Vec::new();
    if let Some((pos, old)) = packet {
        if let Some(Patch::Same(v)) = op.patch(old) {
            edits.push((*pos, v));
        }
    }
    if let (XmpOp::Rating(rating), Some((pos, le))) = (op, sony_rating_pos(p)) {
        let v = rating as u32;
        edits.push((pos, if le { v.to_le_bytes() } else { v.to_be_bytes() }.to_vec()));
    }
    if edits.is_empty() {
        return Ok(false);
    }
    plan.photos.push(Change::patch(path, edits)?);
    Ok(true)
}
#[cfg(test)]
mod tests {
    use super::*;

    fn write_sidecar_op(path: &Path, op: XmpOp<'_>, usage: SidecarUse, seed: Option<&[u8]>) -> Result<()> {
        let mut plan = Plan::default();
        prepare_sidecar(&mut plan, path, checked_sidecar(path)?, op, usage, seed)?;
        plan.apply()
    }

    fn jpeg_in(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sift-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("photo.jpg");
        let img = image::RgbImage::from_pixel(64, 48, image::Rgb([120, 90, 60]));
        fs::write(&path, crate::preview::encode_jpeg(&img, 90).unwrap()).unwrap();
        path
    }

    fn xmp_of(path: &Path) -> XmpMeta {
        let src = Src::open(path).unwrap();
        let p = container::parse(&src);
        read_xmp_beside(&src, &p, existing_sidecar(path).as_deref())
    }

    fn rating_of(path: &Path) -> u8 {
        let src = Src::open(path).unwrap();
        read(&src, &container::parse(&src), path)
    }

    #[test]
    fn a_jpeg_being_read_takes_a_rating() {
        let path = jpeg_in("rating-read");
        let reader = fs::File::open(&path).unwrap();
        // No XMP yet: the file is written anew.
        assert_eq!(write(&path, 3).unwrap(), Stored::Embedded);
        drop(reader);
        assert_eq!(rating_of(&path), 3);
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    fn lock(path: &Path) {
        let mut p = fs::metadata(path).unwrap().permissions();
        p.set_readonly(true);
        fs::set_permissions(path, p).unwrap();
    }

    #[test]
    fn a_locked_jpeg_is_never_written_and_its_sidecar_wins_until_unlocked() {
        let path = jpeg_in("locked-jpeg");
        assert_eq!(write(&path, 3).unwrap(), Stored::Embedded);
        lock(&path);
        let bytes = fs::read(&path).unwrap();
        assert_eq!(write(&path, 5).unwrap(), Stored::Sidecar);
        assert_eq!(write_flag(&path, 1).unwrap(), Stored::Sidecar);
        assert_eq!(write_subjects(&path, &["精选".to_string()]).unwrap(), Stored::Sidecar);
        assert_eq!(fs::read(&path).unwrap(), bytes, "a locked photo stays as it was");
        let got = xmp_of(&path);
        assert_eq!((got.rating, got.flag, got.subjects.as_slice()), (5, Some(1), &["精选".to_string()][..]));
        assert_eq!(rating_of(&path), 5);

        unlock(&path).unwrap();
        assert!(!crate::lock::locked(&path));
        assert_ne!(fs::read(&path).unwrap(), bytes, "what it was given went into it");
        fs::remove_file(sidecar_path(&path)).unwrap();
        let got = xmp_of(&path);
        assert_eq!((got.rating, got.flag, got.subjects.as_slice()), (5, Some(1), &["精选".to_string()][..]));
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn clearing_a_locked_jpeg_outweighs_what_it_says() {
        let path = jpeg_in("locked-clear");
        assert_eq!(write(&path, 3).unwrap(), Stored::Embedded);
        lock(&path);
        assert_eq!(write(&path, 0).unwrap(), Stored::Sidecar);
        assert_eq!(rating_of(&path), 0);
        unlock(&path).unwrap();
        assert!(!sidecar_path(&path).exists(), "a sidecar that only said what the photo now says goes");
        assert_eq!(rating_of(&path), 0, "the photo itself was cleared on unlocking");
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn destination_keeps_raw_and_jpeg_policies_separate() {
        use Destination::*;
        assert_eq!(destination(true, false, false, XmpOp::Rating(4)), PatchIfPossible);
        assert_eq!(destination(false, true, false, XmpOp::Rating(4)), Jpeg);
        assert_eq!(destination(true, false, true, XmpOp::Rating(4)), Sidecar);
        assert_eq!(destination(false, true, true, XmpOp::Rating(4)), Sidecar);
        assert_eq!(destination(true, true, false, XmpOp::Rating(4)), Sidecar);
        for op in [XmpOp::Flag(1), XmpOp::Subjects(&["test".into()]), XmpOp::Exposure(0.5), XmpOp::Curve(None)] {
            assert_eq!(destination(true, false, false, op), Sidecar);
        }
    }

    #[test]
    fn a_sidecar_override_can_clear_a_rating_and_keeps_foreign_metadata() {
        let path = jpeg_in("override").with_extension("ARW");
        let side = sidecar_path(&path);
        write_sidecar_op(&path, XmpOp::Rating(0), SidecarUse::Override, None).unwrap();
        assert_eq!(xmp::read_rating(&fs::read(&side).unwrap()), Some(0));
        let packet = br#"<rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:Contrast2012="22" xmp:Rating="3"/>"#;
        fs::write(&side, packet).unwrap();
        write_sidecar_op(&path, XmpOp::Rating(0), SidecarUse::Override, None).unwrap();
        let expected = String::from_utf8(packet.to_vec()).unwrap().replace("Rating=\"3\"", "Rating=\"0\"");
        assert_eq!(fs::read_to_string(&side).unwrap(), expected);
        // Lightroom can extend a packet that still names Sift as creator.
        let original = String::from_utf8(xmp::minimal_packet(4)).unwrap()
            .replace("xmp:Rating", r#"xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:Contrast2012="17" xmp:Rating"#);
        fs::write(&side, &original).unwrap();
        write_sidecar_op(&path, XmpOp::Rating(0), SidecarUse::Fallback, None).unwrap();
        assert_eq!(fs::read_to_string(&side).unwrap(), original.replace("Rating=\"4\"", "Rating=\"0\""));
        fs::write(&side, b"unrecognized sidecar").unwrap();
        assert!(write_sidecar_op(&path, XmpOp::Rating(4), SidecarUse::Fallback, None).is_err());
        assert_eq!(fs::read(&side).unwrap(), b"unrecognized sidecar");
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_locked_raw_takes_its_rating_in_the_sidecar_only() {
        let dir = jpeg_in("locked-raw").parent().unwrap().to_path_buf();
        let raw = dir.join("DSC_0001.NEF");
        fs::write(&raw, b"not really a NEF").unwrap();
        lock(&raw);
        assert_eq!(write(&raw, 4).unwrap(), Stored::Sidecar);
        assert_eq!(fs::read(&raw).unwrap(), b"not really a NEF");
        assert_eq!(xmp::read_rating(&fs::read(sidecar_path(&raw)).unwrap()), Some(4));
        unlock(&raw).unwrap();
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn an_unlocked_jpeg_without_a_sidecar_is_only_unlocked() {
        let path = jpeg_in("locked-plain");
        lock(&path);
        let bytes = fs::read(&path).unwrap();
        unlock(&path).unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert!(!sidecar_path(&path).exists());
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn jpeg_round_trips_rating_label_and_subjects_embedded() {
        let path = jpeg_in("xmp-jpeg-full");
        assert_eq!(write(&path, 4).unwrap(), Stored::Embedded);
        assert_eq!(write_flag(&path, 1).unwrap(), Stored::Embedded);
        assert_eq!(
            write_subjects(&path, &["人像".to_string(), "精选集".to_string()]).unwrap(),
            Stored::Embedded
        );
        assert!(!sidecar_path(&path).exists(), "JPEG should embed without creating a sidecar");
        let got = xmp_of(&path);
        assert_eq!(got.rating, 4);
        assert_eq!(got.flag, Some(1));
        assert_eq!(got.subjects, vec!["人像", "精选集"]);

        // Reject updates label to Red while preserving rating & tags.
        assert_eq!(write_flag(&path, -1).unwrap(), Stored::Embedded);
        let got = xmp_of(&path);
        assert_eq!(got.rating, 4);
        assert_eq!(got.flag, Some(-1));
        assert_eq!(got.subjects, vec!["人像", "精选集"]);

        // Clearing tags and flag leaves rating intact.
        assert_eq!(write_subjects(&path, &[]).unwrap(), Stored::Embedded);
        assert_eq!(write_flag(&path, 0).unwrap(), Stored::Embedded);
        let got = xmp_of(&path);
        assert_eq!(got.rating, 4);
        assert_eq!(got.flag, None);
        assert!(got.subjects.is_empty());
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn raw_never_modified_for_subjects_and_label_uses_sidecar() {
        let dir = std::env::temp_dir().join(format!("sift-xmp-raw-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let raw = dir.join("shot.arw");
        let orig_bytes = b"II\x2A\x00\x08\x00\x00\x00\x00\x00\x00\x00\x00\x00".to_vec();
        fs::write(&raw, &orig_bytes).unwrap();

        assert_eq!(write_subjects(&raw, &["客户A".to_string(), "外景".to_string()]).unwrap(), Stored::Sidecar);
        assert_eq!(write_flag(&raw, 1).unwrap(), Stored::Sidecar);
        assert_eq!(fs::read(&raw).unwrap(), orig_bytes, "RAW file bytes must never be altered");
        assert!(sidecar_path(&raw).is_file());

        let got = xmp_of(&raw);
        assert_eq!(got.flag, Some(1));
        assert_eq!(got.subjects, vec!["客户A", "外景"]);

        // Clearing rating to 0 must NOT delete sidecar while tags/label remain.
        assert_eq!(write(&raw, 0).unwrap(), Stored::Sidecar);
        assert!(sidecar_path(&raw).is_file());
        let got = xmp_of(&raw);
        assert_eq!(got.flag, Some(1));
        assert_eq!(got.subjects, vec!["客户A", "外景"]);

        // Clearing tags and label removes the empty Sift-created sidecar cleanly.
        assert_eq!(write_subjects(&raw, &[]).unwrap(), Stored::Sidecar);
        assert_eq!(write_flag(&raw, 0).unwrap(), Stored::Sidecar);
        assert!(!sidecar_path(&raw).exists(), "empty Sift sidecar should be removed");
        let _ = fs::remove_dir_all(&dir);
    }

    /// The least a RAW needs to carry stars: an XMP packet, Sony's own field, or both.
    fn raw_in(name: &str, file: &str, xmp: Option<&str>, sony: Option<u32>) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sift-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let entry = |tag: u16, typ: u16, count: u32, value: u32| {
            [&tag.to_le_bytes()[..], &typ.to_le_bytes(), &count.to_le_bytes(), &value.to_le_bytes()].concat()
        };
        let ifd = |entries: &[Vec<u8>]| [&(entries.len() as u16).to_le_bytes()[..], &entries.concat(), &[0; 4]].concat();
        // Fixed places: IFD0 at 8, the make at 64, EXIF at 80, the MakerNote at 112, the packet at 144.
        let mut ifd0 = vec![entry(0x010F, 2, 5, 64)];
        if let Some(x) = xmp {
            ifd0.push(entry(0x02BC, 1, x.len() as u32, 144));
        }
        ifd0.push(entry(0x8769, 4, 1, 80));
        let mut bytes = b"II\x2A\x00\x08\x00\x00\x00".to_vec();
        let mut put = |at: usize, part: &[u8]| {
            bytes.resize(at, 0);
            bytes.extend_from_slice(part);
        };
        put(8, &ifd(&ifd0));
        put(64, if sony.is_some() { b"SONY\0" } else { b"TEST\0" });
        put(80, &ifd(&[entry(0x927C, 7, 18, 112)]));
        put(112, &ifd(&[entry(SONY_RATING, 4, 1, sony.unwrap_or(0))]));
        put(144, xmp.unwrap_or("").as_bytes());
        let path = dir.join(file);
        fs::write(&path, bytes).unwrap();
        let long_ago = std::time::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        fs::File::options().write(true).open(&path).unwrap().set_modified(long_ago).unwrap();
        path
    }

    const PACKET: &str = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="3"/></x:xmpmeta>"#;

    /// Content, modification time and, where there is one, the time of the last change of any kind.
    fn state_of(path: &Path) -> (Vec<u8>, std::time::SystemTime, i64) {
        let m = fs::metadata(path).unwrap();
        #[cfg(unix)]
        let changed = { use std::os::unix::fs::MetadataExt; m.ctime() * 1_000_000_000 + m.ctime_nsec() };
        #[cfg(not(unix))]
        let changed = 0;
        (fs::read(path).unwrap(), m.modified().unwrap(), changed)
    }

    #[test]
    fn a_raw_rated_beside_itself_is_not_touched() {
        for (name, file, xmp, sony) in [("beside-nef", "a.NEF", Some(PACKET), None), ("beside-arw", "a.ARW", None, Some(3)), ("beside-both", "b.ARW", Some(PACKET), Some(3))] {
            let raw = raw_in(name, file, xmp, sony);
            assert_eq!(rating_of(&raw), 3, "{name}");
            let before = state_of(&raw);
            for stars in [4, 0, 1, 2, 3, 5, 0] {
                assert_eq!(write_to(&raw, stars, true).unwrap(), Stored::Sidecar);
                assert_eq!(rating_of(&raw), stars, "{name}");
                assert_eq!(state_of(&raw), before, "{name} at {stars}");
            }
            // Switched off again, the RAW takes it as before, and nothing old comes back.
            assert_eq!(write_to(&raw, 2, false).unwrap(), Stored::Embedded);
            assert_eq!(rating_of(&raw), 2);
            assert_ne!(fs::read(&raw).unwrap(), before.0);
            let before = state_of(&raw);
            assert_eq!(write_to(&raw, 5, true).unwrap(), Stored::Sidecar);
            assert_eq!((rating_of(&raw), state_of(&raw)), (5, before));
            fs::remove_dir_all(raw.parent().unwrap()).unwrap();
        }
    }

    #[test]
    fn a_raw_whose_sidecar_cannot_be_written_fails_untouched() {
        let raw = raw_in("beside-refused", "a.ARW", Some(PACKET), Some(3));
        let before = state_of(&raw);
        fs::write(raw.with_extension("xmp"), b"unrecognized sidecar").unwrap();
        assert!(write_to(&raw, 5, true).is_err());
        assert_eq!(state_of(&raw), before);
        assert_eq!(fs::read(raw.with_extension("xmp")).unwrap(), b"unrecognized sidecar");
        fs::remove_dir_all(raw.parent().unwrap()).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn linked_sidecars_are_not_metadata_targets() {
        use std::os::unix::fs::symlink;
        let raw = raw_in("beside-linked", "a.NEF", Some(PACKET), None);
        let before = state_of(&raw);
        let dir = raw.parent().unwrap();
        let other = dir.join("other");
        fs::create_dir(&other).unwrap();
        let packet = other.join("other.xmp");
        fs::write(&packet, PACKET).unwrap();
        symlink(&packet, raw.with_extension("xmp")).unwrap();
        assert!(write_to(&raw, 4, true).is_err());
        assert_eq!(fs::read_to_string(&packet).unwrap(), PACKET);
        fs::remove_file(raw.with_extension("xmp")).unwrap();
        symlink(&other, dir.join("NKSC_PARAM")).unwrap();
        let nikon = other.join("a.NEF.nksc");
        fs::write(&nikon, b"<nine:Rating>3</nine:Rating>").unwrap();
        assert_eq!(write_to(&raw, 5, true).unwrap(), Stored::Sidecar);
        assert_eq!(fs::read(nikon).unwrap(), b"<nine:Rating>3</nine:Rating>");
        assert_eq!(state_of(&raw), before);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rating_never_overwrites_or_removes_another_writers_staging_file() {
        let raw = raw_in("beside-concurrent", "a.NEF", Some(PACKET), None);
        let before = state_of(&raw);
        let temp = raw.with_extension("xmp.sift-tmp");
        fs::write(&temp, b"pending").unwrap();
        assert!(write_to(&raw, 5, true).is_err());
        assert_eq!(fs::read(&temp).unwrap(), b"pending");
        assert!(!sidecar_path(&raw).exists());
        assert_eq!(state_of(&raw), before);
        fs::remove_dir_all(raw.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_conflicting_nikon_rating_can_be_retried_after_a_failed_sync() {
        let raw = raw_in("beside-nksc-busy", "a.NEF", Some(PACKET), None);
        let before = state_of(&raw);
        let side = crate::nksc::path(&raw).unwrap();
        let busy = side.with_extension("nksc.sift-tmp");
        fs::create_dir_all(&busy).unwrap();
        fs::write(&side, b"<nine:Rating>5</nine:Rating>").unwrap();
        assert!(write_to(&raw, 2, true).is_err());
        assert_eq!(crate::nksc::rating(&fs::read(&side).unwrap()), Some(5));
        assert_eq!(xmp_of(&raw).rating, 2);
        fs::remove_dir(busy).unwrap();
        assert_eq!(write_to(&raw, 2, true).unwrap(), Stored::Sidecar);
        assert_eq!(crate::nksc::rating(&fs::read(&side).unwrap()), Some(2));
        assert_eq!(state_of(&raw), before);
        fs::remove_dir_all(raw.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_raw_rated_beside_itself_keeps_the_edits_in_its_sidecar() {
        let raw = raw_in("beside-edits", "a.NEF", Some(PACKET), None);
        let side = raw.with_extension("xmp");
        let edits = PACKET.replace("xmp:Rating", r#"xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:Contrast2012="22" xmp:Rating"#);
        fs::write(&side, &edits).unwrap();
        for stars in [5, 0] {
            write_to(&raw, stars, true).unwrap();
            assert_eq!(fs::read_to_string(&side).unwrap(), edits.replace("Rating=\"3\"", &format!("Rating=\"{stars}\"")));
        }
        fs::remove_dir_all(raw.parent().unwrap()).unwrap();
    }

    #[test]
    fn independent_jpeg_ratings_never_replace_the_raw_rating() {
        for raw_first in [true, false] {
            let raw = raw_in("independent", "a.NeF", Some(PACKET), None);
            let jpg = raw.with_extension("JPG");
            fs::write(&jpg, crate::preview::encode_jpeg(&image::RgbImage::new(64, 48), 90).unwrap()).unwrap();
            let before = state_of(&raw);
            let side = raw.with_extension("XMP");
            fs::write(&side, PACKET).unwrap();
            let order = if raw_first { [(&raw, 5), (&jpg, 2)] } else { [(&jpg, 2), (&raw, 5)] };
            for (path, stars) in order {
                write_to(path, stars, true).unwrap();
            }
            assert_eq!((rating_of(&raw), rating_of(&jpg)), (5, 2));
            let five = fs::read(&side).unwrap();
            for stars in [0, 4, 0] {
                assert_eq!(write_to(&jpg, stars, true).unwrap(), Stored::Embedded);
                assert_eq!((rating_of(&raw), rating_of(&jpg)), (5, stars));
                assert_eq!(fs::read(&side).unwrap(), five);
            }
            assert_eq!(state_of(&raw), before);
            fs::remove_dir_all(raw.parent().unwrap()).unwrap();
        }
    }

    #[test]
    fn clearing_a_jpeg_with_no_packet_is_independent_of_later_raw_stars() {
        let raw = raw_in("independent-zero", "a.ARW", None, Some(3));
        let jpg = raw.with_extension("JPG");
        fs::write(&jpg, crate::preview::encode_jpeg(&image::RgbImage::new(64, 48), 90).unwrap()).unwrap();
        write_to(&jpg, 0, true).unwrap();
        write_to(&raw, 5, true).unwrap();
        assert_eq!((rating_of(&raw), rating_of(&jpg)), (5, 0));
        fs::remove_dir_all(raw.parent().unwrap()).unwrap();
    }

    #[test]
    fn automatic_rating_preflights_the_sidecar_before_patching_the_original() {
        let raw = raw_in("preflight", "a.ARW", Some(PACKET), Some(3));
        let jpg = jpeg_in("preflight-jpeg");
        for path in [&raw, &jpg] {
            let side = path.with_extension("xmp");
            let other = side.with_extension("xmp.sift-tmp");
            fs::write(&other, b"in progress").unwrap();
            for content in ["unknown metadata", PACKET] {
                fs::write(&side, content).unwrap();
                let before = state_of(path);
                assert!(write(path, 4).is_err());
                assert_eq!(state_of(path), before);
                assert_eq!(fs::read_to_string(&side).unwrap(), content);
                assert_eq!(fs::read(&other).unwrap(), b"in progress");
            }
            fs::remove_dir_all(path.parent().unwrap()).unwrap();
        }
    }

    #[test]
    fn a_concurrent_xmp_save_cancels_both_replacement_and_cleanup() {
        let path = jpeg_in("external-editor");
        let side = path.with_extension("xmp");
        for stars in [5, 0] {
            fs::write(&side, xmp::minimal_packet(1)).unwrap();
            let mut plan = Plan::default();
            let before = state_of(&path);
            prepare_file(&mut plan, &path, XmpOp::Rating(stars), &RatingBatch::default(), false).unwrap();
            fs::write(&side, PACKET).unwrap();
            assert!(plan.apply().is_err());
            assert_eq!(fs::read_to_string(&side).unwrap(), PACKET);
            assert_eq!(state_of(&path), before);
            assert!(!path.with_extension("xmp.sift-tmp").exists());
            assert!(!path.with_extension("jpg.sift-tmp").exists());
        }
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_companion_needing_the_raws_sidecar_cannot_silently_replace_its_stars() {
        let raw = raw_in("independent-hif", "a.NEF", Some(PACKET), None);
        let other = raw.with_extension("HIF");
        fs::write(&other, include_bytes!("../assets/pq.heic")).unwrap();
        write_to(&raw, 5, true).unwrap();
        let before = state_of(&other);
        assert!(write_to(&other, 2, true).is_err());
        assert_eq!(rating_of(&raw), 5);
        assert_eq!(state_of(&other), before);
        fs::remove_dir_all(raw.parent().unwrap()).unwrap();
    }

    #[test]
    fn locked_jpeg_needs_the_shared_zero_even_after_clearing_the_embedded_raw() {
        for raw_first in [true, false] {
            let raw = raw_in("locked-pair", "a.NEF", Some(PACKET), None);
            let jpeg = raw.with_extension("JPG");
            fs::write(&jpeg, crate::preview::encode_jpeg(&image::RgbImage::new(64, 48), 90).unwrap()).unwrap();
            write(&jpeg, 3).unwrap();
            lock(&jpeg);
            let before = state_of(&jpeg);
            let side = raw.with_extension("xmp");
            fs::write(&side, xmp::minimal_packet(5)).unwrap();
            assert!(write_to(&jpeg, 1, true).is_err());
            assert_eq!(rating_of(&raw), 5);
            let paths = if raw_first { [&raw, &jpeg] } else { [&jpeg, &raw] };
            for stars in [0, 0, 2, 0] {
                RatingBatch::default().write_shot(&paths, stars).unwrap();
                assert_eq!((rating_of(&raw), rating_of(&jpeg)), (stars, stars));
                assert_eq!(state_of(&jpeg), before);
            }
            crate::lock::unlock(&jpeg).unwrap();
            fs::remove_dir_all(raw.parent().unwrap()).unwrap();
        }
    }

    #[test]
    fn a_read_only_nikon_sidecar_stays_intact_and_can_be_retried_when_unlocked() {
        let raw = raw_in("read-only-sidecar", "a.NEF", Some(PACKET), None);
        let side = crate::nksc::path(&raw).unwrap();
        fs::create_dir_all(side.parent().unwrap()).unwrap();
        fs::write(&side, b"<nine:Rating>5</nine:Rating>").unwrap();
        lock(&side);
        assert!(write_to(&raw, 1, true).is_err());
        assert_eq!(fs::read(&side).unwrap(), b"<nine:Rating>5</nine:Rating>");
        assert!(!side.with_extension("nksc.sift-tmp").exists());
        crate::lock::unlock(&side).unwrap();
        assert_eq!(write_to(&raw, 1, true).unwrap(), Stored::Sidecar);
        assert_eq!(fs::read(&side).unwrap(), b"<nine:Rating>1</nine:Rating>");
        fs::remove_dir_all(raw.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_pair_keeps_an_explicit_zero_even_without_embedded_stars() {
        let raw = raw_in("beside-pair-zero", "a.ArW", None, Some(0));
        let jpeg = raw.with_extension("JPG");
        fs::write(&jpeg, crate::preview::encode_jpeg(&image::RgbImage::new(64, 48), 90).unwrap()).unwrap();
        for stars in [5, 0] {
            for path in [&raw, &jpeg] {
                write_to(path, stars, true).unwrap();
            }
            assert_eq!(xmp::read_rating(&fs::read(sidecar_path(&raw)).unwrap()), Some(stars));
        }
        fs::remove_dir_all(raw.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_cleared_rating_stays_cleared_while_the_raw_still_has_stars() {
        // The JPEG of a pair shares the sidecar, whichever of the two is written first.
        for raw_first in [true, false] {
            let raw = raw_in("cleared-pair", "a.ARW", None, Some(3));
            let jpeg = raw.with_extension("JPG");
            fs::write(&jpeg, crate::preview::encode_jpeg(&image::RgbImage::new(64, 48), 90).unwrap()).unwrap();
            let before = state_of(&raw);
            for path in if raw_first { [&raw, &jpeg] } else { [&jpeg, &raw] } {
                write_to(path, 0, true).unwrap();
            }
            assert_eq!((rating_of(&raw), rating_of(&jpeg)), (0, 0), "RAW first: {raw_first}");
            assert_eq!(state_of(&raw), before);
        }
        // Nor does taking off the last flag bring them back.
        let raw = raw_in("cleared-flag", "a.ARW", None, Some(3));
        let before = state_of(&raw);
        write_to(&raw, 0, true).unwrap();
        write_flag(&raw, 1).unwrap();
        write_subjects(&raw, &["Test".into()]).unwrap();
        write_subjects(&raw, &[]).unwrap();
        write_flag(&raw, 0).unwrap();
        assert_eq!(rating_of(&raw), 0);
        assert_eq!(state_of(&raw), before);
        // With nothing left to outweigh, the empty sidecar goes as it always did.
        write_to(&raw, 0, false).unwrap();
        assert!(!sidecar_path(&raw).exists());
        fs::remove_dir_all(raw.parent().unwrap()).unwrap();
        fs::remove_dir_all(raw_in("cleared-pair", "a.ARW", None, None).parent().unwrap()).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_jpeg_held_for_a_moment_takes_a_rating_once_let_go() {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 1;
        let path = jpeg_in("rating-held");
        // Open as a program that lets nobody replace the file would have it.
        let held = OpenOptions::new().read(true).share_mode(FILE_SHARE_READ).open(&path).unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            drop(held);
        });
        assert_eq!(write(&path, 4).unwrap(), Stored::Embedded);
        release.join().unwrap();
        assert_eq!(rating_of(&path), 4);
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }
}
