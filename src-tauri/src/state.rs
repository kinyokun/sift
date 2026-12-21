use sift_core::animal;
use sift_core::face::Detector;
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock, RwLock};
use std::time::UNIX_EPOCH;

pub type LookBaseEntry = ((PathBuf, u32), Arc<image::RgbImage>);
/// A RAW file decoded into linear data, with the modification time it had.
pub type LinearEntry = (PathBuf, Option<std::time::SystemTime>, Arc<sift_core::develop::Linear>);

/// Byte budget for the in-memory hot cache serving `sift://` requests (96 MiB on desktop, 32 MiB on mobile).
pub const MEM_CACHE_BYTES: usize = if cfg!(mobile) { 32 << 20 } else { 96 << 20 };
/// Skip caching single payloads larger than this in RAM so one huge file never evicts the grid.
const MEM_CACHE_MAX_ENTRY: usize = 24 * 1024 * 1024;
/// Upper bound on cached `fs::metadata` stamps kept in memory.
const STAT_CACHE_LIMIT: usize = 65_536;
/// Maximum queued thumbnail decode requests before the oldest scrolled-past entries are shed.
const MAX_PENDING_THUMBS: usize = 48;

/// Scheduling priority for `sift://` image decoding.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImagePriority {
    /// Main viewer images (`screen`, `full`, `dev`, `orig`, `look`, `clip`, `live`): FIFO, never shed.
    High,
    /// Filmstrip / grid / stack-strip thumbnails (`thumb`): LIFO (newest first), oldest shed under heavy scroll.
    Thumb,
}

struct SchedulerInner {
    max_workers: usize,
    max_pending_thumbs: usize,
    active: usize,
    high: VecDeque<tokio::sync::oneshot::Sender<Option<ImagePermit>>>,
    thumbs: VecDeque<tokio::sync::oneshot::Sender<Option<ImagePermit>>>,
}

/// Priority + LIFO concurrency scheduler for `sift://` decoding.
/// Keeps visible viewer images responsive and ensures rapid filmstrip/grid scrolling
/// decodes the newest visible thumbnails first instead of waiting behind hundreds of
/// long-scrolled-away FIFO requests.
#[derive(Clone)]
pub struct ImageScheduler {
    inner: Arc<Mutex<SchedulerInner>>,
}

pub struct ImagePermit {
    inner: Arc<Mutex<SchedulerInner>>,
}

impl Drop for ImagePermit {
    fn drop(&mut self) {
        // Hand the slot to the next live waiter outside the mutex so a dropped receiver
        // never deadlocks on recursive Drop.
        let next = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            match g.high.pop_front().or_else(|| g.thumbs.pop_back()) {
                Some(tx) => Some(tx),
                None => {
                    g.active = g.active.saturating_sub(1);
                    None
                }
            }
        };
        if let Some(tx) = next {
            // If the receiver was already dropped, `Err(Some(permit))` drops `permit`,
            // which cleanly passes the slot to the next waiter.
            let _ = tx.send(Some(ImagePermit { inner: self.inner.clone() }));
        }
    }
}

impl ImageScheduler {
    pub fn new(max_workers: usize) -> ImageScheduler {
        Self::with_limit(max_workers, MAX_PENDING_THUMBS)
    }

    pub fn with_limit(max_workers: usize, max_pending_thumbs: usize) -> ImageScheduler {
        ImageScheduler {
            inner: Arc::new(Mutex::new(SchedulerInner {
                max_workers: max_workers.max(1),
                max_pending_thumbs: max_pending_thumbs.max(1),
                active: 0,
                high: VecDeque::new(),
                thumbs: VecDeque::new(),
            })),
        }
    }

    /// Acquires a decode slot. Returns `None` if this low-priority thumbnail request was
    /// evicted because newer requests overflowed the pending queue.
    pub async fn acquire(&self, priority: ImagePriority) -> Option<ImagePermit> {
        let (rx, evicted) = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if g.active < g.max_workers && (priority == ImagePriority::High || g.high.is_empty()) {
                g.active += 1;
                return Some(ImagePermit { inner: self.inner.clone() });
            }
            let (tx, rx) = tokio::sync::oneshot::channel();
            let mut evicted = Vec::new();
            match priority {
                ImagePriority::High => g.high.push_back(tx),
                ImagePriority::Thumb => {
                    while g.thumbs.len() >= g.max_pending_thumbs {
                        if let Some(old) = g.thumbs.pop_front() {
                            evicted.push(old);
                        }
                    }
                    g.thumbs.push_back(tx);
                }
            }
            (rx, evicted)
        };
        for old in evicted {
            let _ = old.send(None);
        }
        rx.await.ok().flatten()
    }

    /// True when foreground `sift://` image loads are queued or using at least half the workers,
    /// signalling background tasks (`warm_thumbs`, background XMP re-checks) to yield.
    pub fn has_pressure(&self) -> bool {
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        !g.high.is_empty() || !g.thumbs.is_empty() || g.active >= (g.max_workers / 2).max(1)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileStamp {
    pub len: u64,
    pub mtime_ns: u128,
    pub mtime_ms: u64,
}

impl FileStamp {
    pub fn from_meta(m: &fs::Metadata) -> FileStamp {
        let dur = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok());
        FileStamp {
            len: m.len(),
            mtime_ns: dur.map_or(0, |d| d.as_nanos()),
            mtime_ms: dur.map_or(0, |d| d.as_millis() as u64),
        }
    }
}

struct LruEntry {
    data: Arc<Vec<u8>>,
    touched: u64,
}

