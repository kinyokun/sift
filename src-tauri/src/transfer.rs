//! Local-network transfer: a small HTTP server another device opens in its
//! browser to download the shared photos or send files back.
//!
//! Access needs the random token from the QR code or the 6-digit PIN. Files
//! are addressed by index into the shared list, never by path, and uploaded
//! names are reduced to a bare file name inside the inbox folder.

use crate::bundle::Bundle;
use crate::state::{cache_file, cached};
use axum::body::Body;
use axum::extract::{Path as UrlPath, Query, Request, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{Html, IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::Router;
use rand::RngExt;
use serde::Serialize;
use sift_core::{formats, preview};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use tokio::io::AsyncWriteExt;

const MAX_PIN_FAILURES: u32 = 8;
const MAX_UPLOAD_BYTES: u64 = 8 << 30;
const INBOX: &str = "Sift Inbox";
const PAGE: &str = include_str!("transfer.html");

pub struct Handle {
    stop: tokio::sync::oneshot::Sender<()>,
}

impl Handle {
    pub fn stop(self) {
        let _ = self.stop.send(());
    }
}

#[derive(Serialize, Clone)]
pub struct Info {
    pub url: String,
    pub pin: String,
    /// QR code for `url` with the access token, as an SVG document.
    pub qr: String,
    pub count: usize,
    pub inbox: String,
}

struct Shared {
    cache_dir: PathBuf,
    /// Called with the path of every file a device sends back.
    on_received: Box<dyn Fn(String) + Send + Sync>,
    token: String,
    pin: String,
    title: String,
    files: Vec<PathBuf>,
    inbox: PathBuf,
    pin_failures: AtomicU32,
}

type Ctx = State<Arc<Shared>>;

fn lan_ip() -> IpAddr {
    // Connecting a UDP socket sends nothing; it only selects the outbound interface.
    UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| s.connect("192.0.2.1:9").and_then(|_| s.local_addr()))
        .map_or(IpAddr::V4(Ipv4Addr::LOCALHOST), |a| a.ip())
}

fn authed(ctx: &Shared, headers: &HeaderMap) -> bool {
    let want = format!("sift={}", ctx.token);
    headers
        .get(header::COOKIE)
        .and_then(|c| c.to_str().ok())
        .is_some_and(|c| c.split(';').any(|kv| kv.trim() == want))
}

fn grant(ctx: &Shared) -> Response {
    let cookie = format!("sift={}; Path=/; HttpOnly; SameSite=Strict", ctx.token);
    ([(header::SET_COOKIE, cookie)], Redirect::to("/")).into_response()
}

fn deny() -> Response {
    StatusCode::UNAUTHORIZED.into_response()
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

async fn index(State(ctx): Ctx, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Response {
    if q.get("t").is_some_and(|t| *t == ctx.token) {
        return grant(&ctx);
    }
    if !authed(&ctx, &headers) {
        let locked = ctx.pin_failures.load(Ordering::Relaxed) >= MAX_PIN_FAILURES;
        let page = PAGE
            .replace("__MODE__", if locked { "locked" } else { "pin" })
            .replace("__TITLE__", &escape(&ctx.title))
            .replace("__FILES__", "[]");
        return Html(page).into_response();
    }
    let movies = live_movies(&ctx.files);
    let list: Vec<serde_json::Value> = ctx
        .files
        .iter()
        .enumerate()
        .filter(|(i, _)| !movies.values().any(|m| m == i))
        .map(|(i, f)| {
            let size = std::fs::metadata(f).map_or(0, |m| m.len());
            serde_json::json!({ "i": i, "name": f.file_name().unwrap_or_default().to_string_lossy(), "size": size, "live": movies.contains_key(&i) })
        })
        .collect();
    let files = serde_json::to_string(&list).unwrap_or_else(|_| "[]".into()).replace("</", "<\\/");
    Html(PAGE.replace("__MODE__", "files").replace("__TITLE__", &escape(&ctx.title)).replace("__FILES__", &files)).into_response()
}

async fn enter_pin(State(ctx): Ctx, body: String) -> Response {
    if ctx.pin_failures.load(Ordering::Relaxed) >= MAX_PIN_FAILURES {
        return Redirect::to("/").into_response();
    }
    let entered: String = body.split('&').find_map(|kv| kv.strip_prefix("pin=")).unwrap_or("").chars().filter(char::is_ascii_digit).collect();
    if entered == ctx.pin {
        return grant(&ctx);
    }
    ctx.pin_failures.fetch_add(1, Ordering::Relaxed);
    Redirect::to("/?wrong=1").into_response()
}

fn file_at(ctx: &Shared, index: usize) -> Option<&PathBuf> {
    ctx.files.get(index)
}

fn is_movie(path: &Path) -> bool {
    path.extension().is_some_and(|x| x.eq_ignore_ascii_case("mov"))
}

/// The Live Photos among the shared files: the index of each still that has
/// a movie of the same name next to it, and the index of that movie.
fn live_movies(files: &[PathBuf]) -> HashMap<usize, usize> {
    let key = |p: &Path| p.with_extension("").to_string_lossy().to_ascii_lowercase();
    let movies: HashMap<String, usize> = files.iter().enumerate().filter(|(_, f)| is_movie(f)).map(|(i, f)| (key(f), i)).collect();
    files.iter().enumerate().filter(|(_, f)| !is_movie(f)).filter_map(|(i, f)| Some((i, *movies.get(&key(f))?))).collect()
}

async fn thumb(State(ctx): Ctx, headers: HeaderMap, UrlPath(index): UrlPath<usize>) -> Response {
    if !authed(&ctx, &headers) {
        return deny();
    }
    let Some(path) = file_at(&ctx, index).cloned() else { return StatusCode::NOT_FOUND.into_response() };
    let cache_dir = ctx.cache_dir.clone();
    let made = tokio::task::spawn_blocking(move || cached(&cache_file(&cache_dir, "thumb3", &path, 320), || preview::scaled(&path, 320, 80))).await;
    match made {
        Ok(Ok(data)) => ([(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "private, max-age=3600")], data).into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

fn attachment(name: &str) -> String {
    let encoded = percent_encoding::utf8_percent_encode(name, percent_encoding::NON_ALPHANUMERIC);
    format!("attachment; filename*=UTF-8''{encoded}")
}

async fn stream_file(path: &Path, name: &str, mime: &str) -> Response {
    let Ok(file) = tokio::fs::File::open(path).await else { return StatusCode::NOT_FOUND.into_response() };
    let len = file.metadata().await.map_or(0, |m| m.len());
    Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, len)
        .header(header::CONTENT_DISPOSITION, attachment(name))
        .body(Body::from_stream(tokio_util::io::ReaderStream::with_capacity(file, 256 * 1024)))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn download(State(ctx): Ctx, headers: HeaderMap, UrlPath(index): UrlPath<usize>) -> Response {
    if !authed(&ctx, &headers) {
        return deny();
    }
    let Some(path) = file_at(&ctx, index) else { return StatusCode::NOT_FOUND.into_response() };
    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    stream_file(path, &name, "application/octet-stream").await
}

/// Everything as one uncompressed ZIP (photos do not compress, and stored
/// entries unpack instantly on phones).
async fn bundle(State(ctx): Ctx, headers: HeaderMap) -> Response {
    if !authed(&ctx, &headers) {
        return deny();
    }
    zip_of(ctx.files.clone(), Some(ctx.title.clone()), &ctx.title).await
}

/// A Live Photo's still and movie together, as one ZIP named after it: a
/// browser cannot hand the pair to the photo library, but keeps them together.
async fn live_pair(State(ctx): Ctx, headers: HeaderMap, UrlPath(index): UrlPath<usize>) -> Response {
    if !authed(&ctx, &headers) {
        return deny();
    }
    let Some(movie) = live_movies(&ctx.files).get(&index).map(|&m| ctx.files[m].clone()) else { return StatusCode::NOT_FOUND.into_response() };
    let still = ctx.files[index].clone();
    let name = still.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    zip_of(vec![still, movie], None, &name).await
}

/// Streams `files` as `<name>.zip`, inside a folder of that name when given.
async fn zip_of(files: Vec<PathBuf>, folder: Option<String>, name: &str) -> Response {
    let Ok(Ok(bundle)) = tokio::task::spawn_blocking(move || Bundle::of(files, folder.as_deref())).await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    Response::builder()
        .header(header::CONTENT_TYPE, "application/zip")
        .header(header::CONTENT_LENGTH, bundle.len())
        .header(header::CONTENT_DISPOSITION, attachment(&format!("{name}.zip")))
        .body(bundle.into_body())
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

/// Reduces a client-supplied name to a safe file name inside the inbox.
fn safe_name(raw: &str) -> Option<String> {
    let name = raw.rsplit(['/', '\\']).next()?.trim();
    let name: String = name.chars().filter(|c| !c.is_control() && !matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|')).collect();
    // A movie may be the other half of a Live Photo sent along with its still.
    let ok = !name.is_empty() && !name.starts_with('.') && (formats::is_supported(Path::new(&name)) || is_movie(Path::new(&name)));
    ok.then_some(name)
}

/// An upload is a still and optionally its matching movie, concatenated
/// in one request. Both payloads must be complete before we claim either
/// name. Old clients sending individual files still work.
struct Pair {
    movie: String,
    split: u64,
    total: u64,
}

impl Pair {
    fn parse(name: &str, q: &HashMap<String, String>) -> Option<Self> {
        let still = Path::new(name);
        let movie = safe_name(q.get("movie")?)?;
        let other = Path::new(&movie);
        if !(formats::is_heif(still) || formats::is_jpeg(still)) || !is_movie(other)
            || formats::stem_key(still) != formats::stem_key(other) {
            return None;
        }
        let split: u64 = q.get("split")?.parse().ok()?;
        let total: u64 = q.get("total")?.parse().ok()?;
        (split > 0 && split < total && total <= MAX_UPLOAD_BYTES).then_some(Self { movie, split, total })
    }
}

/// Guard both temporary files and any final names reserved by this request.
struct Partial(PathBuf);

impl Drop for Partial {
    fn drop(&mut self) {
        if !self.0.as_os_str().is_empty() {
            let _ = std::fs::remove_file(&self.0);
        }
    }
}

impl Partial {
    async fn create(dir: &Path) -> std::io::Result<(Self, tokio::fs::File)> {
        let path = dir.join(format!(".sift-{:016x}.part", rand::rng().random::<u64>()));
        let file = tokio::fs::OpenOptions::new().write(true).create_new(true).open(&path).await?;
        Ok((Self(path), file))
    }

    fn claim(path: PathBuf) -> std::io::Result<Self> {
        std::fs::OpenOptions::new().write(true).create_new(true).open(&path)?;
        Ok(Self(path))
    }

    fn keep(mut self) -> PathBuf {
        std::mem::take(&mut self.0)
    }
}

/// Reserve an entire pair with the same suffix. A collision on either
/// extension releases just our own reservation and tries the next number.
fn finish(dir: &Path, name: &str, photo: Partial, movie: Option<(Partial, String)>) -> std::io::Result<Vec<PathBuf>> {
    let p = Path::new(name);
    let stem = p.file_stem().unwrap_or_default().to_string_lossy();
    let ext = p.extension().unwrap_or_default().to_string_lossy();
    for n in 1u64.. {
        let file = if n == 1 { dir.join(name) } else { dir.join(format!("{stem} {n}.{ext}")) };
        let still = match Partial::claim(file) {
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            result => result?,
        };
        if let Some((clip, original)) = &movie {
            let path = still.0.with_extension(Path::new(original).extension().unwrap_or_default());
            let target = match Partial::claim(path) {
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                result => result?,
            };
            // Publish the movie first, so the still can be paired on discovery.
            std::fs::rename(&clip.0, &target.0)?;
            std::fs::rename(&photo.0, &still.0)?;
            return Ok(vec![still.keep(), target.keep()]);
        }
        std::fs::rename(&photo.0, &still.0)?;
        return Ok(vec![still.keep()]);
    }
    unreachable!()
}

async fn receive(inbox: PathBuf, name: String, pair: Option<Pair>, body: Body) -> std::io::Result<Vec<PathBuf>> {
    use futures_util::StreamExt;
    tokio::fs::create_dir_all(&inbox).await?;
    let (photo, mut file) = Partial::create(&inbox).await?;
    let mut movie = if pair.is_some() { Some(Partial::create(&inbox).await?) } else { None };
    let mut stream = body.into_data_stream();
    let mut written = 0u64;
    let limit = pair.as_ref().map_or(MAX_UPLOAD_BYTES, |p| p.total);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(std::io::Error::other)?;
        let end = written + chunk.len() as u64;
        if end > limit {
            return Err(std::io::Error::other("upload too large"));
        }
        if let (Some(pair), Some((_, clip))) = (&pair, &mut movie) {
            let split = pair.split.saturating_sub(written).min(chunk.len() as u64) as usize;
            file.write_all(&chunk[..split]).await?;
            clip.write_all(&chunk[split..]).await?;
        } else {
            file.write_all(&chunk).await?;
        }
        written = end;
    }
    if written == 0 || pair.is_some() && written != limit {
        return Err(std::io::Error::other("incomplete upload"));
    }
    file.flush().await?;
    let file = file.into_std().await;
    let other = if let (Some(pair), Some((path, mut clip))) = (pair, movie) {
        clip.flush().await?;
        Some((clip.into_std().await, path, pair.movie))
    } else { None };
    tokio::task::spawn_blocking(move || {
        sift_core::io::sync(&file)?;
        drop(file);
        let movie = if let Some((clip, path, name)) = other {
            sift_core::io::sync(&clip)?;
            Some((path, name))
        } else { None };
        finish(&inbox, &name, photo, movie)
    })
    .await
    .map_err(std::io::Error::other)?
}

async fn upload(State(ctx): Ctx, headers: HeaderMap, Query(q): Query<HashMap<String, String>>, request: Request) -> Response {
    if !authed(&ctx, &headers) {
        return deny();
    }
    let Some(name) = q.get("name").and_then(|n| safe_name(n)) else { return StatusCode::BAD_REQUEST.into_response() };
    let pair = if ["movie", "split", "total"].iter().any(|key| q.contains_key(*key)) {
        let Some(pair) = Pair::parse(&name, &q) else { return StatusCode::BAD_REQUEST.into_response() };
        Some(pair)
    } else { None };
    match receive(ctx.inbox.clone(), name, pair, request.into_body()).await {
        Ok(targets) => {
            for target in targets {
                (ctx.on_received)(target.to_string_lossy().into_owned());
            }
            StatusCode::OK.into_response()
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

pub async fn start(
    cache_dir: PathBuf,
    on_received: Box<dyn Fn(String) + Send + Sync>,
    folder: PathBuf,
    files: Vec<PathBuf>,
) -> Result<(Handle, Info), String> {
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], 0))).await.map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let mut rng = rand::rng();
    let token: String = (0..32).map(|_| char::from_digit(rng.random_range(0..16), 16).unwrap()).collect();
    let pin = format!("{:06}", rng.random_range(0..1_000_000));
    let title = folder.file_name().map_or("Sift".to_string(), |n| n.to_string_lossy().into_owned());
    let inbox = folder.join(INBOX);
    let url = format!("http://{}:{port}", lan_ip());
    let qr = qrcode::QrCode::new(format!("{url}/?t={token}"))
        .map_err(|e| e.to_string())?
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(240, 240)
        .quiet_zone(false)
        .build();
    let info = Info { url, pin: pin.clone(), qr, count: files.len(), inbox: inbox.to_string_lossy().into_owned() };

    let shared = Arc::new(Shared { cache_dir, on_received, token, pin, title, files, inbox, pin_failures: AtomicU32::new(0) });
    let router = Router::new()
        .route("/", get(index))
        .route("/pin", post(enter_pin))
        .route("/t/{index}", get(thumb))
        .route("/f/{index}", get(download))
        .route("/zip", get(bundle))
        .route("/l/{index}", get(live_pair))
        .route("/up", post(upload))
        .with_state(shared);
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    tokio::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await;
    });
    Ok((Handle { stop }, info))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::time::{Duration, Instant};

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sift-transfer-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// The names in the inbox, sorted.
    fn inbox(dir: &Path) -> Vec<String> {
        let Ok(list) = std::fs::read_dir(dir.join(INBOX)) else { return Vec::new() };
        let mut names: Vec<String> = list.map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    async fn serve(dir: &Path, files: Vec<PathBuf>) -> (Handle, u16, String) {
        let (handle, info) = start(dir.join("cache"), Box::new(|_| ()), dir.to_path_buf(), files).await.unwrap();
        let port = info.url.rsplit(':').next().unwrap().parse().unwrap();
        let cookie = tokio::task::spawn_blocking(move || {
            let body = format!("pin={}", info.pin);
            let answer = ask(port, &format!("POST /pin HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len()), b"");
            let answer = String::from_utf8_lossy(&answer).into_owned();
            let line = answer.lines().find(|l| l.to_ascii_lowercase().starts_with("set-cookie:")).unwrap();
            line.split_once(' ').unwrap().1.split(';').next().unwrap().to_string()
        })
        .await
        .unwrap();
        (handle, port, cookie)
    }

    fn ask(port: u16, head: &str, body: &[u8]) -> Vec<u8> {
        let mut socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
        socket.write_all(head.as_bytes()).unwrap();
        socket.write_all(body).unwrap();
        let mut answer = Vec::new();
        socket.read_to_end(&mut answer).unwrap();
        answer
    }

    fn sending(name: &str, len: usize, cookie: &str) -> String {
        format!("POST /up?name={name} HTTP/1.1\r\nHost: x\r\nConnection: close\r\nCookie: {cookie}\r\nContent-Length: {len}\r\n\r\n")
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn live_pairs_share_a_suffix_even_when_only_one_name_is_taken() {
        let dir = folder("pairs");
        let dest = dir.join(INBOX);
        std::fs::create_dir_all(&dest).unwrap();
        std::fs::write(dest.join("IMG_1.HEIC"), b"existing-photo").unwrap();
        std::fs::write(dest.join("IMG_1 2.MOV"), b"existing-movie").unwrap();
        let (handle, port, cookie) = serve(&dir, Vec::new()).await;
        let mut tasks = Vec::new();
        for i in 1..=3u8 {
            let head = sending("IMG_1.HEIC&movie=img_1.MOV&split=4&total=9", 9, &cookie);
            tasks.push(tokio::task::spawn_blocking(move || ask(port, &head, &[i; 9])));
        }
        for task in tasks {
            assert!(task.await.unwrap().starts_with(b"HTTP/1.1 200"));
        }
        let mut ids = Vec::new();
        for n in 3..=5 {
            let still = std::fs::read(dest.join(format!("IMG_1 {n}.HEIC"))).unwrap();
            let clip = std::fs::read(dest.join(format!("IMG_1 {n}.MOV"))).unwrap();
            assert_eq!((still.len(), clip.len()), (4, 5));
            assert_eq!(clip, vec![still[0]; 5]);
            ids.push(still[0]);
        }
        ids.sort_unstable();
        assert_eq!(ids, [1, 2, 3]);
        assert_eq!(std::fs::read(dest.join("IMG_1.HEIC")).unwrap(), b"existing-photo");
        assert_eq!(std::fs::read(dest.join("IMG_1 2.MOV")).unwrap(), b"existing-movie");
        // A mismatched name is rejected before reading a body. Do not send
        // unread bytes on this close-after-response test socket.
        let invalid = sending("IMG_1.HEIC&movie=other.MOV&split=4&total=9", 0, &cookie);
        let short = sending("IMG_1.HEIC&movie=IMG_1.MOV&split=4&total=12", 9, &cookie);
        let bad = tokio::task::spawn_blocking(move || ask(port, &invalid, &[])).await.unwrap();
        assert!(bad.starts_with(b"HTTP/1.1 400"));
        let truncated = tokio::task::spawn_blocking(move || ask(port, &short, &[4; 9])).await.unwrap();
        assert!(truncated.starts_with(b"HTTP/1.1 500"));
        assert_eq!(inbox(&dir).len(), 8, "no orphaned reservation or truncated upload");
        handle.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn pair_boundary_can_split_an_incoming_chunk() {
        use axum::body::Bytes;
        let dir = folder("boundary");
        let bytes = ["ab", "cdef", "gh"].map(|s| Ok::<_, std::io::Error>(Bytes::from_static(s.as_bytes())));
        let body = Body::from_stream(futures_util::stream::iter(bytes));
        let pair = Pair { movie: "a.mov".into(), split: 4, total: 8 };
        let names = receive(dir.join(INBOX), "a.jpg".into(), Some(pair), body).await.unwrap();
        assert_eq!(std::fs::read(&names[0]).unwrap(), b"abcd");
        assert_eq!(std::fs::read(&names[1]).unwrap(), b"efgh");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn photos_named_alike_sent_at_once_are_all_kept() {
        let dir = folder("alike");
        let (handle, port, cookie) = serve(&dir, Vec::new()).await;
        // The still and the movie of a Live Photo arrive together too.
        let sent: Vec<(String, Vec<u8>)> = (0..12u8).map(|i| (if i % 2 == 0 { "IMG_1.HEIC" } else { "IMG_1.MOV" }.to_string(), vec![i; 300_000])).collect();
        let tasks: Vec<_> = sent
            .iter()
            .cloned()
            .map(|(name, data)| {
                let cookie = cookie.clone();
                tokio::task::spawn_blocking(move || ask(port, &sending(&name, data.len(), &cookie), &data))
            })
            .collect();
        for task in tasks {
            assert!(task.await.unwrap().starts_with(b"HTTP/1.1 200"));
        }
        let names = inbox(&dir);
        assert_eq!(names.len(), 12, "{names:?}");
        let mut firsts: Vec<u8> = names
            .iter()
            .map(|n| {
                let data = std::fs::read(dir.join(INBOX).join(n)).unwrap();
                assert!(data.len() == 300_000 && data.iter().all(|&b| b == data[0]), "{n}");
                data[0]
            })
            .collect();
        firsts.sort_unstable();
        assert_eq!(firsts, (0..12).collect::<Vec<u8>>());
        handle.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_device_that_goes_away_leaves_nothing() {
        let dir = folder("away");
        let (handle, port, cookie) = serve(&dir, Vec::new()).await;
        let mut socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
        socket.write_all(sending("a.jpg", 1_000_000, &cookie).as_bytes()).unwrap();
        socket.write_all(&[7; 200_000]).unwrap();
        let wait = |want: usize| {
            let since = Instant::now();
            while inbox(&dir).len() != want {
                assert!(since.elapsed() < Duration::from_secs(10), "{:?}", inbox(&dir));
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        tokio::task::block_in_place(|| wait(1));
        assert!(inbox(&dir)[0].ends_with(".part"));
        drop(socket);
        tokio::task::block_in_place(|| wait(0));
        handle.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn everything_downloads_as_one_archive() {
        let dir = folder("zip");
        std::fs::create_dir_all(dir.join("b")).unwrap();
        let files = vec![dir.join("1.jpg"), dir.join("b/1.jpg")];
        std::fs::write(&files[0], b"one").unwrap();
        std::fs::write(&files[1], b"two").unwrap();
        let (handle, port, cookie) = serve(&dir, files).await;
        let answer = tokio::task::spawn_blocking(move || ask(port, &format!("GET /zip HTTP/1.1\r\nHost: x\r\nConnection: close\r\nCookie: {cookie}\r\n\r\n"), b"")).await.unwrap();
        let split = answer.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let head = String::from_utf8_lossy(&answer[..split]).to_ascii_lowercase();
        let body = answer[split + 4..].to_vec();
        assert!(head.contains(&format!("content-length: {}", body.len())), "{head}");
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(body)).unwrap();
        let title = dir.file_name().unwrap().to_string_lossy().into_owned();
        for (name, data) in [("1.jpg", "one"), ("1 2.jpg", "two")] {
            let mut text = String::new();
            zip.by_name(&format!("{title}/{name}")).unwrap().read_to_string(&mut text).unwrap();
            assert_eq!(text, data);
        }
        assert!(!dir.join("cache").exists());
        handle.stop();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn upload_names_cannot_leave_the_inbox() {
        assert_eq!(safe_name("../../etc/a.jpg").as_deref(), Some("a.jpg"));
        assert_eq!(safe_name("C:\\Users\\me\\b.NEF").as_deref(), Some("b.NEF"));
        assert_eq!(safe_name("/abs/c.cr3").as_deref(), Some("c.cr3"));
        assert_eq!(safe_name(".."), None);
        assert_eq!(safe_name(".hidden.jpg"), None);
        assert_eq!(safe_name("run.sh"), None);
        assert_eq!(safe_name(""), None);
        assert_eq!(safe_name("IMG_1.MOV").as_deref(), Some("IMG_1.MOV"));
    }

    #[test]
    fn a_still_with_a_movie_of_its_name_is_one_live_photo() {
        let files: Vec<PathBuf> = ["a/IMG_1.JPG", "a/IMG_2.JPG", "a/IMG_1.MOV", "a/IMG_3.HEIC", "a/clip.mov", "b/IMG_2.MOV"].iter().map(PathBuf::from).collect();
        assert_eq!(live_movies(&files), HashMap::from([(0, 2)]));
    }
}
