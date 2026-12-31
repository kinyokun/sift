import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import {
  api,
  isRawPath,
  NO_LOOK,
  keysOf,
  shotKey,
  type AppInfo,
  type CropBox,
  type Brief,
  fileName,
  type Hdr,
  type Item,
  type LookInfo,
  type Meta,
  type RawClipStats,
  type Rename,
  type Session,
  type SessionChanges,
  type Stack,
  type StackKind,
  type Tag,
  type UpdateOffer,
  type UpdateProgress,
  type XmpEdit,
} from "./api";
import { isFailure } from "./errors";
import { languageSetting, type LanguageSetting } from "./locales/registry";
import { encodeCurve, isLinear, parseCurve } from "./curve";
import { changesFor, restoreEdit, withLocalRatings, type Edit, type EditMaps, type RatingEdit } from "./history";
import { rememberSummary, retainSummaries } from "./recent";
import { between, clockText, shifted } from "./clocks";
import { ancestry, hasFolder, nearestFolder } from "./folders";
import { NO_TRAIL, leave, step, type GridSpot, type Trail } from "./trail";
import { normalizeEditors } from "./editorRules";
import { loadKeySettings, type KeySettings } from "./keyProfiles";
import { quarter, turnRect } from "./turn";

export type Pass = "unseen" | "later";
export type FlagFilter = Pass | "all" | "picked" | "unflagged" | "rejected";
/** Focal length bands (in mm) for EXIF sidebar filtering. */
export type FocalBand = "wide" | "standard" | "midtele" | "tele";
/** File type filter in the library sidebar. */
export type TypeFilter = "all" | "raw" | "jpg" | "live" | "locked";
/** Legacy sentinel kept for reading older saved sessions that stored `minStars = -1`. */
export const UNRATED = -1;

function normalizeStarFilter(stars: number[]): number[] {
  return [...new Set(stars.filter((n) => Number.isInteger(n) && n >= 0 && n <= 5))].sort((a, b) => a - b);
}

function parseStarFilter(saved?: Pick<Session, "starFilter" | "minStars"> | null): number[] {
  if (Array.isArray(saved?.starFilter)) return normalizeStarFilter(saved.starFilter);
  if (saved?.minStars === UNRATED) return [0];
  if (typeof saved?.minStars === "number" && saved.minStars >= 1 && saved.minStars <= 5) {
    return Array.from({ length: 6 - saved.minStars }, (_, i) => saved.minStars! + i);
  }
  return [];
}

export function focalBandOf(mm: number | undefined): FocalBand | null {
  if (!mm || !Number.isFinite(mm) || mm <= 0) return null;
  if (mm < 35) return "wide";
  if (mm < 70) return "standard";
  if (mm < 135) return "midtele";
  return "tele";
}
/** "custom": the order the photos were dragged into in the grid (`State.order`). */
export type SortBy = "name" | "time" | "rating" | "size" | "custom";
export type SheetName = "export" | "exportSelection" | "exportWinner" | "pasteEdits" | "rename" | "findraw" | "transfer" | "settings" | "help" | "keys" | "update" | "changelog" | "privacy" | "delete" | "unlock" | "photos" | "looks";
/** What the user keeps about a look of the library. `source` is where it came from when that was not a file:
 * a photo's own Picture Control, or one of the camera's presets. `used`: when it was last put on a photo (ms). */
export type LookMeta = { group?: string; note?: string; pinned?: boolean; starred?: boolean; used?: number; source?: "photo" | "preset" };
/** Order of the looks in the library, the picker and the look wall; pinned looks come first whatever it is. */
export type LookSort = "name" | "added" | "used" | "kind";
export type SettingsTab = "general" | "library" | "viewer" | "inspector" | "keys" | "looks" | "editors" | "storage" | "about";

/** Cards shown in the right-hand Photo Inspector, reorderable and toggleable in Settings. */
export type InspectorCardId = "histogram" | "exposure" | "tags" | "camera" | "recipe" | "file" | "crop";

/** Individual info rows/controls inside Inspector cards that can be toggled on/off. */
export type InspectorFieldId =
  | "rawClip"
  | "camera"
  | "lens"
  | "shooting"
  | "shutter"
  | "focus"
  | "cropMode"
  | "stab"
  | "dr"
  | "wb"
  | "hdr"
  | "look"
  | "af"
  | "level"
  | "temp"
  | "taken"
  | "gps"
  | "dim"
  | "size"
  | "rawFormat"
  | "serial"
  | "firmware"
  | "author"
  | "location";

export type InspectorLayout = {
  order: InspectorCardId[];
  hiddenCards: InspectorCardId[];
  hiddenFields: InspectorFieldId[];
};

export const INSPECTOR_CARD_IDS: InspectorCardId[] = ["histogram", "exposure", "tags", "camera", "recipe", "file", "crop"];

export const INSPECTOR_CARD_FIELDS: Partial<Record<InspectorCardId, InspectorFieldId[]>> = {
  histogram: ["rawClip"],
  camera: ["camera", "lens", "shooting", "shutter", "focus", "cropMode", "stab", "dr", "wb", "hdr", "look", "af", "level", "temp"],
  file: ["taken", "gps", "dim", "size", "rawFormat", "serial", "firmware", "author", "location"],
};

const ALL_INSPECTOR_FIELDS = new Set<InspectorFieldId>(
  Object.values(INSPECTOR_CARD_FIELDS).flat() as InspectorFieldId[],
);

export const DEFAULT_INSPECTOR_LAYOUT: InspectorLayout = {
  order: [...INSPECTOR_CARD_IDS],
  hiddenCards: [],
  hiddenFields: [],
};

export function normalizeInspectorLayout(raw?: Partial<InspectorLayout> | null): InspectorLayout {
  const validCards = new Set<InspectorCardId>(INSPECTOR_CARD_IDS);
  const savedOrder = Array.isArray(raw?.order) ? raw.order.filter((id): id is InspectorCardId => validCards.has(id as InspectorCardId)) : [];
  const order = [...new Set([...savedOrder, ...INSPECTOR_CARD_IDS])];
  const hiddenCards = Array.isArray(raw?.hiddenCards)
    ? [...new Set(raw.hiddenCards.filter((id): id is InspectorCardId => validCards.has(id as InspectorCardId)))]
    : [];
  const hiddenFields = Array.isArray(raw?.hiddenFields)
    ? [...new Set(raw.hiddenFields.filter((id): id is InspectorFieldId => ALL_INSPECTOR_FIELDS.has(id as InspectorFieldId)))]
    : [];
  return { order, hiddenCards, hiddenFields };
}

/** What the delete sheet asks about: photos by id. `forGood`: they would not go into a trash. `why`: the
 * trash did not take them, and this is what the system said. `busy` while they are being deleted. */
/** `kept`: locked photos that were asked about too, and stay. */
export type DeleteRequest = { ids: string[]; forGood: boolean; why?: string; busy?: boolean; kept?: number };

/** Where the updater stands. `offer` is kept for as long as a newer release is known;
 * "failed" without one means the check failed, with one the download or installation.
 * "ready": downloaded, to be put in place on quitting or with a restart. `restart`: restart as
 * soon as the download is done, as asked; otherwise a finished download is offered. */
export type UpdateState = {
  phase: "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "installing" | "failed";
  offer: UpdateOffer | null;
  progress: UpdateProgress | null;
  error: string | null;
  restart?: boolean;
};

/** The scroll wheel in the viewer zooms, goes to the photo after or before, or moves a
 * zoomed photo the way a trackpad scrolls (a sideways swipe then turns the page). */
export type WheelMode = "zoom" | "turn" | "pan";
export type ThemeMode = "auto" | "light" | "dark";
export type GridAspect = "fit" | "square";
/** "tree": the folders inside the opened one are browsed one at a time; "flat": their photos are shown together. */
export type FolderView = "tree" | "flat";

/** Applies explicit theme override on the root element (`auto` follows system color scheme). */
export function applyTheme(theme: ThemeMode) {
  if (typeof document === "undefined") return;
  if (theme === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

/** A Mac is used with a trackpad more often than with a wheel. */
export function wheelModeOf(settings: Settings, platform: string | undefined): WheelMode {
  return settings.wheel ?? (platform === "macos" ? "pan" : "zoom");
}

/** A folder kept open beside others. `peek`: it was only opened for a photo handed over by the system, and
 * the next such folder takes its place. */
export type FolderTab = { path: string; peek?: boolean };

export type Settings = KeySettings & {
  lang: LanguageSetting;
  theme: ThemeMode;
  gridAspect: GridAspect;
  keepSelectionOnFilter: boolean;
  /** Keep the quick photo inspector open on the right of the library grid on desktop. */
  libInspector: boolean;
  pair: boolean;
  /** For RAW+JPEG pairs, show the RAW's embedded preview instead of the JPEG. */
  preferRaw: boolean;
  /** How the folders inside the opened one are shown (desktop; phones open albums one at a time). */
  folderView: FolderView;
  /** With no preference yet, long lists of folders use compact rows. */
  folderLayout?: "covers" | "list";
  folderCardsHidden?: boolean;
  /** Show a burst as one cell in the grid. */
  stacks: boolean;
  /** Fold time-lapse sequences independently of bursts. */
  stackTimelapse: boolean;
  /** Fold brackets and pixel-shift series independently of bursts. */
  stackSeries: boolean;
  /** Write the still of a Live Photo as HEIC instead of JPEG. */
  liveHeif: boolean;
  /** Develop the frames of a Live Photo from their RAW files (slower) instead of using the pictures they show. */
  liveRaw: boolean;
  autoDevelop: boolean;
  /** Move to the next photo after rating or flagging in the viewer. */
  autoAdvance: boolean;
  /** Keep the library sidebar expanded on desktop. */
  sidebar: boolean;
  /** Width of the library sidebar in pixels on desktop. */
  sidebarWidth: number;
  /** Show the filmstrip ribbon in the viewer on desktop. */
  filmstrip: boolean;
  /** Keep the info sidebar open in the viewer. */
  infoPinned: boolean;
  /** Mark blown highlights and crushed shadows on the photo in the viewer. */
  clipping: boolean;
  /** Show HDR photos in HDR on a screen that can; off, they are shown as ordinary pictures. */
  showHdr: boolean;
  /** Show the camera's level over the photo in the viewer. */
  level: boolean;
  /** Show the camera's focus points over the photo in the viewer. */
  focusPoints: boolean;
  /** Crop ratios typed in lately, as "W:H", newest first. */
  cropRatios: string[];
  /** What the scroll wheel does in the viewer; unset, what suits the platform (`wheelModeOf`). */
  wheel: WheelMode | null;
  /** What a double click on the photo does in the viewer. */
  doubleClick: "zoom" | "back";
  /** Pictures smaller than the window are enlarged to fill it; off, they are shown at their own size. */
  upscale: boolean;
  /** How long the slideshow stays on each photo. */
  slideshowSeconds: number;
  thumb: number;
  /** Write each photo's file name under it in the grid. */
  fileNames: boolean;
  /** Width of a tile on the look wall. */
  wallTile: number;
  /** Groups, notes, pins and stars of the looks in the library, by look id. */
  lookMeta: Record<string, LookMeta>;
  /** The groups looks can be put in, in the order they were made. */
  lookGroups: string[];
  lookSort: LookSort;
  /** Order of the grid and of the viewer opened from it. */
  sortBy: SortBy;
  sortDesc: boolean;
  copyAsFiles: boolean;
  /** Originals and each kind of companion require an explicit opt-in. */
  copyIncludeOriginals: boolean;
  copyPair: boolean;
  copyLive: boolean;
  copyXmp: boolean;
  onboarded: boolean;
  recents: string[];
  /** The folders open as tabs, in the order shown, the one on screen among them (desktop). */
  tabs: FolderTab[];
  /** Offer culling in two passes: the photos nobody looked at yet, then the ones set aside. */
  twoPass: boolean;
  /** Keep flags, tags, looks, crops and turns in a `.sift.json` beside the photos too, so another computer
   * opening the same folder finds them (`results.rs`). */
  folderResults: boolean;
  /** Keep culling edits in the local session. Never change source files in this mode. */
  localOnly: boolean;
  /** Sync picks/rejects to `xmp:Label` and tags to `dc:subject` (RAW always writes `.xmp` sidecar). */
  xmpSync: boolean;
  /** Write the stars of a RAW to its `.xmp` only and leave the RAW as it is. */
  rawSidecar: boolean;
  /** Look for a newer release at launch and every few hours, and download it in the background
   * (builds that update themselves). */
  checkUpdates: boolean;
  /** The release the user chose not to be asked about again. */
  skippedUpdate: string | null;
  /** Names of the tags made lately, newest first, offered again in other folders. */
  tagNames: string[];
  /** The program photos are edited in (an `.app` or `.exe`); unset, it is asked for the first time. */
  editor: string | null;
  editors: string[];
  /** Lowercase extension without the dot → previously selected application path. */
  editorByExtension: Record<string, string>;
  /** Hand the editor the RAW of a pair rather than its JPEG. */
  editorRaw: boolean;
  /** Custom card order & field visibility for the right-hand Photo Inspector. */
  inspector: InspectorLayout;
};

const SETTINGS_KEY = "sift.settings";
const MAX_RECENTS = 6;
/** The colours a tag can have; a tag keeps its place in this list. */
export const TAG_COLORS = ["#ff453a", "#ff9f0a", "#ffd60a", "#30d158", "#64d2ff", "#0a84ff", "#bf5af2", "#ff6eb4"];
const MAX_TAG_NAME = 40;
const MAX_TAG_NAMES = 12;
const NO_TAGS: string[] = [];
/** The folder is listed again this often to see whether photos came or went; a slow
 * listing (a network share) is repeated less often, so it takes a twentieth of the time at most. */
const WATCH_MS = 4000;
/** A file written less than this long ago is looked at again, in case it was still being copied. */
const UNSETTLED_MS = 15000;
/** Progress is written this long after the last change. */
const SAVE_DELAY_MS = 250;
/** A folder opened is shown once what it is sorted and stacked by has been read, so the grid is laid out once;
 * a folder that takes, or by the pace of its first photos will take, longer than this to read is shown before,
 * and laid out again once at the end. */
/** Show the grid quickly instead of staring at a spinner on large/NAS folders while briefs stream in. */
const LAYOUT_PATIENCE_MS = 900;
/** Files asked about in one call while a folder is read, between which the count on screen moves on. */
const BRIEF_BATCH = 120;
/** Wait briefly after opening a cached folder before background XMP re-checks so visible thumbnails go first. */
const BG_XMP_REFRESH_DELAY_MS = 2500;
/** The update check waits this long after launch, so reopening the last folder goes first. */
const UPDATE_CHECK_DELAY_MS = 3000;
/** While the app stays open, updates are looked for again this often. */
const UPDATE_CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const NO_UPDATE: UpdateState = { phase: "idle", offer: null, progress: null, error: null };

const defaults: Settings = {
  lang: "auto",
  theme: "auto",
  gridAspect: "fit",
  keepSelectionOnFilter: true,
  libInspector: false,
  pair: true,
  preferRaw: false,
  folderView: "tree",
  stacks: true,
  stackTimelapse: true,
  stackSeries: true,
  liveHeif: false,
  liveRaw: false,
  autoDevelop: true,
  autoAdvance: false,
  sidebar: true,
  sidebarWidth: 232,
  filmstrip: true,
  infoPinned: true,
  clipping: false,
  showHdr: true,
  level: false,
  focusPoints: true,
  cropRatios: [],
  wheel: null,
  doubleClick: "zoom",
  upscale: false,
  slideshowSeconds: 3,
  thumb: 184,
  fileNames: false,
  wallTile: 230,
  lookMeta: {},
  lookGroups: [],
  lookSort: "name",
  sortBy: "name",
  sortDesc: false,
  ...loadKeySettings({}),
  copyAsFiles: false,
  copyIncludeOriginals: false,
  copyPair: false,
  copyLive: false,
  copyXmp: false,
  onboarded: false,
  recents: [],
  tabs: [],
  twoPass: true,
  folderResults: true,
  localOnly: false,
  xmpSync: true,
  rawSidecar: false,
  checkUpdates: true,
  skippedUpdate: null,
  tagNames: [],
  editor: null,
  editors: [],
  editorByExtension: {},
  editorRaw: true,
  inspector: DEFAULT_INSPECTOR_LAYOUT,
};

function loadSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    // Up to 0.4.2 the wheel either zoomed or did not. Up to 0.13.1 the photos of subfolders were listed
    // with the folder's own or not at all (`subfolders`); every folder now opens as a tree.
    const { wheelZoom, subfolders: _subfolders, ...rest } = saved;
    const wheel = typeof wheelZoom === "boolean" ? (wheelZoom ? "zoom" : "pan") : null;
    const sidebarWidth = typeof rest.sidebarWidth === "number" ? Math.max(180, Math.min(360, Math.round(rest.sidebarWidth))) : defaults.sidebarWidth;
    const inspector = normalizeInspectorLayout(rest.inspector);
    const loaded: Settings = {
      ...defaults, wheel, ...rest, lang: languageSetting(saved.lang), sidebarWidth, inspector, ...loadKeySettings(saved),
      copyAsFiles: saved.copyAsFiles === true,
      copyIncludeOriginals: saved.copyIncludeOriginals === true, copyPair: saved.copyPair === true,
      copyLive: saved.copyLive === true, copyXmp: saved.copyXmp === true,
    };
    // Through 0.19.0 the same preference controlled all three kinds of sequence.
    if (typeof saved.stackSeries !== "boolean") loaded.stackSeries = loaded.stacks;
    // Time-lapses previously shared the burst switch. Keep the user's choice on upgrade.
    if (typeof saved.stackTimelapse !== "boolean") loaded.stackTimelapse = loaded.stacks;
    Object.assign(loaded, normalizeEditors(loaded));
    applyTheme(loaded.theme);
    return loaded;
  } catch {
    applyTheme(defaults.theme);
    return defaults;
  }
}

type Toast = { id: number; text: string };
export type HudTone = "neutral" | "pick" | "reject" | "gold" | "tint";
export type HudEvent = { id: number; icon?: string; label: string; tone?: HudTone; stars?: number };

