//! A ZIP written while it is sent: photos do not compress, so the entries are
//! stored, the length is known before the first byte, and nothing is kept on
//! disk. Every header carries its checksum instead of leaving it to a data
//! descriptor, which the unarchivers of some phones do not read in a stored
//! entry, so a file is read before its header goes out.

use axum::body::{Body, Bytes};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tokio::sync::mpsc;

/// Files up to this size are read once, into memory; a longer one is read
/// once for its checksum and again to send it.
const IN_MEMORY: u64 = 64 << 20;
const CHUNK: usize = 512 * 1024;
const CHUNKS_AHEAD: usize = 4;

const LIMIT32: u64 = u32::MAX as u64;
const UTF8_NAME: u16 = 1 << 11;

struct Entry {
    path: PathBuf,
    name: String,
    size: u64,
    /// Seconds since 1970.
    modified: u64,
    offset: u64,
}

pub struct Bundle {
    entries: Vec<Entry>,
    directory: u64,
    len: u64,
}

/// Names for `files` with no two alike: a file whose name is taken by one of
/// another folder gets a number, and files that belong together (a RAW and
/// its JPEG, a Live Photo's still and movie) get the same one.
fn names(files: &[PathBuf]) -> Vec<String> {
    let split = |p: &Path| {
        let stem = p.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        let ext = p.extension().map_or(String::new(), |x| format!(".{}", x.to_string_lossy()));
        (stem, ext)
    };
    // The second case-only duplicate of an extension belongs to a
    // separate shot even on a case-sensitive source volume.
    let mut occurrences = HashMap::new();
    let mut shots = HashMap::new();
    let mut order = Vec::new();
    for (i, f) in files.iter().enumerate() {
        let (stem, ext) = split(f);
        let stem = stem.to_lowercase();
        let nth = occurrences.entry((f.parent(), stem.clone(), ext.to_lowercase())).or_insert(0usize);
        *nth += 1;
        let key = (f.parent(), stem, *nth);
        shots
            .entry(key.clone())
            .or_insert_with(|| {
                order.push(key);
                Vec::new()
            })
            .push(i);
    }
    let mut taken = HashSet::new();
    let mut out = vec![String::new(); files.len()];
    for key in order {
        let shot = &shots[&key];
        let named = |n: usize| -> Vec<String> {
            shot.iter()
                .map(|&i| {
                    let (stem, ext) = split(&files[i]);
                    if n == 1 { format!("{stem}{ext}") } else { format!("{stem} {n}{ext}") }
                })
                .collect()
        };
        let free = (1..).map(named).find(|names| names.iter().all(|n| !taken.contains(&n.to_lowercase()))).unwrap();
        for (&i, name) in shot.iter().zip(free) {
            taken.insert(name.to_lowercase());
            out[i] = name;
        }
    }
    out
}

impl Bundle {
    /// The archive of `files`, inside a folder when one is given. Only their
    /// sizes are looked up here.
    pub fn of(files: Vec<PathBuf>, folder: Option<&str>) -> io::Result<Bundle> {
        let names = names(&files);
        let mut offset = 0;
        let mut entries = Vec::with_capacity(files.len());
        for (path, name) in files.into_iter().zip(names) {
            let meta = std::fs::metadata(&path)?;
            let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
            let name = folder.map_or_else(|| name.clone(), |dir| format!("{dir}/{name}"));
            let entry = Entry { path, name, size: meta.len(), modified, offset };
            offset += entry.header(0).len() as u64 + entry.size;
            entries.push(entry);
        }
        let mut bundle = Bundle { entries, directory: offset, len: 0 };
        bundle.len = offset + bundle.trailer(&vec![0; bundle.entries.len()]).len() as u64;
        Ok(bundle)
    }

    pub fn len(&self) -> u64 {
        self.len
    }