/// Byte-bounded hot LRU for encoded renditions served over `sift://`.
pub struct MemLru {
    cap: usize,
    used: usize,
    clock: u64,
    map: HashMap<Arc<Path>, LruEntry>,
    // Share each path with the lookup table. Evicting a large photo no longer
    // scans thousands of thumbnails under the mutex for every victim.
    by_age: std::collections::BTreeMap<u64, Arc<Path>>,
}

impl MemLru {
    pub fn new(cap: usize) -> MemLru {
        MemLru { cap, used: 0, clock: 0, map: HashMap::new(), by_age: Default::default() }
    }

    pub fn get(&mut self, key: &Path) -> Option<Arc<Vec<u8>>> {
        let entry = self.map.get_mut(key)?;
        if entry.touched != self.clock {
            let path = self.by_age.remove(&entry.touched).expect("cached entry has an age");
            self.clock += 1;
            entry.touched = self.clock;
            self.by_age.insert(self.clock, path);
        }
        Some(entry.data.clone())
    }

    pub fn put(&mut self, key: PathBuf, data: Arc<Vec<u8>>) {
        if let Some(old) = self.map.remove(key.as_path()) {
            self.by_age.remove(&old.touched);
            self.used -= old.data.capacity();
        }
        let size = data.capacity();
        if data.is_empty() || size > MEM_CACHE_MAX_ENTRY || size > self.cap {
            return;
        }
        while self.used + size > self.cap {
            let Some((_, victim)) = self.by_age.pop_first() else { break };
            if let Some(removed) = self.map.remove(&victim) {
                self.used -= removed.data.capacity();
            }
        }
        self.clock += 1;
        self.used += size;
        let key: Arc<Path> = key.into();
        self.by_age.insert(self.clock, key.clone());
        self.map.insert(key, LruEntry { data, touched: self.clock });
    }

    pub fn clear(&mut self) {
        *self = Self::new(self.cap);
    }

    #[cfg(test)]
    pub fn used_bytes(&self) -> usize {
        self.used
    }
}

type FlightCell = Arc<(Mutex<Option<Result<Arc<Vec<u8>>, String>>>, Condvar)>;

/// Single-flight deduplication table keyed by cache file path.
/// Concurrent requests for the same rendition wait on the first worker instead
/// of decoding the same HEIC / HDR / RAW image multiple times in parallel.
#[derive(Default)]
pub struct InFlight(Mutex<HashMap<PathBuf, FlightCell>>);

struct FlightGuard<'a> {
    table: &'a InFlight,
    key: PathBuf,
    cell: FlightCell,
    finished: bool,
}

impl Drop for FlightGuard<'_> {
    fn drop(&mut self) {
        if !self.finished {
            let mut slot = self.cell.0.lock().unwrap_or_else(|e| e.into_inner());
            if slot.is_none() {
                *slot = Some(Err("render cancelled".to_string()));
            }
            drop(slot);
            self.table.0.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.key);
            self.cell.1.notify_all();
        }
    }
}

impl InFlight {
    pub fn run(
        &self,
        key: PathBuf,
        make: impl FnOnce() -> sift_core::Result<Arc<Vec<u8>>>,
    ) -> sift_core::Result<Arc<Vec<u8>>> {
        let existing = {
            let mut map = self.0.lock().unwrap();
            if let Some(cell) = map.get(&key) {
                Some(cell.clone())
            } else {
                let cell: FlightCell = Arc::new((Mutex::new(None), Condvar::new()));
                map.insert(key.clone(), cell.clone());
                None
            }
        };
        if let Some(cell) = existing {
            let mut slot = cell.0.lock().unwrap();
            while slot.is_none() {
                slot = cell.1.wait(slot).unwrap();
            }
            return match slot.as_ref().unwrap() {
                Ok(data) => Ok(data.clone()),
                Err(msg) => Err(sift_core::Error::Decode(msg.clone())),
            };
        }

        let cell = self.0.lock().unwrap().get(&key).cloned().unwrap();
        let mut guard = FlightGuard { table: self, key: key.clone(), cell: cell.clone(), finished: false };
        let res = make();
        let shared = match &res {
            Ok(data) => Ok(data.clone()),
            Err(e) => Err(e.to_string()),
        };
        {
            let mut slot = cell.0.lock().unwrap();
            *slot = Some(shared);
        }
        self.0.lock().unwrap().remove(&key);
        cell.1.notify_all();
        guard.finished = true;
        res
    }
}

/// A 65-point cube alone holds over 3 MiB. Keep the working set by bytes
/// rather than clearing the whole library when the 129th look is loaded.
const LOOK_BYTES: usize = if cfg!(mobile) { 12 << 20 } else { 48 << 20 };
const LOOK_BASE_BYTES: usize = if cfg!(mobile) { 16 << 20 } else { 48 << 20 };

#[derive(Default)]
pub struct LookCache {
    loaded: VecDeque<(String, Arc<sift_core::look::Look>)>,
    revisions: HashMap<String, u64>,
    used: usize,
}

impl LookCache {
    fn get(&mut self, id: &str) -> Option<(Arc<sift_core::look::Look>, u64)> {
        let index = self.loaded.iter().position(|(key, _)| key == id)?;
        let revision = *self.revisions.get(id)?;
        let entry = self.loaded.remove(index)?;
        let hit = entry.1.clone();
        self.loaded.push_back(entry);
        Some((hit, revision))
    }

