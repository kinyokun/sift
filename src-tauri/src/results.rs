//! Culling results kept beside the photos: a `.sift.json` in each folder
//! that holds photos, with the flags, tags, looks, crops and turns of its
//! files by name. Another computer opening the same folder (on a share, a
//! synced folder or a disk carried over) finds them there; stars need none
//! of this, they are written into the photos.
//!
//! The session of the folder opened stays the working copy. Each save brings
//! the files up to date with it: a folder whose file nobody else wrote since
//! this app last read or wrote it simply gets what the session says; one that
//! changed takes the session's changes since then over the other's
//! (`merge`), and what came from the other goes back to the window
//! (`Changes`). On restart a clean session is its own merge base. Only
//! older sessions without that information need a timestamp comparison.
//!
//! Tags are written by name, not by id: ids are numbered per session, so the
//! same id means different tags in folders opened on different computers.
//!
//! A custom order is kept per folder as the list of its files' names in that
//! order, and merged as one value: the computer that changed it last wins.
//!
//! The first pass is kept too: the photos looked at (`viewed`) and those set
//! aside for later (`later`), as lists of names. Looking at a photo is no
//! edit, so `viewed` alone neither makes a file nor writes one at every page
//! turned ([`VIEWED_LAG`]). Sift before 0.20 writes files without either and
//! drops them from the files it changes: a file that says it is of that kind
//! (`sift` below [`FORMAT`]) is not taken as "nothing was looked at".

use crate::briefs::{each, READERS};
use crate::state::AppState;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const FILE: &str = ".sift.json";
/// What a session keeps per file name, besides tags.
const PLAIN: [&str; 6] = ["flags", "looks", "crops", "turns", "exposures", "curves"];
/// Lists of file names, under `workspace` in a session: names here, each with the value 1.
const LISTS: [&str; 2] = [VIEWED, LATER];
const VIEWED: &str = "viewed";
const LATER: &str = "later";
/// What `sift` in a file says when it speaks of [`LISTS`].
const FORMAT: u64 = 2;
/// How long photos merely looked at wait to be written into a file already there.
const VIEWED_LAG: Duration = Duration::from_secs(60);
/// The custom order, kept as one value (a list of file names) under the name `""`.
const ORDER: &str = "order";

/// Size and modification time of a file.
pub type Stamp = (u64, u128);

pub fn stamp(m: &fs::Metadata) -> Stamp {
    (m.len(), m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos()))
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// The results of one folder, by kind, then by file name. `tagged` holds tag
/// names and `tags` the colour of each name used.
#[derive(Clone, Default, Debug)]
pub struct Part {
    kinds: BTreeMap<String, Map<String, Value>>,
    /// What a newer Sift wrote that this one does not know, kept as it is.
    unknown: Map<String, Value>,
}

impl PartialEq for Part {
    fn eq(&self, other: &Part) -> bool {
        self.same_edits(other) && self.same_kind(other, VIEWED)
    }
}

impl Part {
    fn same_kind(&self, other: &Part, kind: &str) -> bool {
        match (self.kinds.get(kind), other.kinds.get(kind)) {
            (Some(a), Some(b)) => a == b,
            (Some(m), None) | (None, Some(m)) => m.is_empty(),
            (None, None) => true,
        }
    }

    /// Whether the two differ in nothing but the photos looked at.
    fn same_edits(&self, other: &Part) -> bool {
        self.kinds.keys().chain(other.kinds.keys()).filter(|k| *k != VIEWED).all(|k| self.same_kind(other, k))
    }

    /// Takes a kind as `other` has it.
    fn take(&mut self, kind: &str, other: &Part) {
        match other.kinds.get(kind) {
            Some(m) => self.kinds.insert(kind.to_string(), m.clone()),
            None => self.kinds.remove(kind),
        };
    }

    fn get(&self, kind: &str, key: &str) -> Option<&Value> {
        self.kinds.get(kind)?.get(key)
    }

    fn set(&mut self, kind: &str, key: &str, value: Option<Value>) {
        match value {
            Some(v) => {
                self.kinds.entry(kind.to_string()).or_default().insert(key.to_string(), v);
            }
            None => {
                if let Some(m) = self.kinds.get_mut(kind) {
                    m.remove(key);
                }
            }
        }
    }

    fn keys<'a>(&'a self, other: &'a Part, kind: &str) -> HashSet<&'a String> {
        [self, other].into_iter().filter_map(|p| p.kinds.get(kind)).flat_map(Map::keys).collect()
    }

    /// Whether there is nothing worth a file: photos were looked at, at most.
    fn is_empty(&self) -> bool {
        self.unknown.is_empty() && self.kinds.iter().all(|(kind, m)| kind == VIEWED || m.is_empty())
    }

    fn of_file(v: &Value) -> Part {
        let mut part = Part::default();
        for kind in PLAIN.into_iter().chain(["tagged", "tags"]) {
            if let Some(Value::Object(m)) = v.get(kind) {
                part.kinds.insert(kind.to_string(), m.clone());
            }
        }
        if let Some(Value::Array(names)) = v.get(ORDER) {
            part.set_order(names.iter().filter_map(Value::as_str).map(str::to_string).collect());
        }
        for kind in LISTS {
            for name in v[kind].as_array().into_iter().flatten().filter_map(Value::as_str) {
                part.set(kind, name, Some(json!(1)));
            }
        }
        let known = |k: &str| ["sift", "saved", "tagged", "tags", ORDER].contains(&k) || PLAIN.contains(&k) || LISTS.contains(&k);
        part.unknown = v.as_object().into_iter().flatten().filter(|(k, _)| !known(k)).map(|(k, v)| (k.clone(), v.clone())).collect();
        part
    }

    fn order(&self) -> Vec<String> {
        self.get(ORDER, "").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect()
    }

    fn set_order(&mut self, names: Vec<String>) {
        self.set(ORDER, "", (!names.is_empty()).then(|| json!(names)));
    }

    fn to_file(&self, saved: u64) -> Value {
        let mut out = self.unknown.clone();
        out.insert("sift".into(), json!(FORMAT));
        out.insert("saved".into(), json!(saved));
        for (kind, m) in self.kinds.iter().filter(|(_, m)| !m.is_empty()) {
            let v = match kind.as_str() {
                ORDER => json!(self.order()),
                k if LISTS.contains(&k) => json!(m.keys().collect::<Vec<_>>()),
                _ => Value::Object(m.clone()),
            };
            out.insert(kind.clone(), v);
        }
        Value::Object(out)
    }

    /// Gives every tag name used a colour: this part's own, else `fallback`'s, else the first.
    fn colour_tags(&mut self, fallback: &[&Part]) {
        let used: HashSet<String> = self.kinds.get("tagged").into_iter().flat_map(Map::values).filter_map(Value::as_array).flatten().filter_map(Value::as_str).map(str::to_string).collect();
        let tags = self.kinds.entry("tags".into()).or_default();
        tags.retain(|name, _| used.contains(name));
        for name in used {
            if !tags.contains_key(&name) {
                let colour = fallback.iter().find_map(|p| p.get("tags", &name)).cloned().unwrap_or(json!(0));
                tags.insert(name, colour);
            }
        }
    }
}

