import type { Dict } from "./locales/registry";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export type Item = {
  id: string;
  name: string;
  paths: string[];
  raw: boolean;
  paired: boolean;
  /** The folder the shot is in below the opened one ("2026/day 1"); empty for the opened folder itself. */
  dir: string;
  /** The movie of a Live Photo, when this photo has one. */
  live?: string | null;
  size: number;
  mtime: number;
  /** Protected in the camera, or locked in Finder (read-only on Windows): Sift neither changes nor deletes it. */
  locked?: boolean;
};

export type ClipboardShot = {
  path: string; turn: number; look: string | null; ev: number; curve: string | null; crop: CropBox | null;
};
export type ClipboardOriginals = {
  items: Pick<Item, "id" | "paths" | "live">[]; pair: boolean; live: boolean; xmp: boolean;
};

/** Shots that belong together: a burst, a bracketing sequence, or a pixel-shift series. */
export type StackKind = "burst" | "bracket" | "pixelshift";
/** `copies` maps a member that is a second copy of an exposure to the member it repeats. */
export type Stack = { kind: StackKind; ids: string[]; copies?: Record<string, string> };

export type AfBox = { x: number; y: number; w: number; h: number; focused: boolean };

export type GpsInfo = {
  lat: number;
  lon: number;
  altitude: number | null;
  direction: number | null;
};

export type Exif = {
  make: string | null;
  model: string | null;
  lens: string | null;
  lens_spec?: string | null;
  focal: number | null;
  aperture: number | null;
  shutter: number | null;
  iso: number | null;
  bias: number | null;
  datetime: string | null;
  subsec?: string | null;
  tz_offset?: string | null;
  width: number | null;
  height: number | null;
  focal35: number | null;
  /** EXIF ExposureProgram and MeteringMode codes. */
  program: number | null;
  metering: number | null;
  manual_wb: boolean | null;
  flash: boolean | null;
  flash_raw?: number | null;
  subject_distance?: number | null;
  body_serial?: string | null;
  lens_serial?: string | null;
  software?: string | null;
  /** As set in the camera. */
  artist: string | null;
  copyright: string | null;
  gps?: GpsInfo | null;
};

export type RecipeParam = { key: string; value: string };
export type CameraCrop = { x: number; y: number; w: number; h: number };

export type CameraDetails = {
  shutter_type: string | null;
  shutter_count: number | null;
  mechanical_shutter_count: number | null;
  focus_distance: number | null;
  focus_infinity: boolean;
  focus_range: [number, number] | null;
  hyperfocal: number | null;
  dof_near: number | null;
  dof_far: number | null;
  crop_mode: string | null;
  camera_crop: CameraCrop | null;
  stabilization: string | null;
  dynamic_range: string | null;
  wb_mode: string | null;
  wb_kelvin: number | null;
  wb_shift: string | null;
  recipe: RecipeParam[];
  raw_format: string | null;
  flash_bias: number | null;
  temperature_c: number | null;
  firmware: string | null;
};

export type RawClipStats = {
  clipped_pct: number;
  channel_clipped_pct: [number, number, number];
  crushed_pct: number;
  headroom_ev: number;
  bit_depth: number;
  hard_clipped: boolean;
};

export type Histogram = { r: number[]; g: number[]; b: number[]; luma: number[]; shadows: number; highlights: number };

/** What makes a photo HDR: coded for HDR screens (PQ, HLG), or an ordinary picture with a gain map. */
export type Hdr = "pq" | "hlg" | "gainMap";

/** What the grid sorts, filters and stacks by, read from a photo. */
export type Brief = {
  rating: number;
  date: string | null;
  hdr: Hdr | null;
  camera: string | null;
  serial?: string | null;
  lens: string | null;
  focal: number | null;
  aperture?: number | null;
  shutter?: number | null;
  iso?: number | null;
  flag: number | null;
  subjects: string[];
  motion_photo?: boolean;
};