    fn insert(&mut self, id: &str, look: Arc<sift_core::look::Look>, revision: u64) {
        self.remove(id);
        // Keep the small fingerprint after eviction so already-rendered previews
        // can be found in the disk cache without reloading a large table.
        self.revisions.insert(id.to_owned(), revision);
        let bytes = look.heap_bytes();
        if bytes > LOOK_BYTES {
            return;
        }
        while self.used + bytes > LOOK_BYTES || self.loaded.len() >= 128 {
            let Some((_, old)) = self.loaded.pop_front() else { break };
            self.used -= old.heap_bytes();
        }
        self.loaded.push_back((id.to_owned(), look));
        self.used += bytes;
    }

    pub fn remove(&mut self, id: &str) {
        self.revisions.remove(id);
        if let Some(i) = self.loaded.iter().position(|(key, _)| key == id) {
            if let Some((_, old)) = self.loaded.remove(i) {
                self.used -= old.heap_bytes();
            }
        }
    }

    pub fn clear(&mut self) {
        *self = Self::default();
    }
}

pub struct AppState {
    pub cache_dir: PathBuf,
    pub data_dir: PathBuf,
    /// Folders the user opened; nothing outside them is ever read or written.
    pub roots: RwLock<Vec<PathBuf>>,
    pub detector: OnceLock<Option<Detector>>,
    /// Loaded the first time a photo turns out to have no face in it.
    pub animals: OnceLock<Option<animal::Detector>>,
    pub eyes: Mutex<HashMap<String, Option<crate::commands::EyeTarget>>>,
    /// What each file read so far says about its burst or pixel-shift series.
    pub series: Mutex<HashMap<String, sift_core::stack::Hint>>,
    /// Briefs read before, by folder.
    pub briefs: crate::briefs::Kept,
    pub cancel: Arc<AtomicBool>,
    /// Counts the folders thumbnails were made ahead for; a run for an earlier one stops.
    pub warming: std::sync::atomic::AtomicU64,
    /// Priority + LIFO scheduler for `sift://` decodes so rapid scrolling never starves visible images.
    pub images: ImageScheduler,
    /// Hot in-memory LRU cache (96 MiB on desktop, 32 MiB on mobile) for `sift://` encoded responses.
    pub mem_cache: Mutex<MemLru>,
    /// Single-flight deduplication for concurrent decodes of the same cache entry.
    pub inflight: InFlight,
    /// Cached file size + nanosecond mtime keyed by path, paired with URL `v` (mtime_ms)
    /// to avoid repeating `fs::metadata` syscalls on every `sift://` request.
    pub stat_cache: RwLock<HashMap<PathBuf, FileStamp>>,
    pub transfer: Mutex<Option<crate::transfer::Handle>>,
    /// Imported looks, loaded on first use.
    pub looks: Mutex<LookCache>,
    look_load: Mutex<()>,
    /// Small bounded LRU of decoded base images for Look Wall / rapid look switching.
    pub look_base: Mutex<VecDeque<LookBaseEntry>>,
    /// Nikon's own NEF renderer, when the user has installed the SDK.
    pub nikon: RwLock<Option<Arc<sift_core::nikon::Engine>>>,
    /// The RAW file last developed again for its exposure or tone curve, kept
    /// linear and whole (a few hundred MB at most): the next change to the
    /// same photo needs no decoding.
    pub linear: Mutex<Option<LinearEntry>>,
    /// The results files of the folders beside their photos, as last read or written.
    pub shared: crate::results::Shared,
    pub completed_export: Mutex<Option<crate::delivery::Receipt>>,
}

impl AppState {
    pub fn new(cache_dir: PathBuf, data_dir: PathBuf) -> AppState {
        let workers = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(4, 10);
        // Versions up to 0.1 kept a copy of Nikon's SDK here; it is part of the app now.
        let _ = std::fs::remove_dir_all(data_dir.join("nikon-sdk"));
        AppState {
            cache_dir,
            data_dir,
            roots: RwLock::new(Vec::new()),
            detector: OnceLock::new(),
            animals: OnceLock::new(),
            eyes: Mutex::new(HashMap::new()),
            series: Mutex::new(HashMap::new()),
            briefs: Default::default(),
            cancel: Arc::new(AtomicBool::new(false)),
            warming: Default::default(),
            images: ImageScheduler::new(workers),
            mem_cache: Mutex::new(MemLru::new(MEM_CACHE_BYTES)),
            inflight: InFlight::default(),
            stat_cache: RwLock::new(HashMap::new()),
            transfer: Mutex::new(None),
            looks: Mutex::new(LookCache::default()),
            look_load: Mutex::new(()),
            look_base: Mutex::new(VecDeque::with_capacity(4)),
            nikon: RwLock::new(None),
            linear: Mutex::new(None),
            shared: Default::default(),
            completed_export: Mutex::new(None),
        }
    }

    /// Records a freshly observed file stamp so hot `sift://` requests carrying
    /// the matching URL `v` (`mtime_ms`) do not need to call `fs::metadata`.
    pub fn remember_stat(&self, path: &Path, stamp: FileStamp) {
        let mut map = self.stat_cache.write().unwrap();
        if let Some(old) = map.get_mut(path) {
            if *old == stamp {
                return;
            }
            *old = stamp;
            drop(map);
            self.discard_look_base(path);
        } else {
            if map.len() >= STAT_CACHE_LIMIT {
                map.clear();
            }
            map.insert(path.to_path_buf(), stamp);
        }
    }

    pub fn invalidate_stat(&self, path: &Path) {
        self.stat_cache.write().unwrap().remove(path);
        self.discard_look_base(path);
    }