    /// The archive as a response body. It is written by a thread of its own,
    /// which stops when the other side hangs up.
    pub fn into_body(self) -> Body {
        let (to, from) = mpsc::channel::<io::Result<Bytes>>(CHUNKS_AHEAD);
        tokio::task::spawn_blocking(move || {
            if let Err(e) = self.write(&mut |bytes| to.blocking_send(Ok(bytes)).map_err(|_| io::ErrorKind::BrokenPipe.into())) {
                let _ = to.blocking_send(Err(e));
            }
        });
        Body::from_stream(futures_util::stream::unfold(from, |mut from| async move { from.recv().await.map(|item| (item, from)) }))
    }

    fn write(&self, send: &mut dyn FnMut(Bytes) -> io::Result<()>) -> io::Result<()> {
        let mut sums = Vec::with_capacity(self.entries.len());
        for entry in &self.entries {
            sums.push(entry.write(send)?);
        }
        send(self.trailer(&sums).into())
    }

    /// The central directory and what ends it.
    fn trailer(&self, sums: &[u32]) -> Vec<u8> {
        let mut out = Vec::new();
        for (entry, &sum) in self.entries.iter().zip(sums) {
            entry.listing(sum, &mut out);
        }
        let (count, size) = (self.entries.len() as u64, out.len() as u64);
        if count >= u16::MAX as u64 || size >= LIMIT32 || self.directory >= LIMIT32 {
            let at = self.directory + size;
            u32s(&mut out, &[0x0606_4b50]);
            u64s(&mut out, &[44]);
            u16s(&mut out, &[45, 45]);
            u32s(&mut out, &[0, 0]);
            u64s(&mut out, &[count, count, size, self.directory]);
            u32s(&mut out, &[0x0706_4b50, 0]);
            u64s(&mut out, &[at]);
            u32s(&mut out, &[1]);
        }
        let count = count.min(u16::MAX as u64) as u16;
        u32s(&mut out, &[0x0605_4b50]);
        u16s(&mut out, &[0, 0, count, count]);
        u32s(&mut out, &[size.min(LIMIT32) as u32, self.directory.min(LIMIT32) as u32]);
        u16s(&mut out, &[0]);
        out
    }
}

impl Entry {
    fn write(&self, send: &mut dyn FnMut(Bytes) -> io::Result<()>) -> io::Result<u32> {
        let changed = || io::Error::other("a shared file changed while it was sent");
        let mut file = File::open(&self.path)?;
        if self.size <= IN_MEMORY {
            let mut data = Vec::with_capacity(self.size as usize);
            // One byte more than expected tells a file that has grown.
            (&mut file).take(self.size + 1).read_to_end(&mut data)?;
            if data.len() as u64 != self.size {
                return Err(changed());
            }
            let sum = crc32fast::hash(&data);
            send(self.header(sum).into())?;
            let data = Bytes::from(data);
            for start in (0..data.len()).step_by(CHUNK) {
                send(data.slice(start..data.len().min(start + CHUNK)))?;
            }
            return Ok(sum);
        }
        let mut sum = crc32fast::Hasher::new();
        let mut buf = vec![0; CHUNK];
        let mut read = 0;
        loop {
            match file.read(&mut buf)? {
                0 => break,
                n => {
                    sum.update(&buf[..n]);
                    read += n as u64;
                }
            }
        }
        if read != self.size {
            return Err(changed());
        }
        let sum = sum.finalize();
        send(self.header(sum).into())?;
        let mut again = crc32fast::Hasher::new();
        let mut file = File::open(&self.path)?;
        let mut left = self.size;
        while left > 0 {
            let mut chunk = vec![0; left.min(CHUNK as u64) as usize];
            file.read_exact(&mut chunk)?;
            again.update(&chunk);
            left -= chunk.len() as u64;
            send(chunk.into())?;
        }
        if again.finalize() == sum { Ok(sum) } else { Err(changed()) }
    }

    fn large(&self) -> bool {
        self.size >= LIMIT32
    }