export type Meta = {
  format: string;
  raw: boolean;
  orientation: number;
  rating: number;
  exif: Exif;
  details?: CameraDetails | null;
  af: { boxes: AfBox[]; source: string; mode: string | null } | null;
  /** The camera's electronic level: degrees turned clockwise seen from behind, and pointed above the horizon. */
  level?: { roll: number; pitch: number | null } | null;
  /** In-camera look (Nikon Picture Control); `custom` marks a user or Imaging Cloud recipe. */
  look: { name: string; base: string; custom: boolean } | null;
  /** The camera's Picture Control can be replaced by an NP3, tone curve included, when Nikon's SDK develops the file. */
  look_recordable?: boolean;
  preview_width: number;
  preview_height: number;
  low_res: boolean;
  /** True when linear RAW sensor highlight diagnostics (`raw_clip_stats`) are supported for this file. */
  raw_clip_supported?: boolean;
  hdr?: Hdr | null;
};

export type AppInfo = {
  platform: string;
  mobile: boolean;
  version: string;
  library: string | null;
  dev_open?: string | null;
  dev_view?: number | null;
  /** Nikon's renderer exists for this platform / is part of this build. */
  nikon_supported?: boolean;
  nikon_sdk?: boolean;
  /** Bursts can be saved as Live Photos (macOS and Windows). */
  live_photo?: boolean;
  /** Photos can be saved to the system photo library, Live Photos as Live Photos (iOS). */
  save_to_photos?: boolean;
  /** Apple Photos albums can be browsed and opened via PhotoKit (macOS). */
  apple_photos?: boolean;
  /** This build updates itself (official macOS and Windows builds). */
  updater?: boolean;
  /** Deleted photos go into the system's trash (macOS and Windows); elsewhere they are deleted for good. */
  trash?: boolean;
};

/** One release's section of CHANGELOG.md. */
export type Release = { version: string; date: string | null; notes: string };
/** A newer release. `releases`: what changed since the installed version, newest first. `delta_size`: what there
 * is to download when only the changed parts are. `ready`: downloaded and waiting to be put in place. */
export type UpdateOffer = { version: string; current: string; releases: Release[]; delta_size: number | null; ready: boolean };
/** `step`: downloading, laying the new version out beside the installed one, or putting it in place. */
export type UpdateProgress = { downloaded: number; total: number | null; step: "download" | "prepare" | "install" };

export type CopyReport = {
  copied: number;
  receipt?: string;
  watermark_omitted?: boolean;
  skipped: number;
  failed: string[];
  missing: string[];
  cancelled: boolean;
};

export type Progress = { done: number; total: number; name: string };
/** `kind` is "face" for a person, otherwise the animal ("cat", "bird", ...). */
export type FaceTarget = { x: number; y: number; face: [number, number, number, number] };
export type EyeTarget = FaceTarget & { kind: string; faces: FaceTarget[] };
/** How sharp the frames of a burst are, each as a share of the sharpest (null: not compared), and what they were judged by. */
export type Sharpness = { scores: (number | null)[]; best: number; by: "eyes" | "focus" | "picture" };
export type Album = { path: string; name: string; count: number; cover: string | null };
export type AppleAlbum = { id: string; title: string; count: number; kind: "all" | "smart" | "album" };
export type TransferInfo = { url: string; pin: string; qr: string; count: number; inbox: string };

export type FrameStyle = "bar" | "border" | "glass";
export type FrameOptions = {
  style: FrameStyle;
  dark: boolean;
  camera: boolean;
  lens: boolean;
  params: boolean;
  date: boolean;
  caption: string;
};

export type ImageKind = "thumb" | "screen" | "full" | "dev" | "orig" | "look" | "clip" | "live";
/** A look in the library; `approximate` marks Nikon NP3 recipes, which are emulated. */
export type LookInfo = {
  id: string;
  /** Content fingerprint. A reimport can change the pixels without changing the id. */
  revision: string;
  name: string;
  approximate: boolean;
  /** A Nikon Picture Control (NP3). */
  nikon: boolean;
  /** It has a custom tone curve, which Nikon's SDK only develops from files that can record it. */
  curve: boolean;
  kind: "np3" | "cube" | "3dl" | "vlt" | "hald";
  /** When it came into the library, ms since 1970. */
  added: number;
  /** One of the camera's own Picture Controls as it comes. */
  preset: PresetKey | null;
};
/** The camera's own Picture Controls that can be added as looks. */
export const PRESETS = ["standard", "neutral", "vivid", "monochrome", "portrait", "landscape", "auto", "flexible-color"] as const;
export type PresetKey = (typeof PRESETS)[number];