export type Recipe = { name: string; id: string; looks: string | null; exposures: number; curves: string | null; crops: CropBox | null; turns: number };
export type RecipeField = Exclude<keyof Recipe, "id" | "name">;
type State = {
  viewed: Set<string>;
  later: Record<string, number>;
  syncState: "saving" | "saved" | "resultsPending" | "sessionFailed";
  retrySession: () => void;
  noteShown: (id: string) => void;
  defer: (ids: string[]) => void;
  startPass: (pass: Pass) => void;
  resumeReview: (ids: string[], index: number) => void;
  applyLibraryFilters: (patch: Partial<Pick<State, "filter"|"starFilter"|"hdrOnly"|"typeFilter"|"cameraFilter"|"lensFilter"|"focalFilter"|"tagFilter"|"query">>) => void;
  recipe: Recipe | null;
  recipeTargets: string[];
  copyEdits: (id: string) => void;
  pasteEdits: (ids: string[]) => void;
  applyRecipe: (fields: RecipeField[]) => void;
  info: AppInfo | null;
  settings: Settings;
  folder: string | null;
  /** The photos of the folders inside `folder` are listed too (everywhere but on phones). */
  deep: boolean;
  /** The folder is browsed as a tree: `subfolder` is then never `null` but the folder shown. */
  tree: boolean;
  /** Only the photos of this folder inside `folder` are shown ("" is `folder` itself); `null` shows all. */
  subfolder: string | null;
  /** The way through the folders of each folder opened, for as long as it stays open. */
  trails: Record<string, Trail>;
  /** Returning to a folder or tab restores the position where the grid was left. */
  returned: boolean;
  gridSpot: () => GridSpot | undefined;
  rememberGridSpot: (spot: GridSpot) => void;
  items: Item[];
  /** O(1) lookup index kept in lockstep with `items`. */
  itemById: Map<string, Item>;
  loading: boolean;
  /** While a folder is opened: how many of its photos have been read. */
  reading: { done: number; total: number } | null;
  ratings: Record<string, number>;
  localRatings: Record<string, number>;
  failedRatings: Record<string, number>;
  pendingRatings: number;
  retryRatings: () => Promise<void>;
  publishRatings: () => Promise<void>;
  undoEdit: () => void;
  redoEdit: () => void;
  /** Capture time of each photo ("YYYY-MM-DD HH:MM:SS"), where the file records one. */
  dates: Record<string, string>;
  /** Camera (as in `cameras`) -> seconds its clock was behind the others in this folder; for sorting only. */
  clocks: Record<string, number>;
  /** The HDR photos, and what kind of HDR each is. */
  hdr: Record<string, Hdr>;
  /** Camera body name per photo id, for EXIF sidebar filtering (disambiguated by serial when multiple identical bodies exist). */
  cameras: Record<string, string>;
  /** Undisambiguated camera body name per photo id. */
  rawCameras: Record<string, string>;
  /** Body serial number per photo id, used to distinguish multiple identical bodies in one shoot. */
  serials: Record<string, string>;
  /** Lens model name per photo id, for EXIF sidebar filtering. */
  lenses: Record<string, string>;
  /** Focal length (mm) per photo id, for EXIF sidebar filtering. */
  focals: Record<string, number>;
  gridExif: Record<string, Pick<Brief, "iso" | "aperture" | "shutter">>;
  /** File name (below a subfolder: its path from the opened folder) -> 1 picked, -1 rejected. Every file of a shot carries the flag. */
  flags: Record<string, number>;
  metas: Record<string, Meta>;
  /** On-demand RAW linear sensor clipping diagnostics per photo id. */
  rawClip: Record<string, RawClipStats | "loading" | "error">;
  /** File name -> look chosen for that photo; saved with the folder's progress. */
  looks: Record<string, string>;
  /** File name -> saved RAW exposure compensation in EV (-5..+5); saved with the folder's progress and used on export. */
  exposures: Record<string, number>;
  /** File name -> saved tone curve (`x,y,x,y,…`, see `curve.ts`); saved with the folder's progress and used on export. */
  curves: Record<string, string>;
  /** File name -> confirmed crop; saved with the folder's progress and used on export. */
  crops: Record<string, CropBox>;
  /** File name -> quarter turns clockwise the photo was given (absent: as the camera says); saved with the
   * folder's progress and used on export. */
  turns: Record<string, number>;
  /** Looks imported into the app. */
  library: LookInfo[];
  /** The tags of this folder, in the order they were made; saved with its progress. */
  tags: Tag[];
  /** File name -> ids of the tags the photo carries. Every file of a shot carries them. */
  tagged: Record<string, string[]>;
  /** The order the photos were arranged in by hand, by the name of one of their files ([shotKey]); saved with
   * the folder's progress. Photos not in it come after the rest, by name. */
  order: string[];
  /** Only photos with one of these tags are shown; empty shows all. */
  tagFilter: string[];
  filter: FlagFilter;
  /** Exact star ratings to show (0 = unrated, 1..5); empty shows every rating. */
  starFilter: number[];
  /** Only HDR photos are shown. */
  hdrOnly: boolean;
  /** EXIF quick filters in the library sidebar. */
  cameraFilter: string | null;
  lensFilter: string | null;
  focalFilter: FocalBand | null;
  typeFilter: TypeFilter;
  /** Instant filename/subfolder search filter in the library grid. */
  query: string;
  /** Bursts and pixel-shift series of the folder, known once every file has been read. */
  stacks: Stack[];
  /** Photo id -> its stack and its place in it. */
  stackOf: Record<string, [number, number]>;
  /** Stacks opened in the grid, by the id of their first photo. */
  expanded: string[];
  /** Grid cells that are selected: a collapsed stack counts as one, by its first frame. */
  selection: string[];
  /** Individual photos temporarily hidden by filters. Never a target of a grid action. */
  hiddenSelection: string[];
  cursor: string | null;
  /** Ids shown in the viewer, frozen when it opens so marking never reshuffles them.
   * `compare` holds the photos it opened comparing, if it did. */
  viewer: { ids: string[]; index: number; compare?: string[]; pass?: Pass } | null;
  sheet: SheetName | null;
  settingsTab: SettingsTab;
  /** The photos the delete sheet is asking about. */
  doomed: DeleteRequest | null;
  /** The locked photos the unlock sheet is asking about. */
  unlocking: { ids: string[]; busy?: boolean } | null;
  toast: Toast | null;
  /** Something that did not work; it stays longer, and no other notice takes its place. */
  alert: Toast | null;
  hud: HudEvent | null;
  paletteOpen: boolean;
  update: UpdateState;
  /** The last photos renamed in this folder, and the files that moved for them, for taking it back. */
  renamed: { count: number; moves: [string, string][] } | null;

  init: () => Promise<void>;
  setSettings: (patch: Partial<Settings>) => void;
  /** Opens a folder; with `file` (a path in it) straight into the viewer on that photo. */
  openFolder: (path: string, file?: string) => Promise<void>;
  /** Opens what the system or the user handed over: a folder, or a photo in the viewer among the rest of its folder. */
  openPath: (path: string) => Promise<void>;
  /** The same for several at once: every folder among them gets a tab, and the first is shown. */
  openPaths: (paths: string[]) => Promise<void>;
  /** Closes a folder's tab; when it is the one on screen, the tab beside it is shown, or the welcome screen after the last. */
  closeTab: (path: string) => void;
  /** Leaves only this folder's tab. */
  closeOtherTabs: (path: string) => void;
  /** Goes to the tab `by` places on, around the ends. */
  stepTab: (by: number) => void;
  /** Back to the welcome screen; the folder's tab goes with it, the others stay. */
  closeFolder: () => void;
  /** Finish queued metadata writes, the resulting session changes and pending navigation. */
  flushEdits: () => Promise<void>;
  reload: () => Promise<void>;
  /** Lists the folder again: photos that appeared are added, ones that are gone leave the grid and the
   * viewer, and everything else on screen stays as it is. `manual` says what was found even when nothing changed. */
  refresh: (manual?: boolean) => Promise<void>;
  /** Shows a folder of the tree, or in flat mode narrows the grid to one. `passing`: only for a look, which the way
   * back does not go through. */
  setSubfolder: (subfolder: string | null, passing?: boolean) => void;
  /** Goes to the folder shown before (-1) or after (1) this one. Without one before, back goes up, and from the
   * opened folder itself to the welcome screen unless the input (e.g. a mouse side button) forbids closing. */
  stepFolder: (by: -1 | 1, allowClose?: boolean) => void;
  /** Switches between the folder tree and every photo of the subfolders together. */
  setFolderView: (view: FolderView) => void;
  setFilter: (filter: FlagFilter) => void;
  setStarFilter: (stars: number[]) => void;
  toggleStarFilter: (star: number) => void;
  setHdrOnly: (on: boolean) => void;
  setCameraFilter: (camera: string | null) => void;
  setLensFilter: (lens: string | null) => void;
  setFocalFilter: (focal: FocalBand | null) => void;
  setTypeFilter: (type: TypeFilter) => void;
  setQuery: (query: string) => void;
  /** Resets every active grid filter at once. */
  clearFilters: () => void;
  /** Removes one folder from the recent list. */
  removeRecent: (path: string) => void;
  /** Clears the entire recent folder list. */
  clearRecents: () => void;
  /** Sorts the grid. The first time a folder is put in an order of its own, it starts from the order shown. */
  setSort: (by: SortBy) => void;
  /** Moves grid cells (with every frame of a folded stack) in the order of their own to before the cell at
   * `to` of the grid as it is shown; `to` past the last cell moves them to the end. */
  moveCells: (cells: string[], to: number) => void;
  /** Forgets the order of their own the photos were given. */
  clearOrder: () => void;
  /** Two photos of one moment, taken by two cameras: sorts the second camera's photos as if its clock agreed with the first's. */
  alignClocks: (ids: string[]) => void;
  clearClocks: () => void;
  /** Renames photos where they are, by id in the order they are numbered in; says whether it was done. */
  renamePhotos: (ids: string[], rule: Rename) => Promise<boolean>;
  /** Gives the photos renamed last their names back. */
  undoRename: () => Promise<void>;
  select: (ids: string[], cursor?: string | null) => void;
  deselectAll: () => void;
  /** Opens a stack in the grid, or folds it up again. */
  toggleStack: (key: string) => void;
  /** Opens the viewer on a photo, or comparing several (in grid order). */
  openViewer: (id: string, compare?: string[]) => void;
  closeViewer: () => void;
  setViewerIndex: (index: number) => void;
  rate: (ids: string[], rating: number) => Promise<void>;
  flag: (ids: string[], value: number) => void;
  /** Deletes photos, by id. One goes into the system's trash at once; several are asked about first (`ask`
   * says so either way), and so is everything where there is no trash to take it back out of. */
  deletePhotos: (ids: string[], ask?: boolean) => void;
  /** Deletes what the delete sheet asked about. */
  confirmDelete: () => Promise<void>;
  cancelDelete: () => void;
  /** Asks about unlocking the locked ones of these photos, by id. */
  unlockPhotos: (ids: string[]) => void;
  /** Unlocks what the unlock sheet asked about. */
  confirmUnlock: () => Promise<void>;
  cancelUnlock: () => void;
  /** Makes a tag, or finds the one of that name; resolves to its id, `null` for a name with nothing in it. */
  addTag: (name: string) => string | null;
  /** False when the name is empty or another tag has it. */
  renameTag: (id: string, name: string) => boolean;
  /** Gives a tag the next colour. */
  recolorTag: (id: string) => void;
  /** Deletes a tag and takes it off every photo. */
  removeTag: (id: string) => void;
  /** Puts a tag on photos or takes it off; left open, it goes on unless all of them have it. Says which it did. */
  tag: (ids: string[], tagId: string, on?: boolean) => boolean;
  setTagFilter: (tagFilter: string[]) => void;
  /** Assigns a look to photos; `null` goes back to the photo as shot. */
  setLook: (ids: string[], look: string | null) => void;
  /** Saves RAW exposure compensation in EV (-5..+5) for photos; `0` resets to as shot. */
  setExposure: (ids: string[], ev: number) => void;
  /** Saves a tone curve for photos; `null` (or the straight line) takes it off. */
  setCurve: (ids: string[], curve: string | null) => void;
  setLibrary: (library: LookInfo[]) => void;
  /** Confirms a crop for photos; `null` restores the full frame. */
  setCrop: (ids: string[], crop: CropBox | null) => void;
  /** Turns photos by quarter turns (clockwise for positive `by`); their crops turn with them. */
  turn: (ids: string[], by: number) => void;
  loadMeta: (id: string) => Promise<Meta | null>;
  checkRawClip: (id: string) => Promise<void>;
  setSheet: (sheet: SheetName | null) => void;
  openSettings: (tab?: SettingsTab) => void;
  setPaletteOpen: (open: boolean) => void;
  notify: (text: string) => void;
  dismissAlert: () => void;
  /** Keeps the alert up while it is being read. */
  holdAlert: (held: boolean) => void;
  flashHud: (event: Omit<HudEvent, "id">) => void;
  /** Saves photos to the system photo library (iOS), Live Photos as Live Photos. */
  saveToPhotos: (items: Item[]) => Promise<void>;
  /** Looks for a newer release, and with automatic updates on downloads it in the background. A check
   * made by itself asks nothing about a skipped release and keeps quiet when it fails; one the user
   * asked for (`manual`) always shows what it found. */
  checkUpdate: (manual?: boolean) => Promise<void>;
  /** Downloads the release on offer; once done it is offered with a restart, or put in place on quitting. */
  downloadUpdate: () => Promise<void>;
  /** Puts the release on offer in place, downloading it first if need be; the app restarts. */
  installUpdate: () => Promise<void>;
  /** The update sheet was put aside: a download goes on without restarting at the end. */
  updateLater: () => void;
  cancelUpdate: () => void;
  /** Stops asking about the release on offer, and drops it if it was downloaded. */
  skipUpdate: () => void;
};

export function folderName(path: string): string {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
}

/** The confirmed crop of a shot, if any. */
export function cropOf(crops: Record<string, CropBox>, item: Item): CropBox | null {
  for (const key of keysOf(item)) {
    const c = crops[key];
    if (c) return c;
  }
  return null;
}

/** How many quarter turns clockwise a shot was given, 0 to 3. */
export function turnOf(turns: Record<string, number>, item: Item): number {
  for (const key of keysOf(item)) {
    const q = turns[key];
    if (q) return quarter(q);
  }
  return 0;
}

/** The look chosen for a shot, if any. */
export function lookOf(looks: Record<string, string>, item: Item): string | null {
  for (const key of keysOf(item)) {
    const l = looks[key];
    if (l) return l;
  }
  return null;
}

/** The saved exposure compensation (EV) for a shot, or 0 if untouched. */
export function exposureOf(exposures: Record<string, number>, item: Item): number {
  for (const key of keysOf(item)) {
    const ev = exposures[key];
    if (typeof ev === "number" && Number.isFinite(ev) && Math.abs(ev) >= 0.05) return Math.round(ev * 10) / 10;
  }
  return 0;
}

/** The saved tone curve of a shot (`x,y,x,y,…`), or null. */
export function curveOf(curves: Record<string, string>, item: Item): string | null {
  for (const key of keysOf(item)) {
    const c = curves[key];
    if (c) return c;
  }
  return null;
}

/** The flag of a shot: any of its files may carry it. */
export function flagOf(flags: Record<string, number>, item: Item): number {
  for (const key of keysOf(item)) {
    const f = flags[key];
    if (f) return f;
  }
  return 0;
}

/** The tags a shot carries, by id: any of its files may hold them. */
export function tagsOf(tagged: Record<string, string[]>, item: Item): string[] {
  for (const key of keysOf(item)) {
    const ids = tagged[key];
    if (ids?.length) return ids;
  }
  return NO_TAGS;
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** A tag's name as it is kept: one line, no spaces around it, short enough for a file name. */
const tagName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, MAX_TAG_NAME).trim();

const two = (n: number) => String(n).padStart(2, "0");

/** When a photo was taken, as sortable text, by the clock the folder's cameras were brought to; the file's own
 * date stands in when it records none. */