    fn discard_look_base(&self, path: &Path) {
        self.look_base.lock().unwrap().retain(|((p, _), _)| p != path);
    }

    /// Resolves `(len, mtime_ns)` for `path`, reusing the cached stamp when the
    /// request's URL version (`mtime_ms`) matches, avoiding per-request `stat`.
    pub fn stamp_for(&self, path: &Path, url_v: Option<u64>) -> (u64, u128) {
        if let Some(v) = url_v.filter(|&v| v > 0) {
            if let Some(hit) = self.stat_cache.read().unwrap().get(path).copied() {
                if hit.mtime_ms == v {
                    return (hit.len, hit.mtime_ns);
                }
            }
        }
        let stamp = fs::metadata(path).map(|m| FileStamp::from_meta(&m)).unwrap_or(FileStamp {
            len: 0,
            mtime_ns: 0,
            mtime_ms: 0,
        });
        if stamp.len > 0 || stamp.mtime_ns > 0 {
            self.remember_stat(path, stamp);
        }
        (stamp.len, stamp.mtime_ns)
    }

    /// Cache location for a rendition of `path`, using cached file metadata when
    /// `url_v` matches to avoid extra `fs::metadata` syscalls.
    pub fn cache_file_versioned(&self, kind: &str, path: &Path, edge: u32, url_v: Option<u64>) -> PathBuf {
        let (len, mtime) = self.stamp_for(path, url_v);
        cache_file_for_stamp(&self.cache_dir, kind, path, edge, len, mtime)
    }

    /// Reads an entry from the hot in-memory LRU without touching the filesystem.
    pub fn mem_get(&self, file: &Path) -> Option<Arc<Vec<u8>>> {
        self.mem_cache.lock().unwrap().get(file)
    }

    /// Reads an entry from memory LRU or disk cache (promoting disk hits into RAM).
    pub fn read_hot_or_disk(&self, file: &Path) -> Option<Arc<Vec<u8>>> {
        if let Some(hit) = self.mem_get(file) {
            return Some(hit);
        }
        let data = Arc::new(read_cached(file)?);
        self.mem_cache.lock().unwrap().put(file.to_path_buf(), data.clone());
        Some(data)
    }

    /// The producer promotes the result before waking waiters. Background
    /// warming and concurrent readers can share it without copying a JPEG.
    pub fn cached_shared(&self, file: &Path, make: impl FnOnce() -> sift_core::Result<Vec<u8>>) -> sift_core::Result<Arc<Vec<u8>>> {
        if let Some(hit) = self.mem_get(file) {
            return Ok(hit);
        }
        self.inflight.run(file.to_path_buf(), || {
            if let Some(hit) = self.read_hot_or_disk(file) {
                return Ok(hit);
            }
            let bytes = Arc::new(make()?);
            put_whole(file, &bytes);
            self.mem_cache.lock().unwrap().put(file.to_path_buf(), bytes.clone());
            Ok(bytes)
        })
    }

    pub fn cached_bytes(&self, file: &Path, make: impl FnOnce() -> sift_core::Result<Vec<u8>>) -> sift_core::Result<Vec<u8>> {
        self.cached_shared(file, make).map(Arc::unwrap_or_clone)
    }

    /// Drop idle working images after leaving the editor. An export or a new
    /// preview can still own the engine. Never interrupt it or wait on a decode.
    /// Returns false if a renderer is busy so the UI can retry while idle.
    pub fn release_render_memory(&self) -> bool {
        let mut done = true;
        if let Ok(mut slot) = self.linear.try_lock() {
            *slot = None;
        } else {
            done = false;
        }
        self.look_base.lock().unwrap().clear();
        let Ok(mut engine) = self.nikon.try_write() else { return false };
        let idle = engine.take_if(|e| Arc::strong_count(e) == 1);
        done &= engine.is_none();
        // Shutting down an idle SDK process may wait on the OS. Release the lock first.
        drop(engine);
        drop(idle);
        done
    }

    /// Nikon's renderer, if this build ships it.
    pub fn nikon(&self) -> Option<Arc<sift_core::nikon::Engine>> {
        use sift_core::nikon::Engine;
        if let Some(engine) = self.nikon.read().unwrap().as_ref() {
            return Some(engine.clone());
        }
        let engine = Arc::new(Engine::new(Engine::bundled()?));
        *self.nikon.write().unwrap() = Some(engine.clone());
        Some(engine)
    }

    /// Whether `path` would be developed by Nikon's renderer.
    pub fn nikon_for(&self, path: &Path) -> Option<Arc<sift_core::nikon::Engine>> {
        sift_core::nikon::handles(path).then(|| self.nikon()).flatten()
    }

    pub fn looks_dir(&self) -> PathBuf {
        self.data_dir.join("looks")
    }

    /// A look from the library by id (its file name).
    pub fn look(&self, id: &str) -> Result<Arc<sift_core::look::Look>, String> {
        self.look_with_revision(id).map(|(look, _)| look)
    }

    pub fn look_revision(&self, id: &str) -> Option<u64> {
        self.looks.lock().unwrap().revisions.get(id).copied()
    }

    pub fn invalidate_look(&self, id: &str) {
        // A parse that began before replacement must not repopulate a stale entry.
        let _loading = self.look_load.lock().unwrap();
        self.looks.lock().unwrap().remove(id);
    }