export function isNefPath(path: string): boolean {
  return /\.(nef|nrw)$/i.test(path);
}
/** Look id meaning "no look at all" (the plain rendering of the RAW). */
export const NO_LOOK = "original";
export type ExportKind = "all" | "raw" | "jpeg";
/** A crop as normalised [x, y, width, height] of the photo as turned, and the angle in degrees (clockwise)
 * the photo is straightened by before it is cut, when it is. */
export type CropBox = [number, number, number, number, number?];
/** A frame of a Live Photo as it was edited while culling: every file of its shot, its look, exposure, tone curve and crop. */
export type LiveFrame = { files: string[]; look: string | null; ev: number; curve: string | null; crop: CropBox | null };
/** Where on a picture the watermark goes: a corner, the middle of a side, or the centre. */
export type MarkPlace = "nw" | "n" | "ne" | "w" | "c" | "e" | "sw" | "s" | "se";
export type MarkKind = "picture" | "text";
/** The watermark on exported pictures: a picture the app keeps (`picture`, an id from [api.setWatermark];
 * `knockout` takes out its plain background) or `text` in Inter at `weight` (100 to 900), with fields filled in
 * from each photo: {year} {date} {artist} {copyright} {camera} {lens} {params} {file}. Sizes are shares of the
 * picture's shorter side: a picture's width, the letters of text. `at` puts its centre on a spot (shares of the
 * width and height) instead of `place`; `tile` repeats it over the whole picture, `gap` apart. `tint` is
 * "own", "auto" (white or black, whichever stands out) or "#rrggbb"; `angle` is in degrees clockwise. */
export type Watermark = {
  kind: MarkKind;
  picture: string;
  knockout: boolean;
  text: string;
  weight: number;
  place: MarkPlace;
  at: [number, number] | null;
  margin: number;
  size: number;
  opacity: number;
  angle: number;
  tile: boolean;
  gap: number;
  tint: string;
  shadow: boolean;
};
/** A watermark picture the app keeps; `backdrop`: it has no transparency but a plain background that can go. */
export type KeptMark = { id: string; backdrop: boolean };
/** How exported pictures come out. `size` is the long edge (0: as they are); any size or a watermark
 * renders every photo again, at `quality`. `strip` applies to the JPEG only.
 * `share_jpeg` always makes a clean JPEG and excludes originals, sidecars and movies. */
export type Output = {
  size: number; quality: number; strip: boolean; watermark: Watermark | null;
  share_jpeg?: boolean; render_jpeg?: boolean; portrait_3_4?: boolean; originals?: boolean; subdir?: string; receipt?: string;
};
export type ExportMode = "copy" | "jpeg" | "frame" | "share";
export type ExportDraft = {
  mode: ExportMode; kind: ExportKind; shots: string[][]; subdir: string; rename: Rename | null; folders: TagFolder[];
};
export type ExportCounts = { files: number; conflicts: number };
export type Rename = { template: string; start: number };
/** A label for sorting photos into piles: a person, a client, a use. `color` is a place in the palette. */
export type Tag = { id: string; name: string; color: number };
/** One folder of an export sorted by tag: the tag's name, and the shots that carry it, by their place in the list. */
export type TagFolder = { tag: string; shots: number[] };

/** Culling progress of one folder, saved continuously. */
export type Session = {
  // Never shared with other computers, but for `viewed` and `later`. File names are relative to this session root.
  workspace?: {
    query?: string; camera?: string | null; lens?: string | null; focal?: string | null; type?: string;
    selected?: string[]; hidden?: string[]; expanded?: string[];
    viewed?: string[]; later?: string[];
    pass?: { stage: "unseen" | "later"; queue: string[]; current: string };
  };
  localRatings?: Record<string, number>;
  /** File name ([shotKey]) -> 1 picked, -1 rejected. */
  flags: Record<string, number>;
  /** File name of the photo last looked at. */
  cursor: string | null;
  viewer: boolean;
  filter: string;
  /** Legacy minimum-star filter kept for reading older saved sessions. */
  minStars?: number;
  /** Exact star ratings to show (0 = unrated, 1..5); empty shows every rating. */
  starFilter?: number[];
  hdrOnly?: boolean;
  /** File name -> look id chosen for that photo (absent: as shot). */
  looks?: Record<string, string>;
  /** File name -> exposure compensation in EV (-5..+5, absent: 0). */
  exposures?: Record<string, number>;
  /** File name -> tone curve as `x,y,x,y,…` (absent: none). */
  curves?: Record<string, string>;
  /** File name -> confirmed crop as normalised [x, y, width, height]. */
  crops?: Record<string, CropBox>;
  /** File name -> quarter turns clockwise (1 to 3) the photo was given. */
  turns?: Record<string, number>;
  /** The folder inside the opened one the grid was narrowed to. */
  subfolder?: string | null;
  /** The tags of this folder, in the order they were made. */
  tags?: Tag[];
  /** File name -> ids of the tags the photo carries. */
  tagged?: Record<string, string[]>;
  /** Tags the grid was narrowed to. */
  tagFilter?: string[];
  /** The order the photos were arranged in by hand, by file name ([shotKey]). */
  order?: string[];
  /** Camera -> seconds its clock is moved by when the grid is sorted by time. Kept on this computer. */
  clocks?: Record<string, number>;
};

