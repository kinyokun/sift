<div align="center">

<img src="design/icon.png" width="112" alt="Sift icon">

# Sift

**Fast photo culling. No waiting for RAW decoding.**

Open a folder, flip through, flag, rate, try looks and export. JPEG, HEIF and RAW from every major maker.<br>
For RAW files Sift shows the preview the camera wrote into the file, so the next photo is one key press away.

[![Latest release](https://img.shields.io/github/v/release/kinyokun/sift?color=30d158)](https://github.com/kinyokun/sift/releases/latest)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20iOS%20%C2%B7%20Android-3a3d4a)](#download)
[![CI](https://github.com/kinyokun/sift/actions/workflows/ci.yml/badge.svg)](https://github.com/kinyokun/sift/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/kinyokun/sift?color=3a3d4a)](LICENSE)
[![Sponsor on Afdian](https://img.shields.io/badge/Afdian-Sponsor-946ce6?logo=afdian&logoColor=white)](https://afdian.com/a/kinyo)

[**Download for macOS / Windows**](https://github.com/kinyokun/sift/releases/latest) · [Workspace](#workspace-command-palette-and-quick-inspector) · [Apple Photos](#native-apple-photos-macos) · [Features](#no-waiting-for-raw-decoding) · [Performance](#performance) · [中文](README.md)

<img src="docs/readme/hero-en.webp" alt="Sift's photo grid on the desktop and its viewer on a phone" width="100%">

</div>

<table>
<tr>
<td width="25%" valign="top"><b>Fast</b><br>About 10 ms to the next photo. Sift uses the preview the camera already made instead of decoding the RAW; a folder of nearly a thousand photos fills the first screen in 0.6 s.</td>
<td width="25%" valign="top"><b>Check focus at a glance</b><br>One key zooms to the eyes (people, cats, dogs, birds, horses…), and the camera's own AF points are drawn on the photo.</td>
<td width="25%" valign="top"><b>Originals stay untouched</b><br>Ratings go into the XMP inside the file, or a <code>.xmp</code> sidecar when they don't fit; RAW files are never rewritten.</td>
<td width="25%" valign="top"><b>Runs everywhere</b><br>One interface on macOS, Windows, iOS and Android, in English and Chinese, at home with a keyboard, trackpad or touch screen.</td>
</tr>
</table>

## Workspace, Command Palette and Quick Inspector

Redesigned around an Apple-native Liquid Glass aesthetic with live **Auto / Light / Dark** appearance switching. The collapsible, resizable desktop sidebar (180–360 px, double-click the divider to reset, `⌘\` / `Ctrl+\` to toggle) gathers your culling progress percentage, flag counts, **exact multi-select star filters** (e.g. `4★` + `5★`), HDR, tags, and EXIF filters by file type, focal band, camera and lens. The floating toolbar adds instant filename search (`⌘F` / `Ctrl+F`), one-click **Original Ratio / Square Crop** grid switching, dismissible active filter chips, and hover Quick-Cull micro-controls right on grid cells.

Sift keeps your selection when you search or change filters. Photos hidden by a filter remain selected when they reappear. Batch actions on the selection apply only to the current results. Press `Esc` to deselect everything, including hidden photos. To clear the selection whenever a filter changes, turn off **Keep selection when changing filters** in Settings → General → Photos.

Press `⌘K` / `Ctrl+K` anywhere for the Spotlight-style Command Palette to fuzzy-search actions, filters, looks, viewer tools, or jump straight to a photo by filename. Press `Tab` in the library for the slide-out Quick Inspector (which automatically becomes a fanned-stack Batch Inspector when 2+ photos are selected). In the viewer, a virtualized filmstrip sits above the floating glass dock alongside the unified Pro EXIF inspector—featuring a live histogram with tonal guides and clickable highlight/shadow clipping toggles, 2×2 exposure tiles, automatic megapixel readouts, a mini horizon level, and click-to-copy fields—plus a translucent Action HUD for rapid keyboard culling. Press `` ` `` for the Space Black Magic Keyboard map with a live hover detail bar and one-click jump to Settings → Shortcuts (`⌘,` / `Ctrl+,`).

<table>
<tr>
<td width="50%"><img src="docs/readme/inspector-en.webp" alt="Library workspace with square grid, exact multi-select star filters and Quick Inspector"></td>
<td width="50%"><img src="docs/readme/palette-en.webp" alt="Spotlight-style Command Palette (⌘K)"></td>
</tr>
<tr>
<td width="50%"><img src="docs/readme/viewer-en.webp" alt="Viewer with bottom filmstrip and Pro EXIF inspector"></td>
<td width="50%"><img src="docs/readme/keys-en.webp" alt="Interactive keyboard map with live hover detail bar"></td>
</tr>
</table>

## Native Apple Photos (macOS)

On macOS, Sift integrates Apple's native PhotoKit so you can cull photos straight from your system Photos library without hitting `.photoslibrary` permission blocks. Click **Open Apple Photos** on the welcome screen (or in the library's `…` menu) to grant read access, search and browse Smart Albums (Favorites, Recently Added, RAW, etc.) and your own albums, choose a range (Latest 50 / 200 / 500 / All), and open originals—including paired RAWs and Live Photo videos—read-only in cache without ever modifying your Photos library.

<p align="center"><img src="docs/readme/apple-photos-en.webp" alt="Native macOS Apple Photos album browser" width="88%"></p>

## No waiting for RAW decoding

Most viewers decode the whole sensor readout when they open a RAW, 0.5 to 2 seconds a photo. Sift reads the full-size JPEG preview the camera stored inside the RAW, which takes under a millisecond to find, so you can hold `→` and keep going. Once you stop for 140 ms the full-resolution image is swapped in, so 100% views are sharp too.

<p align="center"><img src="docs/readme/flip-en.webp" alt="Flipping through photos in the viewer, NEF, ARW and CR3 mixed" width="88%"></p>

<p align="center"><img src="docs/readme/performance-en.webp" alt="Timings: embedded preview 0.2 ms, thumbnail 5 ms, next photo about 10 ms, full RAW decode 0.5–2 s" width="88%"></p>

## See the focus

Press `E` to zoom to the eyes. Sift looks for faces first; when there is no person, or the AF point is not on any face, it looks for animals (cats, dogs, birds, horses, sheep, cows, bears and more, ten kinds in all) and finds their eyes with a pose model. The models run on your machine; photos never leave it.

<table>
<tr>
<td width="50%"><img src="docs/readme/eye-bird-en.webp" alt="Eye close-up: kingfisher"></td>
<td width="50%"><img src="docs/readme/eye-fox-en.webp" alt="Eye close-up: fox"></td>
</tr>
</table>

Press `Q` to show the AF points that Nikon, Canon, Sony, Fujifilm, Panasonic, Pentax and Ricoh bodies record, placed correctly for orientation and crop. The info panel next to it lists the camera, lens, exposure, focus mode, Picture Control or film simulation, and a histogram.

<p align="center"><img src="docs/readme/focus-en.webp" alt="A Nikon Z fc NEF with the AF box on the flower, the info panel and histogram on the right" width="88%"></p>

Press `L` to show the camera's electronic level at the moment of the shot: a line across the middle marks the true horizon and turns green once the photo is straightened to it, with the tilt and pitch beside it and in the info panel. Nikon Z bodies, Canon, Fujifilm (the X-T5 and later, tilt only), Panasonic and Leica, Olympus / OM System, Pentax, Ricoh and the iPhone record it. While cropping, "By level" in the crop bar straightens the photo in one click; besides the presets, the crop takes any ratio typed in (65:24 or 1.91:1, say), keeps the ones you typed in its menu, and swaps width and height with the button beside it.

## Bursts, pixel shift and Live Photos

Bursts and pixel-shift series fold into one grid cell with a frame count; rating, flagging and exporting it covers the whole stack. In the viewer a filmstrip shows every frame of the stack, and `↑` / `↓` jump to the previous or next stack. Nikon bodies and iPhones are grouped exactly by the burst id they write into the file; Canon, Sony, Fujifilm, Panasonic, Leica, Olympus / OM System, Pentax and Ricoh by the drive mode, the frame's number in its burst and the time between frames; other makers by the time between frames.

On macOS and Windows a burst can become a Live Photo: drag the ends of the timeline to choose frames, click one as the cover, and it plays at the burst's real rate (up to 120 frames a second). It is saved as a photo (JPG or HEIF, your choice) and a MOV of the same name, as an iPhone exports an unmodified original: drop both into Photos on a Mac and it is a Live Photo, and cloud drives, chat apps and LAN transfer keep the pair together on the way to a phone. On Windows the movie is encoded by the system's own encoder (the N editions need the Media Feature Pack first); Windows' Photos app does not know Live Photos and shows a photo and a video. On an iPhone, open them in Sift and tap Save to Photos to add them to Photos as a Live Photo. Live Photos in a folder (a JPG/HEIC and MOV of the same name, or a `.pvt` left by AirDrop) open, play and cull in Sift too.

<table>
<tr>
<td width="50%"><img src="docs/readme/burst-en.webp" alt="A burst with its filmstrip below"></td>
<td width="50%"><img src="docs/readme/live-en.webp" alt="Turning a burst into a Live Photo"></td>
</tr>
</table>

## Looks

Import `.cube`, `.3dl`, HaldCLUT `.png`, Panasonic `.vlt` and Nikon `.NP3` looks. Press `Shift+V` to see every look on one photo at once and click to apply it; select several photos in the grid to apply it to all of them. Shots with a RAW are rendered from the RAW, so looks never stack on the in-camera Picture Control. For photos taken with a Nikon Imaging Cloud or custom recipe, you can save that recipe as an NP3 and use it on other photos.

<p align="center"><img src="docs/readme/look-wall-en.webp" alt="The look wall: ten looks on the same CR3" width="88%"></p>

Official macOS and 64-bit Windows installers bundle **Nikon's NEF/NRW Image SDK**. Sift uses the engine to develop NEF files and apply supported NP3 looks. If the camera does not support the recipe, Sift tries Nikon's Standard or Neutral rendering before approximating the look from its settings. The engine ships under Nikon's licence. See [NIKON_SDK_TERMS.md](NIKON_SDK_TERMS.md). Builds from source don't include it: NP3 looks are then approximated from their settings and everything else works the same.

## Compare and exposure

Press `C` to compare photos side by side: two, three or four at a time (`Shift+C` switches, four make a 2 × 2 grid). Each pane is controlled on its own: click its title bar to put any photo of the folder in it, step it with its own arrows, or click a frame in the burst strip to show that frame in the pane you are on; zoom and pan can stay in sync across all of them. Select two to four photos in the grid and press `C` to compare exactly those. Press `B` to mark blown highlights (red) and crushed shadows (blue), using the same thresholds as the histogram.

<table>
<tr>
<td width="50%"><img src="docs/readme/compare-en.webp" alt="Four photos side by side, each pane with its own title bar and arrows"></td>
<td width="50%"><img src="docs/readme/clipping-en.webp" alt="Highlight and shadow clipping warning"></td>
</tr>
</table>

## Pinch from the grid into a photo

`Ctrl` + scroll wheel or a pinch resizes the thumbnails. Keep zooming past two to a row and the photo under the pointer opens; zoom out in the viewer and you are back in the grid.

<p align="center"><img src="docs/readme/zoom-en.webp" alt="Pinching from the grid into a photo and back out" width="88%"></p>

## Tags

Make a tag at any point while culling and put it on photos: press `T` and give it a name, then `Shift+1`–`Shift+9` put on or take off the first nine tags. A photo can carry several, one per person at an event, say, or one per use: "Client", "Instagram", "Print". Click tags in the left sidebar (or the tag bar below the toolbar when the sidebar is collapsed) to filter the grid, one or several at once; right-clicking a photo lets you rate and toggle tags inline.

On export, switch on "A folder for each tag": every tag gets its own folder inside the destination, with the files named after the tag (`Client_001.JPG`), and a photo with several tags is in each of their folders; photos without a tag go into an "Untagged" folder, which you can switch off. Tags are saved with the folder's progress (and in the `.sift.json` beside the photos), not in the files.

<table>
<tr>
<td width="50%"><img src="docs/readme/tags-en.webp" alt="Photos in the grid carrying tags, with the row of tags that filters them below the toolbar"></td>
<td width="50%"><img src="docs/readme/tag-export-en.webp" alt="The export sheet: a folder for each tag, files named after the tag"></td>
</tr>
</table>

## Export and send to a phone

Copy your picks, rename them by a pattern, find the RAW files that match the JPEGs you chose, or export with an info frame showing the shooting settings. Shots with a look or crop are exported as rendered JPEGs; everything else is copied byte for byte. LAN transfer lets a phone scan a QR code to download the originals, or send its own photos back to the computer.

<p align="center"><img src="docs/readme/frame-en.webp" alt="Exporting with an info frame" width="88%"></p>

## Windows, light mode and phones

<table>
<tr>
<td width="62%"><img src="docs/readme/windows-en.webp" alt="The light theme on Windows"></td>
<td width="38%"><img src="docs/readme/phone-en.webp" alt="The grid and viewer on an iPhone"></td>
</tr>
</table>

## Performance

Measured with a release build on an Apple M4 (16 GB), photos on an external USB SSD.

| Operation | Time | How it was measured |
| --- | --- | --- |
| Pull the embedded full-size preview out of a RAW | median 0.2 ms, slowest 0.9 ms | 32 Nikon / Canon / Sony samples, files in the OS cache |
| Make a thumbnail (480 px long edge) | median 5 ms, slowest 37 ms | same |
| Open a folder of 990 photos until the first screen of thumbnails is shown | 0.64 s | thumbnail cache cleared, measured in the UI |
| Press `→` in the viewer for the next photo | median 8 ms, slowest 15 ms | 33 RAW and JPEG files mixed, measured in the UI |
| Swap in the full-resolution image after you stop | about 150–170 ms, some RAWs 0.3–0.7 s | includes a deliberate 140 ms wait |
| For comparison: fully decode one RAW and encode a JPEG | 0.5–2.0 s, median 0.8 s | 8 bodies, both rawler and ImageIO |

The UI numbers come from the `perf` session of [`scripts/readme-shots.mjs`](scripts/readme-shots.mjs), the core numbers from `cargo run --release -p sift-core --example probe -- --preview <dir> <files…>`.

## Download

Download the installer directly from [Releases](https://github.com/kinyokun/sift/releases/latest):

- macOS (universal, Apple silicon and Intel): `Sift_<version>_universal.dmg`
- Windows 10 / 11 (64-bit): `Sift_<version>_x64-setup.exe`

Or install via a package manager (SHA256-verified; afterwards Sift's signed delta updater keeps itself current):

```bash
# macOS (Homebrew, direct from GitHub)
brew install --cask kinyokun/tap/sift

# macOS (Homebrew, mainland China mirror)
brew install --cask kinyokun/tap/sift-cn

# Windows (Winget)
winget install kinyokun.Sift
```

The macOS installer is signed and notarized by Apple and opens normally. The Windows installer is not yet signed: if SmartScreen appears, click "More info → Run anyway".

After that there is no need to come back here: the official installers check for a new version at launch and every 6 hours, download it in the background and offer a restart, or install it when you quit (under Settings → About, automatic updates can be turned off in favour of checking by hand). From 0.6.3 on, only what changed between two versions is downloaded, usually a few MB. The check and the download go through GitHub accelerators that are reachable from mainland China first, and every package and delta is verified against its signature. Versions up to 0.3.4 have no updater, so they need one more manual install. The `.app.tar.gz`, `.delta`, `latest.json` and `updates.json` files in a release are for the updater, not for downloading by hand.

Every release includes `SHA256SUMS.txt` for checking the files. An installer that will not open (macOS reports an input/output error or a damaged disk image) is usually an incomplete download: if `shasum -a 256 <file>` (`certutil -hashfile <file> SHA256` on Windows) gives a value that is not the one in `SHA256SUMS.txt`, download it again.

iOS and Android builds currently have to be built yourself; see [AGENTS.md](AGENTS.md).

## All features

**Culling**

- Collapsible, resizable left sidebar (culling progress %, flag counts, exact multi-select star / HDR / EXIF quick filters, subfolders and tags), instant filename search (`⌘F` / `Ctrl+F`), Spotlight Command Palette (`⌘K` / `Ctrl+K`), Original Ratio / Square Crop grid toggle, hover Quick-Cull micro-controls, and inline 5-star rating & quick tag toggles in the right-click menu
- Library Quick Inspector (`Tab`) showing preview, live histogram and full EXIF for a single photo, or a fanned-stack Batch Inspector when 2+ photos are selected; transient Action HUD confirms rapid keyboard rating, flagging and inspection toggles
- Native Apple Photos (PhotoKit) on macOS: browse and search Smart Albums and user albums, load originals (including paired RAWs and Live Photo videos) read-only into cache without touching your Photos library
- Grid and full-screen viewer (with toggleable virtualized bottom filmstrip and click-to-copy Pro EXIF inspector); RAW+JPEG pairs show as one photo. Sort by file name, capture time, rating or file size, or drag photos into an order of your own (desktop); file names can be shown under the photos
- Subfolders: a folder with no photos of its own (a card's `DCIM`, say) lists the photos in the folders inside it, at every level; a switch in the toolbar's sort menu does the same for any folder, and the grid can be narrowed to one of them
- Copy photos into the open folder or delete some, and the grid follows within seconds, keeping flags, selection and your place; `⌘R` / `Ctrl+R` refreshes by hand
- Bursts and pixel-shift series fold into one stack you can step through in the viewer; Live Photos show as one photo and play, and on macOS and Windows a burst can be made into one
- Selection: click the circle at a photo's top left, drag a box, Shift for a range, ⌘/Ctrl to add; with several selected, a bar at the bottom rates, flags, tags or applies a look to all of them. On phones, a long press starts selecting
- Pick / reject / 0–5 stars; ratings and optional flags/tags sync bidirectionally via standard XMP (RAW files always use `.xmp` sidecars and are never rewritten); star filtering supports exact multi-select (including unrated), e.g. 4★ + 5★
- Tags: make a tag at any point while culling (one per person at an event, say) and put it on photos; a photo can carry several. Show only the photos with certain tags; on export every tag gets its own folder, with the files named after the tag, and a photo with several tags is in each of their folders
- 100% view, eye close-up (people, and the eyes of cats, dogs, birds, horses, sheep, cows and other animals), AF points (Nikon, Canon, Sony, Fujifilm, Panasonic, Pentax, Ricoh)
- Compare 2, 3 or 4 photos side by side; each pane picks and steps its own photo, burst frames included; zoom and pan can be synced; compare a grid selection directly
- Composition guides, the camera's level (tilt and pitch as recorded) and crop preview (any ratio typed in, straightened by the level in one click; applied on export once confirmed)
- Histogram and on-screen clipping warning
- Progress is saved per folder automatically and picked up next time; picks, rejects, tags, looks, crops, turns and a custom order are also kept in a `.sift.json` beside the photos, so another computer opening the same folder (on a NAS, a synced drive, a disk carried over) carries on from there, and two computers with it open keep up with each other (Settings → General can switch this off)

**Looks**

- Import `.cube`, `.3dl`, HaldCLUT `.png`, Panasonic `.vlt` and Nikon `.NP3`
- Shots with a RAW are rendered from the RAW, never on top of the in-camera look
- Look wall, batch apply, save a photo's Imaging Cloud or custom recipe as an NP3
- Shots with a look or crop are exported as rendered JPEGs; everything else is copied as is

**More**

- Export: copy / rename, a folder for each tag, find RAW files by name, info frames; with photos selected, export just those
- Rename photos where they are, numbered in the order of the grid (desktop): a RAW and its JPEG, XMP and other sidecars and a Live Photo's movie are renamed together, flags, tags and looks stay with the photos, and it can be undone
- Watermarks: text (with the year, artist, copyright, camera settings and more filled in) or a logo (PNG, JPEG, SVG and more, a plain background can be removed); one of nine places or dragged anywhere on the preview, tiled, at an angle, automatic black or white, with a shadow; keep several and switch between them
- LAN transfer: download originals to a phone by QR code, or send photos back to the computer
- Shortcuts are laid out for the left hand on the keyboard and the right hand on the mouse, and every one can be changed (Settings → Shortcuts); press `` ` `` to see them on a keyboard
- In the viewer the scroll wheel zooms, goes to the next photo or pans, and a double-click zooms or goes back to the grid, as you choose (Settings → General)
- In-app updates: the official macOS / Windows installers check for and download new versions in the background, only what changed, and install them on restart or quit

**Viewing**

- Sift can be the system's image viewer: once installed it is offered under "Open With" for photos (JPEG, PNG, WebP, GIF, BMP, TIFF, HEIF and every RAW format it reads) and can be made the default; a double-clicked photo opens straight in the viewer, the rest of its folder is a key away, and Escape goes to that folder's grid. With Sift already open, the photo comes up in the same window
- Open Photo… (`⌘O` / `Ctrl+O`) and dropping a photo on the window do the same
- Pictures smaller than the window are shown at their own size instead of blown up (a setting enlarges them again); PNG, WebP, GIF and BMP are shown from the file itself, transparency on a checkerboard and GIFs moving; zoomed past 200% every pixel is a sharp square
- `=` / `-` zoom in and out by steps (25%, 50%, 75%, 100%…), `⌘0` / `Ctrl+0` fits the window, `Home` / `End` go to the first / last photo; a zoom stays as you go to the next photo, until you fit the window again
- Slideshow (`P`): full screen with no controls, 2–10 seconds a photo, starting over after the last; Escape stops it
- `⌘C` / `Ctrl+C` copies the picture to paste into a chat or a document; the info panel shows where the file is, and a click shows it in Finder or Explorer
- The window is named after the photo on screen; `F11` is full screen on Windows

<details>
<summary><b>Common shortcuts</b></summary>

- `A` / `D` or `←` / `→`: previous / next photo
- `W` / `S` or `↑` / `↓`: previous / next stack (bursts, pixel shift)
- `F` / `X`: pick / reject (press again to clear); `Shift+F`: unflag
- `0`–`5`: rating
- `T`: tags; `Shift+1`–`Shift+9`: put on / take off tags 1–9
- `Z`: 100% / fit
- `E`: eye close-up
- `Q`: AF points (they stay off until turned on again)
- `V`: original (no look); `Shift+V`: look wall
- `⌘A` / `⌘D`: previous / next look (Ctrl on Windows)
- `B`: clipping warning
- `L`: camera level
- `G` / `Shift+G`: next / previous composition guide; `Alt+G`: turn the guide
- `R`: crop preview; `Alt+A` / `Alt+D`: rotate 90° left / right
- `C`: compare (in the grid, the 2–4 selected photos); `Shift+C`: 2 / 3 / 4 photos; `Shift+Tab`: next pane; `Alt+C`: link zoom
- `Tab`: info panel / library Quick Inspector
- `⌘E`: edit in another app; `⌘R`: refresh the folder (Ctrl on Windows)
- `Space`: hide the interface
- `=` / `-`: zoom in / out; `⌘0`: fit; `Home` / `End`: first / last photo
- `P`: slideshow
- `⌘C`: copy the picture; `⌘O`: open a photo (Ctrl on Windows)
- `⌘K`: Command Palette; `⌘F`: search filenames; `⌘\`: toggle sidebar; `⌘,`: Settings (Ctrl on Windows)
- `` ` ``: keyboard map

</details>

## Supported formats

| Kind | Formats |
| --- | --- |
| Images | JPEG, HEIF (`.heic`, `.heif`, `.hif`), AVIF (`.avif`), JPEG XL (`.jxl`), PNG, WebP, BMP, GIF, TIFF |
| RAW | CR3 (incl. HDR PQ HEVC), CR2, NEF, NRW, ARW, ARQ, SR2, SRF, DNG, RAF, ORF, RW2, RWL, PEF, 3FR, FFF, IIQ, ERF, SRW, X3F, GPR, CRM |
| AF points | Nikon (Z mirrorless & DSLR phase-detect), Canon, Sony, Fujifilm, Olympus / OM System, Panasonic (also Leica D-Lux, C-Lux and V-Lux), Pentax, Ricoh GR |
| Looks | `.cube`, `.3dl`, HaldCLUT `.png`, Panasonic `.vlt`, Nikon `.NP3` |
| Sidecars & Motion | `.xmp`, Nikon `.nksc`, Capture One `.cos`, DxO `.dop`; Apple Live Photos & Android / Samsung Motion Photos |

For Nikon High Efficiency (HE / HE\*) NEF files, "Original (no look)" uses the system decoder on Apple platforms; the decoders on Windows and Android cannot read them, but you can still cull them from the embedded previews.

HEIF (HEIC from phones, HIF from cameras) is decoded by the system on Apple platforms and by a bundled decoder on Windows and Android (not yet tried on a real device). Wide-gamut photos are shown converted to sRGB.

HDR: gain-map JPEGs and HEICs (iPhone, Android) and camera HDR HEIFs (PQ, HLG) carry an "HDR" badge in the grid and can be filtered on their own. On HDR displays they render at HDR headroom (macOS 26+, or WebView2 116+ on Windows; toggleable in Settings). Export preserves HDR: copying, stripping metadata and lossless rotation leave it untouched, while cropping, resizing and watermarking write a gain-map JPEG.

Colour: photos are read by the colour profile they carry, or without one by the colour space the camera recorded (a camera set to Adobe RGB says so in its EXIF or maker notes), and converted to sRGB, so thumbnails, looks, the histogram and exports all show the same colours.

## Build

Sift is a Rust core, a Tauri 2 shell and a React/TypeScript interface. You need Rust (stable), Node 22 and pnpm.

```bash
pnpm install
```

```bash
pnpm tauri dev
```

```bash
pnpm tauri build
```

- The macOS installer ends up in `target/release/bundle/dmg/`, the Windows one in `target/release/bundle/nsis/`
- GitHub Actions builds a Windows test installer on every push and pull request; download it from that run's Artifacts
- Releases are built when a `v*` tag is pushed; see [CONTRIBUTING.md](CONTRIBUTING.md#发版)
- Commands for iOS / Android are in [AGENTS.md](AGENTS.md)

## Development

```bash
cargo test -p sift-core
```

```bash
cargo clippy --workspace
```

```bash
pnpm typecheck
```

Layout:

- `crates/sift-core`: the core, independent of the UI. Container parsing, embedded previews, EXIF, AF points, ratings, face and animal detection, RAW development, looks, Nikon's engine client, histogram, export
- `src-tauri`: commands, the `sift://` image protocol, LAN transfer
- `src`: the interface. State is in `lib/store.ts`, text in `lib/i18n.ts` (Chinese / English)

How to inspect a single file, check the UI with headless screenshots, and the pitfalls to avoid are in [AGENTS.md](AGENTS.md). How the images on this page are made is in [docs/readme](docs/readme/README.md); what is planned next is in [docs/roadmap.md](docs/roadmap.md) (in Chinese). To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md); report security issues privately as described in [SECURITY.md](SECURITY.md).

## Credits

Sift grew out of [Anicrop Studio](https://github.com/R4ksh4/AnicropStudio) (R4ksh4, Apache-2.0), a Windows culling workbench built for convention photo sets. Sift rewrote it in Rust and TypeScript and brought it to macOS, Windows, iOS and Android; the eye close-up, camera AF points, in-file ratings, finding RAW files from picks, compare, composition guides and info frames all come from Anicrop Studio's features and ideas.

- [Anicrop Studio](https://github.com/R4ksh4/AnicropStudio): where Sift started, by R4ksh4 and contributors (Apache-2.0)
- [rawler / dnglab](https://github.com/dnglab/dnglab): RAW development (LGPL-2.1)
- [heifer](https://github.com/HarpeLm/Heifer): decodes HEIF on Windows and Android (MIT / Apache-2.0)
- [still265](https://github.com/LegeApp/bpg-rs): encodes the HEIF still of a Live Photo on Windows (GPL-2.0-or-later, with code translated from x265)
- [tract](https://github.com/sonos/tract): runs the detection models locally
- [Tauri](https://tauri.app), [React](https://react.dev), [zustand](https://github.com/pmndrs/zustand)
- [raw.pixls.us](https://raw.pixls.us): sample files for testing
- The animal photos in the screenshots are CC0 images from Wikimedia Commons; authors are listed in [docs/readme](docs/readme/README.md#照片来源)
- Models and fonts are listed below

## License

Sift is open source under [GPL-3.0-or-later](LICENSE): you may use, modify and redistribute it freely, but if you distribute a modified version or a work based on Sift, it must also be released under GPL-3.0 with complete source code. Copyright, attribution and additional permissions are in [NOTICE](NOTICE), third-party components in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); every release includes `THIRD-PARTY-LICENSES.html` with the full licence texts of all Rust dependencies.

Anicrop Studio is Apache-2.0, which allows derivative works to be distributed under GPL-3.0; the dependencies used (including LGPL-2.1 rawler and several MPL-2.0 crates) are all compatible with GPL-3.0.

Nikon's SDK belongs to Nikon and is bundled in the official installers with Nikon's permission. It is not covered by the GPL; its terms are in [NIKON_SDK_TERMS.md](NIKON_SDK_TERMS.md). The `sift-nikon` program that drives it cannot be published because of the confidentiality terms of Nikon's licence; it is a separate executable that Sift talks to over a local socket. NOTICE adds a permission under section 7 of GPL-3.0 that allows this combination to be distributed. Nikon, Canon, Sony, Fujifilm and others are trademarks of their respective owners; Sift is not affiliated with them.

Models and fonts shipped with the app (in `crates/sift-core/assets`):

- YuNet face detection (OpenCV Zoo, MIT)
- YOLOX-Tiny object detection (Megvii, Apache-2.0), used to find animals
- RTMPose-m AP-10K animal keypoints (OpenMMLab MMPose, Apache-2.0; the AP-10K dataset is CC BY 4.0), used to find animals' eyes
- Inter font (SIL OFL 1.1), used for info frames and text watermarks