function takenAt({ dates, clocks, cameras }: Pick<Shown, "dates" | "clocks" | "cameras">, item: Item): string {
  const known = dates[item.id];
  if (known) return shifted(known, clocks?.[cameras?.[item.id] ?? ""] ?? 0);
  const d = new Date(item.mtime);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** One cell of the grid: a photo, or a folded stack of them. */
export type Entry = {
  /** What selection and the cursor go by: the first frame shown. */
  id: string;
  /** The frame that stands for the stack. */
  item: Item;
  /** Every frame the cell covers, in shooting order. */
  members: Item[];
  /** Set when the photo belongs to a stack with more than one frame on show.
   * `index` is its place among them (from 1) once the stack is opened. */
  stack: { key: string; kind: StackKind; index: number; total: number; open: boolean } | null;
};

type Shown = Pick<State, "items" | "filter" | "starFilter" | "hdr" | "hdrOnly" | "flags" | "ratings" | "dates" | "stacks" | "stackOf" | "expanded" | "tagged" | "tagFilter" | "order"> & {
  viewed?: Set<string>;
  later?: Record<string, number>;
  clocks?: Record<string, number>;
  subfolder?: string | null;
  query?: string;
  cameras?: Record<string, string>;
  lenses?: Record<string, string>;
  focals?: Record<string, number>;
  cameraFilter?: string | null;
  lensFilter?: string | null;
  focalFilter?: FocalBand | null;
  typeFilter?: TypeFilter;
  settings: Pick<Settings, "sortBy" | "sortDesc" | "stacks" | "stackTimelapse" | "stackSeries">;
};

export function stackEnabled(kind: StackKind, settings: Pick<Settings, "stacks" | "stackTimelapse" | "stackSeries">): boolean {
  if (kind === "burst") return settings.stacks;
  if (kind === "timelapse") return settings.stackTimelapse;
  return settings.stackSeries;
}

function stacking(s: Shown): boolean {
  return s.stacks.length > 0 && (s.settings.stacks || s.settings.stackTimelapse || s.settings.stackSeries);
}

/** The frame a folded stack shows: a pick, else the best rated, else the first that is not rejected. */
function coverOf(members: Item[], s: Pick<State, "flags" | "ratings">): Item {
  const picked = members.find((m) => flagOf(s.flags, m) === 1);
  if (picked) return picked;
  let best: Item | null = null;
  for (const m of members) if ((s.ratings[m.id] || 0) > (best ? s.ratings[best.id] || 0 : 0)) best = m;
  return best ?? members.find((m) => flagOf(s.flags, m) !== -1) ?? members[0];
}

/** Distinguishes multiple identical camera models in the same folder using the last 4 chars of body serial. */
function disambiguateCameras(rawCameras: Record<string, string>, serials: Record<string, string>): Record<string, string> {
  const byModel = new Map<string, Set<string>>();
  for (const [id, cam] of Object.entries(rawCameras)) {
    const sn = serials[id];
    if (!sn) continue;
    let set = byModel.get(cam);
    if (!set) {
      set = new Set();
      byModel.set(cam, set);
    }
    set.add(sn);
  }
  const multi = new Set<string>();
  for (const [cam, set] of byModel) {
    if (set.size >= 2) multi.add(cam);
  }
  if (!multi.size) return rawCameras;
  const out: Record<string, string> = {};
  for (const [id, cam] of Object.entries(rawCameras)) {
    const sn = serials[id];
    out[id] = multi.has(cam) && sn ? `${cam} · #${sn.slice(-4)}` : cam;
  }
  return out;
}

/** A pending frame is independent of the photographer's flags and portable XMP. */
export function passOf(s: Pick<Shown, "ratings" | "flags" | "later" | "viewed">, it: Item): Pass | "decided" {
  const keys = keysOf(it);
  if (s.later && keys.some((k) => s.later![k])) return "later";
  if (flagOf(s.flags, it) || s.ratings[it.id]) return "decided";
  return s.viewed && keys.some((k) => s.viewed!.has(k)) ? "later" : "unseen";
}

/** Shared by the grid and the pass counters, without sorting or folding. */
export function matching(s: Omit<Shown, "settings">): Item[] {
  const q = s.query?.trim().toLowerCase() ?? "";
  const byFlag = s.filter === "picked" || s.filter === "rejected" || s.filter === "unflagged";
  return s.items.filter((it) => {
    if (s.subfolder != null && it.dir !== s.subfolder) return false;
    if (q && !it.name.toLowerCase().includes(q) && !it.dir.toLowerCase().includes(q) && !it.paths.some((path) => fileName(path).toLowerCase().includes(q))) return false;
    const flag = byFlag ? flagOf(s.flags, it) : 0;
    if ((s.filter === "unseen" || s.filter === "later") && passOf(s, it) !== s.filter) return false;
    if (s.filter === "picked" && flag !== 1) return false;
    if (s.filter === "rejected" && flag !== -1) return false;
    if (s.filter === "unflagged" && flag !== 0) return false;
    if (s.tagFilter.length && !tagsOf(s.tagged, it).some((id) => s.tagFilter.includes(id))) return false;
    if (s.hdrOnly && !s.hdr[it.id]) return false;
    if (s.typeFilter === "raw" && !it.raw) return false;
    if (s.typeFilter === "jpg" && it.raw) return false;
    if (s.typeFilter === "live" && !it.live) return false;
    if (s.typeFilter === "locked" && !it.locked) return false;
    if (s.cameraFilter && s.cameras?.[it.id] !== s.cameraFilter) return false;
    if (s.lensFilter && s.lenses?.[it.id] !== s.lensFilter) return false;
    if (s.focalFilter && focalBandOf(s.focals?.[it.id]) !== s.focalFilter) return false;
    const stars = s.ratings[it.id] || 0;
    return s.starFilter.length === 0 || s.starFilter.includes(stars);
  });
}

/** All that decides what the grid looks like now: marking photos leaves it as it is unless it is narrowed,
 * sorted or stacked by that mark. */
function layoutOf(s: Shown): unknown[] {
  const { sortBy, sortDesc, stacks, stackTimelapse, stackSeries } = s.settings;
  const folded = stacking(s);
  const byPass = s.filter === "unseen" || s.filter === "later";
  return [
    s.items, s.filter, s.starFilter, s.hdrOnly, s.tagFilter, s.subfolder, s.query, s.cameraFilter, s.lensFilter, s.focalFilter, s.typeFilter,
    sortBy, sortDesc, stacks, stackTimelapse, stackSeries, s.stacks, s.stackOf, s.expanded,
    folded || s.filter !== "all" ? s.flags : null,
    folded || byPass || s.starFilter.length || sortBy === "rating" ? s.ratings : null,
    byPass ? s.later : null,
    // It grows in place while photos are turned.
    byPass ? s.viewed : null, byPass ? s.viewed?.size : 0,
    s.hdrOnly ? s.hdr : null,
    s.tagFilter.length ? s.tagged : null,
    s.cameraFilter || (sortBy === "time" && Object.keys(s.clocks ?? {}).length) ? s.cameras : null,
    s.lensFilter ? s.lenses : null,
    s.focalFilter ? s.focals : null,
    sortBy === "time" ? s.dates : null,
    sortBy === "time" ? s.clocks : null,
    sortBy === "custom" ? s.order : null,
  ];
}
/** The grids laid out last, with what they were laid out from: one mark asks for the same grid several times over. */
const laidOut: { from: unknown[]; entries: Entry[] }[] = [];

/** The cells of the grid: the photos that pass the filters, stacks folded, in the chosen order. Not to be changed. */
export function visibleEntries(s: Shown): Entry[] {
  const from = layoutOf(s);
  const at = laidOut.findIndex((kept) => kept.from.every((v, i) => v === from[i]));
  const kept = at < 0 ? { from, entries: layOut(s) } : laidOut.splice(at, 1)[0];
  laidOut.unshift(kept);
  laidOut.length = Math.min(laidOut.length, 3);
  return kept.entries;
}

function layOut(s: Shown): Entry[] {
  const shown = matching(s);
  const single = (it: Item): Entry => ({ id: it.id, item: it, members: [it], stack: null });
  let entries: Entry[];
  if (!stacking(s)) entries = shown.map(single);
  else {
    // A stack is as large as the number of its frames that pass the filters.
    const frames = new Map<number, Item[]>();
    for (const it of shown) {
      const at = s.stackOf[it.id];
      if (!at || !stackEnabled(s.stacks[at[0]].kind, s.settings)) continue;
      const list = frames.get(at[0]);
      if (list) list.push(it);
      else frames.set(at[0], [it]);
    }
    const open = new Set(s.expanded);
    const placed = new Set<number>();
    entries = [];
    for (const it of shown) {
      const at = s.stackOf[it.id];
      const members = at && frames.get(at[0]);
      if (!at || !members || members.length < 2) {
        entries.push(single(it));
        continue;
      }
      // The whole stack goes where the first of its frames is.
      if (placed.has(at[0])) continue;
      placed.add(at[0]);
      members.sort((x, y) => s.stackOf[x.id][1] - s.stackOf[y.id][1]);
      const { kind, ids } = s.stacks[at[0]];
      const stack = { key: ids[0], kind, total: members.length };
      if (open.has(stack.key)) members.forEach((m, i) => entries.push({ ...single(m), stack: { ...stack, index: i + 1, open: true } }));
      else entries.push({ id: members[0].id, item: coverOf(members, s), members, stack: { ...stack, index: 0, open: false } });
    }
  }
  const { sortBy, sortDesc } = s.settings;
  if (sortBy === "name") return sortDesc ? entries.reverse() : entries;
  if (sortBy === "custom") {
    // A stack goes where the first of its frames was put; dragging is always into the order shown, so it has no reverse.
    const rank = rankOf(s.order);
    return entries
      .map((e) => ({ e, k: Math.min(...e.members.map(rank)) }))
      .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
      .map((x) => x.e);
  }
  const key: (it: Item) => string | number =
    sortBy === "time" ? (it) => takenAt(s, it) : sortBy === "rating" ? (it) => s.ratings[it.id] || 0 : (it) => it.size;
  const sign = sortDesc ? -1 : 1;
  // Array.sort is stable, so equal photos stay in name order either way.
  return entries
    .map((e) => ({ e, k: key(e.item) }))
    .sort((a, b) => (a.k < b.k ? -sign : a.k > b.k ? sign : 0))
    .map((x) => x.e);
}

/** A photo's place in an order of its own, by any of its files; one that is not in it comes last. */
function rankOf(order: string[]): (it: Item) => number {
  const at = new Map(order.map((key, i) => [key, i]));
  return (it) => keysOf(it).reduce((best, key) => Math.min(best, at.get(key) ?? Infinity), Infinity);
}

/** Every photo of the folder in the order shown, whatever the filters hide and with stacks open. */
function allInOrder(s: State): Item[] {
  return visibleItems({ ...s, filter: "all", starFilter: [], hdrOnly: false, tagFilter: [], subfolder: null, query: "", cameraFilter: null, lensFilter: null, focalFilter: null, typeFilter: "all", settings: { ...s.settings, stacks: false, stackTimelapse: false, stackSeries: false } });
}

/** Every photo that passes the filters, in grid order; the frames of a stack stay together. Scans arrive sorted by name. */
export function visibleItems(s: Shown): Item[] {
  return visibleEntries(s).flatMap((e) => e.members);
}

// Several tools ask about the same selection on every scroll. Reuse the index until the grid changes.
const gridIndex = new WeakMap<Entry[], Map<string, Entry>>();

/** The photos behind grid cells: a folded stack stands for all its frames. */
export function framesOf(entries: Entry[], ids: string[]): Item[] {
  if (!ids.length) return [];
  let by = gridIndex.get(entries);
  if (!by) {
    by = new Map(entries.map((e) => [e.id, e]));
    gridIndex.set(entries, by);
  }
  return ids.flatMap((id) => by.get(id)?.members ?? []);
}

/** Resolve the old cells before a display change can give their IDs a different meaning. */
function selectedFrames(s: State): string[] {
  return s.selection.length && stacking(s)
    ? framesOf(visibleEntries(s), s.selection).map((m) => m.id) : s.selection;
}

/** `now` with `patch` put in (`null` takes a key out), where a key is still as it was in `was`. */
function patched<T>(now: Record<string, T>, patch: Record<string, T | null> | undefined, was: Record<string, T> = now): Record<string, T> {
  if (!patch) return now;
  const next = { ...now };
  for (const [key, value] of Object.entries(patch)) {
    if (JSON.stringify(now[key] ?? null) !== JSON.stringify(was[key] ?? null)) continue;
    if (value == null) delete next[key];
    else next[key] = value;
  }
  return next;
}

const marks = (names: string[] = []): Record<string, 1> => Object.fromEntries(names.map((name) => [name, 1]));

/** `tags` with those added or recoloured elsewhere. */
function withTags(tags: Tag[], changed: Tag[] | undefined): Tag[] {
  let out = tags;
  for (const tag of changed ?? []) out = out.some((t) => t.id === tag.id) ? out.map((t) => (t.id === tag.id ? tag : t)) : [...out, tag];
  return out;
}

/** Edits a control holds back for a moment (a slider being dragged); called to hand them over before Sift closes. */
export const unsettledEdits = new Set<() => void>();

let toastSeq = 0;
let alertTimer: ReturnType<typeof setTimeout> | undefined;
/** Long enough to read twice. */
const ALERT_MS = 12000;
let hudSeq = 0;
let hudTimer: ReturnType<typeof setTimeout> | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** An update was found while another sheet was open; it is offered when that one closes. */
let offerWaiting = false;

type Get = () => State;

/** Shows the update sheet, without taking the place of a sheet in use other than Settings. */
function offerUpdate(get: Get) {
  const { sheet } = get();
  if (!sheet || sheet === "settings") get().setSheet("update");
  else offerWaiting = sheet !== "update";
}

const pendingMeta = new Map<string, Promise<Meta | null>>();
/** The first reading of the folder that is open, while it runs. */
let reading: Promise<void> | null = null;
/** What the listing of the open folder looked like when its photos were last read. `unsettled`: a file
 * was written moments before, so it may still be growing (a copy in progress) and is looked at again. */
let seen: { folder: string; deep: boolean; stamp: string; unsettled: boolean } | null = null;
let nextWatch = 0;
let watching = false;
/** Refreshes run one after the other: the second finds what the first has already picked up. */
let refreshing: Promise<void> = Promise.resolve();
/** XMP metadata writes (ratings, pick/reject labels, tag subjects) are serialized in one queue
 * so concurrent actions on the same photo never race on the file or its `.xmp` sidecar. */
let metadataWrites: Promise<unknown> = Promise.resolve();
/** Photos whose flag or tags were explicitly edited in the current session, so background brief
 * refreshes do not re-import stale values from disk before XMP writes finish. */
const flagTouched = new Set<string>();
const tagTouched = new Set<string>();
const indexOf = (items: Item[]): Map<string, Item> => new Map(items.map((it) => [it.id, it]));
/** A file changed this recently may not be whole yet. A share's clock can run ahead, hence both ways. */
const unsettled = (items: Item[]) => items.some((it) => Math.abs(Date.now() - it.mtime) < UNSETTLED_MS);

export const useStore = create<State>((set, get) => {
  /** The photo being looked at, by the name its flags are kept under, which survives re-scans. */
  const position = (): string | null => {
    const { viewer, cursor, itemById } = get();
    const id = viewer ? viewer.ids[viewer.index] : cursor;
    const item = id ? itemById.get(id) : undefined;
    return item ? shotKey(item.dir, item.id) : null;
  };

  // Snapshot the payload when queued. A later local-only edit must never leak
  // into an older XMP job, even across a quick off/on toggle.
  let syncGeneration = 0;
  const queueXmp = (edits: XmpEdit[]) => {
    const shots = edits.filter((e) => e.paths.length);
    if (!shots.length) return;
    const generation = syncGeneration;
    metadataWrites = metadataWrites.then(async () => {
      const { localOnly, xmpSync } = get().settings;
      if (generation !== syncGeneration || localOnly || !xmpSync) return;
      if (await api.syncXmp(shots)) throw new Error();
    }).catch(() => get().notify("xmpFailed"));
  };
  const syncFlagXmp = (ids: string[], value: number) => {
    const { settings, itemById } = get();
    if (settings.localOnly || !settings.xmpSync) return;
    queueXmp(ids.map((id) => ({ paths: itemById.get(id)?.paths ?? [], flag: value })));
  };
  const syncTagsXmp = (ids: string[]) => {
    const { settings, itemById, tags, tagged } = get();
    if (settings.localOnly || !settings.xmpSync) return;
    const byTagId = new Map(tags.map((t) => [t.id, t.name]));
    queueXmp(ids.flatMap((id) => {
      const item = itemById.get(id);
      return item ? [{ paths: item.paths, tags: tagsOf(tagged, item).map((tid) => byTagId.get(tid)).filter((n): n is string => !!n) }] : [];
    }));
  };

  /** The folders the photos are in, when results are kept beside them; on phones the library is the app's own. */
  const shareResults = () => get().settings.folderResults && !get().settings.localOnly && !get().info?.mobile;
  const resultDirs = (items: Item[]): string[] | null =>
    shareResults() ? [...new Set(items.map((it) => it.dir ?? ""))] : null;

  /** Rebase a remote response onto the UI or a queued save without undoing newer local edits. */
  type Results = Partial<Pick<Session, "flags" | "looks" | "exposures" | "curves" | "crops" | "turns" | "tagged" | "tags" | "order">>;
  const resultsPatch = (s: Results, sent: Results, changes: SessionChanges) => ({
    flags: patched(s.flags ?? {}, changes.flags, sent.flags ?? {}),
    looks: patched(s.looks ?? {}, changes.looks, sent.looks ?? {}),
    exposures: patched(s.exposures ?? {}, changes.exposures, sent.exposures ?? {}),
    curves: patched(s.curves ?? {}, changes.curves, sent.curves ?? {}),
    crops: patched(s.crops ?? {}, changes.crops, sent.crops ?? {}),
    turns: patched(s.turns ?? {}, changes.turns, sent.turns ?? {}),
    tagged: patched(s.tagged ?? {}, changes.tagged, sent.tagged ?? {}),
    tags: withTags(s.tags ?? [], changes.tags),
    ...(changes.order && (s.order ?? []).join("\u0001") === (sent.order ?? []).join("\u0001") ? { order: changes.order } : {}),
  });

  /** The same for the photos looked at and set aside, which a session keeps as lists. */
  const listed = (names: string[] | undefined, was: string[] | undefined, change: Record<string, 1 | null> | undefined) =>
    change ? Object.keys(patched(marks(names), change, marks(was))) : names ?? [];
  const passPatch = (s: Partial<Session>, sent: Partial<Session>, changes: SessionChanges): Partial<Session> =>
    changes.viewed || changes.later
      ? {
          workspace: {
            ...s.workspace,
            viewed: listed(s.workspace?.viewed, sent.workspace?.viewed, changes.viewed),
            later: listed(s.workspace?.later, sent.workspace?.later, changes.later),
          },
        }
      : {};

  const takeResults = (folder: string, sent: Partial<Session>, changes: SessionChanges) => {
    const s = get();
    if (s.folder !== folder || s.loading) return;
    const patch: Partial<State> = resultsPatch(s, sent, changes);
    if (changes.viewed) patch.viewed = new Set(listed([...s.viewed], sent.workspace?.viewed, changes.viewed));
    if (changes.later) {
      const names = listed(Object.keys(s.later), sent.workspace?.later, changes.later);
      patch.later = Object.fromEntries(names.map((name) => [name, s.later[name] ?? 1]));
    }
    applyVisiblePatch(patch);
  };

  // A path alone does not identify a visit. A slow A → B → A switch
  // can finish the first scan after the second one has already painted.
  let visit = 0;
  const currentVisit = (path: string) => {
    const started = visit;
    return () => started === visit && get().folder === path;
  };

  /** Lists `folder` the way the settings say, with the folders inside it. */
  const scanFolder = async (folder: string): Promise<{ items: Item[]; deep: boolean }> => {
    const current = currentVisit(folder);
    const { pair, preferRaw } = get().settings;
    // On phones the folders inside the library are the albums, each opened on its own.
    const deep = !get().info?.mobile;
    const items = await api.scanFolder(folder, pair, preferRaw, deep);
    if (!current()) return { items, deep };
    // Record the folder's baseline stamp asynchronously so opening a NAS folder never waits
    // for a second full directory listing before showing the grid.
    seen = { folder, deep, stamp: "", unsettled: unsettled(items) };
    void api.folderChanges(folder, deep, shareResults()).then(
      (c) => {
        if (current() && seen && seen.folder === folder && seen.deep === deep) seen.stamp = c.stamp;
      },
      () => {},
    );
    return { items, deep };
  };

  /** Whether a folder listed with `deep` is browsed as a tree. */
  const treeFor = (deep: boolean) => deep && get().settings.folderView === "tree";
  /** The folder to show of `items` when `wanted` was: in a tree the nearest one still there, else
   * `wanted` while some photo is in it. */
  const folderFor = (items: Item[], wanted: string | null | undefined, tree: boolean): string | null =>
    tree ? nearestFolder(items, wanted ?? "") : wanted != null && items.some((it) => it.dir === wanted) ? wanted : null;

  /** Looks whether photos came or went, and picks the changes up. */
  const watch = async () => {
    const { folder, deep, loading } = get();
    if (!folder || loading || watching || document.hidden || Date.now() < nextWatch) return;
    const current = currentVisit(folder);
    watching = true;
    try {
      const began = Date.now();
      const { stamp, results } = await api.folderChanges(folder, deep, shareResults());
      if (!current()) return;
      nextWatch = Date.now() + Math.max(WATCH_MS, (Date.now() - began) * 20);
      if (results) saveNow();
      const known = seen && seen.folder === folder && seen.deep === deep ? seen.stamp : null;
      if (known === "") {
        if (seen && seen.folder === folder && seen.deep === deep) seen.stamp = stamp;
      } else if (get().folder === folder && (stamp !== known || seen?.unsettled)) {
        await get().refresh();
      }
    } catch {
      nextWatch = Date.now() + WATCH_MS;
    } finally {
      watching = false;
    }
  };

  // One in-flight request and at most one more snapshot per folder. A slow
  // first sync can finish after the grid (and its first autosave) is ready.
  // Merge its answer into the queued snapshot before letting that one write.
  type Snapshot = { session: Partial<Session>; dirs: string[] | null; settle?: boolean };
  type Saves = { done: Promise<void>; next?: Snapshot; failed?: boolean };
  const saving = new Map<string, Saves>();
  // The active grid is replaced on navigation. Keep only failed local
  // snapshots until they can be persisted or the user explicitly quits.
  const unsaved = new Map<string, Snapshot>();
  let retry: ReturnType<typeof setTimeout> | undefined;
  let warned = "";
  const persist = (folder: string, first: Snapshot, onFirst?: (changes: SessionChanges) => void) => {
    const active = saving.get(folder);
    if (active) {
      active.next = { ...first, settle: first.settle || active.next?.settle };
      return active.done;
    }
    if (get().folder === folder) set({ syncState: "saving" });
    const queue: Saves = { done: Promise.resolve() };
    saving.set(folder, queue);
    queue.done = (async () => {
      try {
        let request: Snapshot | undefined = first;
        while (request) {
          const attempt: Snapshot = request;
          const sent: Partial<Session> = attempt.session;
          const changes = await api.saveSession(folder, sent, shareResults() ? request.dirs : null, request.settle).catch(() => undefined);
          queue.failed = changes === undefined || !!changes?.sessionFailed;
          request = queue.next;
          queue.next = undefined;
          if (changes && shareResults() && Object.keys(changes).some((key) => key !== "resultsPending" && key !== "sessionFailed")) {
            if (onFirst) onFirst(changes);
            else takeResults(folder, sent, changes);
            if (request) request.session = { ...request.session, ...resultsPatch(request.session, sent, changes), ...passPatch(request.session, sent, changes) };
          }
          onFirst = undefined;
          if (!queue.failed) {
            unsaved.delete(folder);
          } else if (!request) {
            // A remote merge can succeed despite a local disk error.
            const session = changes && shareResults()
              ? { ...sent, ...resultsPatch(sent, sent, changes), ...passPatch(sent, sent, changes) }
              : sent;
            unsaved.set(folder, { ...attempt, session });
            if (get().folder !== folder) get().notify("sessionFailed");
          }
          if (get().folder !== folder) continue;
          const warning = queue.failed ? "sessionFailed" : changes?.resultsPending && shareResults() ? "resultsPending" : "";
          if (warning && warning !== warned) get().notify(warning);
          warned = warning;
          if (!request && saveTimer === undefined) set({ syncState: warning || "saved" });
          if (!warning) {
            clearTimeout(retry);
            retry = undefined;
          } else if (!retry) {
            retry = setTimeout(() => {
              retry = undefined;
              if (get().folder === folder && (warning === "sessionFailed" || shareResults())) saveNow();
            }, 10000);
          }
        }
      } finally {
        saving.delete(folder);
      }
    })();
    return queue.done;
  };

  let pendingViewer: { folder: string; id: string } | undefined;
  let checkpoint: ReturnType<typeof setTimeout> | undefined;
  let lastSummary = 0;
  const queueKeys = new WeakMap<string[], string[]>();
  const saveNow = (settle = false) => {
    clearTimeout(checkpoint);
    checkpoint = undefined;
    clearTimeout(saveTimer);
    saveTimer = undefined;
    const { folder, flags, looks, exposures, curves, crops, turns, viewer, filter, starFilter, hdrOnly, loading, subfolder, tags, tagged, tagFilter, order } = get();
    if (!folder || loading) return;
    const s = get();
    const key = (id: string) => {
      const item = s.itemById.get(id);
      return item ? shotKey(item.dir, id) : "";
    };
    const selection = selectedFrames(s);
    if (viewer?.pass && !queueKeys.has(viewer.ids)) queueKeys.set(viewer.ids, viewer.ids.map(key));
    const workspace: Session["workspace"] = {
      query: s.query, camera: s.cameraFilter, lens: s.lensFilter, focal: s.focalFilter, type: s.typeFilter,
      viewed: [...s.viewed], later: Object.keys(s.later),
      selected: selection.map(key).filter(Boolean), hidden: s.hiddenSelection.map(key).filter(Boolean),
      expanded: s.expanded.map(key).filter(Boolean),
      ...(viewer?.pass && { pass: { stage: viewer.pass, queue: queueKeys.get(viewer.ids)!, current: key(viewer.ids[viewer.index]) } }),
    };
    // Computing recent-folder statistics must not stall successive flips.
    if (s.settings.recents.includes(folder) && !s.info?.mobile && (!viewer || Date.now() - lastSummary >= 4000)) {
      lastSummary = Date.now();
      let reviewed = 0;
      for (const item of s.items) if (passOf(s, item) !== "unseen") reviewed++;
      rememberSummary(folder, s.items.length, reviewed, s.items[0]);
    }
    const session: Session = { workspace, flags, localRatings: get().localRatings, looks, exposures, curves, crops, turns, cursor: position(), viewer: pendingViewer?.folder === folder || (!!viewer && !(viewer.compare && viewer.compare.length > 4)), filter, starFilter, hdrOnly, subfolder, tags, tagged, tagFilter, order, clocks: s.clocks };
    void persist(folder, { session, dirs: resultDirs(get().items), settle });
  };

  /** Debounce individual edits, but keep checkpointing during continuous navigation. */
  const save = () => {
    pendingViewer = undefined;
    checkpoint ??= setTimeout(() => saveNow(), 2500);
    if (get().folder && get().syncState === "saved") set({ syncState: "saving" });
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveNow(), SAVE_DELAY_MS);
  };

  // Resume follows navigation order, independently of slow saves to previous shares.
  let navigation = Promise.resolve();
  const rememberFolder = (folder: string | null) => {
    navigation = navigation
      .then(() => folder ? api.setLastSession(folder) : api.clearLastSession())
      .catch(() => {
        if (get().folder === folder) get().notify("sessionFailed");
      });
  };

  const leaveCurrent = () => {
    // An EV typed into the viewer can still be on its 300 ms timer.
    unsettledEdits.forEach((settle) => settle());
    lastSummary = 0;
    saveNow(true);
    visit++;
    pendingViewer = undefined;
    clearTimeout(retry);
    retry = undefined;
    warned = "";
    clearHistory();
    flagTouched.clear();
    tagTouched.clear();
  };

  // A tab outlives the grid component when another tab closes to the welcome
  // screen. Keep both positions with the tab, without rendering on each scroll.
  type Position = { cursor?: string | null; spot?: GridSpot };
  const positions = new Map<string, Map<string, Position>>();
  const positionIn = (folder: string, dir: string) => {
    let tab = positions.get(folder);
    if (!tab) positions.set(folder, tab = new Map());
    let entry = tab.get(dir);
    if (!entry) tab.set(dir, entry = {});
    return entry;
  };
  const setTabs = (tabs: FolderTab[]) => {
    get().setSettings({ tabs });
    // A folder closed and opened again starts afresh.
    const open = new Set(tabs.map((tab) => tab.path));
    for (const path of positions.keys()) if (!open.has(path)) positions.delete(path);
    set({ trails: Object.fromEntries(Object.entries(get().trails).filter(([path]) => open.has(path))) });
  };
  /** Gives folders a tab at the end of the row; one that has a tab keeps its place. */
  const addTabs = (paths: string[], peek = false) => {
    const { info, settings: { tabs } } = get();
    if (info?.mobile) return;
    const added = paths.filter((path) => !tabs.some((tab) => tab.path === path)).map((path): FolderTab => (peek ? { path, peek } : { path }));
    const kept = tabs.filter((tab) => !(peek && added.length && tab.peek));
    // Opened as a folder, it is there to stay.
    setTabs([...kept.map((tab) => (!peek && tab.peek && paths.includes(tab.path) ? { path: tab.path } : tab)), ...added]);
  };

  /** The filters of the two passes are not offered while those are switched off. */
  const usableFilter = (filter: FlagFilter): FlagFilter => (!get().settings.twoPass && (filter === "unseen" || filter === "later") ? "all" : filter);

  const flushEdits = async () => {
    unsettledEdits.forEach((settle) => settle());
    for (const [folder, pending] of unsaved) {
      if (folder !== get().folder && !saving.has(folder)) void persist(folder, { ...pending, settle: true });
    }
    // A metadata write may schedule another save when its result is known.
    // Also drain work queued while waiting for the share to respond.
    for (;;) {
      const writes = metadataWrites;
      await writes;
      saveNow(true);
      const nav = navigation;
      const queues = [...saving.values()];
      await Promise.all([nav, ...queues.map((queue) => queue.done)]);
      // A drained queue may have scheduled a retry instead of saving. A
      // pending remote merge is safe when the local retry base was stored.
      if (queues.some((queue) => queue.failed) || (unsaved.size && !saving.size)) throw new Error("sessionFailed");
      if (writes === metadataWrites && nav === navigation && !saving.size && saveTimer === undefined) break;
    }
  };

  /** Puts a downloaded release in place; the app restarts, so progress is written first. */
  const restartIntoUpdate = async (offer: UpdateOffer) => {
    set({ update: { ...NO_UPDATE, phase: "installing", offer } });
    try {
      await flushEdits();
      await api.updateInstall();
    } catch (e) {
      set({ update: { ...NO_UPDATE, phase: "failed", offer, error: String(e) } });
    }
  };

  /** Keeps a tag's name to offer it in the folders opened later, newest first. */
  const remember = (name: string) => {
    const { settings, setSettings } = get();
    setSettings({ tagNames: [name, ...settings.tagNames.filter((n) => !sameName(n, name))].slice(0, MAX_TAG_NAMES) });
  };

  let briefPass = Date.now();
  /** Reads ratings, capture times and what is HDR from the files, in batches (`onBatch` hears how many of how
   * many are done), and resolves to what to set then, all at once, `null` when that changes nothing: the grid is
   * sorted once, not batch by batch. Photos `known` has a brief for are not read. `again` is for photos read
   * before: stars that are no longer there are taken away, and a file that cannot be read is passed over.
   * `null` when the folder was left meanwhile. */
  const briefsOf = async (
    path: string,
    items: Item[],
    {
      again = false,
      background = false,
      known,
      onBatch,
    }: { again?: boolean; background?: boolean; known?: (Brief | null)[]; onBatch?: (done: number, total: number) => void } = {},
  ) => {
    const before = get().ratings;
    const values: (Brief | null | undefined)[] = items.map((_, k) => known?.[k]);
    const unread = items.flatMap((_, k) => (values[k] ? [] : [k]));
    const pass = ++briefPass;
    for (let i = 0; i < unread.length; i += BRIEF_BATCH) {
      const part = unread.slice(i, i + BRIEF_BATCH);
      const ids = part.map((k) => items[k].id);
      const read = api.readBriefs(ids, again, background, { pass, last: i + part.length === unread.length }, get().settings.pair);
      const got = await (again ? read.catch(() => []) : read);
      if (get().folder !== path) return null;
      part.forEach((k, j) => (values[k] = got[j]));
      onBatch?.(i + part.length, unread.length);
    }
    return (seed?: { flags: Record<string, number>; tags: Tag[]; tagged: Record<string, string[]> }): Partial<State> | null => {
      const cur = get();
      const ratings = { ...cur.ratings };
      const dates = { ...cur.dates };
      const hdr = { ...cur.hdr };
      const rawCameras = { ...cur.rawCameras };
      const serials = { ...cur.serials };
      const lenses = { ...cur.lenses };
      const focals = { ...cur.focals };
      let gridExif = cur.gridExif;
      const flags = { ...(seed?.flags ?? cur.flags) };
      let tags = [...(seed?.tags ?? cur.tags)];
      const tagged = { ...(seed?.tagged ?? cur.tagged) };
      let changed = false;
      let flagsChanged = false;
      let tagsChanged = false;
      let taggedChanged = false;
      const motionPhotoIds = new Set<string>();
      const put = <T>(map: Record<string, T>, id: string, value: T | undefined) => {
        if (map[id] === value) return;
        changed = true;
        if (value === undefined) delete map[id];
        else map[id] = value;
      };
      const ensureTag = (rawName: string): string | null => {
        const clean = tagName(rawName);
        if (!clean) return null;
        const existing = tags.find((t) => sameName(t.name, clean));
        if (existing) return existing.id;
        const number = tags.reduce((max, t) => Math.max(max, Number(t.id.slice(1)) || 0), 0) + 1;
        const free = TAG_COLORS.findIndex((_, i) => !tags.some((t) => t.color === i));
        const tag: Tag = { id: `t${number}`, name: clean, color: free >= 0 ? free : tags.length % TAG_COLORS.length };
        tags = [...tags, tag];
        tagsChanged = true;
        return tag.id;
      };
      items.forEach((it, k) => {
        const value = values[k];
        if (!value) return;
        // Stars given while the files were being read are the newer ones.
        if (ratings[it.id] === before[it.id]) {
          if (value.rating) put(ratings, it.id, value.rating);
          else if (again || background) put(ratings, it.id, undefined);
        }
        if (value.date) put(dates, it.id, value.date);
        put(hdr, it.id, value.hdr ?? undefined);
        put(rawCameras, it.id, value.camera ?? undefined);
        put(serials, it.id, value.serial ?? undefined);
        put(lenses, it.id, value.lens ?? undefined);
        put(focals, it.id, value.focal ?? undefined);
        const previous = gridExif[it.id];
        const { iso, aperture, shutter } = value;
        if ((previous || iso || aperture || shutter) && (previous?.iso !== iso || previous?.aperture !== aperture || previous?.shutter !== shutter)) {
          if (gridExif === cur.gridExif) gridExif = { ...cur.gridExif };
          put(gridExif, it.id, iso || aperture || shutter ? { iso, aperture, shutter } : undefined);
        }
        if (value.motion_photo && !it.live) motionPhotoIds.add(it.id);
        // Import standard XMP `xmp:Label` when bidirectional sync is on and photo has no flag yet in Sift.
        if (cur.settings.xmpSync && !cur.settings.localOnly && value.flag && !flagTouched.has(it.id) && flagOf(flags, it) === 0) {
          for (const p of it.paths) flags[shotKey(it.dir, p)] = value.flag;
          flagsChanged = true;
        }
        // Import standard XMP `dc:subject` keywords into session tags when bidirectional sync is on.
        if (cur.settings.xmpSync && !cur.settings.localOnly && value.subjects?.length && !tagTouched.has(it.id)) {
          const existingIds = tagsOf(tagged, it);
          const merged = [...existingIds];
          let addedAny = false;
          for (const subj of value.subjects) {
            const tid = ensureTag(subj);
            if (tid && !merged.includes(tid)) {
              merged.push(tid);
              addedAny = true;
            }
          }
          if (addedAny) {
            for (const p of it.paths) tagged[shotKey(it.dir, p)] = merged;
            taggedChanged = true;
          }
        }
      });
      if (!changed && !flagsChanged && !tagsChanged && !taggedChanged && motionPhotoIds.size === 0) return null;
      const cameras = changed ? disambiguateCameras(rawCameras, serials) : cur.cameras;
      let livePatch: { items: Item[]; itemById: Map<string, Item> } | undefined;
      if (motionPhotoIds.size > 0) {
        const baseItems = cur.items.length ? cur.items : items;
        let updatedAny = false;
        const nextItems = baseItems.map((it) => {
          if (motionPhotoIds.has(it.id) && !it.live) {
            updatedAny = true;
            return { ...it, live: it.id };
          }
          return it;
        });
        if (updatedAny) livePatch = { items: nextItems, itemById: indexOf(nextItems) };
      }
      return {
        ...(changed ? { ratings: withLocalRatings(items, ratings, cur.localRatings), dates, hdr, rawCameras, serials, cameras, lenses, focals, gridExif } : {}),
        ...(flagsChanged ? { flags } : {}),
        ...(tagsChanged ? { tags } : {}),
        ...(taggedChanged ? { tagged } : {}),
        ...(livePatch ?? {}),
      };
    };
  };

  /** Reads and takes over the briefs of `items`; false when the folder was left meanwhile. */
  const readBriefs = async (path: string, items: Item[], again = false, background = false): Promise<boolean> => {
    const current = currentVisit(path);
    const briefs = await briefsOf(path, items, { again, background });
    if (!current() || !briefs) return false;
    const changed = briefs();
    if (changed) applyVisiblePatch(changed);
    return true;
  };

  /** The bursts and pixel-shift series among `items`, as state to set; `null` when the folder was left meanwhile. */
  const stacksOf = async (path: string, items: Item[]) => {
    // A Live Photo made from a burst is a photo of its own, not one more frame of it.
    const current = currentVisit(path);
    const stacks = await api.groupShots(items.filter((it) => !it.live).map((it) => it.id)).catch(() => []);
    if (!current()) return null;
    const stackOf: Record<string, [number, number]> = {};
    stacks.forEach((st, k) => st.ids.forEach((id, i) => (stackOf[id] = [k, i])));
    return { stacks, stackOf };
  };

  /** Finds the bursts and pixel-shift series among `items`. */
  const group = async (path: string, items: Item[]) => {
    const found = await stacksOf(path, items);
    if (!found) return;
    restack(found);
  };

  /** Reads ratings, capture times and stacks of a folder that has just been listed, and resolves to what to set
   * then, all in one go. Every file has been read by the time the stacks are asked for, so they cost no second pass. */
  type XmpSeed = { flags: Record<string, number>; tags: Tag[]; tagged: Record<string, string[]> };
  const layoutOf = async (path: string, items: Item[], known: (Brief | null)[], onBatch?: (done: number, total: number) => void) => {
    const briefs = await briefsOf(path, items, { known, onBatch });
    if (!briefs) return null;
    const stacks = await stacksOf(path, items);
    return stacks && ((seed?: XmpSeed) => ({ ...briefs(seed), ...stacks }));
  };

  /** Reads how the photos of a folder just listed are laid out and calls `show` with it, so the grid is laid out
   * once. What was read from them before is taken as it is, and their stars are read again once they are shown.
   * A folder that takes longer than `LAYOUT_PATIENCE_MS` is shown without it then, and laid out once more at the
   * end. `onBatch` hears how many of how many photos have been read until the folder is shown. */
  const present = (
    path: string,
    items: Item[],
    show: (layout?: (seed?: XmpSeed) => Partial<State>) => void,
    onBatch?: (done: number, total: number) => void,
    patience = LAYOUT_PATIENCE_MS,
  ) => {
    const current = currentVisit(path);
    let shown = false;
    const early = () => {
      if (shown || !current()) return;
      shown = true;
      show();
    };
    const start = Date.now();
    const waited = setTimeout(early, patience);
    const run = (async () => {
      const known = await api.keptBriefs(items.map((it) => it.id), get().settings.pair).catch((): (Brief | null)[] => []);
      if (!current()) return;
      const layout = await layoutOf(path, items, known, (done, total) => {
        if (shown || !current()) return;
        if (done < total && ((Date.now() - start) / done) * total > patience) return early();
        onBatch?.(done, total);
      });
      if (!current() || !layout) return;
      if (!shown) {
        shown = true;
        show(layout);
      } else {
        // The provisional grid has no folded stacks. Interpret its selected
        // IDs as frames before a late layout can fold them into larger cells.
        const frames = [...get().selection, ...get().hiddenSelection];
        if (frames.length) filterGrid(layout() ?? {}, false, frames);
        else set(layout());
        settle();
        const resume = pendingViewer;
        if (resume?.folder === path && !get().viewer) get().openViewer(resume.id);
        save();
      }
      // Stars and XMP sidecars may have been edited elsewhere without changing the image mtime.
      // Defer briefly and throttle to gentle background concurrency so initial visible thumbnails
      // over NAS SMB get 100% priority.
      const kept = items.filter((_, k) => known[k]);
      if (kept.length) {
        setTimeout(() => {
          if (current()) void readBriefs(path, kept, false, true).catch(() => {});
        }, BG_XMP_REFRESH_DELAY_MS);
      }
    })().finally(() => {
      clearTimeout(waited);
      if (reading === run) reading = null;
    });
    reading = run;
    return run;
  };

  /** Takes over a new list of the folder's photos: what is known about the ones that are gone or were written
   * again is dropped, and cursor, selection and viewer move to the nearest photo that is still there. `lost`
   * says the photo on screen in the viewer was among the ones that went. */
  const adopt = (items: Item[]) => {
    const old = get().items;
    const before = new Map(old.map((it) => [it.id, it]));
    const now = new Set(items.map((it) => it.id));
    const added = items.filter((it) => !before.has(it.id));
    const removed = old.filter((it) => !now.has(it.id));
    // Saved again by another program, or its RAW or movie came or went.
    const changed = items.filter((it) => {
      const was = before.get(it.id);
      return (
        was &&
        (was.mtime !== it.mtime || was.size !== it.size || was.paths.length !== it.paths.length || (was.live ?? null) !== (it.live ?? null) || !!was.locked !== !!it.locked)
      );
    });
    if (!added.length && !removed.length && !changed.length) return { added, removed, changed, lost: false };
    const stale = new Set([...removed, ...changed].map((it) => it.id));
    const fresh = <T,>(known: Record<string, T>) => Object.fromEntries(Object.entries(known).filter(([id]) => !stale.has(id)));
    // A photo that is gone hands its place to the next one that is still there, else the one before.
    const heir = (id: string, order: string[]) => {
      const i = order.indexOf(id);
      return now.has(id) ? id : (order.slice(i + 1).find((x) => now.has(x)) ?? order.slice(0, Math.max(i, 0)).reverse().find((x) => now.has(x)) ?? null);
    };
    const { viewer, selection, cursor, ratings, dates, hdr, rawCameras, serials, lenses, focals, metas, rawClip } = get();
    const order = visibleEntries(get()).map((e) => e.id);
    const at = cursor && heir(cursor, order);
    const kept = selection.filter((id) => now.has(id));
    let shown = viewer;
    if (viewer) {
      const current = heir(viewer.ids[viewer.index], viewer.ids);
      const ids = viewer.ids.filter((id) => now.has(id));
      const compare = viewer.compare?.filter((id) => now.has(id));
      shown = current ? { ids, index: ids.indexOf(current), ...(viewer.pass && { pass: viewer.pass }), ...(compare && compare.length > 1 ? { compare } : {}) } : null;
    }
    const narrowed = folderFor(items, get().subfolder, get().tree);
    const nextRawCameras = fresh(rawCameras);
    const nextSerials = fresh(serials);
    set({
      items,
      itemById: indexOf(items),
      subfolder: narrowed,
      ratings: fresh(ratings),
      dates: fresh(dates),
      hdr: fresh(hdr),
      rawCameras: nextRawCameras,
      serials: nextSerials,
      cameras: disambiguateCameras(nextRawCameras, nextSerials),
      lenses: fresh(lenses),
      focals: fresh(focals),
      gridExif: fresh(get().gridExif),
      metas: fresh(metas),
      rawClip: fresh(rawClip),
      viewer: shown,
      selection: kept.length ? kept : selection.length && at ? [at] : [],
      hiddenSelection: get().hiddenSelection.filter((id) => now.has(id)),
      cursor: at,
    });
    return { added, removed, changed, lost: !!viewer && !now.has(viewer.ids[viewer.index]) };
  };

  /** Lists the open folder again and takes over what is different. */
  const relist = async (manual: boolean) => {
    const folder = get().folder;
    if (!folder || get().loading) return;
    // The first reading of the folder ends with stacks made from its own list of photos.
    const current = currentVisit(folder);
    await reading;
    if (!current()) return;
    const { settings, deep } = get();
    let items: Item[];
    let stamp: string;
    try {
      const changes = await api.folderChanges(folder, deep, shareResults());
      if (!current()) return;
      stamp = changes.stamp;
      if (changes.results) saveNow();
      items = await api.scanFolder(folder, settings.pair, settings.preferRaw, deep);
      if (!current()) return;
    } catch (e) {
      // A share that dropped off for a moment says nothing about the photos.
      if (manual) get().notify(`error:${e}`);
      return;
    }
    const { added, removed, changed, lost } = adopt(items);
    const reread = [...added, ...changed];
    seen = { folder, deep, stamp, unsettled: unsettled(reread) };
    const same = !reread.length && !removed.length;
    // Photos arriving from a card come in over many looks at the folder; only a refresh that was asked for reports.
    if (removed.length) clearHistory();
    if (manual) get().notify(same ? "refreshedSame" : `refreshed:${added.length},${removed.length}`);
    else if (lost) get().notify("photoGone");
    if (reread.length && !(await readBriefs(folder, reread, true))) return;
    if (!same) await group(folder, get().items);
    // A refresh that was asked for also reads the stars of the photos that look the same: another program may
    // have given some since, and Nikon's keeps them in a file of its own, which the listing says nothing about.
    // Nothing waits for it.
    const known = new Set(reread.map((it) => it.id));
    if (manual) void readBriefs(folder, items.filter((it) => !known.has(it.id)), true);
  };

  /** Deletes photos and takes them out of what is shown. What the trash does not take is asked about again.
   * `kept` locked photos were left out already, and are told about with the rest. */
  const erase = async (ids: string[], forGood: boolean, kept = 0) => {
    const { folder, items } = get();
    const wanted = new Set(ids);
    const shots = items.filter((it) => wanted.has(it.id));
    if (!folder || !shots.length) return;
    // A Live Photo's movie goes with its still.
    const files = shots.map((it) => (it.live ? [...it.paths, it.live] : it.paths));
    const done = await api.deletePhotos(files, forGood).catch((e) => ({ failed: shots.map((_, i) => i), reason: String(e), locked: [] as number[] }));
    if (get().folder !== folder) return;
    const stuck = new Set(done.failed.map((i) => shots[i]?.id));
    // Locked since the folder was listed.
    const locked = new Set((done.locked ?? []).map((i) => shots[i]?.id));
    kept += locked.size;
    if (locked.size) set({ items: get().items.map((it) => (locked.has(it.id) ? { ...it, locked: true } : it)) });
    const gone = new Set(shots.filter((it) => !stuck.has(it.id) && !locked.has(it.id)).map((it) => it.id));
    if (gone.size) {
      clearHistory();
      // In turn with the refreshes: one that listed the folder before the photos went would bring them back.
      const run = refreshing.then(() => void (get().folder === folder && adopt(get().items.filter((it) => !gone.has(it.id)))));
      refreshing = run.catch(() => {});
      await run;
      if (get().folder !== folder) return;
      void group(folder, get().items);
    }
    if (!stuck.size) get().notify(gone.size ? `deleted:${gone.size},${forGood ? 1 : 0},${kept}` : `lockedKept:${kept}`);
    else if (forGood) get().notify(`deleteFailed:${stuck.size},${done.reason ?? ""}`);
    else {
      // A network share has no trash, for one. Finder asks the same question then.
      set({ doomed: { ids: [...stuck] as string[], forGood: true, why: done.reason ?? "" } });
      get().setSheet("delete");
    }
  };

  /** Takes in files that were renamed (`moves`: from, to): every photo, and what is known and kept about it, under its new name. */
  const takeMoves = (moves: [string, string][]) => {
    clearHistory();
    const to = new Map(moves);
    const p = (path: string) => to.get(path) ?? path;
    const s = get();
    // The names flags, looks, crops, turns, tags and the order are kept under.
    const keys = new Map<string, string>();
    const items = s.items.map((it) => {
      if (!it.paths.some((x) => to.has(x))) return it;
      for (const x of it.paths) keys.set(shotKey(it.dir, x), shotKey(it.dir, p(x)));
      const id = p(it.id);
      return { ...it, id, name: fileName(id), paths: it.paths.map(p), live: it.live && p(it.live) };
    });
    const rekey = <T,>(rec: Record<string, T>, names: Map<string, string>) => Object.fromEntries(Object.entries(rec).map(([k, v]) => [names.get(k) ?? k, v]));
    set({
      items,
      itemById: indexOf(items),
      flags: rekey(s.flags, keys),
      localRatings: rekey(s.localRatings, keys),
      later: rekey(s.later, keys),
      viewed: new Set([...s.viewed].map((k) => keys.get(k) ?? k)),
      failedRatings: rekey(s.failedRatings, to),
      looks: rekey(s.looks, keys),
      exposures: rekey(s.exposures, keys),
      curves: rekey(s.curves, keys),
      crops: rekey(s.crops, keys),
      turns: rekey(s.turns, keys),
      tagged: rekey(s.tagged, keys),
      order: s.order.map((k) => keys.get(k) ?? k),
      ratings: rekey(s.ratings, to),
      dates: rekey(s.dates, to),
      hdr: rekey(s.hdr, to),
      rawCameras: rekey(s.rawCameras, to),
      serials: rekey(s.serials, to),
      cameras: rekey(s.cameras, to),
      lenses: rekey(s.lenses, to),
      focals: rekey(s.focals, to),
      gridExif: rekey(s.gridExif, to),
      metas: rekey(s.metas, to),
      rawClip: rekey(s.rawClip, to),
      stacks: s.stacks.map((st) => ({ ...st, ids: st.ids.map(p), ...(st.copies ? { copies: Object.fromEntries(Object.entries(st.copies).map(([a, b]) => [p(a), p(b)])) } : {}) })),
      stackOf: rekey(s.stackOf, to),
      expanded: s.expanded.map(p),
      selection: s.selection.map(p),
      hiddenSelection: s.hiddenSelection.map(p),
      cursor: s.cursor && p(s.cursor),
      viewer: s.viewer && { ...s.viewer, ids: s.viewer.ids.map(p), ...(s.viewer.compare ? { compare: s.viewer.compare.map(p) } : {}) },
    });
    save();
    // The listing puts them in name order, and finds whatever else changed.
    void get().refresh();
  };
  /** The grid cell a photo is in. */
  const cellOf = (id: string): string => visibleEntries(get()).find((e) => e.members.some((m) => m.id === id))?.id ?? id;

  /** Opens the viewer on the photo at `file`, letting go of the filters that hide it; false when the folder has no such photo. */
  const showFile = (file: string): boolean => {
    const { items } = get();
    const lower = file.toLowerCase();
    // A RAW opened from outside is shown as the pair it belongs to; Windows and macOS do not mind the case of a name.
    const item = items.find((it) => it.paths.includes(file)) ?? items.find((it) => it.paths.some((p) => p.toLowerCase() === lower));
    if (!item) return false;
    if (get().tree) set({ subfolder: item.dir });
    if (!visibleItems(get()).some((it) => it.id === item.id))
      set({ filter: "all", starFilter: [], hdrOnly: false, cameraFilter: null, lensFilter: null, focalFilter: null, typeFilter: "all", tagFilter: [], subfolder: get().tree ? item.dir : null, query: "" });
    const cell = cellOf(item.id);
    set({ selection: [], hiddenSelection: [], cursor: cell });
    get().openViewer(item.id);
    return true;
  };

  /** Store only visible cell IDs in selection: shortcuts, export and the command palette all use it.
   * Remember actual frame IDs across filters, since a folded stack can change its first frame. */
  const filterGrid = (patch: Partial<State>, focusFirst = false, exactFrames?: string[]) => {
    const s = get();
    if (!exactFrames && (!s.settings.keepSelectionOnFilter || (!s.selection.length && !s.hiddenSelection.length))) {
      const cursor = focusFirst ? visibleEntries({ ...s, ...patch })[0]?.id ?? null : null;
      set({ ...patch, selection: [], hiddenSelection: [], cursor });
      return;
    }

    const wanted = new Set(exactFrames ?? [...s.hiddenSelection, ...selectedFrames(s)]);
    const cells = visibleEntries({ ...s, ...patch });
    const visible = new Map<string, string>();
    const requested = patch.expanded ?? s.expanded;
    const expanded = new Set(requested);
    let cursor = s.cursor;
    for (const cell of cells) {
      if (!cell.stack || cell.stack.open) {
        if (wanted.has(cell.id)) visible.set(cell.id, cell.id);
        continue;
      }
      const picked = cell.members.filter((m) => wanted.has(m.id));
      if (exactFrames && cursor && !picked.length && cell.members.some((m) => m.id === cursor)) cursor = cell.id;
      if (!picked.length) continue;
      // A newly revealed, unselected frame must not become a delete/export target.
      const partial = picked.length < cell.members.length;
      if (partial) expanded.add(cell.stack.key);
      for (const m of picked) visible.set(m.id, partial ? m.id : cell.id);
    }
    // The map was filled in grid order. Each selected folded stack contributes one cell.
    const ids = [...new Set(visible.values())];
    const hiddenSelection = s.settings.keepSelectionOnFilter ? [...wanted].filter((id) => !visible.has(id) && s.itemById.has(id)) : [];
    set({
      ...patch,
      selection: ids,
      hiddenSelection,
      expanded: expanded.size === requested.length ? requested : [...expanded],
      cursor: (s.cursor && visible.get(s.cursor)) ?? (exactFrames ? cursor : ids.at(-1) ?? null),
    });
  };

  /** Folding a partial selection would turn one frame into a whole-stack action.
   * Keep just those stacks open, even when selection across filters is disabled. */
  function restack(patch: Partial<State>, interactive = false) {
    const s = get();
    const requested = patch.expanded ?? s.expanded;
    if (!s.selection.length && !s.cursor && !s.hiddenSelection.length) set(patch);
    else filterGrid(patch, false, [...selectedFrames(s), ...s.hiddenSelection]);
    if (interactive && get().expanded.length > requested.length) s.notify("stackSelection");
    if (interactive) save();
  }

  // Retain real frame IDs even when an edit makes a photo leave the active filter.
  function applyVisiblePatch(patch: Partial<State>) {
    const s = get();
    const changesFilter = ((patch.ratings || patch.later) && (s.filter === "unseen" || s.filter === "later")) || (patch.ratings && s.starFilter.length) || (patch.flags && s.filter !== "all")
      || (patch.tagged && s.tagFilter.length) || patch.tagFilter;
    if (!changesFilter) return set(patch);
    const old = visibleEntries(s);
    const at = old.findIndex((cell) => cell.id === s.cursor);
    filterGrid(patch);
    if (!get().cursor && at >= 0) {
      const cells = visibleEntries(get());
      set({ cursor: cells[Math.min(at, cells.length - 1)]?.id ?? null });
    }
  }

  let deferredRevision = 1;
  function passActions(): Pick<State, "noteShown" | "defer" | "startPass"> {
    return {
      noteShown: (id) => {
        const s = get();
        const it = s.itemById.get(id);
        if (!it || !s.viewer || s.viewer.ids[s.viewer.index] !== id) return;
        const keys = it.paths.map((p) => shotKey(it.dir, p));
        if (keys.every((k) => s.viewed.has(k))) return;
        // Do not rebuild the entire grid while holding down an arrow key.
        keys.forEach((k) => s.viewed.add(k));
        save();
      },
      defer: (ids) => {
        const s = get();
        const next = { ...s.later };
        const valid = [...new Set(ids)].filter((id) => s.itemById.has(id));
        if (!valid.length) return;
        for (const id of valid) {
          const item = s.itemById.get(id)!;
          for (const path of item.paths) {
            const key = shotKey(item.dir, path);
            next[key] = ++deferredRevision;
            s.viewed.add(key);
          }
        }
        edit(valid, { later: next });
        s.notify(`sentAside:${valid.length}`);
        const v = s.viewer;
        if (v && !v.compare && v.ids[v.index] === valid[0]) {
          if (v.index + 1 < v.ids.length) s.setViewerIndex(v.index + 1);
          else if (v.pass) s.closeViewer();
        }
        save();
      },
      startPass: (stage) => {
        const s = get();
        const ids = visibleItems({ ...s, filter: stage }).map((it) => it.id);
        if (!ids.length) return s.notify("passEmpty");
        set({ viewer: { ids, index: 0, pass: stage } });
        save();
      },
    };
  }

  function recipeActions(): Pick<State, "copyEdits" | "pasteEdits" | "applyRecipe"> {
    return {
      copyEdits: (id) => {
        const s = get(), item = s.itemById.get(id);
        if (!item) return s.notify("selectFirst");
        set({ recipe: {
          name: item.name, id: item.id, looks: lookOf(s.looks, item),
          exposures: exposureOf(s.exposures, item), curves: curveOf(s.curves, item),
          crops: cropOf(s.crops, item), turns: turnOf(s.turns, item),
        } });
        s.notify("copiedRecipe:" + item.name);
      },
      pasteEdits: (ids) => {
        const { recipe, notify, itemById } = get();
        if (!recipe) return notify("recipeMissing");
        const targets = [...new Set(ids)].filter((id) => id !== recipe.id && itemById.has(id));
        if (!targets.length) return notify("recipeNone");
        set({ recipeTargets: targets, sheet: "pasteEdits" });
      },
      applyRecipe: (fields) => {
        const s = get();
        const recipe = s.recipe;
        if (!recipe || !fields.length || s.sheet !== "pasteEdits") return;
        const targets = s.recipeTargets;
        const eligible = new Set(s.viewer ? s.viewer.ids : visibleItems(s).map((it) => it.id));
        if (!targets.length || targets.some((id) => !eligible.has(id) || !s.itemById.has(id))) {
          s.setSheet(null);
          return s.notify("recipeTargetChanged");
        }
        if (fields.includes("looks") && recipe.looks && recipe.looks !== NO_LOOK && !s.library.some((l) => l.id === recipe.looks)) {
          return s.notify("recipeLookGone");
        }
        const patch: Partial<EditMaps> = {};
        for (const field of new Set(fields)) {
          const next = { ...s[field] };
          const value = recipe[field];
          for (const id of targets) {
            const it = s.itemById.get(id)!;
            for (const p of it.paths) {
              const k = shotKey(it.dir, p);
              if (value == null || value === 0) delete next[k];
              else next[k] = value;
            }
          }
          Object.assign(patch, { [field]: next });
        }
        edit(targets, patch);
        if (!s.settings.localOnly && s.settings.xmpSync) {
          queueXmp(patch.exposures || patch.curves ? targets.map((id) => ({
            paths: s.itemById.get(id)!.paths.filter(isRawPath),
            ...(patch.exposures && { ev: recipe.exposures }),
            ...(patch.curves && { curve: recipe.curves ?? "" }),
          })) : []);
        }
        save();
        set({ sheet: null, recipeTargets: [] });
        s.notify(`recipeDone:${targets.length}`);
      },
    };
  }

  const past: Edit[] = [], future: Edit[] = [];
  function clearHistory() {
    past.length = future.length = 0;
  }
  function record(entry: Edit) {
    if (!entry.changes.length && !entry.ratings.length) return;
    past.push(entry);
    if (past.length > 50) past.shift();
    future.length = 0;
  }
  function edit(ids: string[], patch: Partial<EditMaps>) {
    record(changesFor(get(), patch, ids));
    applyVisiblePatch(patch);
  }

  // Keep a single queue for forward edits, undo, redo and retries. Read back a failed
  // pair: one of its two files may already have been written. A later key press wins.
  const revisions = new Map<string, number>();
  const committed = new Map<string, number>();
  let revision = 0;
  async function rateTargets(entries: [string, number][], remember: boolean, replaying?: { entry: Edit; redo: boolean }) {
    const s = get();
    // As it was when the stars were given, not when their turn to be written comes.
    const { rawSidecar } = s.settings;
    const jobs: { item: Item; value: number; version: number }[] = [];
    const ratings = { ...s.ratings };
    const failedRatings = { ...s.failedRatings };
    const localRatings = { ...s.localRatings };
    const deltas: RatingEdit[] = [];
    const later = { ...s.later };
    // Pending local grades can only be published by the explicit write-back button.
    if (!s.settings.localOnly && entries.some(([id]) => s.itemById.get(id)?.paths.some((p) =>
      shotKey(s.itemById.get(id)?.dir, p) in localRatings))) return s.notify("localPending");
    for (const [id, value] of new Map(entries)) {
      const item = s.itemById.get(id);
      if (!item || !Number.isInteger(value) || value < 0 || value > 5) continue;
      const before = ratings[id] ?? 0;
      const pendingKeys = item.paths.map((path) => shotKey(item.dir, path)).filter((key) => !!later[key]);
      if (before !== value || (value && pendingKeys.length)) deltas.push({ id, before, after: value, pendingKeys });
      ratings[id] = value;
      if (value && s.settings.localOnly) for (const key of pendingKeys) delete later[key];
      delete failedRatings[id];
      if (s.settings.localOnly) {
        for (const p of item.paths) localRatings[shotKey(item.dir, p)] = value;
      } else {
        if (!revisions.has(id)) committed.set(id, before);
        revisions.set(id, ++revision);
        jobs.push({ item, value, version: revision });
      }
    }
    const entry: Edit = s.settings.localOnly
      ? { ...changesFor(s, { localRatings, later }, entries.map(([id]) => id)), ratings: deltas }
      : { ratings: deltas, changes: [], ids: [] };
    if (remember) record(entry);
    applyVisiblePatch({ ratings, failedRatings, localRatings, later, pendingRatings: s.pendingRatings + jobs.length });
    if (!jobs.length) return save();
    const write = metadataWrites.then(async () => {
      const failed = new Map<string, number>();
      const changesById = new Map(deltas.map((d) => [d.id, d]));
      let sidecar = false;
      const stored = await api.setRatings(jobs.map(({ item, value }) => ({ paths: item.paths, rating: value })), rawSidecar).catch(() => []);
      const missed = jobs.flatMap((job, i) => (stored[i] ? [] : [job.item.id]));
      const actual = missed.length ? await api.readBriefs(missed, true, false, undefined, s.settings.pair).catch(() => []) : [];
      const found = new Map(missed.map((id, i) => [id, actual[i]?.rating]));
      jobs.forEach(({ item, value }, i) => {
        const prior = committed.get(item.id);
        const delta = changesById.get(item.id);
        if (prior !== undefined && delta) delta.before = prior;
        if (stored[i]) {
          // A RAW rated beside itself by choice needs no notice each time.
          const chosen = rawSidecar && !item.locked && item.paths.some(isRawPath);
          if (stored[i] === "sidecar" && value && !chosen) sidecar = true;
          committed.set(item.id, value);
        } else {
          const current = found.get(item.id) ?? prior ?? 0;
          failed.set(item.id, current);
          committed.set(item.id, current);
        }
      });
      const cur = get();
      set({ pendingRatings: cur.pendingRatings - jobs.length });
      if (replaying) {
        const { entry: prior, redo } = replaying;
        const moved = prior.ratings.filter((r) => !failed.has(r.id));
        const stuck = prior.ratings.filter((r) => failed.has(r.id));
        if (moved.length) (redo ? past : future).push({ ...prior, ratings: moved });
        if (stuck.length) (redo ? future : past).push({ ...prior, ratings: stuck });
        else cur.notify(redo ? "redone" : "undone");
      }
      // A failed companion or sidecar still needs retrying. Keep undo for the
      // primary photo only if a fresh read confirms the requested change.
      entry.ratings = entry.ratings.filter((d) => failed.has(d.id)
        ? d.before !== d.after && found.get(d.id) === d.after
        : d.before !== d.after || d.pendingKeys?.length);
      if (!entry.ratings.length) {
        const index = past.indexOf(entry);
        if (index >= 0) past.splice(index, 1);
      }
      const next = { ...cur.ratings }, retry = { ...cur.failedRatings }, local = { ...cur.localRatings };
      const pending = { ...cur.later };
      const undoKeys = replaying && !replaying.redo ? new Map(replaying.entry.ratings.map((r) => [r.id, r.pendingKeys])) : null;
      let changed = false;
      for (const { item, value, version } of jobs) {
        if (revisions.get(item.id) !== version) continue;
        revisions.delete(item.id);
        committed.delete(item.id);
        if (cur.folder !== s.folder || !cur.itemById.has(item.id)) continue;
        changed = true;
        if (failed.has(item.id)) {
          next[item.id] = failed.get(item.id)!;
          retry[item.id] = value;
        } else {
          next[item.id] = value;
          for (const p of item.paths) {
            const k = shotKey(item.dir, p);
            delete local[k];
            // A second "set aside" while a write was in flight must win.
            if (pending[k] !== s.later[k]) continue;
            if (undoKeys?.get(item.id)?.includes(k)) pending[k] = ++deferredRevision;
            else if (value) delete pending[k];
          }
        }
      }
      if (!changed) return;
      applyVisiblePatch({ ratings: withLocalRatings(cur.items, next, local), later: pending, failedRatings: retry, localRatings: local });
      save();
      if (failed.size) get().notify(`ratingPartial:${jobs.length - failed.size},${failed.size}`);
      else if (sidecar) get().notify(jobs.some((j) => j.item.locked) ? "sidecarLocked" : "sidecar");
    });
    metadataWrites = write.catch(() => {});
    await write;
  }

  function replay(redo: boolean) {
    const s = get();
    if (s.pendingRatings) return s.notify("ratingBusy");
    const entry = (redo ? future : past).pop();
    if (!entry) return s.notify(redo ? "noRedo" : "noUndo");
    if (entry.ratings.length && !entry.changes.length) {
      void rateTargets(entry.ratings.map((r) => [r.id, redo ? r.after : r.before]), false, { entry, redo });
      return;
    }
    (redo ? past : future).push(entry);
    const patch = restoreEdit(s, entry.changes, redo);
    if (patch.localRatings) {
      const ratings = { ...s.ratings };
      for (const r of entry.ratings) ratings[r.id] = redo ? r.after : r.before;
      applyVisiblePatch({ ...patch, ratings });
    } else applyVisiblePatch(patch);
    const now = get();
    if (!now.settings.localOnly && now.settings.xmpSync) {
      const names = new Map(now.tags.map((t) => [t.id, t.name]));
      const edits = entry.ids.flatMap((id) => {
        const item = now.itemById.get(id);
        return (item?.paths ?? []).map((path): XmpEdit => {
          const key = shotKey(item!.dir, path);
          const raw = isRawPath(path);
          return {
            paths: [path],
            ...(patch.flags && { flag: now.flags[key] ?? 0 }),
            ...(patch.tagged && { tags: (now.tagged[key] ?? []).flatMap((tag) => names.get(tag) ?? []) }),
            ...(raw && patch.exposures && { ev: now.exposures[key] ?? 0 }),
            ...(raw && patch.curves && { curve: now.curves[key] ?? "" }),
          };
        });
      });
      queueXmp(edits.filter((e) => Object.keys(e).length > 1));
    }
    save();
    s.notify(redo ? "redone" : "undone");
  }

  const showFolder = (dir: string, returned: boolean, trails = get().trails) => {
    const { folder, subfolder, cursor } = get();
    if (!folder) return;
    positionIn(folder, subfolder ?? "").cursor = cursor;
    const cells = visibleEntries({ ...get(), subfolder: dir });
    const kept = returned ? positions.get(folder)?.get(dir)?.cursor : undefined;
    const at = cells.find((cell) => cell.id === kept) ?? cells[0];
    set({ subfolder: dir, returned, trails, selection: [], hiddenSelection: [], cursor: at?.id ?? null });
    save();
  };

  /** After stacks fold or open, selection and cursor move to the cells their photos are in now. */
  const settle = () => {
    const { selection, cursor, viewer } = get();
    if (viewer || (!selection.length && !cursor)) return;
    const cells = new Map<string, string>();
    for (const e of visibleEntries(get())) for (const m of e.members) cells.set(m.id, e.id);
    set({ selection: [...new Set(selection.map((id) => cells.get(id) ?? id))], cursor: cursor ? cells.get(cursor) ?? cursor : null });
  };

  return {
    viewed: new Set(),
    later: {},
    syncState: "saved",
    recipe: null,
    recipeTargets: [],
    retrySession: () => saveNow(),
    applyLibraryFilters: (patch) => { filterGrid(patch, true); save(); },
    resumeReview: (ids, index) => {
      const s = get();
      const kept = [...new Set(ids.filter((id) => s.itemById.has(id)))];
      if (!kept.length) return s.notify("photoGone");
      set({ viewer: { ids: kept, index: Math.max(0, kept.indexOf(ids[index])), ...(kept.length > 1 && { compare: kept }) } });
      save();
    },
    ...passActions(),
    ...recipeActions(),
    info: null,
    settings: loadSettings(),
    folder: null,
    deep: false,
    tree: false,
    subfolder: null,
    trails: {},
    returned: false,
    items: [],
    itemById: new Map(),
    loading: false,
    reading: null,
    ratings: {},
    localRatings: {},
    failedRatings: {},
    pendingRatings: 0,
    retryRatings: () => rateTargets(Object.entries(get().failedRatings), true),
    publishRatings: async () => {
      const { items, localRatings, settings, pendingRatings } = get();
      if (settings.localOnly || pendingRatings) return;
      const jobs = items.flatMap((item) => {
        const keys = item.paths.map((path) => shotKey(item.dir, path));
        const rating = localRatings[keys[0]];
        // A shared sidecar needs the complete pair. Grades made before pairing
        // may differ or be missing for one file, so never infer its rating.
        if (item.paired && keys.length > 1 && keys.every((key) => Object.hasOwn(localRatings, key) && localRatings[key] === rating)) {
          return [{ paths: item.paths, keys, rating }];
        }
        return keys.flatMap((key, i) => Object.hasOwn(localRatings, key)
          ? [{ paths: [item.paths[i]], keys: [key], rating: localRatings[key] }]
          : []);
      });
      if (!jobs.length) return;
      const files = jobs.reduce((n, job) => n + job.paths.length, 0);
      set({ pendingRatings: files });
      const write = metadataWrites.then(async () => {
        const left = { ...localRatings };
        const stored = await api.setRatings(jobs.map(({ paths, rating }) => ({ paths, rating })), settings.rawSidecar).catch(() => []);
        let failed = 0;
        jobs.forEach(({ keys }, i) => {
          if (stored[i]) {
            for (const key of keys) delete left[key];
          } else {
            failed += keys.length;
          }
        });
        set({ localRatings: left, pendingRatings: 0 });
        saveNow();
        if (failed) get().notify(`publishPartial:${files - failed},${failed}`);
        else get().notify("ratingsPublished");
      });
      metadataWrites = write.catch(() => {});
      await write;
    },
    undoEdit: () => replay(false),
    redoEdit: () => replay(true),
    dates: {},
    clocks: {},
    hdr: {},
    cameras: {},
    rawCameras: {},
    serials: {},
    lenses: {},
    focals: {},
    gridExif: {},
    flags: {},
    metas: {},
    rawClip: {},
    looks: {},
    exposures: {},
    curves: {},
    crops: {},
    turns: {},
    library: [],
    tags: [],
    tagged: {},
    order: [],
    tagFilter: [],
    filter: "all",
    starFilter: [],
    hdrOnly: false,
    cameraFilter: null,
    lensFilter: null,
    focalFilter: null,
    typeFilter: "all",
    query: "",
    stacks: [],
    stackOf: {},
    expanded: [],
    selection: [],
    hiddenSelection: [],
    cursor: null,
    viewer: null,
    sheet: null,
    settingsTab: "general",
    doomed: null,
    unlocking: null,
    toast: null,
    alert: null,
    hud: null,
    paletteOpen: false,
    update: NO_UPDATE,
    renamed: null,

    init: async () => {
      applyTheme(get().settings.theme);
      const info = await api.appInfo();
      set({ info });
      if (info.updater) {
        const auto = () => get().settings.checkUpdates && get().checkUpdate();
        setTimeout(auto, UPDATE_CHECK_DELAY_MS);
        setInterval(auto, UPDATE_CHECK_EVERY_MS);
      }
      document.documentElement.dataset.platform = info.platform;
      document.documentElement.dataset.mobile = String(info.mobile);
      api.listLooks().then((library) => set({ library })).catch(() => {});
      window.addEventListener("pagehide", () => saveNow(true));
      document.addEventListener("visibilitychange", () => document.hidden && saveNow(true));
      // Coming back to the window is when photos have most likely been copied in or deleted.
      const look = () => ((nextWatch = 0), void watch());
      window.addEventListener("focus", look);
      document.addEventListener("visibilitychange", () => !document.hidden && look());
      setInterval(watch, 1000);
      // Photos opened from Finder or Explorer while Sift is running.
      listen("opened", async () => {
        const paths = await api.takeOpened().catch((): string[] => []);
        if (paths.length) await get().openPaths(paths);
      }).catch(() => {});
      if (info.dev_open) {
        await get().openFolder(info.dev_open);
        const item = get().items[info.dev_view ?? -1];
        if (item) get().openViewer(item.id);
        return;
      }
      // The photo that Sift was opened with comes before the last folder.
      const opened = await api.takeOpened().catch((): string[] => []);
      if (opened.length) return get().openPaths(opened);
      // Pick up where the last run stopped (also after a crash or power cut).
      const last = await api.lastSession().catch(() => null);
      if (last) {
        await get().openFolder(last);
        if (get().folder === last && get().items.length) get().notify("resumed");
      } else if (!get().settings.onboarded) set({ sheet: "help" });
    },

    setSettings: (patch) => {
      if (patch.localOnly !== undefined && patch.localOnly !== get().settings.localOnly) {
        if (get().pendingRatings) return get().notify("ratingBusy");
        clearHistory();
      }
      if ("localOnly" in patch || "xmpSync" in patch) syncGeneration++;
      const settings = { ...get().settings, ...patch };
      if ("editor" in patch || "editors" in patch || "editorByExtension" in patch) {
        Object.assign(settings, normalizeEditors(settings));
      }
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      if ("theme" in patch) applyTheme(settings.theme);
      if ("stacks" in patch || "stackTimelapse" in patch || "stackSeries" in patch) {
        const s = get();
        // Re-enabling folding closes previously opened groups of that kind only.
        const expanded = s.expanded.filter((key) => {
          const at = s.stackOf[key];
          if (!at) return true;
          const kind = s.stacks[at[0]].kind;
          return !stackEnabled(kind, settings) || stackEnabled(kind, s.settings);
        });
        restack({ settings, expanded }, true);
      } else set({ settings, ...(!settings.keepSelectionOnFilter && { hiddenSelection: [] }) });
      if ("recents" in patch && !get().info?.mobile) retainSummaries(settings.recents);
      if (patch.twoPass === false) {
        const { filter, viewer } = get();
        if (viewer?.pass) set({ viewer: { ...viewer, pass: undefined } });
        if (usableFilter(filter) !== filter) get().setFilter("all");
      }
      if ("localOnly" in patch || "folderResults" in patch) save();
    },

    openFolder: async (path, file) => {
      if (get().pendingRatings) return get().notify("ratingBusy");
      // Another photo of the folder that is open: no need to read the folder again, unless the photo is new.
      if (file && get().folder === path && !get().loading) {
        if (showFile(file)) return;
        await get().refresh();
        if (get().folder === path && !showFile(file)) get().notify(`notFound:${file}`);
        return;
      }
      const tabsBefore = get().settings.tabs;
      leaveCurrent();
      addTabs([path], !!file);
      const current = currentVisit(path);
      set({
        failedRatings: {},
        loading: true,
        reading: null,
        syncState: "saving",
        viewed: new Set(),
        later: {},
        folder: path,
        deep: false,
        tree: false,
        returned: false,
        subfolder: null,
        query: "",
        items: [],
        itemById: new Map(),
        ratings: {},
        localRatings: {},
        dates: {},
        clocks: {},
        hdr: {},
        cameras: {},
        rawCameras: {},
        serials: {},
        lenses: {},
        focals: {},
        gridExif: {},
        flags: {},
        looks: {},
        exposures: {},
        curves: {},
        crops: {},
        turns: {},
        tags: [],
        tagged: {},
        order: [],
        renamed: null,
        tagFilter: [],
        cameraFilter: null,
        lensFilter: null,
        focalFilter: null,
        typeFilter: "all",
        metas: {},
        rawClip: {},
        stacks: [],
        stackOf: {},
        expanded: [],
        selection: [],
        hiddenSelection: [],
        cursor: null,
        viewer: null,
      });
      try {
        // A parent and its children may be writing the same results file.
        // Wait only for those saves, while the scan runs in parallel.
        const below = (a: string, b: string) => a === b || a.startsWith(b + "/") || a.startsWith(b + "\\");
        const related = [...saving].filter(([key]) => below(key, path) || below(path, key)).map(([, queue]) => queue.done);
        const load = Promise.all(related).then(() => unsaved.get(path)?.session ?? api.loadSession(path));
        const [{ items, deep }, stored] = await Promise.all([scanFolder(path), load]);
        if (!current()) return;
        let saved = stored;
        // Sync `.sift.json` from another computer without blocking slow NAS opens for seconds.
        const dirs = resultDirs(items);
        let shown = false;
        if (dirs) {
          const sent = stored ?? {};
          const syncReq = persist(path, { session: sent, dirs }, (changes) => {
            if (!current()) return;
            // Layout may still be working after the 350 ms deadline. Update
            // the snapshot it will show, not the temporary empty grid.
            if (!shown) saved = { ...sent, ...resultsPatch(sent, sent, changes), ...passPatch(sent, sent, changes) };
            else takeResults(path, sent, changes);
          });
          await Promise.race([syncReq, new Promise<void>((resolve) => setTimeout(resolve, 350))]);
          if (!current()) return;
        }
        const at = items.find((it) => it.paths.some((p) => shotKey(it.dir, p) === saved?.cursor));
        const tree = treeFor(deep);
        const subfolder = folderFor(items, saved?.subfolder, tree);
        /** Shows the folder, with what it is sorted and stacked by when that has been read. */
        const show = (layout?: (seed?: XmpSeed) => Partial<State>) => {
          shown = true;
          const tags = saved?.tags ?? [];
          const workspace = saved?.workspace;
          const baseFlags = saved?.flags ?? {};
          const baseTagged = saved?.tagged ?? {};
          const patch = layout ? layout({ flags: baseFlags, tags, tagged: baseTagged }) : undefined;
          const mergedTags = patch?.tags ?? tags;
          set({
            items,
            itemById: indexOf(items),
            deep,
            tree,
            subfolder,
            returned: tree && !file && tabsBefore.some((tab) => tab.path === path),
            flags: baseFlags,
            looks: saved?.looks ?? {},
            exposures: saved?.exposures ?? {},
            curves: saved?.curves ?? {},
            crops: saved?.crops ?? {},
            turns: saved?.turns ?? {},
            tags,
            tagged: baseTagged,
            order: saved?.order ?? [],
            clocks: saved?.clocks ?? {},
            tagFilter: (saved?.tagFilter ?? []).filter((id) => mergedTags.some((tag) => tag.id === id)),
            loading: false,
            reading: null,
            filter: usableFilter((saved?.filter as FlagFilter) ?? "all"),
            starFilter: parseStarFilter(saved),
            hdrOnly: saved?.hdrOnly ?? false,
            selection: [],
            hiddenSelection: [],
            query: workspace?.query ?? "",
            cameraFilter: workspace?.camera ?? null,
            lensFilter: workspace?.lens ?? null,
            focalFilter: (workspace?.focal as FocalBand) ?? null,
            typeFilter: (workspace?.type as TypeFilter) ?? "all",
            viewed: new Set(workspace?.viewed ?? []),
            later: Object.fromEntries((workspace?.later ?? []).map((key) => [key, 1])),
            cursor: at?.id ?? null,
            ...patch,
            localRatings: saved?.localRatings ?? {},
            ratings: withLocalRatings(items, patch?.ratings ?? {}, saved?.localRatings ?? {}),
          });
          const opened = !!file && showFile(file);
          rememberFolder(path);
          if (!opened && workspace) {
            const paths = new Map<string, string>();
            for (const it of items) for (const path of it.paths) paths.set(shotKey(it.dir, path), it.id);
            const restored = (keys: string[]) => [...new Set(keys.flatMap((k) => paths.get(k) ?? []))];
            const chosen = restored(workspace.selected ?? []);
            const hidden = restored(workspace.hidden ?? []);
            set({ expanded: restored(workspace.expanded ?? []) });
            if (layout && (chosen.length || hidden.length)) filterGrid({}, false, [...chosen, ...hidden]);
            else set({ selection: chosen, hiddenSelection: hidden });
            if (workspace.pass && saved?.viewer && get().settings.twoPass) {
              const ids = restored(workspace.pass.queue);
              const index = Math.max(0, ids.indexOf(paths.get(workspace.pass.current) ?? ""));
              if (ids.length) set({ viewer: { ids, index, pass: workspace.pass.stage } });
            }
          }
          if (!opened && at && saved?.viewer && !get().viewer) get().openViewer(at.id);
          // A fresh folder starts on its first photo, so keys work straight away; nothing is selected until the user selects it.
          const first = at || opened ? null : visibleEntries(get())[0];
          if (first) set({ cursor: first.id });
          if (layout) settle();
          const recents = [path, ...get().settings.recents.filter((r) => r !== path)].slice(0, MAX_RECENTS);
          get().setSettings({ recents });
          save();
          // A rating or camera filter can temporarily hide the saved photo until the
          // first metadata pass finishes. Keep it resumable unless the user moves on.
          if (!layout && !file && at && saved?.viewer && !get().viewer) pendingViewer = { folder: path, id: at.id };
        };
        set({ reading: { done: 0, total: items.length } });
        // A photo opened on its own is shown at once; the folder around it is sorted and stacked once it has been read.
        const onBatch = (done: number, total: number) => current() && set({ reading: { done, total } });
        await present(path, items, show, onBatch, file ? 0 : LAYOUT_PATIENCE_MS);
      } catch (e) {
        if (!current()) return;
        // A tab that was there before may be on a drive that comes back.
        if (!tabsBefore.some((tab) => tab.path === path)) setTabs(get().settings.tabs.filter((tab) => tab.path !== path));
        if (get().loading) set({ loading: false, reading: null, folder: null });
        get().notify(`error:${e}`);
      }
    },

    openPath: async (path) => {
      const { sheet } = get();
      // A photo opened from outside comes to the front of what is only being read.
      if (sheet === "help" || sheet === "keys" || sheet === "settings" || sheet === "changelog" || sheet === "privacy") set({ sheet: null });
      try {
        const { folder, file } = await api.openTarget(path);
        await get().openFolder(folder, file ?? undefined);
      } catch (e) {
        const msg = String(e);
        if (msg.includes("photosLibrary") && get().info?.apple_photos) {
          get().setSheet("photos");
          get().notify("photosLibrary");
          return;
        }
        get().notify(/^(notFound|notImage|photosLibrary)/.test(msg) ? msg : `error:${msg}`);
      }
    },

    openPaths: async (paths) => {
      if (paths.length > 1 && !get().info?.mobile) {
        const targets = await Promise.all(paths.map((path) => api.openTarget(path).catch(() => null)));
        const folders = [...new Set(targets.flatMap((target) => (target && !target.file ? target.folder : [])))];
        if (folders.length) {
          if (get().pendingRatings) return get().notify("ratingBusy");
          addTabs(folders);
          return get().openPath(folders[0]);
        }
      }
      await get().openPath(paths[0]);
    },

    closeTab: (path) => {
      const { folder, settings: { tabs } } = get();
      if (path !== folder) return setTabs(tabs.filter((tab) => tab.path !== path));
      const at = tabs.findIndex((tab) => tab.path === path);
      const next = tabs[at + 1] ?? tabs[at - 1];
      if (!next) return get().closeFolder();
      if (get().pendingRatings) return get().notify("ratingBusy");
      setTabs(tabs.filter((tab) => tab.path !== path));
      void get().openFolder(next.path);
    },
    closeOtherTabs: (path) => {
      if (path !== get().folder) {
        if (get().pendingRatings) return get().notify("ratingBusy");
        void get().openFolder(path);
      }
      setTabs(get().settings.tabs.filter((tab) => tab.path === path));
    },
    stepTab: (by) => {
      const { folder, settings: { tabs } } = get();
      if (!tabs.length) return;
      const at = tabs.findIndex((tab) => tab.path === folder);
      const next = tabs[at < 0 ? (by > 0 ? 0 : tabs.length - 1) : (at + by + tabs.length) % tabs.length];
      if (next.path !== folder) void get().openFolder(next.path);
    },

    flushEdits,
    closeFolder: () => {
      if (get().pendingRatings) return get().notify("ratingBusy");
      setTabs(get().settings.tabs.filter((tab) => tab.path !== get().folder));
      leaveCurrent();
      rememberFolder(null);
      set({
        failedRatings: {},
        folder: null,
        viewed: new Set(),
        later: {},
        loading: false,
        reading: null,
        localRatings: {},
        deep: false,
        tree: false,
        returned: false,
        subfolder: null,
        items: [],
        itemById: new Map(),
        cameras: {},
        rawCameras: {},
        serials: {},
        lenses: {},
        focals: {},
        gridExif: {},
        rawClip: {},
        exposures: {},
        curves: {},
        cameraFilter: null,
        lensFilter: null,
        focalFilter: null,
        typeFilter: "all",
        stacks: [],
        stackOf: {},
        expanded: [],
        viewer: null,
        selection: [],
        hiddenSelection: [],
        cursor: null,
        renamed: null,
      });
    },

    reload: async () => {
      if (get().pendingRatings) return get().notify("ratingBusy");
      clearHistory();
      const { folder } = get();
      if (!folder) return;
      const at = position();
      const current = currentVisit(folder);
      const { items, deep } = await scanFolder(folder);
      if (!current()) return;
      const keep = items.find((it) => it.paths.some((p) => shotKey(it.dir, p) === at));
      const tree = treeFor(deep);
      const subfolder = deep ? folderFor(items, get().subfolder, tree) : null;
      // The photos shown until then stay, so the grid changes once.
      await present(folder, items, (layout) => {
        set({
          items,
          itemById: indexOf(items),
          deep,
          tree,
          subfolder,
          metas: {},
          rawClip: {},
          dates: {},
          hdr: {},
          cameras: {},
          rawCameras: {},
          serials: {},
          lenses: {},
          focals: {},
          gridExif: {},
          stacks: [],
          stackOf: {},
          viewer: null,
          selection: [],
          hiddenSelection: [],
          cursor: keep?.id ?? null,
          ...(layout ? layout() : undefined),
        });
        if (layout) settle();
      });
    },

    refresh: (manual = false) => {
      const run = refreshing.then(() => relist(manual));
      refreshing = run.catch(() => {});
      return run;
    },

    gridSpot: () => {
      const { folder, subfolder } = get();
      return folder ? positions.get(folder)?.get(subfolder ?? "")?.spot : undefined;
    },
    rememberGridSpot: (spot) => {
      const { tree, folder, subfolder, loading } = get();
      if (tree && folder && !loading) positionIn(folder, subfolder ?? "").spot = spot;
    },

    setSubfolder: (wanted, passing) => {
      const { tree, folder, subfolder: here, trails } = get();
      // In flat mode the sidebar narrows a single grid. Tree navigation opens a different folder.
      if (!tree) {
        filterGrid({ subfolder: wanted }, true);
        return save();
      }
      const dir = wanted ?? "";
      if (dir === here) return;
      const up = ancestry(here ?? "").includes(dir);
      if (folder && !up && !passing) delete positionIn(folder, dir).spot;
      showFolder(dir, up, passing || !folder ? undefined : { ...trails, [folder]: leave(trails[folder] ?? NO_TRAIL, here ?? "") });
    },

    stepFolder: (by, allowClose = true) => {
      const { tree, folder, subfolder, items, trails } = get();
      if (!folder) return;
      const here = subfolder ?? "";
      const trail = trails[folder] ?? NO_TRAIL;
      const next = tree ? step(trail, here, by, (dir) => hasFolder(items, dir)) : null;
      if (next) return showFolder(next.dir, true, { ...trails, [folder]: next.trail });
      // A stale history may be nonempty even though every destination is gone.
      const branch = by < 0 ? "past" : "future";
      if (tree && trail[branch].length) set({ trails: { ...trails, [folder]: { ...trail, [branch]: [] } } });
      if (by < 0 && allowClose) get().closeFolder();
    },

    setFolderView: (folderView) => {
      get().setSettings({ folderView });
      const { folder, deep, items, subfolder } = get();
      if (!folder || !deep) return;
      const tree = treeFor(deep);
      // Into the tree a folder narrowed to stays the one shown; out of it every photo is.
      set({ tree, subfolder: tree ? nearestFolder(items, subfolder ?? "") : null, returned: false, selection: [], hiddenSelection: [], cursor: null });
      const first = visibleEntries(get())[0];
      if (first) set({ cursor: first.id });
      save();
    },

    setFilter: (filter) => {
      filterGrid({ filter });
      save();
    },
    setStarFilter: (stars) => {
      filterGrid({ starFilter: normalizeStarFilter(stars) });
      save();
    },
    toggleStarFilter: (star) => {
      const cur = get().starFilter;
      const next = cur.includes(star) ? cur.filter((n) => n !== star) : normalizeStarFilter([...cur, star]);
      filterGrid({ starFilter: next });
      save();
    },
    setHdrOnly: (hdrOnly) => {
      filterGrid({ hdrOnly });
      save();
    },
    setCameraFilter: (cameraFilter) => {
      filterGrid({ cameraFilter });
      save();
    },
    setLensFilter: (lensFilter) => {
      filterGrid({ lensFilter });
      save();
    },
    setFocalFilter: (focalFilter) => {
      filterGrid({ focalFilter });
      save();
    },
    setTypeFilter: (typeFilter) => {
      filterGrid({ typeFilter });
      save();
    },
    setQuery: (query) => {
      filterGrid({ query });
      save();
    },
    clearFilters: () => {
      filterGrid({
        filter: "all",
        starFilter: [],
        hdrOnly: false,
        cameraFilter: null,
        lensFilter: null,
        focalFilter: null,
        typeFilter: "all",
        // In a tree the folder shown is where the user is, not a filter.
        subfolder: get().tree ? get().subfolder : null,
        tagFilter: [],
        query: "",
      }, true);
      save();
    },
    removeRecent: (path) => {
      const recents = get().settings.recents.filter((r) => r !== path);
      get().setSettings({ recents });
    },
    clearRecents: () => {
      get().setSettings({ recents: [] });
    },
    setSort: (sortBy) => {
      if (sortBy === "custom" && !get().order.length) {
        set({ order: allInOrder(get()).map((it) => shotKey(it.dir, it.id)) });
        save();
      }
      get().setSettings({ sortBy });
    },
    moveCells: (cells, to) => {
      const entries = visibleEntries(get());
      const moving = new Set(framesOf(entries, cells).map((it) => it.id));
      if (!moving.size) return;
      const shown = entries.flatMap((e) => e.members);
      const rest = allInOrder(get()).filter((it) => !moving.has(it.id));
      // Before the first photo from `to` on that stays where it is; with none, after the last one before it.
      const next = entries.slice(to).flatMap((e) => e.members).find((it) => !moving.has(it.id));
      const prev = entries.slice(0, to).flatMap((e) => e.members).reverse().find((it) => !moving.has(it.id));
      const at = next ? rest.indexOf(next) : prev ? rest.indexOf(prev) + 1 : 0;
      rest.splice(at, 0, ...shown.filter((it) => moving.has(it.id)));
      set({ order: rest.map((it) => shotKey(it.dir, it.id)) });
      save();
    },
    alignClocks: (ids) => {
      const { dates, cameras, clocks, itemById, notify } = get();
      // The camera corrected before stays the one that is moved.
      if (ids.length !== 2) return notify("clocksPick");
      // A collapsed cell is keyed by the first member but shows its cover.
      const grid = visibleEntries(get());
      const shown = ids.map((id) => grid.find((cell) => cell.id === id)?.item.id ?? id);
      const [a, b] = shown.sort((x, y) => Number(cameras[x] in clocks) - Number(cameras[y] in clocks));
      if (!cameras[a] || !cameras[b] || cameras[a] === cameras[b]) return notify("clocksPick");
      const by = dates[a] && dates[b] ? between(takenAt({ dates, clocks, cameras }, itemById.get(a)!), dates[b]) : null;
      if (by == null) return notify("clocksUndated");
      const next = { ...clocks, [cameras[b]]: by };
      if (!by) delete next[cameras[b]];
      set({ clocks: next });
      if (get().settings.sortBy !== "time") get().setSort("time");
      notify(`clocksAligned:${clockText(by)},${cameras[b]}`);
      save();
    },
    clearClocks: () => {
      set({ clocks: {} });
      save();
    },
    clearOrder: () => {
      set({ order: [] });
      save();
    },
    renamePhotos: async (ids, rule) => {
      if (get().pendingRatings) { get().notify("ratingBusy"); return false; }
      if (get().settings.localOnly) { get().notify("readOnly"); return false; }
      const { folder, itemById } = get();
      const shots = ids.flatMap((id) => itemById.get(id) ?? []);
      if (!folder || !shots.length) return false;
      let moves: [string, string][];
      try {
        // A Live Photo's movie is named with its still.
        moves = await api.renamePhotos(shots.map((it) => (it.live ? [...it.paths, it.live] : it.paths)), rule);
      } catch (e) {
        get().notify(`renameFailed:${e}`);
        return false;
      }
      if (get().folder !== folder) return true;
      takeMoves(moves);
      set({ renamed: moves.length ? { count: shots.length, moves } : null });
      get().notify(`renamed:${shots.length}`);
      return true;
    },
    undoRename: async () => {
      if (get().pendingRatings) return get().notify("ratingBusy");
      if (get().settings.localOnly) return get().notify("readOnly");
      const { renamed, folder } = get();
      if (!renamed || !folder) return;
      try {
        await api.undoRename(renamed.moves);
      } catch (e) {
        return get().notify(`renameFailed:${e}`);
      }
      if (get().folder !== folder) return;
      set({ renamed: null });
      takeMoves(renamed.moves.map(([from, to]) => [to, from]));
      get().notify(`renameUndone:${renamed.count}`);
    },
    deselectAll: () => {
      set({ selection: [], hiddenSelection: [] });
      save();
    },
    select: (ids, cursor) => {
      set({ selection: ids, cursor: cursor === undefined ? ids[ids.length - 1] ?? null : cursor });
      save();
    },
    toggleStack: (key) => {
      const { expanded } = get();
      restack({ expanded: expanded.includes(key) ? expanded.filter((k) => k !== key) : [...expanded, key] }, true);
    },

    openViewer: (id, compare) => {
      const ids = visibleItems(get()).map((it) => it.id);
      const candidates = new Set(compare);
      const shown = compare ? ids.filter((c) => candidates.has(c)) : [];
      const index = ids.indexOf(shown.length > 1 ? shown[0] : id);
      if (index >= 0) set({ viewer: shown.length > 1 ? { ids, index, compare: shown } : { ids, index } });
      save();
    },
    closeViewer: () => {
      const v = get().viewer;
      if (!v) return;
      // Back in the grid the photo may be inside a folded stack.
      const id = cellOf(v.ids[v.index]);
      // A selection made in the grid survives a look at one of its photos.
      const { selection } = get();
      const s = get();
      const keep = selection.includes(id) ? selection : [];
      const visited = new Set(s.viewed);
      if (s.filter === "unseen" || s.filter === "later") {
        // A folded cell represents all its frames. A just-viewed photo
        // may already have disappeared from the unseen grid.
        const cells = new Map(visibleEntries(s).map((entry) => [entry.id, entry]));
        const frames = keep.flatMap((key) => cells.get(key)?.members.map((m) => m.id) ?? [key]);
        filterGrid({ viewer: null, viewed: visited }, true, [...frames, ...s.hiddenSelection]);
        if (!get().selection.length) set({ cursor: visibleEntries(get())[0]?.id ?? null });
      } else set({ viewer: null, viewed: visited, selection: keep, cursor: id });
      save();
    },
    setViewerIndex: (index) => {
      const v = get().viewer;
      if (v && index >= 0 && index < v.ids.length) set({ viewer: { ...v, index } });
      save();
    },

    rate: (ids, stars) => rateTargets(ids.map((id) => [id, stars]), true),

    flag: (ids, value) => {
      const { itemById, flags } = get();
      const next = { ...flags }, later = { ...get().later };
      for (const id of ids) {
        flagTouched.add(id);
        const item = itemById.get(id);
        for (const p of item?.paths ?? []) {
          delete later[shotKey(item!.dir, p)];
          if (value === 0) delete next[shotKey(item!.dir, p)];
          else next[shotKey(item!.dir, p)] = value;
        }
      }
      edit(ids, { flags: next, later });
      save();
      syncFlagXmp(ids, value);
    },

    deletePhotos: (ids, ask) => {
      if (get().pendingRatings) return get().notify("ratingBusy");
      if (get().settings.localOnly) return get().notify("readOnly");
      const { info, itemById, doomed } = get();
      if (doomed?.busy) return;
      ids = ids.filter((id) => itemById.has(id));
      if (!ids.length) return get().notify("selectFirst");
      // Like the camera's protect, a lock keeps a photo from being deleted.
      const kept = ids.filter((id) => itemById.get(id)?.locked).length;
      ids = ids.filter((id) => !itemById.get(id)?.locked);
      if (!ids.length) return get().notify(`lockedKept:${kept}`);
      const forGood = !info?.trash;
      if (!forGood && !(ask ?? ids.length + kept > 1)) return void erase(ids, false, kept);
      set({ doomed: { ids, forGood, kept } });
      get().setSheet("delete");
    },

    confirmDelete: async () => {
      if (get().settings.localOnly) return get().notify("readOnly");
      const asked = get().doomed;
      if (!asked || asked.busy) return;
      set({ doomed: { ...asked, busy: true } });
      await erase(asked.ids, asked.forGood, asked.kept);
      // Unless it has asked the next question by now.
      if (get().doomed?.busy) {
        set({ doomed: null });
        if (get().sheet === "delete") get().setSheet(null);
      }
    },

    cancelDelete: () => {
      if (get().doomed?.busy) return;
      set({ doomed: null });
      if (get().sheet === "delete") get().setSheet(null);
    },

    unlockPhotos: (ids) => {
      if (get().settings.localOnly) return get().notify("readOnly");
      const { itemById, unlocking } = get();
      if (unlocking?.busy) return;
      ids = ids.filter((id) => itemById.get(id)?.locked);
      if (!ids.length) return;
      set({ unlocking: { ids } });
      get().setSheet("unlock");
    },

    confirmUnlock: async () => {
      if (get().settings.localOnly) return get().notify("readOnly");
      const asked = get().unlocking;
      const folder = get().folder;
      if (!asked || asked.busy || !folder) return;
      set({ unlocking: { ...asked, busy: true } });
      const shots = asked.ids.map((id) => get().itemById.get(id)).filter((it): it is Item => !!it);
      // On the queue of the other writes: what a locked JPEG was given goes into it now.
      const run = metadataWrites.then(() => api.unlockPhotos(shots.map((it) => it.paths)));
      metadataWrites = run.catch(() => {});
      const done = await run.catch((e) => ({ failed: shots.map((_, i) => i), reason: String(e) }));
      set({ unlocking: null });
      if (get().sheet === "unlock") get().setSheet(null);
      if (get().folder !== folder) return;
      const stuck = new Set(done.failed.map((i) => shots[i]?.id));
      const freed = new Set(shots.filter((it) => !stuck.has(it.id)).map((it) => it.id));
      if (freed.size) set({ items: get().items.map((it) => (freed.has(it.id) ? { ...it, locked: false } : it)) });
      get().notify(stuck.size ? `unlockFailed:${stuck.size},${done.reason ?? ""}` : `unlocked:${freed.size}`);
      // Their files may have changed; the listing tells.
      if (freed.size) void get().refresh();
    },

    cancelUnlock: () => {
      if (get().unlocking?.busy) return;
      set({ unlocking: null });
      if (get().sheet === "unlock") get().setSheet(null);
    },

    addTag: (name) => {
      const clean = tagName(name);
      if (!clean) return null;
      const { tags } = get();
      remember(clean);
      const known = tags.find((tag) => sameName(tag.name, clean));
      if (known) return known.id;
      const number = tags.reduce((max, tag) => Math.max(max, Number(tag.id.slice(1)) || 0), 0) + 1;
      // The first colour no tag has yet; with all of them taken, round again.
      const free = TAG_COLORS.findIndex((_, i) => !tags.some((tag) => tag.color === i));
      const tag: Tag = { id: `t${number}`, name: clean, color: free >= 0 ? free : tags.length % TAG_COLORS.length };
      set({ tags: [...tags, tag] });
      save();
      return tag.id;
    },

    renameTag: (id, name) => {
      const clean = tagName(name);
      const { tags, items, tagged } = get();
      if (!clean || tags.some((tag) => tag.id !== id && sameName(tag.name, clean))) return false;
      const affected = items.filter((it) => tagsOf(tagged, it).includes(id)).map((it) => it.id);
      affected.forEach((itemId) => tagTouched.add(itemId));
      set({ tags: tags.map((tag) => (tag.id === id ? { ...tag, name: clean } : tag)) });
      remember(clean);
      save();
      syncTagsXmp(affected);
      return true;
    },

    recolorTag: (id) => {
      set({ tags: get().tags.map((tag) => (tag.id === id ? { ...tag, color: (tag.color + 1) % TAG_COLORS.length } : tag)) });
      save();
    },

    removeTag: (id) => {
      clearHistory();
      const { tags, tagged, tagFilter, items } = get();
      const affected = items.filter((it) => tagsOf(tagged, it).includes(id)).map((it) => it.id);
      affected.forEach((itemId) => tagTouched.add(itemId));
      const next: Record<string, string[]> = {};
      for (const [key, ids] of Object.entries(tagged)) {
        const kept = ids.filter((t) => t !== id);
        if (kept.length) next[key] = kept;
      }
      applyVisiblePatch({ tags: tags.filter((tag) => tag.id !== id), tagged: next, tagFilter: tagFilter.filter((t) => t !== id) });
      save();
      syncTagsXmp(affected);
    },

    tag: (ids, tagId, on) => {
      const { itemById, tagged, tags } = get();
      const targets: Item[] = [];
      const seenIds = new Set<string>();
      for (const id of ids) {
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        const item = itemById.get(id);
        if (item) targets.push(item);
      }
      if (!targets.length || !tags.some((tag) => tag.id === tagId)) return false;
      const add = on ?? !targets.every((it) => tagsOf(tagged, it).includes(tagId));
      const next = { ...tagged };
      for (const item of targets) {
        tagTouched.add(item.id);
        const now = tagsOf(tagged, item).filter((t) => t !== tagId);
        if (add) now.push(tagId);
        for (const p of item.paths) {
          if (now.length) next[shotKey(item.dir, p)] = now;
          else delete next[shotKey(item.dir, p)];
        }
      }
      edit(targets.map((it) => it.id), { tagged: next });
      save();
      syncTagsXmp(targets.map((it) => it.id));
      return add;
    },

    setTagFilter: (tagFilter) => {
      filterGrid({ tagFilter });
      save();
    },

    setLook: (ids, look) => {
      const { itemById, looks } = get();
      const next = { ...looks };
      for (const id of ids) {
        const item = itemById.get(id);
        for (const p of item?.paths ?? []) {
          if (look) next[shotKey(item!.dir, p)] = look;
          else delete next[shotKey(item!.dir, p)];
        }
      }
      edit(ids, { looks: next });
      save();
      const { settings } = get();
      if (look && look !== NO_LOOK && ids.length && get().library.some((l) => l.id === look)) {
        get().setSettings({ lookMeta: { ...settings.lookMeta, [look]: { ...settings.lookMeta[look], used: Date.now() } } });
      }
    },
    setExposure: (ids, ev) => {
      const { itemById, exposures, settings } = get();
      const clamped = Number.isFinite(ev) ? Math.round(Math.max(-5, Math.min(5, ev)) * 10) / 10 : 0;
      const next = { ...exposures };
      const rawPaths: string[] = [];
      for (const id of ids) {
        const item = itemById.get(id);
        for (const p of item?.paths ?? []) {
          if (Math.abs(clamped) >= 0.05) next[shotKey(item!.dir, p)] = clamped;
          else delete next[shotKey(item!.dir, p)];
          if (isRawPath(p)) rawPaths.push(p);
        }
      }
      edit(ids, { exposures: next });
      save();
      if (!settings.localOnly && settings.xmpSync && rawPaths.length) {
        queueXmp(rawPaths.map((path) => ({ paths: [path], ev: clamped })));
      }
    },
    setCurve: (ids, curve) => {
      const { itemById, curves, settings } = get();
      const points = parseCurve(curve);
      const value = points && !isLinear(points) ? encodeCurve(points) : null;
      const next = { ...curves };
      const rawPaths: string[] = [];
      for (const id of ids) {
        const item = itemById.get(id);
        for (const p of item?.paths ?? []) {
          if (value) next[shotKey(item!.dir, p)] = value;
          else delete next[shotKey(item!.dir, p)];
          if (isRawPath(p)) rawPaths.push(p);
        }
      }
      edit(ids, { curves: next });
      save();
      if (!settings.localOnly && settings.xmpSync && rawPaths.length) {
        queueXmp(rawPaths.map((path) => ({ paths: [path], curve: value ?? "" })));
      }
    },
    setLibrary: (library) => set({ library }),

    setCrop: (ids, crop) => {
      const { itemById, crops } = get();
      const next = { ...crops };
      for (const id of ids) {
        const item = itemById.get(id);
        for (const p of item?.paths ?? []) {
          if (crop) next[shotKey(item!.dir, p)] = crop;
          else delete next[shotKey(item!.dir, p)];
        }
      }
      edit(ids, { crops: next });
      save();
    },

    turn: (ids, by) => {
      const { itemById, crops, turns } = get();
      const [nextTurns, nextCrops] = [{ ...turns }, { ...crops }];
      const seenIds = new Set<string>();
      for (const id of ids) {
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        const item = itemById.get(id);
        if (!item) continue;
        const q = quarter(turnOf(turns, item) + by);
        const crop = cropOf(crops, item);
        // The crop was drawn on the photo as it was turned, and stays on the same part of it.
        const moved = crop && turnRect({ x: crop[0], y: crop[1], w: crop[2], h: crop[3] }, by);
        for (const p of item.paths) {
          const key = shotKey(item.dir, p);
          if (q) nextTurns[key] = q;
          else delete nextTurns[key];
          if (crop && moved) nextCrops[key] = crop[4] ? [moved.x, moved.y, moved.w, moved.h, crop[4]] : [moved.x, moved.y, moved.w, moved.h];
        }
      }
      edit(ids, { turns: nextTurns, crops: nextCrops });
      save();
    },

    loadMeta: (id) => {
      const cached = get().metas[id];
      if (cached) return Promise.resolve(cached);
      let pending = pendingMeta.get(id);
      if (!pending) {
        const raw = get().itemById.get(id)?.paths.find((p) => p !== id);
        // A JPEG has no RAW format info, so the RAW beside it is nearly always read too: at the same time, as one after the other doubles the wait on a network share.
        const early = raw && isRawPath(raw) ? api.readMeta(raw).catch(() => null) : null;
        pending = api
          .readMeta(id)
          .then(async (meta) => {
            // An edited or re-saved JPEG may have lost its maker notes, RAW format info, or RAW sensor clip capability; the paired RAW still has them.
            if (raw && (!meta.af || !meta.look || !meta.details?.raw_format || (!meta.raw && isRawPath(raw)))) {
              const other = await (early ?? api.readMeta(raw).catch(() => null));
              if (other) {
                const md = meta.details;
                const od = other.details;
                meta = {
                  ...meta,
                  af: meta.af ?? other.af ?? null,
                  look: meta.look ?? other.look ?? null,
                  raw_clip_supported: !!(meta.raw_clip_supported || other.raw_clip_supported),
                  exif: {
                    ...meta.exif,
                    lens: meta.exif.lens ?? other.exif.lens,
                    body_serial: meta.exif.body_serial ?? other.exif.body_serial,
                    lens_serial: meta.exif.lens_serial ?? other.exif.lens_serial,
                    gps: meta.exif.gps ?? other.exif.gps,
                  },
                  details: md && od ? {
                    ...od,
                    ...Object.fromEntries(Object.entries(md).filter(([, v]) => v != null && (!Array.isArray(v) || v.length > 0))),
                    raw_format: od.raw_format ?? md.raw_format,
                  } as Meta["details"] : (md ?? od ?? null),
                };
              }
            }
            set({ metas: { ...get().metas, [id]: meta } });
            return meta;
          })
          .catch(() => null)
          .finally(() => pendingMeta.delete(id));
        pendingMeta.set(id, pending);
      }
      return pending;
    },

    checkRawClip: async (id) => {
      const cur = get().rawClip[id];
      if (cur === "loading" || (cur && typeof cur === "object")) return;
      const item = get().itemById.get(id);
      if (!item?.raw) return;
      const rawPath = item.paths.find(isRawPath) ?? item.id;
      set({ rawClip: { ...get().rawClip, [id]: "loading" } });
      try {
        const stats = await api.rawClipStats(rawPath);
        set({ rawClip: { ...get().rawClip, [id]: stats } });
      } catch {
        set({ rawClip: { ...get().rawClip, [id]: "error" } });
      }
    },

    setSheet: (sheet) => {
      if (get().settings.localOnly && (sheet === "rename" || sheet === "transfer")) return get().notify("readOnly");
      if (!sheet && offerWaiting) sheet = "update";
      if (sheet === "update") offerWaiting = false;
      set({ sheet, ...(sheet === "settings" ? { settingsTab: "general" as SettingsTab } : {}) });
    },

    openSettings: (tab = "general") => {
      set({ sheet: "settings", settingsTab: tab });
    },
    setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
    notify: (text) => {
      const id = ++toastSeq;
      if (isFailure(text)) {
        set({ alert: { id, text } });
        return get().holdAlert(false);
      }
      set({ toast: { id, text } });
      setTimeout(() => get().toast?.id === id && set({ toast: null }), 2600);
    },
    dismissAlert: () => {
      clearTimeout(alertTimer);
      alertTimer = undefined;
      set({ alert: null });
    },
    holdAlert: (held) => {
      clearTimeout(alertTimer);
      alertTimer = held ? undefined : setTimeout(() => set({ alert: null }), ALERT_MS);
    },
    flashHud: (event) => {
      const id = ++hudSeq;
      clearTimeout(hudTimer);
      set({ hud: { id, ...event } });
      hudTimer = setTimeout(() => get().hud?.id === id && set({ hud: null }), 920);
    },
    saveToPhotos: async (items) => {
      if (!items.length) return get().notify("selectFirst");
      get().notify("savingToPhotos");
      try {
        const saved = await api.saveToPhotos(items);
        get().notify(`savedToPhotos:${saved},${items.filter((it) => it.live).length}`);
      } catch (e) {
        get().notify(String(e) === "denied" ? "photosDenied" : `photosFailed:${e}`);
      }
    },

    checkUpdate: async (manual = false) => {
      const { info, update } = get();
      if (!info?.updater || ["checking", "downloading", "installing"].includes(update.phase)) return;
      set({ update: { ...update, phase: "checking", error: null } });
      try {
        const offer = await api.updateCheck();
        if (!offer) return set({ update: { ...NO_UPDATE, phase: "current" } });
        set({ update: { ...NO_UPDATE, phase: offer.ready ? "ready" : "available", offer } });
        if (manual) return offerUpdate(get);
        if (offer.ready || offer.version === get().settings.skippedUpdate) return;
        if (get().settings.checkUpdates) await get().downloadUpdate();
        else offerUpdate(get);
      } catch (e) {
        // A check of its own that fails leaves things as they were.
        set({ update: manual ? { ...NO_UPDATE, phase: "failed", error: String(e) } : update });
      }
    },

    downloadUpdate: async () => {
      const { offer, phase, restart } = get().update;
      if (!offer || ["downloading", "ready", "installing"].includes(phase)) return;
      set({ update: { phase: "downloading", offer, progress: null, error: null, restart } });
      const off = await listen<UpdateProgress>("update-progress", ({ payload }) => {
        const now = get().update;
        if (now.phase === "downloading") set({ update: { ...now, progress: payload } });
      }).catch(() => null);
      try {
        await api.updateDownload();
        const ready = { ...offer, ready: true };
        if (get().update.restart) return restartIntoUpdate(ready);
        set({ update: { ...NO_UPDATE, phase: "ready", offer: ready } });
        offerUpdate(get);
      } catch (e) {
        const error = String(e);
        set({ update: error === "cancelled" ? { ...NO_UPDATE, phase: "available", offer } : { ...NO_UPDATE, phase: "failed", offer, error } });
      } finally {
        off?.();
      }
    },

    installUpdate: async () => {
      const { offer, phase } = get().update;
      if (!offer || phase === "installing") return;
      if (phase === "ready") return restartIntoUpdate(offer);
      if (phase === "downloading") return set({ update: { ...get().update, restart: true } });
      set({ update: { ...get().update, restart: true } });
      await get().downloadUpdate();
    },

    updateLater: () => {
      const { update } = get();
      if (update.restart) set({ update: { ...update, restart: false } });
    },

    cancelUpdate: () => {
      api.updateCancel().catch(() => {});
    },

    skipUpdate: () => {
      const { offer, phase } = get().update;
      if (offer) get().setSettings({ skippedUpdate: offer.version });
      if (offer && phase === "ready") {
        api.updateDiscard().catch(() => {});
        set({ update: { ...NO_UPDATE, phase: "available", offer: { ...offer, ready: false } } });
      }
      get().setSheet(null);
    },
  };
});