/** What the results files beside the photos had that a session had not: keys to set, or to take out (`null`),
 * and tags to add or recolour. */
export type SessionChanges = {
  sessionFailed?: boolean;
  /** The local session was saved but at least one shared result still needs a retry. */
  resultsPending?: boolean;
  flags?: Record<string, number | null>;
  looks?: Record<string, string | null>;
  exposures?: Record<string, number | null>;
  curves?: Record<string, string | null>;
  crops?: Record<string, CropBox | null>;
  turns?: Record<string, number | null>;
  tagged?: Record<string, string[] | null>;
  tags?: Tag[];
  /** The whole custom order when another computer changed it, in [shotKey]s. */
  order?: string[];
  /** Photos looked at, and those set aside for later. */
  viewed?: Record<string, 1 | null>;
  later?: Record<string, 1 | null>;
};

const RAW_EXTENSIONS = ["cr3", "cr2", "crm", "nef", "nefx", "nrw", "arw", "arq", "sr2", "srf", "dng", "raf", "orf", "rw2", "rwl", "pef", "3fr", "fff", "iiq", "erf", "srw", "x3f", "gpr"];
/** Every kind of file a folder is listed with (`formats.rs`), for the file dialog. */
export const PHOTO_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "bmp", "gif", "tif", "tiff", "heic", "heif", "hif", "avif", "jxl", ...RAW_EXTENSIONS];
const RAW_EXT = new RegExp(`\\.(${RAW_EXTENSIONS.join("|")})$`, "i");
export const isRawPath = (path: string) => RAW_EXT.test(path);
/** Pictures the webview shows from the file as it is, transparency and animation included (`preview::full`). */
export const isWebPicture = (path: string) => /\.(png|webp|gif|bmp)$/i.test(path);
export const isHeifPath = (path: string) => /\.(heic|heif|hif)$/i.test(path);
export const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;
/** What a file's flag, look and crop are saved under: its name, and below a subfolder (`dir` of its [Item]) its
 * path from the opened folder, since two folders may each have a DSC_0001. */
export const shotKey = (dir: string | undefined, path: string) => (dir ? `${dir}/${fileName(path)}` : fileName(path));

const keysKept = new WeakMap<Item, string[]>();
/** The [shotKey] of each file of a shot. Kept with the item: a large folder is filtered by them at every mark. */
export function keysOf(item: Item): string[] {
  let keys = keysKept.get(item);
  if (!keys) keysKept.set(item, (keys = item.paths.map((p) => shotKey(item.dir, p))));
  return keys;
}

/** A folder can reopen before the library loads. Isolate those first requests from older sessions. */
const openingLibrary = Date.now().toString(36);

/** URL of a rendition served by the app's `sift://` protocol. */
/** `sdr`: an HDR photo comes as an ordinary picture. `ev`: optional exposure compensation in EV; `curve`: a tone curve (`x,y,x,y,…`). */
export function imageUrl(kind: ImageKind, path: string, version: number, edge = 0, look?: string, sdr = false, ev = 0, curve?: string | null, revision?: string): string {
  const evNorm = Number.isFinite(ev) ? Math.round(ev * 10) / 10 : 0;
  const versioned = look && look !== NO_LOOK ? `&lr=${revision ?? openingLibrary}` : "";
  const extra = (look ? `&l=${encodeURIComponent(look)}${versioned}` : "") + (sdr ? "&sdr=1" : "") + (evNorm ? `&ev=${evNorm}` : "") + (curve ? `&c=${curve}` : "");
  return `${convertFileSrc(kind, "sift")}?p=${encodeURIComponent(path)}&v=${version}&e=${edge}${extra}`;
}