/// Where the file of the folder `dir` (as `Item.dir` gives it) is, below `root`.
fn file_of(root: &Path, dir: &str) -> Option<PathBuf> {
    let mut path = root.to_path_buf();
    for part in dir.split('/').filter(|p| !p.is_empty()) {
        if !matches!(Path::new(part).components().collect::<Vec<_>>()[..], [Component::Normal(_)]) {
            return None;
        }
        path.push(part);
    }
    Some(path.join(FILE))
}

/// A session's tags, by id: (name, colour).
fn tags_of(session: &Value) -> HashMap<String, (String, Value)> {
    session["tags"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|t| Some((t["id"].as_str()?.to_string(), (t["name"].as_str()?.to_string(), t["color"].clone()))))
        .collect()
}

/// The session's results, split by the folders in `dirs`.
pub fn split(session: &Value, dirs: &[String]) -> HashMap<String, Part> {
    let mut parts: HashMap<String, Part> = dirs.iter().map(|d| (d.clone(), Part::default())).collect();
    let tags = tags_of(session);
    for kind in PLAIN.into_iter().chain(["tagged"]) {
        let Some(m) = session[kind].as_object() else { continue };
        for (key, v) in m {
            let (dir, name) = key.rsplit_once('/').unwrap_or(("", key));
            let Some(part) = parts.get_mut(dir) else { continue };
            if kind != "tagged" {
                part.set(kind, name, Some(v.clone()));
                continue;
            }
            let named: Vec<&(String, Value)> = v.as_array().into_iter().flatten().filter_map(|id| tags.get(id.as_str()?)).collect();
            if named.is_empty() {
                continue;
            }
            for (tag, colour) in &named {
                part.set("tags", tag, Some(colour.clone()));
            }
            part.set("tagged", name, Some(Value::Array(named.iter().map(|(tag, _)| json!(tag)).collect())));
        }
    }
    for kind in LISTS {
        for key in session["workspace"][kind].as_array().into_iter().flatten().filter_map(Value::as_str) {
            let (dir, name) = key.rsplit_once('/').unwrap_or(("", key));
            if let Some(part) = parts.get_mut(dir) {
                part.set(kind, name, Some(json!(1)));
            }
        }
    }
    let mut orders: HashMap<&str, Vec<String>> = HashMap::new();
    for key in session[ORDER].as_array().into_iter().flatten().filter_map(Value::as_str) {
        let (dir, name) = key.rsplit_once('/').unwrap_or(("", key));
        if parts.contains_key(dir) {
            orders.entry(dir).or_default().push(name.to_string());
        }
    }
    for (dir, names) in orders {
        parts.get_mut(dir).unwrap().set_order(names);
    }
    parts
}

/// What `ours` changed since `base` goes over `theirs`.
pub fn merge(base: &Part, ours: &Part, theirs: &Part) -> Part {
    let mut out = Part::default();
    for kind in PLAIN.into_iter().chain(LISTS).chain(["tagged", "tags", ORDER]) {
        for key in ours.keys(theirs, kind).into_iter().chain(base.kinds.get(kind).into_iter().flat_map(Map::keys)) {
            let mine = ours.get(kind, key);
            let pick = if mine != base.get(kind, key) { mine } else { theirs.get(kind, key) };
            out.set(kind, key, pick.cloned());
        }
    }
    out.colour_tags(&[ours, theirs]);
    out.unknown = theirs.unknown.clone();
    out
}

/// What `merged` has that `ours` has not, for the window: maps by the session's
/// keys (`null` takes a key out) and `tags` to add or recolour, in ids.
fn changes(session: &Value, merged: &HashMap<String, Part>, ours: &HashMap<String, Part>) -> Option<Value> {
    let mut out: BTreeMap<&str, Map<String, Value>> = BTreeMap::new();
    let mut tags: Vec<(String, String, Value)> = tags_of(session).into_iter().map(|(id, (name, colour))| (id, name, colour)).collect();
    tags.sort_by_key(|(id, ..)| id[1..].parse::<u64>().unwrap_or(0));
    let mut next = tags.iter().filter_map(|(id, ..)| id[1..].parse::<u64>().ok()).max().unwrap_or(0);
    let mut new_tags: Vec<Value> = Vec::new();
    let mut id_of = |name: &str, colour: &Value, ours_colour: Option<&Value>| -> String {
        let lower = name.to_lowercase();
        if let Some((id, known, was)) = tags.iter_mut().find(|(_, n, _)| n.to_lowercase() == lower) {
            // Another computer gave the tag another colour.
            if ours_colour != Some(colour) && was != colour {
                *was = colour.clone();
                new_tags.push(json!({ "id": id, "name": known, "color": colour }));
            }
            return id.clone();
        }
        next += 1;
        let id = format!("t{next}");
        tags.push((id.clone(), name.to_string(), colour.clone()));
        new_tags.push(json!({ "id": id, "name": name, "color": colour }));
        id
    };
    let mut dirs: Vec<&String> = merged.keys().collect();
    dirs.sort();
    for dir in dirs {
        let (now, was) = (&merged[dir], &ours[dir]);
        let key = |name: &str| if dir.is_empty() { name.to_string() } else { format!("{dir}/{name}") };
        for kind in PLAIN.into_iter().chain(LISTS).chain(["tagged"]) {
            let mut names: Vec<&String> = now.keys(was, kind).into_iter().collect();
            names.sort();
            for name in names {
                let v = now.get(kind, name);
                if v == was.get(kind, name) {
                    continue;
                }
                let v = match (kind, v) {
                    ("tagged", Some(Value::Array(list))) => {
                        let ids = list.iter().filter_map(Value::as_str).map(|tag| id_of(tag, now.get("tags", tag).unwrap_or(&json!(0)), was.get("tags", tag)));
                        Value::Array(ids.map(Value::String).collect())
                    }
                    (_, v) => v.cloned().unwrap_or(Value::Null),
                };
                out.entry(kind).or_default().insert(key(name), v);
            }
        }
    }
    let orders: BTreeMap<&str, Vec<String>> = merged.iter().filter(|(dir, now)| now.order() != ours[*dir].order()).map(|(dir, now)| (dir.as_str(), now.order())).collect();
    if out.is_empty() && new_tags.is_empty() && orders.is_empty() {
        return None;
    }
    let mut v: Map<String, Value> = out.into_iter().map(|(k, m)| (k.to_string(), Value::Object(m))).collect();
    if !new_tags.is_empty() {
        v.insert("tags".into(), Value::Array(new_tags));
    }
    if !orders.is_empty() {
        v.insert(ORDER.into(), json!(reordered(session, orders)));
    }
    Some(Value::Object(v))
}