    pub fn look_with_revision(&self, id: &str) -> Result<(Arc<sift_core::look::Look>, u64), String> {
        if let Some(hit) = self.looks.lock().unwrap().get(id) {
            return Ok(hit);
        }
        if Path::new(id).file_name().is_none_or(|n| n != id) {
            return Err(format!("unknown look: {id}"));
        }
        // Decode a cold LUT only once across concurrent preview requests. Hot
        // reads and revision lookups do not wait for file I/O or parsing.
        let _loading = self.look_load.lock().unwrap();
        if let Some(hit) = self.looks.lock().unwrap().get(id) {
            return Ok(hit);
        }
        let file = self.looks_dir().join(id);
        let bytes = fs::read(&file).map_err(|e| format!("{id}: {e}"))?;
        let revision = fnv1a(&[&bytes]);
        let look = Arc::new(sift_core::look::load_bytes(&file, &bytes).map_err(|e| e.to_string())?);
        self.looks.lock().unwrap().insert(id, look.clone(), revision);
        Ok((look, revision))
    }

    /// `path` decoded into linear data, kept for the next request. Requests
    /// for it wait while it is decoded, so it is decoded once.
    pub fn linear(&self, path: &Path) -> sift_core::Result<Arc<sift_core::develop::Linear>> {
        let modified = std::fs::metadata(path).and_then(|m| m.modified()).ok();
        let mut slot = self.linear.lock().unwrap();
        if let Some((p, m, hit)) = slot.as_ref() {
            if p == path && *m == modified {
                return Ok(hit.clone());
            }
        }
        *slot = None;
        let decoded = Arc::new(sift_core::develop::Linear::decode(path)?);
        *slot = Some((path.to_path_buf(), modified, decoded.clone()));
        Ok(decoded)
    }

    /// Cached base RGB image for look rendering at `edge` (capacity 3).
    pub fn look_base_get(&self, path: &Path, edge: u32) -> Option<Arc<image::RgbImage>> {
        let mut q = self.look_base.lock().unwrap();
        let pos = q.iter().position(|((p, e), _)| p == path && *e == edge)?;
        let entry = q.remove(pos)?;
        let img = entry.1.clone();
        q.push_back(entry);
        Some(img)
    }

    pub fn look_base_put(&self, path: &Path, edge: u32, img: Arc<image::RgbImage>) {
        let mut q = self.look_base.lock().unwrap();
        if let Some(pos) = q.iter().position(|((p, e), _)| p == path && *e == edge) {
            q.remove(pos);
        }
        let bytes = img.as_raw().capacity();
        if bytes > LOOK_BASE_BYTES {
            return;
        }
        let mut used: usize = q.iter().map(|(_, image)| image.as_raw().capacity()).sum();
        while q.len() >= 3 || used + bytes > LOOK_BASE_BYTES {
            let Some((_, old)) = q.pop_front() else { break };
            used -= old.as_raw().capacity();
        }
        q.push_back(((path.to_path_buf(), edge), img));
    }

    pub fn allow(&self, root: &Path) {
        let mut roots = self.roots.write().unwrap();
        if !roots.iter().any(|r| r == root) {
            roots.push(root.to_path_buf());
        }
    }

    /// Returns `path` if it lies inside an opened folder.
    pub fn check(&self, path: &str) -> Result<PathBuf, String> {
        let p = PathBuf::from(path);
        let clean = p.is_absolute() && !p.components().any(|c| matches!(c, Component::ParentDir));
        if clean && self.roots.read().unwrap().iter().any(|r| p.starts_with(r)) {
            Ok(p)
        } else {
            Err(format!("not inside an opened folder: {path}"))
        }
    }

    pub fn detector(&self) -> Option<&Detector> {
        self.detector.get_or_init(|| Detector::new().ok()).as_ref()
    }

    pub fn animals(&self) -> Option<&animal::Detector> {
        self.animals.get_or_init(|| animal::Detector::new().ok()).as_ref()
    }
}

pub fn fnv1a(parts: &[&[u8]]) -> u64 {
    let mut h = 0xcbf29ce484222325u64;
    for part in parts {
        for &b in *part {
            h = (h ^ b as u64).wrapping_mul(0x100000001b3);
        }
        h = (h ^ 0xff).wrapping_mul(0x100000001b3);
    }
    h
}

pub fn path_hash(path: &Path) -> String {
    format!("{:016x}", fnv1a(&[path.to_string_lossy().as_bytes()]))
}

pub fn cache_file_for_stamp(cache_dir: &Path, kind: &str, path: &Path, edge: u32, len: u64, mtime: u128) -> PathBuf {
    // Only HEIF and CR3 previews need new pixels after the HEVC decoder change.
    let hevc = path.extension().is_some_and(|ext| ["heic", "heif", "hif", "cr3"].iter().any(|x| ext.eq_ignore_ascii_case(x)));
    let name = path.to_string_lossy();
    let parts = [name.as_bytes(), &len.to_le_bytes(), &mtime.to_le_bytes(), &edge.to_le_bytes(), b"hevc2"];
    let h = fnv1a(if hevc { &parts } else { &parts[..4] });
    cache_dir.join(kind).join(format!("{:02x}", h & 0xff)).join(format!("{h:016x}.jpg"))
}

/// Cache location for a rendition of `path`. The key covers size and
/// modification time, so an edited file never serves a stale image.
pub fn cache_file(cache_dir: &Path, kind: &str, path: &Path, edge: u32) -> PathBuf {
    let (len, mtime) = fs::metadata(path)
        .map(|m| {
            let t = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
            (m.len(), t)
        })
        .unwrap_or((0, 0));
    cache_file_for_stamp(cache_dir, kind, path, edge, len, mtime)
}