    /// Version needed, flags, method, time and date.
    fn common(&self, version: u16, out: &mut Vec<u8>) {
        let (time, date) = dos_time(self.modified);
        u16s(out, &[version, UTF8_NAME, 0, time, date]);
    }

    /// The modification time in UTC; the date above has no zone.
    fn stamp(&self, out: &mut Vec<u8>) {
        u16s(out, &[0x5455, 5]);
        out.push(1);
        u32s(out, &[self.modified.min(LIMIT32) as u32]);
    }

    fn header(&self, sum: u32) -> Vec<u8> {
        let mut extra = Vec::new();
        if self.large() {
            u16s(&mut extra, &[1, 16]);
            u64s(&mut extra, &[self.size, self.size]);
        }
        self.stamp(&mut extra);
        let size = self.size.min(LIMIT32) as u32;
        let mut out = Vec::new();
        u32s(&mut out, &[0x0403_4b50]);
        self.common(if self.large() { 45 } else { 20 }, &mut out);
        u32s(&mut out, &[sum, size, size]);
        u16s(&mut out, &[self.name.len() as u16, extra.len() as u16]);
        out.extend_from_slice(self.name.as_bytes());
        out.extend_from_slice(&extra);
        out
    }

    fn listing(&self, sum: u32, out: &mut Vec<u8>) {
        let far = self.offset >= LIMIT32;
        let mut wide = Vec::new();
        if self.large() {
            wide.extend([self.size, self.size]);
        }
        if far {
            wide.push(self.offset);
        }
        let mut extra = Vec::new();
        if !wide.is_empty() {
            u16s(&mut extra, &[1, wide.len() as u16 * 8]);
            u64s(&mut extra, &wide);
        }
        self.stamp(&mut extra);
        let size = self.size.min(LIMIT32) as u32;
        u32s(out, &[0x0201_4b50]);
        u16s(out, &[20]);
        self.common(if wide.is_empty() { 20 } else { 45 }, out);
        u32s(out, &[sum, size, size]);
        u16s(out, &[self.name.len() as u16, extra.len() as u16, 0, 0, 0]);
        u32s(out, &[0, self.offset.min(LIMIT32) as u32]);
        out.extend_from_slice(self.name.as_bytes());
        out.extend_from_slice(&extra);
    }
}

fn u16s(out: &mut Vec<u8>, values: &[u16]) {
    values.iter().for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
}

fn u32s(out: &mut Vec<u8>, values: &[u32]) {
    values.iter().for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
}

fn u64s(out: &mut Vec<u8>, values: &[u64]) {
    values.iter().for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
}