/// The session's custom order with the photos of each folder in `orders` put in the
/// order given for it: one the order speaks of takes the next free place the session
/// has that folder's photos, one it does not keeps its place; a name the session has
/// no place for goes after the folder's last of them, or at the end.
fn reordered(session: &Value, orders: BTreeMap<&str, Vec<String>>) -> Vec<String> {
    let key = |dir: &str, name: &str| if dir.is_empty() { name.to_string() } else { format!("{dir}/{name}") };
    let dir_of = |k: &str| k.rsplit_once('/').map_or("", |(dir, _)| dir).to_string();
    let keys: Vec<&str> = session[ORDER].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let last: HashMap<String, usize> = keys.iter().enumerate().map(|(i, k)| (dir_of(k), i)).collect();
    let spoken: HashMap<String, HashSet<String>> = orders.iter().map(|(dir, names)| (dir.to_string(), names.iter().cloned().collect())).collect();
    let mut queues: BTreeMap<&str, std::vec::IntoIter<String>> = orders.into_iter().map(|(dir, names)| (dir, names.into_iter())).collect();
    let mut out = Vec::new();
    for (i, k) in keys.iter().enumerate() {
        let dir = dir_of(k);
        let Some(queue) = queues.get_mut(dir.as_str()) else {
            out.push(k.to_string());
            continue;
        };
        let name = k.rsplit_once('/').map_or(*k, |(_, name)| name);
        if spoken[dir.as_str()].contains(name) {
            out.extend(queue.next().map(|name| key(&dir, &name)));
        } else {
            out.push(k.to_string());
        }
        if last[&dir] == i {
            out.extend(queue.map(|name| key(&dir, &name)));
        }
    }
    for (dir, queue) in queues {
        out.extend(queue.map(|name| key(dir, &name)));
    }
    out
}

/// Puts `changes` (as [`changes`] gives them) into a session.
pub fn apply(session: &mut Value, changes: &Value) {
    if !session.is_object() {
        *session = json!({});
    }
    for kind in PLAIN.into_iter().chain(["tagged"]) {
        let Some(m) = changes[kind].as_object() else { continue };
        if !session[kind].is_object() {
            session[kind] = json!({});
        }
        let target = session[kind].as_object_mut().unwrap();
        for (key, v) in m {
            if v.is_null() {
                target.remove(key);
            } else {
                target.insert(key.clone(), v.clone());
            }
        }
    }
    for kind in LISTS {
        let Some(m) = changes[kind].as_object() else { continue };
        if !session["workspace"].is_object() {
            session["workspace"] = json!({});
        }
        let list = &mut session["workspace"][kind];
        let mut keys: Vec<Value> = list.as_array_mut().map(std::mem::take).unwrap_or_default();
        keys.retain(|k| k.as_str().is_none_or(|k| !m.contains_key(k)));
        keys.extend(m.iter().filter(|(_, v)| !v.is_null()).map(|(k, _)| json!(k)));
        *list = Value::Array(keys);
    }
    if changes[ORDER].is_array() {
        session[ORDER] = changes[ORDER].clone();
    }
    for tag in changes["tags"].as_array().into_iter().flatten() {
        if !session["tags"].is_array() {
            session["tags"] = json!([]);
        }
        let list = session["tags"].as_array_mut().unwrap();
        match list.iter_mut().find(|t| t["id"] == tag["id"]) {
            Some(t) => *t = tag.clone(),
            None => list.push(tag.clone()),
        }
    }
}

/// A folder's file as this app last read or wrote it.
#[derive(Clone)]
struct Seen {
    stamp: Option<Stamp>,
    part: Part,
    /// The folder's listing says the file is not as it was.
    dirty: bool,
    /// If even the initial read failed, `part` is the local snapshot at
    /// that point. Keep its original date until we can compare the two.
    unread_since: Option<u64>,
    /// When it was last written, or first read.
    settled: Instant,
}

impl Seen {
    /// Whether photos merely looked at can wait: until the file has rested a
    /// while, or for good while there is no other reason to have one.
    fn can_wait(&self) -> bool {
        self.stamp.is_none() || self.settled.elapsed() < VIEWED_LAG
    }
}

#[derive(Default)]
pub struct Shared {
    /// One sync at a time: two at once would both take a file as last seen.
    syncing: Mutex<()>,
    /// The session of an open parent and that of a child are separate
    /// working copies, even when both write the same .sift.json.
    seen: Mutex<HashMap<PathBuf, HashMap<PathBuf, Seen>>>,
}

impl Shared {
    pub fn has_session(&self, root: &Path) -> bool {
        self.seen.lock().unwrap().contains_key(root)
    }

    /// Forgets every file read or written, as a computer that never opened the folders.
    pub fn forget(&self) {
        self.seen.lock().unwrap().clear();
    }
}

/// A clean synchronized directory already has a copy of the last shared
/// edits in the stored session. Use that snapshot on restart, not the time
/// the window last saved its position. Only expand it at first read or
/// before a local-only save replaces that snapshot.
pub fn restart_bases(stored: &Value) -> Option<Value> {
    let mut bases = stored["pendingResults"].as_object().cloned().unwrap_or_default();
    let dirs: Vec<_> = stored["sharedDirs"].as_array().into_iter().flatten()
        .filter_map(Value::as_str).map(String::from).collect();
    if !dirs.is_empty() {
        for (dir, mut base) in split(stored, &dirs) {
            // Only seen-on-either-machine progress is additive. It may
            // have been deferred locally when the application stopped.
            base.kinds.remove(VIEWED);
            bases.entry(dir).or_insert_with(|| json!({ "base": base.to_file(0) }));
        }
    }
    (!bases.is_empty()).then_some(Value::Object(bases))
}

/// What a folder's file says.
struct Read {
    /// None when there is no file.
    stamp: Option<Stamp>,
    part: Part,
    /// When it was saved.
    saved: u64,
    /// It is of a Sift that knew of [`LISTS`].
    lists: bool,
}

/// Reads a folder's file. `Err` when it is there but cannot be read now.
fn read(file: &Path) -> std::io::Result<Read> {
    match fs::read(file) {
        Ok(data) => {
            let stamp = stamp(&fs::metadata(file)?);
            let v: Value = serde_json::from_slice(&data)?;
            if !v.is_object() {
                return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "invalid Sift results"));
            }
            Ok(Read { stamp: Some(stamp), part: Part::of_file(&v), saved: v["saved"].as_u64().unwrap_or(0), lists: v["sift"].as_u64().unwrap_or(0) >= FORMAT })
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Read { stamp: None, part: Part::default(), saved: 0, lists: true }),
        Err(e) => Err(e),
    }
}