/// Reads a complete cached JPEG from disk if present and valid.
pub fn read_cached(file: &Path) -> Option<Vec<u8>> {
    let data = fs::read(file).ok()?;
    whole_jpeg(&data).then_some(data)
}

pub fn cached(file: &Path, make: impl FnOnce() -> sift_core::Result<Vec<u8>>) -> sift_core::Result<Vec<u8>> {
    if let Some(data) = read_cached(file) {
        return Ok(data);
    }
    let data = make()?;
    put_whole(file, &data);
    Ok(data)
}

/// A JPEG from its start to its end marker; previews taken from RAW files may
/// be padded with zeros after it.
fn whole_jpeg(data: &[u8]) -> bool {
    let end = data.iter().rposition(|&b| b != 0).map_or(0, |i| i + 1);
    data.starts_with(&[0xFF, 0xD8]) && data[..end].ends_with(&[0xFF, 0xD9])
}

/// Writes `data` to `file` whole or not at all. Each write goes through a
/// temporary file of its own: the grid and the thumbnails made ahead can make
/// the same entry at once, and a shared one would mix their bytes.
pub fn put_whole(file: &Path, data: &[u8]) {
    static WRITES: AtomicU64 = AtomicU64::new(0);
    if let Some(dir) = file.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let n = WRITES.fetch_add(1, Ordering::Relaxed);
    let tmp = file.with_extension(format!("tmp{}-{n}", std::process::id()));
    if fs::write(&tmp, data).is_err() || fs::rename(&tmp, file).is_err() {
        let _ = fs::remove_file(&tmp);
    }
}

// Only these versioned directories hold rebuildable data. Unknown directories, in
// particular legacy Apple Photos workspaces, can contain the user's only copy of an edit.
fn cache_dirs(root: &Path, include_indexes: bool) -> impl Iterator<Item = PathBuf> {
    fs::read_dir(root).into_iter().flatten().flatten().filter_map(move |entry| {
        if !entry.file_type().ok()?.is_dir() {
            return None;
        }
        let name = entry.file_name();
        let name = name.to_str()?;
        let rendition = ["thumb", "screen", "dev", "orig", "look", "hdr", "hdrfull", "heiffull"]
            .iter().any(|prefix| name.strip_prefix(prefix).is_some_and(|tail| tail.starts_with(|c: char| c.is_ascii_digit())));
        let index = name.starts_with("briefs") || name.starts_with("eyes");
        (rendition || (include_indexes && index)).then(|| entry.path())
    })
}

pub fn cache_size(root: &Path) -> u64 {
    cache_dirs(root, true).map(|path| dir_size(&path)).sum()
}

pub fn clear_cache_files(root: &Path) -> std::io::Result<()> {
    for dir in cache_dirs(root, true) {
        if let Err(e) = fs::remove_dir_all(dir) {
            if e.kind() != std::io::ErrorKind::NotFound {
                return Err(e);
            }
        }
    }
    Ok(())
}

/// Default automatic disk cache cap (3 GiB). Older cached renditions are
/// pruned in the background on startup down to 80% of this cap.
pub const DEFAULT_CACHE_CAP: u64 = 3 * 1024 * 1024 * 1024;

/// Removes the oldest cached rendition files under `cache_dir` when their
/// total size exceeds `max_bytes`, stopping once total size drops below 80%
/// of `max_bytes`. Keeps metadata caches (`briefs*`, `eyes*`) intact.
pub fn prune_cache(cache_dir: &Path, max_bytes: u64) -> u64 {
    fn collect(dir: &Path, out: &mut Vec<(PathBuf, u64, std::time::SystemTime)>) {
        let Ok(rd) = fs::read_dir(dir) else { return };
        for entry in rd.flatten() {
            let p = entry.path();
            let Ok(m) = entry.metadata() else { continue };
            if m.is_dir() {
                collect(&p, out);
            } else if m.is_file() {
                let t = m.modified().unwrap_or(UNIX_EPOCH);
                out.push((p, m.len(), t));
            }
        }
    }
    let mut files = Vec::new();
    for dir in cache_dirs(cache_dir, false) {
        collect(&dir, &mut files);
    }
    let mut total: u64 = files.iter().map(|(_, len, _)| *len).sum();
    if total <= max_bytes {
        return 0;
    }
    let target = max_bytes * 4 / 5;
    files.sort_by_key(|(_, _, t)| *t);
    let mut freed = 0u64;
    for (p, len, _) in files {
        if total <= target {
            break;
        }
        if fs::remove_file(&p).is_ok() {
            total = total.saturating_sub(len);
            freed += len;
        }
    }
    freed
}

