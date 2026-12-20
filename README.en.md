<div align="center">

<img src="design/icon.png" width="88" alt="Sift">

# Sift

**Cull photos on your computer. Browse RAW and JPEG files, check focus and compare your picks.**

[![Latest release](https://img.shields.io/github/v/release/kinyokun/sift?label=Sift&color=248044)](https://github.com/kinyokun/sift/releases/latest)
[![CI](https://github.com/kinyokun/sift/actions/workflows/ci.yml/badge.svg)](https://github.com/kinyokun/sift/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/kinyokun/sift?label=License)](LICENSE)
[![Sponsor on Afdian](https://img.shields.io/badge/Afdian-Sponsor-946ce6?logo=afdian&logoColor=white)](https://afdian.com/a/kinyo)

[**Download for macOS / Windows**](https://github.com/kinyokun/sift/releases/latest) · [Performance](#performance) · [All features](#all-features) · [Privacy](PRIVACY.en.md) · [简体中文](README.md)

<img src="docs/readme/culling/review-en.webp" alt="Two kingfishers in a head-to-head comparison in the Sift development build" width="100%">

**Preview from main** · Select five or more photos and press <kbd>C</kbd>. Keep one photo each round, then press <kbd>Enter</kbd> to flag your pick.

</div>

## Download

> **Release and development builds**　The 0.16.2 installers below predate the features marked as previews. In 0.16.2, export edited images to a new folder to prevent overwrites. Back up shared `.sift.json` files before moving between computers.

| Platform | [Sift 0.16.2](https://github.com/kinyokun/sift/releases/tag/v0.16.2) |
| --- | --- |
| macOS · Apple silicon and Intel | [Universal DMG](https://github.com/kinyokun/sift/releases/download/v0.16.2/Sift_0.16.2_universal.dmg) |
| Windows 10 / 11 · x64 | [Windows installer](https://github.com/kinyokun/sift/releases/download/v0.16.2/Sift_0.16.2_x64-setup.exe) |

The macOS app is signed and notarized. The Windows installer is unsigned. Check downloads against [SHA256SUMS.txt](https://github.com/kinyokun/sift/releases/download/v0.16.2/SHA256SUMS.txt). For iOS and Android, [build from source](AGENTS.md).

<details>
<summary>Homebrew, checksums and automatic updates</summary>

```bash
# Install one of these casks on macOS
brew install --cask kinyokun/tap/sift
# Alternative download mirror for mainland China
brew install --cask kinyokun/tap/sift-cn
```

Run `shasum -a 256 filename` on macOS or `certutil -hashfile filename SHA256` on Windows. If the checksum differs from the one published for your version, download the installer again.

Official desktop builds check for updates after launch and every six hours. They use signed delta patches when available. You can turn off automatic updates in Settings → About. [Release notes](CHANGELOG.md)

</details>

## Pick one from a sequence

**Preview from main** · [Changes in development](CHANGELOG.md#unreleased) · [Screenshot credits](docs/readme/culling/README.md)

| Task | How it works |
| --- | --- |
| Compare just the candidates | Select 2–4 pictures and press `C`. Step through the selection or switch back to browsing the full list. |
| Pick a single frame | Expand a burst, select at least five frames and press `C`. Use `←` or `→` to keep the left or right frame. Go back a round with `⌘Z`. Press `Enter` to flag the winner. Other flags stay unchanged. |
| Undo a decision | Press `⌘Z` to undo ratings, flags, tagging, looks, rotations and crops. Use `⌘Shift Z` to redo. On Windows use `Ctrl` in place of `⌘`. |
| Cull on a memory card | In Settings → General, turn on “Cull on this device only” before opening the folder. Ratings and edits stay on the device. Folder and XMP sync pause. |
| Send pictures to a friend | Share JPEG creates one JPEG per photo without EXIF, XMP or location metadata. File names and visible text remain. |

<p align="center"><img src="docs/readme/culling/share-en.webp" alt="Share JPEG leaves out RAW files, sidecars and videos" width="80%"></p>

Exports skip existing files. When a rating fails, Sift continues with the remaining photos. Retry the failed items in Settings.

## Keep your selection when changing filters

Open a folder and use the arrow keys to flip through photos. Press `F` to pick, `X` to reject and `1`–`5` to rate. Filter by `0★` to find unrated photos, then show four and five stars together for a second pass.

**New in 0.16.0.** Select three five-star photos and clear the filter. All three stay selected. Batch actions on your selection only affect visible results. Press `Esc` to deselect everything, or turn off “Keep selection when changing filters” in Settings → General.

<p align="center"><img src="docs/readme/v016/selection-en.webp" alt="A kingfisher, a fox and a squirrel stay selected after clearing the five-star filter" width="88%"></p>

## Check focus

<table>
<tr><td width="50%"><img src="docs/readme/v016/eyes-en.webp" alt="Eye close-up of a fox"></td><td width="50%"><img src="docs/readme/v016/focus-en.webp" alt="The Nikon Z fc focus area is marked in green on the flower in a NEF file"></td></tr>
<tr><td>Press <kbd>E</kbd> to inspect the detected eyes of people or animals.</td><td>Press <kbd>Q</kbd> to see the recorded focus area when the camera and file provide one.</td></tr>
</table>

## Looks and cropping

<table>
<tr><td width="50%"><img src="docs/readme/v016/looks-en.webp" alt="The camera image and eight example LUTs applied to a kingfisher photo"></td><td width="50%"><img src="docs/readme/v016/straighten-en.webp" alt="Adjusting a crop with the angle slider and composition guides"></td></tr>
<tr><td>Press <kbd>Shift</kbd> + <kbd>V</kbd> to compare looks on the same photo.</td><td>Press <kbd>R</kbd> to crop and straighten. An off-centre crop now moves smoothly along the edge as you turn the photo.</td></tr>
</table>

Version 0.16.0 improves rendering of `.cube`, `.3dl`, Panasonic `.vlt` and HaldCLUT files. Official macOS and Windows builds use Nikon’s NEF/NRW Image SDK to develop NEFs and apply supported NP3 recipes. When a camera cannot use a recipe, Sift tries Standard or Neutral as a base before approximating the look. [Nikon SDK terms](NIKON_SDK_TERMS.md)

The filter, focus and editing examples were captured in **Sift 0.16.0 for macOS**. [Photo credits and capture notes](docs/readme/v016/README.md)

## Performance

**With 1,000 JPEG files in a folder, the first 20 visible thumbnails settled in a median of 1.16 seconds from launch.** Other images can continue loading after the first screen appears.

We used a 16 GB Apple M4 Mac running macOS 27.2.1 and a local APFS volume. We repeated 16 public samples to make 1,000 files, leaving default burst grouping on. After one warm-up, the three runs took 1.183, 1.137 and 1.162 seconds. Each used a fresh Sift cache. We left the OS file cache intact. [Frame log and procedure](docs/readme/bench-016/startup/README.md)

When browsing RAW files, Sift prefers the camera’s embedded preview. These per-file timings cover **78 RAW samples in nine formats** on the same Mac, with a warm OS file cache. We ran each operation five times per file and calculated the group statistics from the per-file medians.

| Sift 0.16.0 core operation | Median | P95 |
| --- | ---: | ---: |
| Read metadata | 0.049 ms | 0.192 ms |
| Retrieve the largest preview | 0.30 ms | 30.99 ms |
| Make a thumbnail with a 512 px long edge | 13.97 ms | 55.81 ms |

Of those files, 71 allowed direct JPEG extraction, six required cropping and re-encoding and one required HEVC decoding. These timings end when the core returns data, before the interface displays it. Results vary with camera, storage and cache state. [Scripts and raw measurements](docs/readme/bench-016/README.md)

## Photos and privacy

Browsing and processing run locally without an account. **Rating a photo may update a metadata field in the file, including some RAW files.** Sift can also save progress in `.sift.json` and `.xmp` files next to the photos. Others with access to the same folder may be able to read them.

The [privacy notice](PRIVACY.en.md) describes storage, updates, maps and LAN sharing. Starting with 0.16.1, you can also read it offline on the welcome screen and in Settings → About.

## All features

**Organize a library**

- On desktop, browse a folder tree by default. Choose Flat in the sort menu to see all subfolders together. Sort by filename, capture time, rating or file size, or drag photos into a custom order.
- Pair a RAW and JPEG with the same name. Fold bursts and pixel-shift sequences into stacks, then expand them to select individual frames. The grid refreshes when files arrive or disappear.
- Search by filename and combine filters for flags, stars, tags, HDR, file type, camera, lens and focal length. Choose Unrated to find photos left to review, or select 4★ and 5★ to see just those ratings.
- Click the circle on a thumbnail, drag a box, use `Shift` for a range or `⌘` / `Ctrl` to toggle individual photos. On phones, long-press to start selecting. Sift keeps the selection across filters by default. Batch actions on the selection skip hidden photos.

**View and compare**

- On desktop, use Open With or drag a photo into the window. Browse its folder in the filmstrip and press `Esc` to return to the grid. Customize the wheel and double-click, copy an image, reveal its file in Finder or Explorer, or start a full-screen slideshow.
- In a window, press Space to hide the controls. When the photo fits, drag it or the margin to move the window. When zoomed in, drag the photo to pan or drag the top edge to move the window.
- Press `Ctrl+C` (`⌘C` on macOS) to copy the current image with its confirmed crop and color adjustments. To paste original files into Windows File Explorer, right-click a photo and choose “Copy Original File”. For multiple photos, the menu shows the number of files to copy. You can also use the More menu in the viewer. Sift copies the primary file of each RAW + JPEG pair.
- Check camera settings and the histogram, highlight clipped areas, zoom to 100%, jump to an eye or see the recorded focus area. Compare 2–4 photos, change each pane independently and link zoom and pan.
- On macOS, grant Photos access to open albums and work on local copies. Sift can play Apple Live Photos. On macOS and Windows it can also turn a burst into one.

**Keep progress and ratings**

- Sift remembers progress locally for each folder. By default the desktop app also saves flags, tags, looks, crops, rotations, exposure, curves and custom order in a `.sift.json` file beside the photos. Open the same shared folder on a second computer to continue.
- Star ratings are stored separately. Sift can update a rating field in the photo itself, including some unlocked RAW files. If the rating cannot be stored there, or the photo is locked, Sift uses a matching `.xmp` sidecar. Ratings may also sync to existing Nikon, Capture One and DxO sidecars.
- In Settings → General, you can turn off folder results and XMP flag and tag sync independently. Neither setting controls rating writes. In the development build, use “Cull on this device only” to keep originals unchanged when rating. After resuming sync, writing local ratings requires separate confirmation. See the [privacy notice](PRIVACY.en.md).

**Edit and deliver**

- Compare looks on the look wall, apply one to a batch, or save a Picture Control from a supported Nikon photo as an NP3. Adjust exposure and curves, rotate, type a crop ratio or straighten using the camera’s recorded level.
- Copy originals, export edited JPEGs, add camera settings in a frame or apply a text or image watermark. When exporting by tag, a photo with several tags goes into each matching folder. Match selected JPEGs to their RAW files by filename.
- On desktop, batch rename files in grid order. Pairs, associated XMP files and Live Photo movies stay together, and you can undo the rename. Use Local Transfer on a trusted network to download originals by QR code or send files back.

<details>
<summary><b>Common shortcuts</b></summary>

These are the desktop defaults. Use `Ctrl` for `⌘` on Windows and `Option` for `Alt` on Mac. Review and change bindings in Settings → Shortcuts.

| Action | Keys |
| --- | --- |
| Previous or next photo | `A` / `D` or `←` / `→` |
| Previous or next stack | `W` / `S` or `↑` / `↓` |
| First or last photo | `Home` / `End` |
| Pick, reject, clear flag | `F` / `X` / `Shift+F` |
| Rate, clear rating | `1`–`5`, `0` |
| Open tags, toggle tags 1–9 | `T`, `Shift+1`–`Shift+9` |
| Toggle 100% and fit, eye close-up, AF points | `Z`, `E`, `Q` |
| Zoom in or out, fit to window | `=` / `-`, `⌘0` |
| Original without a look, look wall | `V`, `Shift+V` |
| Previous or next look in the viewer | `⌘A` / `⌘D` |
| Clipping warning, camera level | `B`, `L` |
| Next or previous composition guide, rotate guide | `G` / `Shift+G`, `Alt+G` |
| Crop and straighten, rotate 90° left or right | `R`, `Alt+A` / `Alt+D` |
| Compare, change pane count, next pane, link zoom | `C`, `Shift+C`, `Shift+Tab`, `Alt+C` |
| Info panel or library inspector, hide viewer controls | `Tab`, `Space` |
| Open photo, copy image, edit in another app | `⌘O`, `⌘C`, `⌘E` |
| Refresh folder, search filenames, toggle sidebar | `⌘R`, `⌘F`, `⌘\` |
| Command palette, settings, keyboard map | `⌘K`, `⌘,`, <kbd>&#96;</kbd> |
| Slideshow, Windows full screen | `P`, `F11` |

</details>

## Supported formats

| Type | Formats and cameras |
| --- | --- |
| Images | JPEG, HEIF (HEIC, HIF), AVIF, JPEG XL, PNG, WebP, BMP, GIF, TIFF |
| RAW | CR3 (including HEVC previews in HDR PQ files), CR2, CRM, NEF, NEFX, NRW, ARW, ARQ, SR2, SRF, DNG, RAF, ORF, RW2, RWL, PEF, 3FR, FFF, IIQ, ERF, SRW, X3F, GPR |
| AF areas | Nikon, Canon, Sony, Fujifilm, Olympus / OM System, Panasonic, selected Leica cameras, Pentax, Ricoh GR |
| Looks | `.cube`, `.3dl`, HaldCLUT `.png`, Panasonic `.vlt`, Nikon `.NP3` |
| Sidecars | XMP `.xmp`, Nikon `.nksc`, Capture One `.cos`, DxO `.dop` |
| Motion | Apple Live Photos, Android / Samsung Motion Photos |

**Previews and development.** A readable embedded preview is usually enough to cull a RAW file. Preview resolution, full RAW development and AF area display depend on the camera, compression, shooting settings and platform. Sift shows focus areas only when the camera recorded them.

**Nikon.** Official macOS and Windows x64 builds include Nikon’s NEF/NRW Image SDK. Builds from this repository alone approximate NP3 looks without the SDK. For Nikon High Efficiency NEFs (HE / HE\*), full development without the SDK depends on system decoder support. You can still cull from an available embedded preview.

**Colour and HDR.** Sift uses the system HEIF decoder first on Apple platforms and falls back to the bundled decoder. Windows and Android use the bundled decoder. The system WebView displays full-size AVIF images. Thumbnail support varies by platform. Standard previews and looks use sRGB, taking available colour profiles and EXIF colour space information into account.

Sift recognizes gain-map JPEG and HEIC files, HEIF encoded with PQ or HLG, Canon CR3 HDR PQ and HDR JPEG XL. HDR display depends on your operating system, screen and WebView. Some edits can be exported as gain-map JPEGs. Thumbnails, histograms and looks use standard dynamic range.

## Build

Install stable Rust, Node.js 22, pnpm 11 and the Tauri 2 prerequisites for your platform. Install the dependencies and start a development window.

```bash
pnpm install --frozen-lockfile
pnpm tauri dev
```

Run `pnpm tauri build` to create a desktop installer. Look in `target/release/bundle/dmg/` on macOS or `target/release/bundle/nsis/` on Windows. See [AGENTS.md](AGENTS.md) for iOS and Android builds.

Pushes to `main` and pull requests trigger [CI](.github/workflows/ci.yml). Successful builds include a Windows test installer under Artifacts. Pushing a `v*` tag starts a [release build](CONTRIBUTING.md#发版).

## Development

```bash
cargo test --workspace --locked
cargo clippy --workspace --all-targets --locked
pnpm typecheck
```

Run `bash samples/fetch.sh` to download public samples for the [camera file tests](crates/sift-core/tests/samples.rs). Without the samples, those tests pass without checking any photos. Install ExifTool for additional metadata comparisons.

- [sift-core](crates/sift-core) handles file parsing, metadata, AF areas, detection models, development, looks and export. [sift-delta](crates/sift-delta) handles incremental updates.
- [src-tauri](src-tauri) provides desktop and mobile commands, the `sift://` image protocol and local network transfer.
- [src](src) contains the React and TypeScript interface. [store.ts](src/lib/store.ts) manages state and [i18n.ts](src/lib/i18n.ts) holds English and Chinese text.

[Development notes](AGENTS.md) · [Screenshots and sample credits](docs/readme/README.md) · [Roadmap in Chinese](docs/roadmap.md) · [Contributing](CONTRIBUTING.md) · [Security reports](SECURITY.md)

## Credits

Sift started with [Anicrop Studio](https://github.com/R4ksh4/AnicropStudio), an Apache-2.0 Windows photo culling tool for convention photographers by R4ksh4 and contributors. The Rust and TypeScript rewrite builds on its eye close-ups, camera AF areas, in-file ratings, RAW matching, side-by-side comparison, composition guides and info frames.

- [rawler / dnglab](https://github.com/dnglab/dnglab) handles RAW development (LGPL-2.1).
- [heifer](https://github.com/HarpeLm/Heifer) decodes HEIF (MIT / Apache-2.0).
- [still265](https://github.com/LegeApp/bpg-rs) encodes the HEIF still for a Live Photo on Windows (GPL-2.0-or-later, with code translated from x265).
- [tract](https://github.com/sonos/tract) runs detection models on your device. The interface uses [Tauri](https://tauri.app), [React](https://react.dev) and [zustand](https://github.com/pmndrs/zustand).
- Test RAW files come from [raw.pixls.us](https://raw.pixls.us). See the [photo credits](docs/readme/README.md#照片来源) for CC0 animal photos from Wikimedia Commons.

## License

Sift’s open-source code is licensed under [GPL-3.0-or-later](LICENSE). See [NOTICE](NOTICE) for copyright, attribution and additional permissions, and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party components. Each official release includes the full Rust dependency licences in `THIRD-PARTY-LICENSES.html`.

Nikon owns the SDK. Official installers include the SDK and a separate `sift-nikon` helper under [Nikon’s terms](NIKON_SDK_TERMS.md). Both are outside this repository and the scope of Sift’s GPL licence. The helper communicates with Sift over a local socket. [NOTICE](NOTICE) grants additional permission for the combination under section 7 of the GPL. Nikon, Canon, Sony, Fujifilm and other trademarks belong to their respective owners. Sift is not affiliated with those companies.

[Bundled models and fonts](crates/sift-core/assets) include YuNet for face detection (OpenCV Zoo, MIT), YOLOX-Tiny for object detection (Megvii, Apache-2.0), RTMPose-m AP-10K for animal keypoints (OpenMMLab MMPose, Apache-2.0, AP-10K dataset under CC BY 4.0) and Inter for info frames and text watermarks (SIL OFL 1.1).

[Support Sift on Afdian](https://afdian.com/a/kinyo) · [Report an issue](https://github.com/kinyokun/sift/issues)