/// Writes a folder's file whole or not at all, hidden on Windows as the dot hides it elsewhere;
/// takes it away when there is nothing to keep. The stamp it has then.
fn write(file: &Path, part: &Part, expected: Option<Stamp>) -> std::io::Result<Option<Stamp>> {
    use std::io::Write;
    // The share can change while the merge or the temporary write is
    // running. Defer to the existing retry path if we notice another writer.
    let check = || {
        let actual = match fs::metadata(file) {
            Ok(m) => Some(stamp(&m)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        if actual != expected {
            return Err(std::io::Error::other("shared results changed while saving"));
        }
        Ok(())
    };
    if part.is_empty() {
        check()?;
        return match fs::remove_file(file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(None),
        };
    }
    let data = serde_json::to_vec_pretty(&part.to_file(now_ms())).map_err(std::io::Error::other)?;
    // Another computer may be writing the same folder's file at this moment.
    static OWN: LazyLock<u64> = LazyLock::new(rand::random);
    let tmp = file.with_file_name(format!("{FILE}.{:016x}.tmp", *OWN));
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 2;
        options.attributes(FILE_ATTRIBUTE_HIDDEN);
    }
    let result = (|| {
        let mut f = options.open(&tmp)?;
        f.write_all(&data)?;
        sift_core::io::sync(&f)?;
        drop(f);
        check()?;
        fs::rename(&tmp, file)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result?;
    Ok(fs::metadata(file).ok().map(|m| stamp(&m)))
}

/// Brings the files of the folders `dirs` of `root` up to date with `session`
/// (the window's, before it is stored), and gives what they had that the
/// session has not, if anything. `settle`: the folder is being left, so photos
/// merely looked at are written now. `saved`: when the session was last stored.
pub fn sync(state: &AppState, root: &Path, session: &Value, dirs: &[String], settle: bool, saved: impl FnOnce() -> u64) -> Option<Value> {
    let _one = state.shared.syncing.lock().unwrap();
    let ours = split(session, dirs);
    let mut known = state.shared.seen.lock().unwrap().get(root).cloned().unwrap_or_default();
    // After a restart the local session is dated *after* the failed sync.
    // Restore only the failed folders' original bases so that newer date
    // cannot overwrite an edit that we never managed to read.
    if let Some(pending) = session["pendingResults"].as_object() {
        for (dir, retry) in pending {
            let Some(file) = file_of(root, dir) else { continue };
            let Some(parent) = file.parent() else { continue };
            known.entry(parent.to_path_buf()).or_insert_with(|| Seen {
                stamp: None,
                part: Part::of_file(&retry["base"]),
                dirty: true,
                unread_since: retry["unreadSince"].as_u64(),
                settled: Instant::now(),
            });
        }
    }
    let todo: Vec<(&String, PathBuf, Option<&Seen>)> = dirs
        .iter()
        .filter_map(|dir| {
            let file = file_of(root, dir)?;
            state.check(&file.to_string_lossy()).ok()?;
            let seen = known.get(file.parent()?);
            let due = |s: &Seen| settle || s.dirty || !s.part.same_edits(&ours[dir]) || (s.part != ours[dir] && !s.can_wait());
            seen.is_none_or(due).then_some((dir, file, seen))
        })
        .collect();
    if todo.is_empty() {
        return None;
    }
    let saved = if todo.iter().any(|(.., seen)| seen.is_none()) { saved() } else { 0 };
    let done = each(&todo, READERS, |(dir, file, seen)| -> Option<(Part, Seen)> {
        let ours = &ours[*dir];
        let now = match fs::metadata(file) {
            Ok(m) => Some(stamp(&m)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) => return None,
        };
        let (stamp, mut theirs, when, lists) = match seen {
            Some(s) if !s.dirty && s.stamp == now => (now, s.part.clone(), 0, true),
            _ => read(file).ok().map(|r| (r.stamp, r.part, r.saved, r.lists))?,
        };
        if stamp != now {
            // The read raced with another computer replacing the file.
            return None;
        }
        // What a file cannot speak of is as it was, or as we have it: photos
        // looked at when there is no file, both lists in one of an older Sift.
        let on_disk = theirs.clone();
        let before = seen.map_or(ours, |s| &s.part);
        if !lists || stamp.is_none() {
            theirs.take(VIEWED, before);
        }
        if !lists {
            theirs.take(LATER, before);
        }
        let initial = |local: &Part, date: u64| {
            if stamp.is_some() && (date == 0 || local.is_empty()) {
                // Legacy sessions could be timestamped without reading
                // the share. Browsing alone must never remove its edits.
                merge(&Part::default(), &theirs, local)
            } else {
                let mut newer = if stamp.is_some() && when >= date { theirs.clone() } else { local.clone() };
                // A photo looked at on either computer has been looked at.
                newer.take(VIEWED, &merge(&Part::default(), local, &theirs));
                newer
            }
        };
        let mut merged = match seen {
            Some(Seen { part, unread_since: Some(date), .. }) => merge(part, ours, &initial(part, *date)),
            Some(s) if !s.dirty && s.stamp == stamp => ours.clone(),
            Some(s) => merge(&s.part, ours, &theirs),
            None => initial(ours, saved),
        };
        merged.unknown = theirs.unknown.clone();
        // Keep the actual disk state as the merge base. Recording a failed
        // write as seen would suppress every retry of the same change.
        let kept = |part: Part, dirty: bool, settled: Instant| Seen { stamp, part, dirty, unread_since: None, settled };
        let settled = seen.map_or_else(Instant::now, |s| s.settled);
        let actual = if merged == on_disk {
            kept(merged.clone(), false, settled)
        } else if merged.same_edits(&on_disk) && (stamp.is_none() || (!settle && seen.is_some_and(Seen::can_wait))) {
            kept(on_disk, false, settled)
        } else {
            match write(file, &merged, stamp) {
                Ok(stamp) => Seen { stamp, ..kept(merged.clone(), false, Instant::now()) },
                Err(_) => kept(theirs, true, settled),
            }
        };
        Some((merged, actual))
    });
    let mut merged: HashMap<String, Part> = HashMap::new();
    let mut pending = Map::new();
    let mut roots = state.shared.seen.lock().unwrap();
    for ((dir, file, before), out) in todo.iter().zip(done) {
        let Some(parent) = file.parent() else { continue };
        let actual = match out {
            Some((part, s)) => {
                merged.insert((*dir).clone(), part);
                for (other, seen) in roots.iter_mut() {
                    if other != root {
                        if let Some(peer) = seen.get_mut(parent) {
                            peer.dirty |= peer.stamp != s.stamp;
                        }
                    }
                }
                s
            }
            None => {
                let mut retry = before.cloned().unwrap_or_else(|| Seen {
                    stamp: None,
                    part: ours[*dir].clone(),
                    dirty: true,
                    unread_since: Some(saved),
                    settled: Instant::now(),
                });
                retry.dirty = true;
                retry
            }
        };
        if actual.dirty {
            pending.insert((*dir).clone(), json!({ "base": actual.part.to_file(0), "unreadSince": actual.unread_since }));
        }
        roots.entry(root.to_path_buf()).or_default().insert(parent.to_path_buf(), actual);
    }
    drop(roots);
    let mut changes = changes(session, &merged, &ours);
    if !pending.is_empty() {
        let report = changes.get_or_insert_with(|| json!({}));
        report["resultsPending"] = Value::Bool(true);
        report["pendingResults"] = Value::Object(pending);
    }
    changes
}

/// Marks the files that a listing of `root` (with `deep`, of the folders
/// inside it too) found other than this app last saw them; whether any was.
pub fn note_listing(state: &AppState, root: &Path, deep: bool, found: &HashMap<PathBuf, Stamp>) -> bool {
    let mut any = false;
    let mut roots = state.shared.seen.lock().unwrap();
    let Some(known) = roots.get_mut(root) else { return false };
    for (dir, seen) in known.iter_mut() {
        let covered = if deep { dir.starts_with(root) } else { dir == root };
        if covered && found.get(dir).copied() != seen.stamp {
            seen.dirty = true;
            any = true;
        }
    }
    any
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_splits_by_folder_with_tags_by_name() {
        let s = json!({
            "flags": { "a.jpg": 1, "day 1/b.nef": -1, "gone/c.jpg": 1 },
            "crops": { "day 1/b.nef": [0.1, 0.2, 0.5, 0.5] },
            "tags": [{ "id": "t1", "name": "Family", "color": 3 }, { "id": "t2", "name": "Unused", "color": 1 }],
            "tagged": { "a.jpg": ["t1", "t9"] },
        });
        let parts = split(&s, &["".into(), "day 1".into()]);
        assert_eq!(parts[""].get("flags", "a.jpg"), Some(&json!(1)));
        assert_eq!(parts[""].get("tagged", "a.jpg"), Some(&json!(["Family"])));
        assert_eq!(parts[""].get("tags", "Family"), Some(&json!(3)));
        assert_eq!(parts[""].get("tags", "Unused"), None, "only the tags used in the folder");
        assert_eq!(parts["day 1"].get("flags", "b.nef"), Some(&json!(-1)));
        assert_eq!(parts["day 1"].get("crops", "b.nef"), Some(&json!([0.1, 0.2, 0.5, 0.5])));
        assert!(!parts.contains_key("gone"));
    }

    #[test]
    fn changes_since_the_base_go_over_the_other() {
        let base = Part::of_file(&json!({ "flags": { "a": 1, "b": 1, "c": -1 } }));
        let ours = Part::of_file(&json!({ "flags": { "a": -1, "b": 1 } }));
        let theirs = Part::of_file(&json!({ "flags": { "a": 1, "b": -1, "c": -1, "d": 1 } }));
        let merged = merge(&base, &ours, &theirs);
        assert_eq!(merged, Part::of_file(&json!({ "flags": { "a": -1, "b": -1, "d": 1 } })));
    }

    #[test]
    fn what_came_from_elsewhere_comes_back_in_ids() {
        let s = json!({ "flags": { "x/a.jpg": 1 }, "tags": [{ "id": "t4", "name": "Family", "color": 3 }], "tagged": {} });
        let ours = split(&s, &["x".into()]);
        let theirs = Part::of_file(&json!({
            "flags": { "a.jpg": -1, "b.jpg": 1 },
            "tagged": { "a.jpg": ["family", "Client"] },
            "tags": { "family": 3, "Client": 5 },
        }));
        let merged = HashMap::from([("x".to_string(), theirs)]);
        let got = changes(&s, &merged, &ours).unwrap();
        assert_eq!(got["flags"], json!({ "x/a.jpg": -1, "x/b.jpg": 1 }));
        assert_eq!(got["tagged"], json!({ "x/a.jpg": ["t4", "t5"] }), "a name known in any case is the same tag");
        assert_eq!(got["tags"], json!([{ "id": "t5", "name": "Client", "color": 5 }]));
        let mut s = s;
        apply(&mut s, &got);
        let spelled = Part::of_file(&json!({
            "flags": { "a.jpg": -1, "b.jpg": 1 },
            "tagged": { "a.jpg": ["Family", "Client"] },
            "tags": { "Family": 3, "Client": 5 },
        }));
        assert_eq!(split(&s, &["x".into()])["x"], spelled, "as the session spells it");
    }

    #[test]
    fn two_computers_meet_in_the_folder() {
        let root = std::env::temp_dir().join(format!("sift-results-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("day 2")).unwrap();
        let open = |name: &str| {
            let state = AppState::new(root.join(name).join("cache"), root.join(name).join("data"));
            state.allow(&root);
            state
        };
        let dirs = ["".to_string(), "day 2".to_string()];
        let (desk, laptop) = (open(".desk"), open(".laptop"));

        // The desk culls; its file appears in each folder with something in it.
        let a = json!({ "flags": { "a.jpg": 1, "day 2/b.jpg": -1 } });
        assert_eq!(sync(&desk, &root, &a, &dirs, false, || 0), None);
        assert!(root.join(FILE).is_file() && root.join("day 2").join(FILE).is_file());

        // A session that does not say when it was saved keeps what the file does not speak of.
        let unknown = open(".unknown");
        let got = sync(&unknown, &root, &json!({ "flags": { "a.jpg": -1, "z.jpg": 1 } }), &dirs, false, || 0).unwrap();
        assert_eq!(got["flags"], json!({ "a.jpg": 1, "day 2/b.jpg": -1 }));

        // The laptop, which has seen the folder before, but longer ago, takes the desk's word.
        let old = json!({ "flags": { "a.jpg": -1 } });
        let got = sync(&laptop, &root, &old, &dirs, false, || 1).unwrap();
        assert_eq!(got["flags"], json!({ "a.jpg": 1, "day 2/b.jpg": -1, "z.jpg": 1 }));
        let mut l = old;
        apply(&mut l, &got);

        // Both go on at once: each keeps its own change and gets the other's once its listing shows the file changed.
        let listed = || -> HashMap<PathBuf, Stamp> {
            [root.clone(), root.join("day 2")].into_iter().filter_map(|dir| Some((dir.clone(), stamp(&fs::metadata(dir.join(FILE)).ok()?)))).collect()
        };
        l["flags"]["c.jpg"] = json!(1);
        assert_eq!(sync(&laptop, &root, &l, &dirs, false, || 0), None);
        assert!(!note_listing(&laptop, &root, true, &listed()), "the laptop knows what it wrote");
        assert!(note_listing(&desk, &root, true, &listed()), "the desk sees the laptop wrote");
        let mut d = a;
        d["flags"]["day 2/b.jpg"] = json!(1);
        let got = sync(&desk, &root, &d, &dirs, false, || 0).unwrap();
        assert_eq!(got["flags"], json!({ "c.jpg": 1, "z.jpg": 1 }));
        assert!(note_listing(&laptop, &root, true, &listed()));
        let got = sync(&laptop, &root, &l, &dirs, false, || 0).unwrap();
        assert_eq!(got["flags"], json!({ "day 2/b.jpg": 1 }));

        // Nothing left to keep in a folder: its file goes.
        apply(&mut l, &got);
        l["flags"].as_object_mut().unwrap().remove("day 2/b.jpg");
        sync(&laptop, &root, &l, &dirs, false, || 0);
        assert!(!root.join("day 2").join(FILE).exists());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn parent_and_child_sessions_keep_independent_merge_bases() {
        let root = std::env::temp_dir().join(format!("sift-nested-{}", rand::random::<u64>()));
        let child = root.join("day");
        fs::create_dir_all(&child).unwrap();
        let state = AppState::new(root.join("cache"), root.join("data"));
        state.allow(&root);
        let p = |s: &Value| sync(&state, &root, s, &["day".into()], false, || 1);
        let c = |s: &Value| sync(&state, &child, s, &["".into()], false, || 0);
        let mut parent = json!({ "flags": { "day/a": 1 }, "turns": { "day/a": 1 } });
        assert!(p(&parent).is_none());
        let mut sub = json!({});
        let initial = c(&sub).unwrap();
        apply(&mut sub, &initial);
        assert_eq!(sub["flags"], json!({ "a": 1 }));
        assert_eq!(sub["turns"], json!({ "a": 1 }));
        sub["flags"]["b"] = json!(-1);
        assert!(c(&sub).is_none());
        parent["flags"]["day/c"] = json!(1);
        let child_edit = p(&parent).unwrap();
        assert_eq!(child_edit["flags"], json!({ "day/b": -1 }));
        assert_eq!(c(&sub).unwrap()["flags"], json!({ "c": 1 }));
        let part = read(&child.join(FILE)).unwrap().part;
        assert_eq!(part, Part::of_file(&json!({ "flags": { "a": 1, "b": -1, "c": 1 }, "turns": { "a": 1 } })));
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn write_failure_retries_without_needing_another_edit() {
        let root = std::env::temp_dir().join(format!("sift-retry-{}", rand::random::<u64>()));
        fs::create_dir_all(&root).unwrap();
        let allow = |mode: u32| fs::set_permissions(&root, std::os::unix::fs::PermissionsExt::from_mode(mode)).unwrap();
        allow(0o555);
        let state = AppState::new(root.join("cache"), root.join("data"));
        state.allow(&root);
        let s = json!({ "flags": { "a": 1 } });
        let save = || sync(&state, &root, &s, &["".into()], false, || 0);
        assert_eq!(save().unwrap()["resultsPending"], true);
        assert!(!root.join(FILE).exists());
        allow(0o755);
        assert!(save().is_none());
        assert_eq!(read(&root.join(FILE)).unwrap().part, Part::of_file(&s));
        fs::remove_dir_all(root).unwrap();
    }

    fn alone(name: &str) -> (PathBuf, AppState) {
        let root = std::env::temp_dir().join(format!("sift-{name}-{}", rand::random::<u64>()));
        fs::create_dir_all(&root).unwrap();
        let state = AppState::new(root.join("cache"), root.join("data"));
        state.allow(&root);
        (root, state)
    }

    fn list(v: &Value) -> Vec<&str> {
        let mut names: Vec<&str> = v.as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        names.sort();
        names
    }

    #[test]
    fn a_replaced_results_file_is_not_overwritten_or_removed() {
        let (root, _state) = alone("newer-results");
        let file = root.join(FILE);
        let first = Part::of_file(&json!({"flags":{"a":1}}));
        let old_stamp = write(&file, &first, None).unwrap();
        let other = br#"{"sift":2,"flags":{"b":1,"c":-1},"saved":1}"#;
        fs::write(&file, other).unwrap();
        assert!(write(&file, &first, old_stamp).is_err());
        assert!(write(&file, &Part::default(), old_stamp).is_err());
        assert_eq!(fs::read(&file).unwrap(), other);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_viewer_cannot_erase_unseen_shared_edits_on_restart() {
        use crate::commands::{session_of, store_session};
        for settle in [false, true] {
            let (root, a) = alone("view-and-leave");
            let b = AppState::new(root.join("cache-b"), root.join("data-b"));
            b.allow(&root);
            fs::create_dir(root.join("day")).unwrap();
            let dirs = ["".into(), "day".into()];
            let folder = root.to_str().unwrap();
            let save = |state, s, leaving| store_session(state, folder, s, Some(&dirs), leaving).unwrap();
            save(&a, json!({}), false);
            save(&b, json!({"flags":{"day/b.jpg":1},"crops":{"day/b.jpg":[0,0,0.5,0.5]}}), true);
            let file = root.join("day").join(FILE);
            // A's clock is ahead, and it has not polled the share yet.
            let mut remote: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
            remote["saved"] = json!(10);
            fs::write(&file, serde_json::to_vec(&remote).unwrap()).unwrap();
            save(&a, json!({"workspace":{"viewed":["day/a.jpg"]},"flags":{"a.jpg":1}}), settle);
            if settle {
                assert_eq!(session_of(&a, folder)["flags"]["day/b.jpg"], 1);
            }
            a.shared.forget();
            save(&a, session_of(&a, folder), true);
            let local = session_of(&a, folder);
            assert_eq!(local["flags"]["day/b.jpg"], 1);
            assert_eq!(local["flags"]["a.jpg"], 1);
            let disk = read(&file).unwrap().part.to_file(0);
            assert_eq!(disk["crops"], remote["crops"]);
            assert_eq!(disk["flags"], remote["flags"]);
            assert_eq!(disk["viewed"], json!(["a.jpg"]));
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn a_clean_restart_accepts_remote_changes_and_preserves_offline_edits() {
        use crate::commands::{session_of, store_session};
        let (root, state) = alone("baseline");
        let folder = root.to_str().unwrap();
        let dirs = ["".into()];
        store_session(&state, folder, json!({"flags":{"a":1}}), Some(&dirs), false).unwrap();
        state.shared.forget();
        store_session(&state, folder, json!({"flags":{"a":1,"b":1}}), None, false).unwrap();
        fs::write(root.join(FILE), br#"{"sift":2,"saved":1,"flags":{"a":-1,"c":1}}"#).unwrap();
        store_session(&state, folder, session_of(&state, folder), Some(&dirs), true).unwrap();
        assert_eq!(session_of(&state, folder)["flags"], json!({"a":-1,"b":1,"c":1}));
        state.shared.forget();
        fs::remove_file(root.join(FILE)).unwrap();
        store_session(&state, folder, session_of(&state, folder), Some(&dirs), true).unwrap();
        assert!(!root.join(FILE).exists(), "an intentional clear on the other computer stays cleared");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_first_pass_goes_on_at_another_computer() {
        let (root, desk) = alone("pass");
        let laptop = AppState::new(root.join("cache 2"), root.join("data 2"));
        laptop.allow(&root);
        let file = || serde_json::from_slice::<Value>(&fs::read(root.join(FILE)).unwrap()).unwrap();
        let go = |state: &AppState, s: &Value, settle: bool| sync(state, &root, s, &["".into()], settle, || 1);

        // Looking at photos leaves nothing behind in the folder.
        let mut d = json!({ "workspace": { "viewed": ["a", "b"], "later": [] } });
        assert_eq!(go(&desk, &d, false), None);
        assert_eq!(go(&desk, &d, true), None);
        assert!(!root.join(FILE).exists());

        // The first mark takes along what was looked at.
        d["workspace"]["later"] = json!(["b"]);
        assert_eq!(go(&desk, &d, false), None);
        assert_eq!((list(&file()["viewed"]), list(&file()["later"])), (vec!["a", "b"], vec!["b"]));

        // From there on, photos looked at wait, and are written when the folder is left.
        d["workspace"]["viewed"] = json!(["a", "b", "c"]);
        assert_eq!(go(&desk, &d, false), None);
        assert_eq!(list(&file()["viewed"]), ["a", "b"]);
        assert_eq!(go(&desk, &d, true), None);
        assert_eq!(list(&file()["viewed"]), ["a", "b", "c"]);

        // The laptop looked at others before, longer ago: it knows of both now, and takes the mark.
        let mut l = json!({ "workspace": { "query": "x", "viewed": ["z"], "later": ["a"] } });
        let got = go(&laptop, &l, false).unwrap();
        assert_eq!(got, json!({ "viewed": { "a": 1, "b": 1, "c": 1 }, "later": { "a": null, "b": 1 } }));
        apply(&mut l, &got);
        assert_eq!((list(&l["workspace"]["viewed"]), list(&l["workspace"]["later"])), (vec!["a", "b", "c", "z"], vec!["b"]));
        assert_eq!(l["workspace"]["query"], "x");

        // Decided there, no longer set aside here.
        l["flags"] = json!({ "b": 1 });
        l["workspace"]["later"] = json!([]);
        assert_eq!(go(&laptop, &l, false), None);
        desk.shared.seen.lock().unwrap().get_mut(&root).unwrap().get_mut(&root).unwrap().dirty = true;
        assert_eq!(go(&desk, &d, false).unwrap(), json!({ "flags": { "b": 1 }, "viewed": { "z": 1 }, "later": { "b": null } }));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn photos_looked_at_on_two_computers_do_not_rewrite_the_file_in_turns() {
        let (root, state) = alone("turns");
        let go = |s: &Value| sync(&state, &root, s, &["".into()], false, || 1);
        assert_eq!(go(&json!({ "flags": { "a": 1 }, "workspace": { "viewed": ["a"] } })), None);
        let other = br#"{"sift":2,"saved":9,"flags":{"a":1},"viewed":["a","b"]}"#;
        fs::write(root.join(FILE), other).unwrap();
        state.shared.seen.lock().unwrap().get_mut(&root).unwrap().get_mut(&root).unwrap().dirty = true;
        assert_eq!(go(&json!({ "flags": { "a": 1 }, "workspace": { "viewed": ["a", "c"] } })).unwrap(), json!({ "viewed": { "b": 1 } }));
        assert_eq!(fs::read(root.join(FILE)).unwrap(), other);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn an_older_sift_neither_clears_the_first_pass_nor_loses_its_own_edits() {
        let (root, state) = alone("older");
        let go = |s: &Value| sync(&state, &root, s, &["".into()], false, || 1);
        let mut s = json!({ "flags": { "a": 1 }, "workspace": { "viewed": ["a", "b"], "later": ["b"] } });
        // Never seen this run, and written later than the session: its flags count, its silence does not.
        fs::write(root.join(FILE), br#"{"sift":1,"saved":5,"flags":{"a":-1}}"#).unwrap();
        let got = go(&s).unwrap();
        assert_eq!(got, json!({ "flags": { "a": -1 } }));
        apply(&mut s, &got);
        // Rewritten while the folder is open here.
        fs::write(root.join(FILE), br#"{"sift":1,"saved":6,"flags":{"a":-1,"c":1}}"#).unwrap();
        state.shared.seen.lock().unwrap().get_mut(&root).unwrap().get_mut(&root).unwrap().dirty = true;
        assert_eq!(go(&s).unwrap(), json!({ "flags": { "c": 1 } }));
        let part = read(&root.join(FILE)).unwrap().part;
        assert_eq!(part.keys(&Part::default(), LATER).len(), 1, "put back for the computers that know of it");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn what_a_newer_sift_wrote_stays_in_the_file() {
        let (root, state) = alone("newer");
        fs::write(root.join(FILE), br#"{"sift":3,"saved":5,"flags":{"a":1},"albums":{"x":["a"]}}"#).unwrap();
        let mut s = json!({});
        let got = sync(&state, &root, &s, &["".into()], false, || 1).unwrap();
        assert_eq!(got, json!({ "flags": { "a": 1 } }));
        apply(&mut s, &got);
        s["flags"] = json!({});
        assert_eq!(sync(&state, &root, &s, &["".into()], false, || 1), None);
        let v: Value = serde_json::from_slice(&fs::read(root.join(FILE)).unwrap()).unwrap();
        assert_eq!(v["albums"], json!({ "x": ["a"] }));
        assert!(v.get("flags").is_none());
        assert_eq!(fs::read_dir(&root).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().ends_with(".tmp")).count(), 0);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn incomplete_first_read_preserves_the_original_timestamp_and_newer_local_edits() {
        let root = std::env::temp_dir().join(format!("sift-incomplete-{}", rand::random::<u64>()));
        fs::create_dir(&root).unwrap();
        let state = AppState::new(root.join("cache"), root.join("data"));
        state.allow(&root);
        let file = root.join(FILE);
        fs::write(&file, b"{").unwrap();
        let mut s = json!({ "flags": { "a": -1 } });
        assert_eq!(sync(&state, &root, &s, &["".into()], false, || 5).unwrap()["resultsPending"], true);
        assert_eq!(fs::read(&file).unwrap(), b"{");
        fs::write(&file, br#"{"saved":10,"flags":{"a":1}}"#).unwrap();
        s["flags"]["b"] = json!(-1);
        let got = sync(&state, &root, &s, &["".into()], false, || 15).unwrap();
        assert_eq!(got["flags"], json!({ "a": 1 }));
        assert_eq!(read(&file).unwrap().part, Part::of_file(&json!({ "flags": { "a": 1, "b": -1 } })));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn save_completion_never_reopens_a_closed_or_previous_folder() {
        use crate::commands::{forget_last, last_folder, remember_folder, store_session};
        let root = std::env::temp_dir().join(format!("sift-resume-{}", rand::random::<u64>()));
        let second = root.join("second");
        fs::create_dir_all(&second).unwrap();
        let state = AppState::new(root.join("cache"), root.join("data"));
        state.allow(&root);
        let path = root.to_str().unwrap();
        remember_folder(&state, path).unwrap();
        remember_folder(&state, second.to_str().unwrap()).unwrap();
        store_session(&state, path, json!({}), None, false).unwrap();
        assert_eq!(last_folder(&state).as_deref(), second.to_str());
        forget_last(&state).unwrap();
        store_session(&state, path, json!({}), None, false).unwrap();
        assert_eq!(last_folder(&state), None);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn local_only_ratings_cannot_erase_shared_rotation_and_order() {
        use crate::commands::{session_of, store_session};
        let root = std::env::temp_dir().join(format!("sift-local-only-{}", rand::random::<u64>()));
        fs::create_dir(&root).unwrap();
        let state = AppState::new(root.join("cache"), root.join("data"));
        state.allow(&root);
        let file = root.join(FILE);
        let path = root.to_str().unwrap();
        let original = br#"{"sift":1,"saved":5,"turns":{"a.jpg":1},"order":["b.jpg","a.jpg"]}"#;
        fs::write(&file, original).unwrap();
        let local = json!({ "localRatings": { "a.jpg": 4 } });
        assert!(store_session(&state, path, local.clone(), None, false).unwrap().is_none());
        assert_eq!(session_of(&state, path)["saved"], 0);
        assert!(!state.shared.has_session(&root));
        let changes = store_session(&state, path, local.clone(), Some(&["".into()]), false).unwrap().unwrap();
        assert_eq!(changes["turns"], json!({ "a.jpg": 1 }));
        assert_eq!(changes["order"], json!(["b.jpg", "a.jpg"]));
        assert_eq!(fs::read(file).unwrap(), original);
        let merged = session_of(&state, path);
        assert_eq!(merged["localRatings"]["a.jpg"], 4);
        let shared_date = merged["saved"].as_u64().unwrap();
        assert!(shared_date > 0);
        store_session(&state, path, local, None, false).unwrap();
        assert_eq!(session_of(&state, path)["saved"], shared_date);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_failed_first_read_survives_an_app_restart() {
        use crate::commands::{session_of, store_session};
        let root = std::env::temp_dir().join(format!("sift-restart-{}", rand::random::<u64>()));
        fs::create_dir(&root).unwrap();
        let state = AppState::new(root.join("cache"), root.join("data"));
        state.allow(&root);
        let file = root.join(FILE);
        let folder = root.to_str().unwrap();
        fs::write(&file, b"{").unwrap();
        let save = |session| store_session(&state, folder, session, Some(&["".into()]), false).unwrap();
        let got = save(json!({ "flags": { "a": 1 } })).unwrap();
        assert_eq!(got, json!({ "resultsPending": true }));
        state.shared.forget();
        fs::write(&file, br#"{"saved":5,"flags":{"b":-1}}"#).unwrap();
        let before = session_of(&state, folder);
        let local = json!({ "flags": { "a": 1 }, "localRatings": { "a": 4 } });
        store_session(&state, folder, local.clone(), None, false).unwrap();
        let latest = session_of(&state, folder);
        assert_eq!(latest["saved"], before["saved"]);
        assert_eq!(latest["pendingResults"], before["pendingResults"]);
        let got = save(local).unwrap();
        assert_eq!(got["flags"], json!({ "b": -1 }));
        let restored = session_of(&state, folder);
        assert_eq!(restored["flags"], json!({ "a": 1, "b": -1 }));
        assert!(restored.get("pendingResults").is_none());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn local_disk_error_still_returns_the_shared_edits() {
        let root = std::env::temp_dir().join(format!("sift-local-error-{}", rand::random::<u64>()));
        fs::create_dir(&root).unwrap();
        let state = AppState::new(root.join("cache"), root.join("data"));
        state.allow(&root);
        fs::write(root.join("data"), []).unwrap();
        fs::write(root.join(FILE), br#"{"saved":5,"flags":{"a":1}}"#).unwrap();
        let got = crate::commands::store_session(&state, root.to_str().unwrap(), json!({}), Some(&["".into()]), false).unwrap().unwrap();
        assert_eq!(got["sessionFailed"], true);
        assert_eq!(got["flags"], json!({ "a": 1 }));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_custom_order_splits_and_round_trips() {
        let s = json!({ "order": ["day 1/b.nef", "a.jpg", "gone/c.jpg"] });
        let parts = split(&s, &["".into(), "day 1".into()]);
        assert_eq!(parts[""].order(), ["a.jpg"]);
        assert_eq!(parts["day 1"].order(), ["b.nef"], "only the folders the photos are in");
        let file = parts["day 1"].to_file(0);
        assert_eq!(file["order"], json!(["b.nef"]));
        assert_eq!(Part::of_file(&file).order(), ["b.nef"]);
        assert!(Part::default().to_file(0).get("order").is_none(), "no order, nothing in the file");
    }

    #[test]
    fn the_order_merges_as_one() {
        let base = Part::of_file(&json!({ "order": ["a", "b"] }));
        let ours = Part::of_file(&json!({ "order": ["b", "a"] }));
        let theirs = Part::of_file(&json!({ "order": ["a", "c", "b"] }));
        assert_eq!(merge(&base, &ours, &theirs).order(), ["b", "a"], "we changed it since the base: ours wins");
        assert_eq!(merge(&base, &base, &theirs).order(), ["a", "c", "b"], "we did not: theirs wins");
        assert_eq!(merge(&base, &Part::default(), &theirs).order(), Vec::<String>::new(), "we cleared it: gone");
    }

    #[test]
    fn an_order_from_elsewhere_keeps_what_it_does_not_speak_of() {
        let s = json!({ "order": ["a.jpg", "b.jpg", "c.jpg", "day 2/x.jpg", "day 2/y.jpg"] });
        let ours = split(&s, &["".into(), "day 2".into()]);
        let merged = HashMap::from([
            ("".to_string(), Part::of_file(&json!({ "order": ["c.jpg", "a.jpg"] }))),
            ("day 2".to_string(), Part::of_file(&json!({ "order": ["y.jpg", "z.jpg"] }))),
        ]);
        let got = changes(&s, &merged, &ours).unwrap();
        assert_eq!(got["order"], json!(["c.jpg", "b.jpg", "a.jpg", "day 2/x.jpg", "day 2/y.jpg", "day 2/z.jpg"]));
        let mut s = s;
        apply(&mut s, &got);
        let parts = split(&s, &["".into(), "day 2".into()]);
        assert_eq!(parts[""].order(), ["c.jpg", "b.jpg", "a.jpg"]);
        assert_eq!(parts["day 2"].order(), ["x.jpg", "y.jpg", "z.jpg"]);
    }
}