pub fn dir_size(dir: &Path) -> u64 {
    fs::read_dir(dir).map_or(0, |rd| {
        rd.flatten()
            .map(|e| match e.metadata() {
                Ok(m) if m.is_dir() => dir_size(&e.path()),
                Ok(m) => m.len(),
                Err(_) => 0,
            })
            .sum()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    fn jpeg(len: usize) -> Vec<u8> {
        let mut data = vec![0xFF, 0xD8];
        data.resize(len - 2, 0x55);
        data.extend([0xFF, 0xD9]);
        data
    }

    #[test]
    fn a_jpeg_cut_short_is_made_again() {
        let dir = std::env::temp_dir().join(format!("sift-cached-{}", std::process::id()));
        let file = dir.join("a.jpg");
        let whole = jpeg(1000);
        put_whole(&file, &whole[..600]);
        assert_eq!(cached(&file, || Ok(whole.clone())).unwrap(), whole);
        assert_eq!(fs::read(&file).unwrap(), whole);
        // What is whole is taken as it is, padding after the end marker too.
        let padded = [whole.clone(), vec![0; 64]].concat();
        put_whole(&file, &padded);
        assert_eq!(cached(&file, || panic!("made again")).unwrap(), padded);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn entries_made_at_once_are_not_mixed() {
        let dir = std::env::temp_dir().join(format!("sift-cached-mixed-{}", std::process::id()));
        let file = dir.join("b.jpg");
        let (long, short) = (jpeg(4 << 20), jpeg(1 << 10));
        for _ in 0..20 {
            let _ = fs::remove_file(&file);
            std::thread::scope(|s| {
                for k in 0..8 {
                    let (file, data) = (&file, if k % 2 == 0 { &long } else { &short });
                    s.spawn(move || put_whole(file, data));
                }
            });
            let got = fs::read(&file).unwrap();
            assert!(got == long || got == short, "{} bytes, neither entry", got.len());
        }
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1, "temporary files left behind");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn mem_lru_evicts_least_recently_used_within_budget() {
        let mut lru = MemLru::new(100);
        lru.put(PathBuf::from("a"), Arc::new(vec![1; 40]));
        lru.put(PathBuf::from("b"), Arc::new(vec![2; 40]));
        assert!(lru.get(Path::new("a")).is_some()); // touch "a" so "b" is oldest
        lru.put(PathBuf::from("c"), Arc::new(vec![3; 40]));
        assert!(lru.get(Path::new("a")).is_some(), "recently read entry must stay");
        assert!(lru.get(Path::new("b")).is_none(), "oldest entry must be evicted");
        assert!(lru.get(Path::new("c")).is_some());
        assert_eq!(lru.used_bytes(), 80);
    }

    #[test]
    fn replacement_and_eviction_charge_allocated_capacity_once() {
        let mut cache = MemLru::new(100);
        let a = Path::new("a");
        let mut data = Vec::with_capacity(75);
        data.push(1);
        cache.put(a.into(), Arc::new(data));
        assert_eq!(cache.used_bytes(), 75);
        for i in 0..500 {
            cache.put(a.into(), Arc::new(vec![i as u8; 40]));
            assert_eq!(cache.get(a).unwrap()[0], i as u8);
            assert_eq!((cache.by_age.len(), cache.used_bytes()), (1, 40));
        }
        cache.put(a.into(), Arc::new(vec![0; 101]));
        assert!(cache.get(a).is_none());
        assert_eq!(cache.used_bytes(), 0);
        for i in 0..100 {
            cache.put(PathBuf::from(i.to_string()), Arc::new(vec![1]));
        }
        cache.get(Path::new("0")).unwrap();
        cache.put(a.into(), Arc::new(vec![0; 99]));
        assert_eq!(cache.by_age.len(), 2);
        assert!(cache.get(Path::new("0")).is_some());
        cache.clear();
        assert_eq!((cache.used_bytes(), cache.by_age.len()), (0, 0));
    }

    #[test]
    fn idle_release_preserves_active_renders_and_replaces_stale_bases() {
        let dir = std::env::temp_dir().join(format!("sift-state-idle-{}", std::process::id()));
        let state = AppState::new(dir.join("cache"), dir.join("data"));
        let path = dir.join("a.NEF");
        let stamp = FileStamp { len: 100, mtime_ns: 1, mtime_ms: 0 };
        state.remember_stat(&path, stamp);
        let pixels = Arc::new(image::RgbImage::new(4, 3));
        state.look_base_put(&path, 4, pixels.clone());
        state.remember_stat(&path, stamp);
        assert!(Arc::ptr_eq(&pixels, &state.look_base_get(&path, 4).unwrap()));
        state.remember_stat(&path, FileStamp { mtime_ns: 2, ..stamp });
        assert!(state.look_base_get(&path, 4).is_none());
        state.look_base_put(&path, 4, pixels);
        let active = Arc::new(sift_core::nikon::Engine::new(dir));
        *state.nikon.write().unwrap() = Some(active.clone());
        assert!(!state.release_render_memory());
        assert!(state.look_base_get(&path, 4).is_none());
        assert!(state.nikon.read().unwrap().is_some());
        drop(active);
        let busy = state.linear.lock().unwrap();
        assert!(!state.release_render_memory());
        drop(busy);
        assert!(state.release_render_memory());
        assert!(state.nikon.read().unwrap().is_none());
    }

    #[test]
    fn warming_and_visible_requests_share_one_encoded_buffer() {
        let dir = std::env::temp_dir().join(format!("sift-state-shared-{}", std::process::id()));
        let state = AppState::new(dir.join("cache"), dir.join("data"));
        let key = dir.join("cache/thumb.jpg");
        let a = state.cached_shared(&key, || Ok(jpeg(1024))).unwrap();
        let b = state.cached_shared(&key, || panic!("already warm")).unwrap();
        assert!(Arc::ptr_eq(&a, &b));
        assert_eq!(state.mem_cache.lock().unwrap().by_age.len(), 1);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn decoder_change_only_rekeys_hevc_renditions() {
        let root = Path::new("cache");
        for name in ["image.jpg", "image.NEF", "image.HEIC", "image.heif", "image.HIF", "image.CR3"] {
            let got = cache_file_for_stamp(root, "thumb3", Path::new(name), 256, 128, 900);
            let old = fnv1a(&[name.as_bytes(), &128u64.to_le_bytes(), &900u128.to_le_bytes(), &256u32.to_le_bytes()]);
            assert_eq!(got.ends_with(format!("{old:016x}.jpg")), matches!(name, "image.jpg" | "image.NEF"));
        }
    }

    #[test]
    fn single_flight_deduplicates_concurrent_renders() {
        let dir = std::env::temp_dir().join(format!("sift-sf-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let state = Arc::new(AppState::new(dir.join("cache"), dir.join("data")));
        let key = dir.join("cache/test/one.jpg");
        let calls = Arc::new(AtomicUsize::new(0));
        let whole = jpeg(2048);

        let handles: Vec<_> = (0..8)
            .map(|_| {
                let st = state.clone();
                let k = key.clone();
                let c = calls.clone();
                let w = whole.clone();
                std::thread::spawn(move || {
                    st.cached_bytes(&k, || {
                        c.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(std::time::Duration::from_millis(40));
                        Ok(w)
                    })
                    .unwrap()
                })
            })
            .collect();

        for h in handles {
            assert_eq!(h.join().unwrap(), whole);
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1, "concurrent callers must share one render");
        assert!(state.mem_get(&key).is_some(), "result must be warm in RAM LRU");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn clearing_cache_never_touches_apple_photo_workspaces() {
        let root = std::env::temp_dir().join(format!("sift-album-{}", rand::random::<u64>()));
        let album = root.join("apple-photos/Trip");
        fs::create_dir_all(&album).unwrap();
        for name in ["a.jpg", "a.xmp", ".sift.json"] {
            fs::write(album.join(name), b"precious").unwrap();
        }
        for name in ["thumb3", "look4-test", "eyes1", "briefs1"] {
            fs::create_dir_all(root.join(name)).unwrap();
            fs::write(root.join(name).join("tmp"), b"data").unwrap();
        }
        assert_eq!(cache_size(&root), 16);
        assert_eq!(prune_cache(&root, 1), 8);
        assert_eq!(cache_size(&root), 8);
        clear_cache_files(&root).unwrap();
        assert_eq!(cache_size(&root), 0);
        for name in ["a.jpg", "a.xmp", ".sift.json"] {
            assert_eq!(fs::read(album.join(name)).unwrap(), b"precious");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn prune_cache_evicts_oldest_and_keeps_briefs() {
        let dir = std::env::temp_dir().join(format!("sift-prune-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let thumbs = dir.join("thumb3/00");
        let briefs = dir.join("briefs1");
        fs::create_dir_all(&thumbs).unwrap();
        fs::create_dir_all(&briefs).unwrap();
        let old = thumbs.join("old.jpg");
        let mid = thumbs.join("mid.jpg");
        let fresh = thumbs.join("fresh.jpg");
        let brief = briefs.join("abc.json");
        fs::write(&old, vec![1u8; 400]).unwrap();
        fs::write(&mid, vec![2u8; 400]).unwrap();
        fs::write(&fresh, vec![3u8; 400]).unwrap();
        fs::write(&brief, b"{}").unwrap();
        // Set explicit mtimes so ordering is deterministic.
        let set_t = |p: &Path, secs: u64| {
            fs::OpenOptions::new().write(true).open(p).unwrap().set_modified(UNIX_EPOCH + std::time::Duration::from_secs(secs)).unwrap();
        };
        set_t(&old, 1000);
        set_t(&mid, 2000);
        set_t(&fresh, 3000);
        let freed = prune_cache(&dir, 900);
        assert!(freed >= 800, "expected >=800 freed, got {freed}");
        assert!(!old.exists() && !mid.exists());
        assert!(fresh.exists());
        assert!(brief.exists(), "briefs cache must not be pruned");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn image_scheduler_prioritizes_high_and_lifo_thumbs_and_sheds_oldest() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let sched = ImageScheduler::with_limit(1, 2);
            let p0 = sched.acquire(ImagePriority::High).await.expect("initial slot");
            assert!(sched.has_pressure());

            // Enqueue 3 thumbnails (limit = 2 -> oldest t1 is shed immediately, leaving [t2, t3])
            // plus 1 high-priority viewer image.
            let t1 = tokio::spawn({
                let s = sched.clone();
                async move { s.acquire(ImagePriority::Thumb).await.is_some() }
            });
            tokio::task::yield_now().await;
            let order = Arc::new(Mutex::new(Vec::<&'static str>::new()));
            let t2 = tokio::spawn({
                let s = sched.clone();
                let o = order.clone();
                async move {
                    let _p = s.acquire(ImagePriority::Thumb).await.expect("t2");
                    o.lock().unwrap().push("t2");
                }
            });
            tokio::task::yield_now().await;
            let t3 = tokio::spawn({
                let s = sched.clone();
                let o = order.clone();
                async move {
                    let _p = s.acquire(ImagePriority::Thumb).await.expect("t3");
                    o.lock().unwrap().push("t3");
                }
            });
            tokio::task::yield_now().await;
            let h1 = tokio::spawn({
                let s = sched.clone();
                let o = order.clone();
                async move {
                    let _p = s.acquire(ImagePriority::High).await.expect("h1");
                    o.lock().unwrap().push("h1");
                }
            });
            tokio::task::yield_now().await;

            // Oldest thumbnail t1 must have been shed immediately.
            assert!(!t1.await.unwrap(), "oldest thumbnail should be shed when pending limit is exceeded");

            // Release the slot: High (h1) must go first, then newest thumb (t3), then older thumb (t2)!
            drop(p0);
            h1.await.unwrap();
            t3.await.unwrap();
            t2.await.unwrap();
            assert_eq!(*order.lock().unwrap(), vec!["h1", "t3", "t2"]);
            assert!(!sched.has_pressure());
        });
    }
}