/** What of a shot goes into its XMP; what is left out stays as it is. */
export type XmpEdit = {
  paths: string[];
  /** Pick (1), reject (-1) or neither (0), as `xmp:Label`. */
  flag?: number;
  /** Names of tags, as `dc:subject`. */
  tags?: string[];
  /** Exposure compensation, RAW files only. */
  ev?: number;
  /** A tone curve, RAW files only; empty takes it off. */
  curve?: string;
};

export const api = {
  appInfo: () => invoke<AppInfo>("app_info"),
  photoWorkspaceSize: () => invoke<number>("photo_workspace_size"),
  cacheSize: () => invoke<number>("cache_size"),
  releaseRenderMemory: () => invoke<boolean>("release_render_memory"),
  /** The shots in a folder; with `deep` also those in the folders inside it. */
  scanFolder: (path: string, pair: boolean, preferRaw: boolean, deep: boolean) => invoke<Item[]>("scan_folder", { path, pair, preferRaw, deep }),
  /** `stamp` changes when a photo or movie appears in the folder or goes away; `results`: another computer
   * wrote a results file beside the photos since this app last read or wrote it. */
  folderChanges: (path: string, deep: boolean, shared = true) => invoke<{ stamp: string; results: boolean }>("folder_changes", { path, deep, shared }),
  readMeta: (path: string) => invoke<Meta>("read_meta", { path }),
  /** Makes the thumbnails of `paths` ahead, in the background; stops the run asked for before. */
  warmThumbs: (paths: string[], edge: number) => invoke<void>("warm_thumbs", { paths, edge }),
  /** What was read before from those of `paths` that have not changed since, without opening them. */
  keptBriefs: (paths: string[], pair = true) => invoke<(Brief | null)[]>("kept_briefs", { paths, pair }),
  /** `fresh` reads the files again rather than taking what was read from them before. */
  readBriefs: (paths: string[], fresh = false, background = false, batch?: { pass: number; last: boolean }, pair = true) =>
    invoke<(Brief | null)[]>("read_briefs", { paths, fresh, background, batch, pair }),
  /** Bursts and pixel-shift series among the displayed files of a folder. */
  groupShots: (paths: string[]) => invoke<Stack[]>("group_shots", { paths }),
  /** Seconds each of `frames` is shown for when they play as a Live Photo. */
  livePhotoPace: (frames: string[]) => invoke<number>("live_photo_pace", { frames }),
  /** Writes `frames` as a Live Photo next to them (a still and a MOV of the same name), `key` being the still, a HEIC with `heif` and a JPEG without; resolves to the still's path. */
  /** `turn`: the quarter turns the photos were given, put on every frame. */
  /** `edits` are each frame's look, exposure and crop; with `raw` the frames that have a RAW file are developed from it. */
  saveLivePhoto: (frames: string[], key: number, turn: number, heif: boolean, edits: LiveFrame[] = [], raw = false) =>
    invoke<string>("save_live_photo", { frames, key, turn, heif, edits, raw }),
  /** Rates shots, each given as its files; for each where the stars went, or null when it failed. */
  /** `rawSidecar`: the stars of a RAW go to its `.xmp` only, never into the RAW. */
  setRatings: (shots: { paths: string[]; rating: number }[], rawSidecar = false) => invoke<("embedded" | "sidecar" | null)[]>("set_ratings", { shots, rawSidecar }),
  /** Writes edits as standard XMP (a RAW file always gets a `.xmp` sidecar); resolves to how many shots failed. */
  syncXmp: (edits: XmpEdit[]) => invoke<number>("sync_xmp", { edits }),
  /** Deletes shots, each given as its files: into the trash, or with `forGood` at once. `failed` are the shots,
   * by their place in the list, that are still there, and `reason` is why the first of them is. */
  deletePhotos: (shots: string[][], forGood: boolean) => invoke<{ failed: number[]; reason: string | null; locked?: number[] }>("delete_photos", { shots, forGood }),
  unlockPhotos: (shots: string[][]) => invoke<{ failed: number[]; reason: string | null }>("unlock_photos", { shots }),
  locateEyes: (path: string, af: AfBox[]) => invoke<EyeTarget | null>("locate_eyes", { path, af }),
  compareSharpness: (paths: string[]) => invoke<Sharpness | null>("compare_sharpness", { paths }),
  cancelSharpness: () => invoke<void>("cancel_sharpness"),
  developRaw: (path: string) => invoke<void>("develop_raw", { path }),
  cancelTask: () => invoke<void>("cancel_task"),
  exportPreflight: (dest: string, drafts: ExportDraft[]) => invoke<ExportCounts[]>("export_preflight", { dest, drafts }),
  exportClipboard: (receipt: string) => invoke<void>("export_clipboard", { receipt }),
  openExportFolder: (receipt: string) => invoke<void>("open_export_folder", { receipt }),
  exportFiles: (
    shots: string[][],
    dest: string,
    kind: ExportKind,
    rename: Rename | null,
    looks: Record<string, string>,
    crops: Record<string, CropBox>,
    folders: TagFolder[],
    turns: Record<string, number>,
    output: Output,
    exposures: Record<string, number> = {},
    curves: Record<string, string> = {},
  ) => invoke<CopyReport>("export_files", { shots, dest, plan: { kind, rename, looks, exposures, curves, crops, folders, turns, output } }),
  listLooks: () => invoke<LookInfo[]>("list_looks"),
  importLooks: (sources: string[]) => invoke<LookInfo[]>("import_looks", { sources }),
  removeLook: (id: string) => invoke<LookInfo[]>("remove_look", { id }),
  removeLooks: (ids: string[]) => invoke<LookInfo[]>("remove_looks", { ids }),
  addPresetLooks: (keys: PresetKey[]) => invoke<LookInfo[]>("add_preset_looks", { keys }),
  /** Saves the Picture Control a photo was shot with to the look library; resolves to its id. */
  saveCameraLook: (path: string) => invoke<string>("save_camera_look", { path }),
  /** `crop` is a rectangle of the upright photo; `ev` is exposure compensation in EV, `curve` a tone curve. */
  histogram: (path: string, look: string | null, edge: number, crop: [number, number, number, number] | null, ev = 0, curve: string | null = null) =>
    invoke<Histogram>("histogram", { path, look, edge, crop, ev, curve }),
  /** True sensor-level RAW highlight clipping & headroom diagnostics (decoded on demand). */
  rawClipStats: (path: string) => invoke<RawClipStats>("raw_clip_stats", { path }),
  exportNames: (shots: string[][], rename: Rename) => invoke<string[]>("export_names", { shots, rename }),
  /** Renames shots where they are (`rename.rs`); resolves to every file moved, from and to. */
  renamePhotos: (shots: string[][], rename: Rename) => invoke<[string, string][]>("rename_photos", { shots, rename }),
  undoRename: (moves: [string, string][]) => invoke<void>("undo_rename", { moves }),
  exportFramed: (
    files: string[],
    dest: string,
    options: FrameOptions,
    maxEdge: number,
    rename: Rename | null,
    looks: Record<string, string>,
    sources: Record<string, string>,
    crops: Record<string, CropBox>,
    folders: TagFolder[],
    turns: Record<string, number>,
    output: Output,
    exposures: Record<string, number> = {},
    curves: Record<string, string> = {},
  ) => invoke<CopyReport>("export_framed", { request: { files, dest, options, max_edge: maxEdge, rename, looks, exposures, curves, sources, crops, folders, turns, output } }),
  /** A small JPEG of a photo as it will be exported: rendered with look/EV/curve, turned, cropped, watermarked and framed. */
  previewExport: (path: string, options: FrameOptions | null, output: Output, turn: number, crop: CropBox | null, look: string | null = null, ev = 0, curve: string | null = null) =>
    invoke<ArrayBuffer>("preview_export", { path, options, output, turn, crop, look, ev, curve }),
  /** Opens files in another program (an `.app` on macOS, an `.exe` on Windows). */
  openWith: (paths: string[], program: string) => invoke<void>("open_with", { paths, program }),
  /** Starts dragging files out of the window while the mouse button is down (macOS, Windows). */
  dragOut: (paths: string[], icon: string, turn: number) => invoke<void>("drag_out", { paths, icon, turn }),
  /** Copies the rendered picture. Original files are always a separate, explicit action. */
  copyImage: (path: string, turn: number, look: string | null, ev: number, curve: string | null, crop: CropBox | null) =>
    invoke<void>("copy_image", { path, turn, look, ev, curve, crop }),
  copyRenderedFiles: (shots: ClipboardShot[], originals: ClipboardOriginals | null) =>
    invoke<number>("copy_rendered_files", { shots, originals }),
  importKeyProfile: () => invoke<string | null>("import_key_profile"),
  exportKeyProfile: (text: string) => invoke<boolean>("export_key_profile", { text }),
  copyFiles: (paths: string[], originals: ClipboardOriginals | null) => invoke<number>("copy_files", { paths, originals }),
  copyText: (text: string) => invoke<void>("copy_text", { text }),
  /** Files the system asked Sift to open (Open With, a double click, the command line) since the last call. */
  takeOpened: () => invoke<string[]>("take_opened"),
  /** The folder to open for a path, and the photo in it to show when the path is a photo. Fails with a toast code. */
  openTarget: (path: string) => invoke<{ folder: string; file: string | null }>("open_target", { path }),
  /** Keeps a picture (a path from the file dialog, or the bytes of a PNG) as a watermark. */
  setWatermark: (source: string | null, data?: number[]) => invoke<KeptMark>("set_watermark", { source, data: data ?? null }),
  /** The text of an SVG from the file dialog. */
  readSvg: (source: string) => invoke<string>("read_svg", { source }),
  /** A watermark picture as PNG bytes; none when there is none. */
  watermark: (id: string) => invoke<ArrayBuffer>("watermark", { id }),
  findRaws: (picked: string, raws: string, dest: string, loose: boolean) =>
    invoke<CopyReport>("find_raws", { picked, raws, dest, loose }),
  loadSession: (folder: string) => invoke<Partial<Session> | null>("load_session", { folder }),
  /** With `dirs` (the folders the photos are in, as `Item.dir`), also syncs the results files beside them;
   * gives what they had that `session` has not. `settle`: the folder is being left, so what may wait is written beside the photos too. */
  saveSession: (folder: string, session: Partial<Session>, dirs: string[] | null = null, settle = false) =>
    invoke<SessionChanges | null>("save_session", { folder, session, dirs, settle }),
  lastSession: () => invoke<string | null>("last_session"),
  setLastSession: (folder: string) => invoke<void>("set_last_session", { folder }),
  clearLastSession: () => invoke<void>("clear_last_session"),
  clearCache: () => invoke<void>("clear_cache"),
  listAlbums: () => invoke<Album[]>("list_albums"),
  importFiles: (sources: string[], album: string) => invoke<string>("import_files", { sources, album }),
  /** Saves photos to the system photo library, a Live Photo's movie with its still; rejects with "denied" when not allowed. */
  saveToPhotos: (items: Item[]) => invoke<number>("save_to_photos", { items: items.map((it) => ({ still: it.id, movie: it.live && it.live !== it.id ? it.live : null })) }),
  applePhotosAlbums: () => invoke<AppleAlbum[]>("apple_photos_albums"),
  applePhotosOpen: (albumId: string, albumTitle: string, limit: number) => invoke<string>("apple_photos_open", { albumId, albumTitle, limit }),
  applePhotosOpenSettings: () => invoke<void>("apple_photos_open_settings"),
  transferStart: (folder: string, files: string[]) => invoke<TransferInfo>("transfer_start", { folder, files }),
  transferStop: () => invoke<void>("transfer_stop"),
  /** Looks for a newer release; resolves to `null` when this is the newest. */
  updateCheck: () => invoke<UpdateOffer | null>("update_check"),
  /** Downloads and prepares the release found by `updateCheck` (only the changed parts where it can); it is put in
   * place when the app quits. Rejects with "cancelled" after `updateCancel`. Progress arrives as `update-progress` events. */
  updateDownload: () => invoke<void>("update_download"),
  /** Puts the release found by `updateCheck` in place, downloading it first if need be, and restarts the app: it
   * settles only by rejecting. */
  updateInstall: () => invoke<void>("update_install"),
  updateCancel: () => invoke<void>("update_cancel"),
  /** Throws away a downloaded release, so it is not put in place on quitting. */
  updateDiscard: () => invoke<void>("update_discard"),
  /** Tells the macOS menu bar which language the app is shown in. */
  /** Answers `quit-requested`: at once with false, with true when everything is written. */
  quitProgress: (done: boolean, cancelled = false) => invoke<void>("quit_progress", { done, cancelled }),
  setMenuLanguage: (labels: Dict["nativeMenu"]) => invoke<void>("set_menu_language", { labels }),
};
