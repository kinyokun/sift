# Sift

Photo culling app. Rust core + Tauri 2 shell + React/TypeScript UI. Targets macOS, Windows, iOS, Android.

## Layout

- `crates/sift-core` — no UI, no Tauri. Container parsing (TIFF/JPEG/CR3/RAF/HEIF), embedded previews, HEIF pictures (`heif.rs`: the system's decoder on Apple platforms, the `heifer` crate elsewhere), HDR photos and gain maps (`hdr.rs`), colour (`color.rs`), EXIF, AF areas (`af/`), ratings (`rating.rs`, `xmp.rs`; `nksc.rs` for the sidecars of Nikon's software), face/eye detection (`face.rs`, YuNet via tract), animals and their eyes (`animal.rs`, YOLOX-Tiny + RTMPose AP-10K), RAW development (`develop.rs`, rawler; `apple.rs`, ImageIO; `render.rs` picks between them), looks (`look.rs`: `.cube`, `.3dl`, HaldCLUT `.png`, Nikon `.NP3`), Nikon's own NEF renderer (`nikon.rs`), histogram (`histogram.rs`), frames (`frame.rs`), copy/rename/find-RAW (`export.rs`), what is done to a picture on export (`edit.rs`: quarter turns, straightened crops, resizing, and a JPEG given another orientation or stripped of its metadata without being encoded again; `mark.rs`: watermarks), bursts and pixel-shift series (`stack.rs`), how sharp a part of a picture is (`sharp.rs`), the camera's level (`level.rs`), deleting into the trash (`remove.rs`), Live Photos (`live/`: recognising a pair everywhere; writing one with the system's H.264 encoder, on Apple platforms `writer.rs` + `live.m`, AVFoundation, compiled by `build.rs` with `cc`, and on Windows `mf.rs`, Media Foundation, whose movie `mov.rs`, `still.rs` and `heic.rs` make into the pair).
- `src-tauri` — commands (`commands.rs`), what the grid sorts and stacks by, read in parallel and kept per folder (`briefs.rs`), results beside the photos (`results.rs`), the sharpest frame of a burst (`sharpest.rs`), `sift://` image protocol (`protocol.rs`), LAN transfer server (`transfer.rs` + `transfer.html`, its ZIPs in `bundle.rs`), quitting on macOS (`quit.rs` + `quit.m`), the macOS menu bar (`menu.rs`), handing photos to other programs (`handoff.rs`).
- `src` — UI. `lib/store.ts` (zustand) holds all app state; `components/Pane.tsx` is the zoom/pan surface; UI text lives in `lib/locales/` and is read through `lib/i18n.ts`; `lib/clocks.ts` puts two cameras on one clock.

What is easy to break is written down next to the code: `crates/sift-core/AGENTS.md` (formats, AF, colour, looks, HDR, Live Photos), `src-tauri/AGENTS.md` (sessions, `.sift.json`, deleting, renaming, export, Nikon's helper, updates), `src/AGENTS.md` (how the UI is put together, grid, viewer, shortcuts). Read the one for the code you change; a feature often has a half in two of them.

## Commands

- Core tests: `cargo test -p sift-core` (and `-p sift-delta` for updates). The sample-file tests need `samples/` (`bash samples/fetch.sh`, ~2.3 GB from raw.pixls.us) and compare against `exiftool` when installed; without samples they pass trivially.
- Type check: `pnpm typecheck`. Session tests: `pnpm test` (`scripts/session-sync.mjs`). App tests: `cargo test -p sift --lib`. Clippy: `cargo clippy --workspace --all-targets`. All of it must be free of warnings.
- Desktop: `pnpm tauri dev` / `pnpm tauri build`.
- iOS simulator: `pnpm tauri ios build --debug --target aarch64-sim`, then `xcrun simctl install booted src-tauri/gen/apple/build/arm64-sim/Sift.app`.
- Android: set `NDK_HOME=$ANDROID_HOME/ndk/<version>` and `JAVA_HOME`, then `pnpm tauri android build --debug --apk --target aarch64`. If Gradle cannot reach Maven (TLS handshake errors) and you need a proxy, pass it for that command only: `JAVA_TOOL_OPTIONS="-Dhttps.proxyHost=<host> -Dhttps.proxyPort=<port>"`.
- Release: `node scripts/version.mjs <x.y.z>` sets the version in `package.json`, `Cargo.toml` (workspace) and `tauri.conf.json`; add the changes under that version in `CHANGELOG.md`, commit, then push a `v<x.y.z>` tag. `.github/workflows/release.yml` checks the versions match the tag, runs the same tests as CI, builds the macOS (universal) and Windows (x64) installers with the full release profile, generates `THIRD-PARTY-LICENSES.html` (`cargo about`, `about.toml`), makes the deltas from the five releases before (`scripts/deltas.mjs`, see below) and writes `updates.json` and `latest.json` for the in-app updater, and, when the tests passed, opens a draft GitHub release for review; installed copies are offered the version once the release is published.
- CI (`ci.yml`) runs on every push and pull request. The tests are in `tests.yml`, which `release.yml` calls too: core tests and clippy on Linux; the core tests again on Windows (the only place the Live Photo encoder runs; the pairs it makes are the artifact `live-photos-windows-<commit>`); the app's tests, clippy and `pnpm check:ui` on macOS; type check, session tests and web build. Next to them a Windows installer is built with a faster profile (no LTO, 16 codegen units) on a Dev Drive; download it from the run's artifacts. A macOS build runs only on demand (`workflow_dispatch`, `macos: true`). Actions that are not GitHub's own are pinned to a commit with the version behind it; Dependabot moves them.
- Inspect one file: `cargo run -p sift-core --example probe -- <file>` (`--preview <dir>`, `--rate N`, `--face`, `--animal <files>` (`ANIMAL_OUT=<dir>` saves copies with boxes and eyes drawn), `--develop <dir>` (`ORIGINAL=1` for the no-look rendering), `--frame <dir> <style>`, `--ratings`, `--looks <photo> <dir> looks...`, `--nikon <engine root> <nef> <dir> <edge> [NP3...]` (the root is an app bundle or folder with Nikon's engine, absolute path), `--camera-look <NEF or camera JPEG> <out.NP3>`, `--stacks <files>` (the bursts and pixel-shift series among them), `--heif <dir> <files>` (what each HEIF's index says, and the bundled decoder against the system's, with the difference in dB), `--live <dir> <jpg|heic> <key> <frames>` (a Live Photo of the frames, the movie encoded by the system: macOS and Windows), `--live-portable <dir> <jpg|heic> <movie> <cover> <seconds> [identifier]` (a Live Photo of an H.264 movie that already exists, such as one from `ffmpeg`, with the still `<seconds>` in; this is the part Windows does after encoding, and it runs everywhere)).
- Time what opening a folder costs: `cargo run -p sift --release --example bench -- <folder> <threads...>` (`WHAT=briefs|meta|thumb|stat|app|parts`, `EXT=`, `LIMIT=`, `EDGE=`).

## Checking the UI without a window

The scripts that check behaviour rather than look run with one command, which builds and starts its own bridge and dev server, makes the photo they need and cleans up (CI runs it too):

    pnpm check:ui                 # all of them
    pnpm check:ui two-pass menus  # some of them; the names are in scripts/ui-checks.mjs

`scripts/editor-extensions.mjs` and `scripts/library-tools.mjs` need a RAW file as well and are run by hand.

Where a window cannot be screenshotted (agents, CI), the UI is exercised in headless Chrome against a loopback HTTP bridge that exposes the real commands:

    cargo run -p sift --example bridge &      # http://127.0.0.1:4777
    pnpm dev &
    node scripts/shots.mjs /path/to/photos    # screenshots in /tmp/sift-shots (ONLY=desktop,phone to filter)
    LOOKS=a.cube,b.NP3 ONLY=looks node scripts/shots.mjs /path/to/photos
    LOOKS=a.NP3 SDK_LOOKS=a ONLY=sdk node scripts/shots.mjs /path/to/photos   # bridge started with SIFT_NIKON_ROOT=<engine root>
    LOOKS=a.NP3 ONLY=tools node scripts/shots.mjs /path/to/photos   # clipping warning, saved recipe, look wall, batch apply
    ONLY=select,select-phone node scripts/shots.mjs /path/to/many-photos   # selection, drag-select, sorting, scrolling; results printed
    ONLY=animals node scripts/shots.mjs /path/to/pet-and-bird-photos   # eye close-up on animals
    ONLY=trackpad,touch node scripts/shots.mjs /path/to/photos   # gesture checks, results printed
    ONLY=mouse node scripts/shots.mjs /path/to/photos   # what the wheel and a double click do in the viewer, as set in Settings; results printed
    ONLY=hold node scripts/shots.mjs /path/to/thirty-photos   # a held key and a spun wheel pass no photo unseen, also with pictures arriving late (SLOW=<ms>); results printed
    ONLY=crop-drag node scripts/shots.mjs /path/to/a-landscape-jpeg   # crop corners and the crop dragged on a straightened photo (free, original, 1:1), against an edge and past it; results printed
    ONLY=compare,compare-phone node scripts/shots.mjs /path/to/photos-with-a-burst   # 2-4 pane compare, results printed
    ONLY=burst-pick node scripts/shots.mjs /path/to/a-burst   # picking burst frames, edits onto all of them, a Live Photo of them; results printed
    ONLY=curve node scripts/shots.mjs /path/to/a-nef-other-raws-and-a-jpeg   # tone curve: the preview while dragging, the render, kept over a reload; results printed (Nikon's engine for NEF)
    ONLY=folders node scripts/shots.mjs /path/to/ten-jpegs   # subfolders as a tree (folder cards, sidebar tree, breadcrumbs, ⌘↑, the folder menu of a narrow window) and flat, photos and a folder coming and going while the folder is open, refresh; results printed
    ONLY=tags,tags-phone node scripts/shots.mjs /path/to/eight-jpegs-and-a-raw   # tags, the tag filter, export sorted by tag; results printed
    ONLY=viewer-mode,viewer-mode-welcome node scripts/shots.mjs /path/to/six-jpegs   # opened by the system, Open Photo, small and transparent pictures, zoom keys, slideshow, copy; results printed
    ONLY=folder-results,folder-results-off node scripts/shots.mjs /path/to/six-jpegs   # .sift.json between two computers (the bridge forgets in between), meanwhile too; the filter for photos without stars
    ONLY=feedback,feedback-share node scripts/shots.mjs /path/to/six-jpegs   # custom order by dragging (kept over a reload, in .sift.json, taken in when it changes there and found by another computer; a drag out of the window still hands the files out), file names, exporting the selection, renaming in place and undoing it, the zoom kept from photo to photo; results printed
    RAWS=/path/to/raws-with-af-points ONLY=af-persist node scripts/shots.mjs /path/to/photos   # focus points switched off stay off (next photo, viewer again, reload); zoom steps on a large photo; results printed
    ONLY=update,update-manual,update-install,update-en,changelog,update-none,update-fail,update-off,update-phone node scripts/shots.mjs /path/to/photos   # in-app update against a pretend updater, results printed

`BRIDGE=http://127.0.0.1:<port>` and `DEV=http://localhost:<port>` point `shots.mjs` at a bridge (`cargo run -p sift --example bridge -- <port>`) and dev server (`pnpm dev --port <port>`) on other ports.

The README images are made the same way (`scripts/readme-shots.mjs`, `readme-anim.mjs`, `readme-art.mjs`, from public sample photos only); the commands and photo credits are in `docs/readme/README.md`.

`src/dev/mock.ts` is loaded only in dev when the URL has `?bridge=`. Debug builds also honour `SIFT_OPEN=<folder>` and `SIFT_VIEW=<index>` to open a folder/photo at launch (on the simulator: `SIMCTL_CHILD_SIFT_OPEN=demo xcrun simctl launch ...`, relative to the app's Documents).

## Rules for all of it

- RAW files are never rewritten. `rating::write` only overwrites same-length bytes (XMP padding absorbs growth); otherwise it writes a `.xmp` sidecar. JPEG is the only format whose segments may be resized. Nikon's software (NX Studio, Nikon Transfer) keeps a sidecar of its own per photo, `NKSC_PARAM/<file name>.nksc`, with the rating in it twice (`nine:Rating`, and a base64 copy of the photo's XMP packet in `ast:XMLPackets`); when a photo has one, `nksc::sync` puts the rating into both and changes nothing else (the adjustments made in NX Studio are in the same file), and it never creates one. A locked file (the camera's Protect, a DOS read-only attribute that macOS shows as `uchg`; `lock.rs`, `Item.locked`) is not written at all: its rating, flag and subjects go into a `.xmp` sidecar (a JPEG's sidecar is read before its own XMP while it is locked, and `rating::unlock` folds it back in after `lock::unlock`; `unlock_photos`, always confirmed in `sheets/Unlock.tsx`). The other way round, `read_briefs` takes the stars given there (`nksc::Sidecars`: one listing of `NKSC_PARAM` per folder; a photo without a sidecar of its own takes that of the other file of its pair): a rating in the sidecar outranks the file's, since NX Studio keeps its stars there, and an unrated sidecar leaves the file's rating. A manual refresh reads the ratings of every photo again, which is how ratings changed in NX Studio while the folder is open come in. Checked byte for byte on sidecars written by NX Studio 1.10 and read back with exiftool (`config_files/nksc.config`), not in NX Studio itself.
- Every path coming from the webview goes through `AppState::check` (must be inside a folder opened with `scan_folder`). The transfer server addresses files by index and reduces upload names to a bare file name.
- Network shares (SMB) reject `fsync` with ENOTSUP on macOS; always flush through `sift_core::io::sync`, which treats that as success. A plain `sync_all()` makes every rating write on a NAS fail.
- New npm packages resolve with a 7-day minimum release age (`pnpm-workspace.yaml`); pin Rust crates the same way.