/// Seconds since 1970 as the time and date of a ZIP entry, 1980 to 2107.
fn dos_time(secs: u64) -> (u16, u16) {
    let (days, rest) = ((secs / 86_400) as i64, secs % 86_400);
    // Days to a civil date, in 400-year eras that start in March.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    if !(1980..=2107).contains(&year) {
        return (0, 1 << 5 | 1);
    }
    let time = ((rest / 3600) << 11) | ((rest % 3600 / 60) << 5) | ((rest % 60) / 2);
    (time as u16, (((year - 1980) << 9) | (month << 5) | day) as u16)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sift-bundle-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn written(bundle: &Bundle) -> Vec<u8> {
        let mut out = Vec::new();
        bundle
            .write(&mut |b| {
                out.extend_from_slice(&b);
                Ok(())
            })
            .unwrap();
        out
    }

    #[test]
    fn an_archive_reads_back_and_is_as_long_as_announced() {
        let dir = folder("read");
        std::fs::create_dir_all(dir.join("b")).unwrap();
        let big: Vec<u8> = (0..IN_MEMORY + 12_345).map(|i| (i % 251) as u8).collect();
        let files: Vec<(PathBuf, Vec<u8>)> = vec![
            (dir.join("一.JPG"), b"first".to_vec()),
            (dir.join("empty.jpg"), Vec::new()),
            (dir.join("b/一.jpg"), b"second".to_vec()),
            (dir.join("big.mov"), big),
        ];
        for (path, data) in &files {
            std::fs::write(path, data).unwrap();
        }
        let bundle = Bundle::of(files.iter().map(|(p, _)| p.clone()).collect(), Some("相册")).unwrap();
        let bytes = written(&bundle);
        assert_eq!(bytes.len() as u64, bundle.len());

        let mut zip = zip::ZipArchive::new(io::Cursor::new(bytes.clone())).unwrap();
        for (i, name) in ["相册/一.JPG", "相册/empty.jpg", "相册/一 2.jpg", "相册/big.mov"].iter().enumerate() {
            let mut entry = zip.by_index(i).unwrap();
            assert_eq!(entry.name().unwrap(), *name);
            let mut data = Vec::new();
            entry.read_to_end(&mut data).unwrap();
            assert!(data == files[i].1, "{name}");
        }

        // The system's own readers are stricter than the crate.
        #[cfg(target_os = "macos")]
        {
            let file = dir.join("out.zip");
            std::fs::write(&file, &bytes).unwrap();
            assert!(std::process::Command::new("ditto").args(["-x", "-k"]).arg(&file).arg(dir.join("ditto")).status().unwrap().success());
            assert_eq!(std::fs::read(dir.join("ditto/相册/一 2.jpg")).unwrap(), b"second");
            assert!(std::process::Command::new("unzip").arg("-tq").arg(&file).status().unwrap().success());
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_that_changed_breaks_the_archive_off() {
        let dir = folder("changed");
        let file = dir.join("a.jpg");
        std::fs::write(&file, b"short").unwrap();
        let bundle = Bundle::of(vec![file.clone()], None).unwrap();
        std::fs::write(&file, b"longer now").unwrap();
        assert!(bundle.write(&mut |_| Ok(())).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn files_of_one_shot_are_numbered_alike() {
        let files: Vec<PathBuf> = ["a/1.NEF", "a/1.JPG", "b/1.JPG", "b/1.NEF", "b/1 2.jpg", "c/1.HEIC", "c/1.jpg"].iter().map(PathBuf::from).collect();
        assert_eq!(names(&files), ["1.NEF", "1.JPG", "1 2.JPG", "1 2.NEF", "1 2 2.jpg", "1 3.HEIC", "1 3.jpg"]);
        let same: Vec<PathBuf> = ["a/1.jpg", "a/1.JPG", "a/1.nef", "a/1.NEF"].iter().map(PathBuf::from).collect();
        assert_eq!(names(&same), ["1.jpg", "1 2.JPG", "1.nef", "1 2.NEF"]);
    }

    /// Entries and offsets past 4 GiB, without writing that much.
    #[test]
    fn sizes_past_four_gigabytes_are_written_wide() {
        let entry = |name: &str, size, offset| Entry { path: PathBuf::new(), name: name.into(), size, modified: 0, offset };
        let big = 5 << 30;
        let bundle = Bundle { entries: vec![entry("a.mov", big, 0), entry("b.jpg", 7, big + 100)], directory: big + 200, len: 0 };
        let trailer = bundle.trailer(&[1, 2]);
        let has = |bytes: &[u8], v: u64| bytes.windows(8).any(|w| w == v.to_le_bytes());
        assert!(has(&bundle.entries[0].header(1), big));
        assert!(has(&trailer, big) && has(&trailer, big + 100) && has(&trailer, big + 200));
        assert!(trailer.windows(4).any(|w| w == 0x0606_4b50u32.to_le_bytes()));
    }

    #[test]
    fn dates_are_those_of_the_calendar() {
        // 2024-02-29 13:45:58
        assert_eq!(dos_time(1_709_214_358), (13 << 11 | 45 << 5 | 29, 44 << 9 | 2 << 5 | 29));
        assert_eq!(dos_time(0), (0, 33));
    }
}
