import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Fragment, memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { NO_LOOK, api, imageUrl, isNefPath, isRawPath, type Item, type StackKind } from "../lib/api";
import { copyOriginals, copyPicture } from "../lib/clipboard";
import { PassPanel, SaveStatus, useSaveStatus } from "./PassPanel";
import { editIn, editorMenu } from "../lib/editor";
import { importLooks, lookName, lookPicker, saveCameraLooks } from "../lib/looks";
import { useLocale, useT } from "../lib/i18n";
import { stackDisplay } from "../lib/stackDisplay";
import { configure, libraryFilters, presetFilters, useLibraryTools, type Tool } from "../lib/libraryTools";
import { availableTools, captionText, LibraryOptions, LibraryTips, toolLabels, type LibraryPanel } from "./LibraryOptions";
import { RATE_ACTIONS, TAG_ACTIONS, actionFor, heldTooLong, isComposing, isTyping, keyCaps, keyOf, ratingOf, tagOf } from "../lib/shortcuts";
import { useShallow } from "zustand/react/shallow";
import { cropOf, curveOf, exposureOf, flagOf, matching, passOf, focalBandOf, folderName, framesOf, lookOf, tagsOf, turnOf, useStore, visibleEntries, type Entry, type FlagFilter, type FocalBand, type SortBy, type TypeFilter } from "../lib/store";
import { turnRect } from "../lib/turn";
import { ContextMenu, IconButton, Menu, Segmented, Stars, tipProps, type MenuItem, type MenuSearch } from "../ui/controls";
import { Icon } from "../ui/Icon";
import { ThumbImg } from "../ui/ThumbImg";
import { useWheelSize } from "../lib/wheelSize";
import { chooseFolder, importPhotos, openFile } from "./Welcome";
import { FolderTabs } from "./FolderTabs";
import { FolderCards, folderPath, FolderSidebar, findFolders, folderMenu } from "./Folders";
import { folderTree, parentDir } from "../lib/folders";
import { NO_TRAIL, destination, type GridSpot } from "../lib/trail";
import { MAX_PANES } from "./Compare";
import { BatchInspector, PhotoInspector } from "./Inspector";
import { lookSource } from "./Pane";
import { TagDot, TagMenu, tagsOn, type TagMenuHandle } from "./Tags";

/** Search long lists without including management commands in the results. */
function listSearch(items: Extract<MenuItem, { onSelect: () => void }>[], placeholder: string, empty: string): MenuSearch | undefined {
  if (items.length <= 8) return;
  return { placeholder, find: (q) => {
    const needle = q.toLocaleLowerCase();
    const hits = items.filter((item) => item.label.toLocaleLowerCase().includes(needle));
    return hits.length ? hits : [{ label: empty, disabled: true, onSelect: () => {} }];
  } };
}

const GAP = 6;
const THUMB_EDGE = 512;
/** Smallest cell size of the slider and Ctrl + wheel; the largest is two cells to a row. */
const THUMB_MIN = 110;
/** Thumbnails for cells wider than this many device pixels are asked for at twice the size. */
const THUMB_SHARP = 600;
/** Wait out a fling before warming just beyond the mounted cells. */
const WARM_DELAY_MS = 650;
const OVERSCAN_ROWS = 4;
const CELL_INSET = 5;
/** A new cell waits this long before asking for its thumbnail, so rows flung past cost nothing. */
const SETTLE_MS = 60;
// The decoder schedules the newest thumbnails first. Let visible rows start
// before posting speculative requests for rows just outside the viewport.
const OVERSCAN_DELAY_MS = 460;
/** A press held this long on a touch screen starts selecting. */
const HOLD_MS = 420;
/** A drag shorter than this is still a click. */
const DRAG_SLOP = 6;
/** How long a click waits to see whether it is a double click. */
const DOUBLE_CLICK_MS = 320;
/** Dragging a selection this close to the top or bottom scrolls the grid. */
const SCROLL_EDGE = 56;
/** Cells at least this wide name up to `NAMED_TAGS` tags; smaller ones, and more tags, show the colours alone. */
const TAG_NAMES_FROM = 150;
const NAMED_TAGS = 2;
const MAX_TAG_DOTS = 5;
/** Height kept at the bottom of a cell for the file name, when names are shown. */
const NAME_ROOM = 18;
/** Room left under the last row around the selection bar: its distance from the edge and a gap above it. */
const BAR_MARGIN = 32;
/** A grid up to this wide shows the bar in rows; German needs about 720 for one. */
const NARROW = 760;

/** Width/height of thumbnails already seen, so badges sit on the picture itself. */
const ratios = new WeakMap<Item, number>();

type Box = { x0: number; y0: number; x1: number; y1: number };

const Cell = memo(function Cell(props: {
  /** The grid cell's id: the photo's own, or the first frame of a folded stack. */
  id: string;
  /** The photo shown. */
  item: Item;
  overscan: boolean;
  /** Folded stack: how many frames it holds. Opened stack: this frame's place in it. */
  stack: StackKind | null;
  stackKey: string;
  stackOpen: boolean;
  stackIndex: number;
  stackTotal: number;
  stackLabel: string;
  /** What the lock badge says, for a locked photo. */
  lockedLabel: string;
  rating: number;
  flag: number;
  /** Name of the look chosen for this photo, if any. */
  look: string;
  /** Saved RAW exposure compensation in EV, or 0 if untouched. */
  ev: number;
  hdr: boolean;
  /** The photo's tags, one to a line: place in the palette, a tab, the name. */
  tags: string;
  /** Quarter turns clockwise the photo was given. */
  turn: number;
  /** The file name written under the photo; empty, none is. */
  name: string;
  caption: string;
  /** Apple Photos style full-bleed square crop vs original aspect ratio. */
  square: boolean;
  selected: boolean;
  /** Being dragged to another place. */
  lifted: boolean;
  /** The photo the keyboard acts on when nothing is selected. */
  cursor: boolean;
  size: number;
  height: number;
  left: number;
  top: number;
  checkLabel: string;
  pickLabel: string;
  rejectLabel: string;
  onPress: (id: string, shown: string, e: React.MouseEvent) => void;
  onCheck: (id: string, e: React.MouseEvent) => void;
  onOpen: (id: string, shown: string, e: React.MouseEvent) => void;
  /** Desktop: inline hover quick pick/reject. */
  onQuickFlag?: (id: string, value: number) => void;
  /** Desktop: right-click context menu. */
  onContext?: (id: string, shown: string, e: React.MouseEvent) => void;
  /** Opens or folds the stack. */
  onStack: (key: string) => void;
  /** Touch screens: a long press. */
  onHold?: (id: string) => void;
}) {
  const { id, item, rating, flag, selected, size, square } = props;
  const folded = !!props.stack && !props.stackOpen;
  const seen = ratios.has(item);
  const [ratio, setRatio] = useState(ratios.get(item) ?? 0);
  const [asked, setAsked] = useState(seen);
  const [ready, setReady] = useState(seen);
  const hold = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number; fired: boolean } | null>(null);
  useEffect(() => {
    if (asked) return;
    const timer = setTimeout(() => setAsked(true), props.overscan ? OVERSCAN_DELAY_MS : SETTLE_MS);
    return () => clearTimeout(timer);
  }, [asked, props.overscan]);
  useEffect(() => () => clearTimeout(hold.current?.timer), []);

  const tags = props.tags ? props.tags.split("\n").map((line) => line.split("\t")) : [];
  const named = size >= TAG_NAMES_FROM && tags.length <= NAMED_TAGS;
  const inner = size - CELL_INSET * 2;
  const room = (props.name ? NAME_ROOM : 0) + (props.caption ? NAME_ROOM : 0);
  const tall = Math.max(1, props.height - CELL_INSET * 2 - room);
  // `ratio` is the upright thumbnail's; a photo turned a quarter is the other way round.
  const turn = props.turn;
  const shown = ratio && turn % 2 ? 1 / ratio : ratio;
  const wide = square ? inner : shown ? Math.min(inner, tall * shown) : inner;
  const frameH = square ? tall : shown ? wide / shown : tall;
  const frame: React.CSSProperties = { width: wide, height: frameH, ...(room ? { top: `calc(50% - ${room / 2}px)` } : null) };
  const turned: React.CSSProperties | undefined = !turn
    ? undefined
    : turn % 2
      ? { position: "absolute", left: "50%", top: "50%", width: frameH, height: wide, transform: `translate(-50%, -50%) rotate(${turn * 90}deg)` }
      : { transform: "rotate(180deg)" };
  const showQuickCull = !!props.onQuickFlag && size >= 132;
  const { onHold } = props;
  const touch = onHold && {
    onPointerDown: (e: React.PointerEvent) => {
      clearTimeout(hold.current?.timer);
      const state = { timer: setTimeout(() => ((state.fired = true), onHold(id)), HOLD_MS), x: e.clientX, y: e.clientY, fired: false };
      hold.current = state;
    },
    onPointerMove: (e: React.PointerEvent) => {
      const h = hold.current;
      if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > 8) clearTimeout(h.timer);
    },
    onPointerUp: () => clearTimeout(hold.current?.timer),
    onPointerCancel: () => clearTimeout(hold.current?.timer),
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  };
  return (
    <div
      data-id={id}
      className={`cell ${square ? "square" : "fit"} ${selected ? "selected" : ""} ${props.cursor && !selected ? "cursor" : ""} ${flag === -1 ? "rejected" : ""} ${folded ? "stacked" : ""} ${props.lifted ? "lifted" : ""}`}
      style={{ width: size, height: props.height, transform: `translate(${props.left}px, ${props.top}px)` }}
      onClick={(e) => {
        // The click that ends a long press has already been acted on.
        if (hold.current?.fired) return void (hold.current = null);
        props.onPress(id, item.id, e);
      }}
      onDoubleClick={(e) => props.onOpen(id, item.id, e)}
      onContextMenu={props.onContext ? (e) => props.onContext!(id, item.id, e) : undefined}
      {...touch}
    >
      <div className={`cell-frame ${ready ? "" : "pending"}`} style={frame}>
        {asked && (
          <ThumbImg
            src={imageUrl("thumb", item.id, item.mtime, thumbEdge(size))}
            style={turned}
            onLoad={(e) => {
              const r = e.currentTarget.naturalWidth / Math.max(1, e.currentTarget.naturalHeight);
              ratios.set(item, r);
              setRatio(r);
              setReady(true);
            }}
            onErrorFinal={() => setReady(true)}
          />
        )}
        <div className="cell-badges">
          {rating > 0 && (
            <span className="cell-stars">
              {rating}
              <Icon name="star" size={10} fill />
            </span>
          )}
          {item.raw && <span className="cell-raw">{item.paired ? "RAW+J" : "RAW"}</span>}
          {props.hdr && <span className="cell-hdr">HDR</span>}
          {item.locked && (
            <span className="cell-lock" {...tipProps(props.lockedLabel)} aria-label={props.lockedLabel}>
              <Icon name="lock" size={11} />
            </span>
          )}
          {item.live && (
            <span className="cell-live">
              <Icon name="live" size={10} />
              LIVE
            </span>
          )}
          {props.look && (
            <span className="cell-look" {...tipProps(props.look)}>
              <Icon name="look" size={11} />
            </span>
          )}
          {props.ev !== 0 && (
            <span className="cell-ev tabular">{`${props.ev > 0 ? "+" : ""}${props.ev.toFixed(1)} EV`}</span>
          )}
        </div>
        {tags.length > 0 && (
          <div className={`cell-tags ${named ? "named" : ""}`}>
            {named ? (
              tags.map(([color, name]) => (
                <span key={name}>
                  <TagDot color={Number(color)} />
                  <b>{name}</b>
                </span>
              ))
            ) : (
              <span {...tipProps(tags.map(([, name]) => name).join(", "))}>
                {tags.slice(0, MAX_TAG_DOTS).map(([color, name]) => (
                  <TagDot key={name} color={Number(color)} />
                ))}
                {tags.length > MAX_TAG_DOTS && <b>+{tags.length - MAX_TAG_DOTS}</b>}
              </span>
            )}
          </div>
        )}
        {props.stack && (
          <button
            className={`cell-stack ${props.stack}`}
            {...tipProps(props.stackLabel)}
            aria-label={props.stackLabel}
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation();
              props.onStack(props.stackKey);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <Icon name={stackDisplay[props.stack].icon} size={12} />
            {folded ? props.stackTotal : `${props.stackIndex}/${props.stackTotal}`}
          </button>
        )}
        {flag === 1 && (
          <span className="cell-flag pick">
            <Icon name="check" size={12} />
          </span>
        )}
        {flag === -1 && (
          <span className="cell-flag reject">
            <Icon name="x" size={12} />
          </span>
        )}
        {showQuickCull && (
          <div className="cell-quick-cull" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
            <button
              className={`cq-btn pick ${flag === 1 ? "on" : ""}`}
              aria-label={props.pickLabel}
              aria-pressed={flag === 1}
              tabIndex={-1}
              {...tipProps(props.pickLabel)}
              onClick={() => props.onQuickFlag!(id, flag === 1 ? 0 : 1)}
            >
              <Icon name="check" size={11} />
            </button>
            <button
              className={`cq-btn reject ${flag === -1 ? "on" : ""}`}
              aria-label={props.rejectLabel}
              aria-pressed={flag === -1}
              tabIndex={-1}
              {...tipProps(props.rejectLabel)}
              onClick={() => props.onQuickFlag!(id, flag === -1 ? 0 : -1)}
            >
              <Icon name="x" size={11} />
            </button>
          </div>
        )}
      </div>
      <button
        className="cell-check"
        role="checkbox"
        aria-checked={selected}
        aria-label={props.checkLabel}
        tabIndex={-1}
        onClick={(e) => {
          e.stopPropagation();
          props.onCheck(id, e);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {selected && <Icon name="check" size={13} />}
      </button>
      {props.name && <span className="cell-name" style={props.caption ? { bottom: 3 + NAME_ROOM } : undefined}>{props.name}</span>}
      {props.caption && <span className="cell-name cell-caption tabular" {...tipProps(props.caption)}>{props.caption}</span>}
    </div>
  );
});

/** The thumbnail size cells of `size` show. */
const thumbEdge = (size: number) => (size * devicePixelRatio > THUMB_SHARP ? THUMB_EDGE * 2 : THUMB_EDGE);

// The store clears photo data before the next scan completes. Keep only the
// mounted sidebar while loading, never a second interactive set of controls.
// First open has no prior layout, so it still shows normal loading progress.
const SidebarContents = memo(
  function SidebarContents({ children }: { loading: boolean; children: ReactNode }) {
    return <>{children}</>;
  },
  (shown, next) => !shown.loading && next.loading,
);

export function Library() {
  const t = useT();
  const saveStatus = useSaveStatus(t);
  const language = useLocale().format;
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(language,
    { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC" }), [language]);
  const [panel, setPanel] = useState<LibraryPanel | null>(null);
  const tools = useLibraryTools();
  const s = useStore(
    useShallow((st) => ({
      info: st.info,
      folder: st.folder,
      loading: st.loading,
      reading: st.reading,
      items: st.items,
      ratings: st.ratings,
      dates: st.dates,
      clocks: st.clocks,
      flags: st.flags,
      looks: st.looks,
      exposures: st.exposures,
      curves: st.curves,
      crops: st.crops,
      turns: st.turns,
      metas: st.metas,
      library: st.library,
      lookMeta: st.settings.lookMeta,
      lookGroups: st.settings.lookGroups,
      lookSort: st.settings.lookSort,
      keys: st.settings.keys,
      alternateKeys: st.settings.alternateKeys,
      copyIncludeOriginals: st.settings.copyIncludeOriginals,
      copyAsFiles: st.settings.copyAsFiles,
      twoPass: st.settings.twoPass,
      editor: st.settings.editor,
      editors: st.settings.editors,
      editorByExtension: st.settings.editorByExtension,
      editorRaw: st.settings.editorRaw,
      tags: st.tags,
      tagged: st.tagged,
      tagFilter: st.tagFilter,
      order: st.order,
      filter: st.filter,
      viewed: st.viewed,
      later: st.later,
      starFilter: st.starFilter,
      hdr: st.hdr,
      hdrOnly: st.hdrOnly,
      cameras: st.cameras,
      lenses: st.lenses,
      focals: st.focals,
      gridExif: tools.captions.length ? st.gridExif : null,
      cameraFilter: st.cameraFilter,
      lensFilter: st.lensFilter,
      focalFilter: st.focalFilter,
      typeFilter: st.typeFilter,
      query: st.query,
      stacks: st.stacks,
      stackOf: st.stackOf,
      expanded: st.expanded,
      stacking: st.settings.stacks,
      stackTimelapse: st.settings.stackTimelapse,
      stackSeries: st.settings.stackSeries,
      sidebar: st.settings.sidebar,
      sidebarWidth: st.settings.sidebarWidth,
      gridAspect: st.settings.gridAspect,
      libInspector: st.settings.libInspector,
      selection: st.selection,
      hiddenCount: st.hiddenSelection.length,
      cursor: st.cursor,
      thumb: st.settings.thumb,
      fileNames: st.settings.fileNames,
      sortBy: st.settings.sortBy,
      sortDesc: st.settings.sortDesc,
      viewing: !!st.viewer,
      deep: st.deep,
      subfolder: st.subfolder,
      tree: st.tree,
      trail: st.trails[st.folder ?? ""] ?? NO_TRAIL,
      returned: st.returned,
      folderView: st.settings.folderView,
      renamed: st.renamed,
    })),
  );
  const act = useStore.getState();
  // The cells of the grid; a folded stack is one of them.
  const items: Entry[] = visibleEntries({ ...s, settings: { sortBy: s.sortBy, sortDesc: s.sortDesc, stacks: s.stacking, stackTimelapse: s.stackTimelapse, stackSeries: s.stackSeries } });
  const passCounts = useMemo(() => {
    const counts = { unseen: 0, later: 0, decided: 0 };
    if (s.viewing) return counts;
    for (const photo of matching({ ...s, filter: "all" })) counts[passOf(s, photo)]++;
    return counts;
  }, [s.viewing, s.items, s.subfolder, s.query, s.flags, s.ratings, s.viewed, s.later, s.starFilter, s.tagFilter,
    s.tagged, s.hdrOnly, s.hdr, s.typeFilter, s.cameraFilter, s.cameras, s.lensFilter, s.lenses, s.focalFilter, s.focals]);
  const photoCount = useMemo(() => items.reduce((n, e) => n + e.members.length, 0), [items]);
  // Like the picture on the grid, one folded cell contributes its cover.
  // Never expand a hidden selection into a list of original files.
  const copyCells = useCallback((item: Item, cells: string[]) => {
    const { copyAsFiles, copyIncludeOriginals } = useStore.getState().settings;
    if (!copyAsFiles && !copyIncludeOriginals) return copyPicture(item);
    const selected = new Set(cells);
    return copyPicture(item, items.filter((e) => selected.has(e.id)).map((e) => e.item));
  }, [items]);
  /** Most other actions reach every frame of a folded stack. */
  const frames = useCallback((ids: string[]) => framesOf(items, ids), [items]);
  const mobile = !!s.info?.mobile;
  const scroller = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [barHeight, setBarHeight] = useState(0);
  const header = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0, head: 0 });
  /** Height of the folders shown above the photos in a folder tree: the grid starts below them. */
  const [lead, setLead] = useState(0);
  const leadWatch = useRef<ResizeObserver | null>(null);
  const leadRef = useCallback((el: HTMLDivElement | null) => {
    leadWatch.current?.disconnect();
    leadWatch.current = null;
    if (!el) return setLead(0);
    const ro = new ResizeObserver(() => setLead(el.offsetHeight));
    ro.observe(el);
    leadWatch.current = ro;
    setLead(el.offsetHeight);
  }, []);
  // Notices stand below the toolbar, however many rows it has.
  useLayoutEffect(() => {
    if (s.viewing) return;
    const root = document.documentElement.style;
    root.setProperty("--library-head", `${box.head + 10}px`);
    return () => void root.removeProperty("--library-head");
  }, [box.head, s.viewing]);
  /** Where the grid's first row starts in the scroller. */
  const origin = box.head + lead;
  const [narrowWin, setNarrowWin] = useState(() => window.innerWidth <= 860);
  useEffect(() => {
    const onResize = () => setNarrowWin(window.innerWidth <= 860);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const showSidebar = !mobile && !narrowWin && s.sidebar;
  const showInspector = !mobile && !narrowWin && s.libInspector;
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const toggleSection = (key: string) => setFolded((f) => ({ ...f, [key]: !f[key] }));
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const startSidebarResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = dragWidth ?? s.sidebarWidth;
    let latest = startW;
    const onMove = (ev: PointerEvent) => {
      latest = Math.max(180, Math.min(360, Math.round(startW + (ev.clientX - startX))));
      setDragWidth(latest);
    };
    const onUp = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      setDragWidth(null);
      act.setSettings({ sidebarWidth: latest });
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
  };
  /** First row under the toolbar; the grid re-renders when it changes, not on every scroll event. */
  const [row, setRow] = useState(0);
  /** Touch screens: taps toggle photos instead of opening them. */
  const [selecting, setSelecting] = useState(false);
  const [marquee, setMarquee] = useState<Box | null>(null);
  /** While photos are dragged into a new place: the line shown where they would go, and the cells moved. */
  const [drop, setDrop] = useState<{ left: number; top: number; height: number } | null>(null);
  const [lifted, setLifted] = useState<Set<string> | null>(null);
  /** Desktop right-click menu on a grid cell. */
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; cellId: string; itemId: string } | null>(null);
  /** Where a range starts, and what was selected before it. */
  const anchor = useRef<{ id: string | null; base: string[] }>({ id: null, base: [] });
  /** Pending "select just this one" (or "select none") after a click inside a selection. */
  const collapse = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** The selection before a plain click selected a photo, given back when that click turns out to open it. */
  const pressed = useRef<{ id: string; before: string[] } | null>(null);
  useEffect(() => () => clearTimeout(collapse.current), []);
  /** Set while the click that ends a drag is still to come. */
  const dragged = useRef(false);
  const tagMenu = useRef<TagMenuHandle>(null);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // The grid scrolls underneath the floating toolbar (and custom Windows titlebar when present).
    const measure = () => {
      const h = header.current;
      setBox({ width: el.clientWidth, height: el.clientHeight, head: h ? h.offsetTop + h.offsetHeight : 0 });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (header.current) ro.observe(header.current);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  // Columns fill the width exactly; the slider sets the target cell size.
  const pad = mobile ? 4 : box.width < 700 ? 12 : 18;
  const inner = Math.max(0, box.width - pad * 2);
  // The largest cells are two to a row; zooming on from there opens the photo.
  const thumbMax = Math.max(THUMB_MIN, Math.floor((inner - GAP) / 2));
  const target = mobile ? Math.min(s.thumb, 132) : Math.min(s.thumb, thumbMax);
  const cols = Math.max(mobile ? 3 : 2, Math.floor((inner + GAP) / (target + GAP)));
  const size = Math.max(40, (inner - GAP * (cols - 1)) / cols);
  // Keep the full photograph visible without a square row's empty bands.
  // Captions reserve space for the whole row so it doesn't jump as EXIF arrives.
  const labels = (Number(s.fileNames) + Number(tools.captions.length > 0)) * NAME_ROOM;
  const height = mobile || s.gridAspect === "square" ? size : Math.round(size * 0.74 + labels);
  const colPitch = size + GAP;
  const pitch = height + GAP;
  const rows = Math.ceil(items.length / cols);
  const first = Math.max(0, row - OVERSCAN_ROWS);
  const viewportEnd = row + Math.ceil(box.height / pitch) + 1;
  const last = Math.min(rows, viewportEnd + OVERSCAN_ROWS);
  const shown = items.slice(first * cols, last * cols);

  // Cells in the overscan already request their own images. Only warm neighbours
  // beyond those rows. A jump, a hidden tab or opening the viewer cancels old work.
  const edge = thumbEdge(size);
  useEffect(() => {
    if (s.loading || s.viewing || !box.height || !items.length || (first === 0 && last === rows)) return;
    const page = Math.ceil(box.height / pitch) * cols;
    const budget = Math.min(page * 2, mobile ? 24 : edge > 512 ? 32 : 64);
    let timer: number | undefined;
    let active = false;
    const stop = () => {
      window.clearTimeout(timer);
      if (active) void api.warmThumbs([], edge).catch(() => {});
      active = false;
    };
    const schedule = () => {
      stop();
      if (document.hidden) return;
      timer = window.setTimeout(() => {
        const paths: string[] = [];
        let ahead = last * cols;
        let behind = Math.min(first * cols, items.length) - 1;
        while (paths.length < budget && (ahead < items.length || behind >= 0)) {
          if (ahead < items.length) paths.push(items[ahead++].item.id);
          if (behind >= 0 && paths.length < budget) paths.push(items[behind--].item.id);
        }
        if (!paths.length) return;
        active = true;
        void api.warmThumbs(paths, edge).catch(() => {});
      }, WARM_DELAY_MS);
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      document.removeEventListener("visibilitychange", schedule);
      stop();
    };
  }, [items, first, last, rows, cols, edge, pitch, box.height, mobile, s.loading, s.viewing]);

  const rowAt = useCallback((top: number) => Math.max(0, Math.floor((top - lead - pad) / pitch)), [pad, pitch, lead]);
  useLayoutEffect(() => setRow(rowAt(scroller.current?.scrollTop ?? 0)), [rowAt, items]);
  /** The photo at the top of the view and how far down it the view starts, so the grid
   * still shows it when the window changes size (null: the grid is at its very top). */
  const topOf = useRef<{ index: number; part: number } | null>(null);
  /** Where the grid was put back after a resize; scrolling there names no new photo for the
   * top, or going to full screen and back a few times would creep up the folder. */
  const placed = useRef<number | null>(null);
  /** The spot the grid was just put back to, for as long as nobody scrolls: the folders above the photos may still
   * change their height. */
  const landed = useRef<(GridSpot & { at: number }) | null>(null);
  const onScroll = (top: number) => {
    setRow(rowAt(top));
    if (landed.current && Math.abs(top - landed.current.at) >= 1) landed.current = null;
    if (s.tree && s.folder && !s.loading && !landed.current) {
      const at = (top - lead - pad) / pitch;
      const first = at > 0 ? items[Math.floor(at) * cols] : undefined;
      act.rememberGridSpot({ id: first?.id, part: first ? at - Math.floor(at) : 0, top });
    }
    if (placed.current !== null && Math.abs(top - placed.current) < 1) return;
    placed.current = null;
    const at = (top - lead - pad) / pitch;
    topOf.current = top <= lead ? null : { index: Math.max(0, Math.floor(at)) * cols, part: Math.max(0, at - Math.floor(at)) };
  };

  const selected = useMemo(() => new Set(s.selection), [s.selection]);
  const indexOf = useCallback((id: string | null) => (id ? items.findIndex((it) => it.id === id) : -1), [items]);

  // A new folder, filter or order starts ranges afresh.
  useEffect(() => {
    anchor.current = { id: null, base: [] };
    clearTimeout(collapse.current);
    pressed.current = null;
  }, [s.folder, s.subfolder, s.filter, s.starFilter, s.hdrOnly, s.tagFilter, s.typeFilter, s.cameraFilter, s.lensFilter, s.focalFilter, s.query]);
  useEffect(() => setSelecting(false), [s.folder]);
  /** The cell under a point of the window, and how far down it the point is. */
  const cellAt = (at: { clientX: number; clientY: number }) => {
    const el = scroller.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const col = Math.floor((at.clientX - r.left - pad) / colPitch);
    const y = at.clientY - r.top + el.scrollTop - origin - pad;
    const index = Math.floor(y / pitch) * cols + col;
    if (col < 0 || col >= cols || y < 0 || index >= items.length) return null;
    return { index, part: (y % pitch) / pitch, y: at.clientY - r.top };
  };
  /** The cell the wheel is resizing the grid around, to be put back under the pointer. */
  const held = useRef<{ index: number; part: number; y: number } | null>(null);
  useWheelSize(scroller, {
    get: () => useStore.getState().settings.thumb,
    set: (thumb, at) => {
      held.current = cellAt(at);
      act.setSettings({ thumb });
    },
    min: THUMB_MIN,
    max: thumbMax,
    past: (at) => {
      const entry = items[cellAt(at)?.index ?? indexOf(s.cursor)] ?? items[row * cols];
      if (!entry) return;
      act.select(useStore.getState().selection, entry.id);
      act.openViewer(entry.item.id);
    },
    on: !mobile,
  });
  useLayoutEffect(() => {
    const el = scroller.current;
    // Resized by the wheel, the grid keeps the photo under the pointer where it is;
    // resized with the window (full screen and back), the photo at the top.
    const wheel = held.current;
    const at = wheel ?? (topOf.current && { ...topOf.current, y: box.head });
    held.current = null;
    if (!el || !at) return;
    el.scrollTop = origin + pad + (Math.floor(at.index / cols) + at.part) * pitch - at.y;
    placed.current = wheel ? null : el.scrollTop;
    setRow(rowAt(el.scrollTop));
  }, [cols, pitch, colPitch]);
  // A turn of the wheel that left the rows as they were holds nothing.
  useEffect(() => void (held.current = null));

  /** Adds or removes one photo; ranges then start from it. */
  const toggle = useCallback((id: string) => {
    const st = useStore.getState();
    const next = st.selection.includes(id) ? st.selection.filter((x) => x !== id) : [...st.selection, id];
    anchor.current = { id, base: next };
    st.select(next, id);
  }, []);

  /** Selects everything from the anchor to `id`, on top of what was selected before the range began. */
  const extendTo = useCallback(
    (id: string) => {
      const st = useStore.getState();
      const to = indexOf(id);
      if (to < 0) return;
      let from = indexOf(anchor.current.id);
      if (from < 0) {
        from = indexOf(st.cursor);
        anchor.current = { id: from < 0 ? id : st.cursor, base: [] };
      }
      if (from < 0) from = to;
      const now = new Set(st.selection);
      const range = items.slice(Math.min(from, to), Math.max(from, to) + 1).map((it) => it.id);
      const ids = new Set([...anchor.current.base.filter((x) => now.has(x)), ...range]);
      st.select([...ids], id);
    },
    [items, indexOf],
  );

  const onPress = useCallback(
    (id: string, shown: string, e: React.MouseEvent) => {
      if (dragged.current) return;
      clearTimeout(collapse.current);
      const st = useStore.getState();
      if (st.info?.mobile) return selecting ? toggle(id) : st.openViewer(shown);
      if (e.shiftKey) return extendTo(id);
      if (e.metaKey || e.ctrlKey) return toggle(id);
      const only = () => {
        anchor.current = { id, base: [] };
        useStore.getState().select([id]);
      };
      const none = () => {
        anchor.current = { id: null, base: [] };
        useStore.getState().select([], id);
      };
      // A click on a selected photo may be the first half of a double click that
      // opens it; the selection is kept until that is ruled out. Then a click on one
      // of several selects it alone, and a click on the only one selected lets it go.
      // What is ticked or moved to meanwhile is meant, and is not taken back.
      const { selection } = st;
      // The second click of a double click keeps what the first one found selected.
      if (e.detail < 2 || pressed.current?.id !== id) pressed.current = null;
      if (selection.includes(id)) collapse.current = setTimeout(() => useStore.getState().selection === selection && (selection.length > 1 ? only() : none()), DOUBLE_CLICK_MS);
      else {
        pressed.current = { id, before: selection };
        only();
      }
    },
    [selecting, toggle, extendTo],
  );
  const onCheck = useCallback((id: string, e: React.MouseEvent) => (e.shiftKey ? extendTo(id) : toggle(id)), [toggle, extendTo]);
  // A folded stack opens in the viewer on the frame it shows; its other frames follow there.
  const onOpen = useCallback((id: string, shown: string, e: React.MouseEvent) => {
    if (e.shiftKey || e.metaKey || e.ctrlKey) return;
    clearTimeout(collapse.current);
    const st = useStore.getState();
    // Opening a photo is not selecting it: the first click of the double click is taken back.
    const before = pressed.current?.id === id ? pressed.current.before : st.selection;
    pressed.current = null;
    st.select(before, id);
    st.openViewer(shown);
  }, []);
  const onContext = useCallback((id: string, shown: string, e: React.MouseEvent) => {
    e.preventDefault();
    clearTimeout(collapse.current);
    const st = useStore.getState();
    if (!st.selection.includes(id)) {
      anchor.current = { id, base: [] };
      st.select([id]);
    }
    setCtxMenu({ x: e.clientX, y: e.clientY, cellId: id, itemId: shown });
  }, []);
  const onHold = useCallback((id: string) => {
    setSelecting(true);
    anchor.current = { id, base: [id] };
    useStore.getState().select([id]);
  }, []);
  const onStack = useCallback((key: string) => useStore.getState().toggleStack(key), []);
  const onQuickFlag = useCallback(
    (cellId: string, value: number) => {
      const ids = frames([cellId]).map((m) => m.id);
      if (ids.length) useStore.getState().flag(ids, value);
    },
    [frames],
  );

  const clearSelection = useCallback(() => {
    const st = useStore.getState();
    anchor.current = { id: null, base: [] };
    setSelecting(false);
    st.deselectAll();
  }, []);
  const selectAll = useCallback(() => {
    const st = useStore.getState();
    st.select(items.map((it) => it.id), st.cursor);
  }, [items]);

  // Dragging across the grid selects the photos the rectangle touches.
  const geometry = useRef({ cols, pitch, colPitch, size, height, pad, items });
  geometry.current = { cols, pitch, colPitch, size, height, pad, items };
  const onPointerDown = (e: React.PointerEvent) => {
    const el = scroller.current;
    const grid = gridRef.current;
    if (!el || !grid || e.pointerType !== "mouse" || e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("button")) return;
    const frame = el.getBoundingClientRect();
    // The scrollbar belongs to the scroller too.
    if (e.clientX > frame.left + el.clientWidth) return;
    const origin = grid.getBoundingClientRect();
    const start = { x: e.clientX - origin.left, y: e.clientY - origin.top };
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    const base = additive ? useStore.getState().selection : [];
    const cell = target.closest<HTMLElement>(".cell");
    const onCell = !!cell;
    const held = cell?.dataset.id;
    const st0 = useStore.getState();
    const platform = st0.info?.platform;
    const outward = platform === "macos" || platform === "windows";
    // In an order of their own, dragging a photo moves it, with the others selected if it is one of them.
    const reorder = !additive && !!held && st0.settings.sortBy === "custom";
    // Otherwise dragging a selected photo hands its files to whatever it is dropped on, as in the Finder.
    const carry = !reorder && !additive && !!held && st0.selection.includes(held) && outward;
    let at = { x: e.clientX, y: e.clientY };
    let active = false;
    let raf = 0;
    let nearest: string | null = null;
    let moving: string[] = [];
    let to = -1;

    /** Hands the files of `cells` to the system's drag. It swallows the release, so nothing waits for it. */
    const handOut = (ev: PointerEvent, cells: string[]) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      const st = useStore.getState();
      const members = frames(cells);
      const files = ev.altKey ? members.flatMap((m) => (m.live ? [...m.paths, m.live] : m.paths)) : members.map((m) => m.id);
      const shown = members.find((m) => m.id === held) ?? members[0];
      if (shown) api.dragOut(files, shown.id, turnOf(st.turns, shown)).catch((err) => console.warn("drag out:", err));
    };

    /** Where the photos being moved would go: before or after the cell under the pointer. */
    const place = () => {
      const g = geometry.current;
      const r = grid.getBoundingClientRect();
      const [x, y] = [at.x - r.left - g.pad, at.y - r.top - g.pad];
      const col = Math.min(g.cols - 1, Math.max(0, Math.floor(x / g.colPitch)));
      let i = Math.max(0, Math.floor(y / g.pitch)) * g.cols + col;
      let after = x - col * g.colPitch > g.size / 2;
      if (i >= g.items.length) [i, after] = [g.items.length - 1, true];
      to = after ? i + 1 : i;
      setDrop({ left: g.pad + ((i % g.cols) + (after ? 1 : 0)) * g.colPitch - GAP / 2, top: g.pad + Math.floor(i / g.cols) * g.pitch, height: g.height });
    };

    const sweep = () => {
      const g = geometry.current;
      const r = grid.getBoundingClientRect();
      const x = Math.min(r.width, Math.max(0, at.x - r.left));
      const y = Math.min(r.height, Math.max(0, at.y - r.top));
      const area = { x0: Math.min(start.x, x), y0: Math.min(start.y, y), x1: Math.max(start.x, x), y1: Math.max(start.y, y) };
      setMarquee(area);
      const span = (lo: number, hi: number, count: number, stride: number) => [
        Math.max(0, Math.ceil((lo - g.pad - stride + GAP) / stride)),
        Math.min(count - 1, Math.floor((hi - g.pad) / stride)),
      ];
      const [c0, c1] = span(area.x0, area.x1, g.cols, g.colPitch);
      const [r0, r1] = span(area.y0, area.y1, Math.ceil(g.items.length / g.cols), g.pitch);
      const hits: string[] = [];
      let best = Infinity;
      nearest = null;
      for (let rr = r0; rr <= r1; rr++) {
        for (let c = c0; c <= c1; c++) {
          const item = g.items[rr * g.cols + c];
          if (!item) continue;
          hits.push(item.id);
          const d = Math.hypot(g.pad + c * g.colPitch + g.size / 2 - x, g.pad + rr * g.pitch + g.height / 2 - y);
          if (d < best) [best, nearest] = [d, item.id];
        }
      }
      const st = useStore.getState();
      const ids = [...new Set([...base, ...hits])];
      if (ids.length !== st.selection.length || ids.some((id, i) => st.selection[i] !== id)) st.select(ids, st.cursor);
    };
    const update = reorder ? place : sweep;
    const step = () => {
      const view = el.getBoundingClientRect();
      const top = view.top + (header.current?.offsetHeight ?? 0);
      const over = at.y < top + SCROLL_EDGE ? at.y - (top + SCROLL_EDGE) : at.y > view.bottom - SCROLL_EDGE ? at.y - (view.bottom - SCROLL_EDGE) : 0;
      if (over) {
        const before = el.scrollTop;
        el.scrollTop += Math.sign(over) * Math.min(28, 4 + Math.abs(over) / 3);
        if (el.scrollTop !== before) update();
      }
      raf = requestAnimationFrame(step);
    };
    const move = (ev: PointerEvent) => {
      at = { x: ev.clientX, y: ev.clientY };
      if (!active) {
        if (Math.hypot(at.x - e.clientX, at.y - e.clientY) < DRAG_SLOP) return;
        if (carry) return handOut(ev, useStore.getState().selection);
        active = true;
        dragged.current = true;
        raf = requestAnimationFrame(step);
        if (reorder) {
          const st = useStore.getState();
          const id = held!;
          moving = st.selection.includes(id) ? st.selection : [id];
          if (moving.length === 1) {
            anchor.current = { id, base: [] };
            st.select(moving);
          }
          setLifted(new Set(moving));
        }
      }
      // Photos being moved that leave the window are handed over instead, as they would be in another order.
      if (reorder && outward && (at.x <= 0 || at.y <= 0 || at.x >= innerWidth - 1 || at.y >= innerHeight - 1)) {
        cancelAnimationFrame(raf);
        setDrop(null);
        setLifted(null);
        setTimeout(() => (dragged.current = false), 0);
        return handOut(ev, moving);
      }
      update();
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      cancelAnimationFrame(raf);
      setMarquee(null);
      const st = useStore.getState();
      if (active && reorder) {
        setTimeout(() => (dragged.current = false), 0);
        setDrop(null);
        setLifted(null);
        if (to >= 0) st.moveCells(moving, to);
      } else if (active) {
        // The click that follows this release is part of the drag.
        setTimeout(() => (dragged.current = false), 0);
        anchor.current = { id: nearest, base: st.selection };
        if (nearest) st.select(st.selection, nearest);
      } else if (!onCell && !additive && (st.selection.length || st.hiddenSelection.length)) clearSelection();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  // Keep the cursor cell on screen: a step past the edge scrolls a row, a photo farther away
  // (and the one the viewer is left on) comes to the middle. Resizing alone keeps the grid
  // where it is, which may be far from the cursor.
  const wasViewing = useRef(s.viewing);
  const followed = useRef<string | null>(null);
  const keyTarget = useRef<string | null>(null);
  useLayoutEffect(() => {
    const back = wasViewing.current && !s.viewing;
    wasViewing.current = s.viewing;
    // Keep the old scroll bounds for mouse clicks so a double-click still hits the same photo.
    const toolbar = keyTarget.current !== null && keyTarget.current === s.cursor ? barRef.current : null;
    if (toolbar && toolbar.offsetHeight !== barHeight) {
      // Shift can open the bar or add another row. Give the last photo room
      // to scroll before following the pending key on the next layout.
      setBarHeight(toolbar.offsetHeight);
      return;
    }
    keyTarget.current = null;
    // A flag or rating can change the layout without moving the cursor.
    // An arrow at the end of the grid can open the bar on that same cell.
    if (!back && !toolbar && followed.current === s.cursor) return;
    const i = indexOf(s.cursor);
    const el = scroller.current;
    if (s.viewing || i < 0 || !el || dragged.current) return;
    followed.current = s.cursor;
    const top = origin + Math.floor(i / cols) * pitch;
    // Both are positioned in lib-main. offsetTop ignores the bar's entrance animation.
    const bottom = toolbar ? toolbar.offsetTop - el.offsetTop : el.clientHeight;
    const view = bottom - box.head;
    const above = el.scrollTop + box.head - top;
    const below = top + pitch + pad * 2 - (el.scrollTop + bottom);
    if (above <= 0 && below <= 0) return;
    if (back || Math.max(above, below) > pitch || (toolbar && view < pitch + pad * 2)) {
      el.scrollTop = top + pad + height / 2 - box.head - view / 2;
    } else {
      el.scrollTop += above > 0 ? -above : below;
    }
  }, [s.cursor, s.selection, s.viewing, indexOf, barHeight]);
  // A folder of the tree opens at its top, where the folders inside it are; one gone back to, where it was left.
  const land = () => {
    const el = scroller.current;
    const to = landed.current;
    if (!el || !to) return;
    const i = indexOf(to.id ?? null);
    el.scrollTop = i < 0 ? to.top : lead + pad + (Math.floor(i / cols) + to.part) * pitch;
    to.at = el.scrollTop;
    onScroll(el.scrollTop);
  };
  useEffect(() => {
    landed.current = null;
    if (!s.tree || !s.folder || s.loading) return;
    const saved = s.returned && act.gridSpot();
    // On relaunch we have a saved cursor but no scroll history. Let the
    // normal cursor-following effect above put the photo in view.
    if (s.returned && !saved) return;
    landed.current = { ...(saved || { part: 0, top: 0 }), at: 0 };
    land();
  }, [s.tree, s.folder, s.subfolder, s.loading]);
  useLayoutEffect(land, [lead, box.head]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useStore.getState();
      if (st.viewer || st.sheet || st.paletteOpen || isComposing(e) || isTyping(e)) return;
      const mod = e.metaKey || e.ctrlKey;
      const action = actionFor(st.settings.keys, e, st.settings.alternateKeys);
      // Preserve grid defaults but let a deliberately reassigned key win.
      if (action === "info" && !mobile && !narrowWin) {
        e.preventDefault();
        if (!e.repeat) st.setSettings({ libInspector: !st.settings.libInspector });
        return;
      }
      if (!action && mod && !e.shiftKey && !e.altKey && (e.code === "Backslash" || e.key === "\\") && !mobile && !narrowWin) {
        e.preventDefault();
        st.setSettings({ sidebar: !st.settings.sidebar });
        return;
      }
      if (!action && mod && !e.altKey && !e.shiftKey && keyOf(e) === "F" && !mobile) {
        e.preventDefault();
        if (!st.settings.sidebar && !narrowWin) {
          st.setSettings({ sidebar: true });
          requestAnimationFrame(() => {
            searchInput.current?.focus();
            searchInput.current?.select();
          });
        } else {
          searchInput.current?.focus();
          searchInput.current?.select();
        }
        return;
      }
      if ((!action || action === "lookPrev") && mod && !e.altKey && !e.shiftKey && keyOf(e) === "A") {
        e.preventDefault();
        return selectAll();
      }
      if (!action && mod && !e.shiftKey && !e.altKey && e.key === "ArrowUp" && st.tree && st.subfolder) {
        e.preventDefault();
        return st.setSubfolder(parentDir(st.subfolder));
      }
      if (e.key === "Escape" && (st.selection.length > 0 || st.hiddenSelection.length > 0 || selecting)) {
        e.preventDefault();
        setSelecting(false);
        anchor.current = { id: null, base: [] };
        return st.deselectAll();
      }
      if (heldTooLong(action, e)) return e.preventDefault();
      if (action === "delete") {
        e.preventDefault();
        return st.deletePhotos(frames(st.selection.length ? st.selection : st.cursor ? [st.cursor] : []).map((m) => m.id));
      }
      if (action === "rotateLeft" || action === "rotateRight") {
        e.preventDefault();
        const ids = frames(st.selection.length ? st.selection : st.cursor ? [st.cursor] : []).map((m) => m.id);
        return st.turn(ids, action === "rotateLeft" ? -1 : 1);
      }
      if (action === "editor") {
        e.preventDefault();
        return void editIn(frames(st.selection.length ? st.selection : st.cursor ? [st.cursor] : []));
      }
      // The photo the keys act on, as the viewer would show it.
      if ((action === "copy" || action === "copyOriginal" || action === "reveal") && !st.info?.mobile && !getSelection()?.toString()) {
        const photo = items[indexOf(st.cursor ?? st.selection[0])]?.item;
        if (!photo) return;
        e.preventDefault();
        if (action === "reveal") return void revealItemInDir(photo.id).catch((why) => st.notify(String(why)));
        const cells = st.selection.length ? st.selection : [st.cursor ?? photo.id];
        if (action === "copyOriginal") return void copyOriginals(frames(cells));
        return void copyCells(photo, cells);
      }
      if (!items.length || (mod && !action)) return;
      // Unmodified bindings such as Tab, Space and Enter also have browser
      // defaults. Don't move focus or activate a button while marking a photo.
      if (action && ["pick", "reject", "unflag", "tags", "compare", "next", "prev", "stackNext", "stackPrev",
        ...RATE_ACTIONS, ...TAG_ACTIONS].includes(action)) e.preventDefault();
      const at = indexOf(st.cursor);
      const move = (delta: number) => {
        e.preventDefault();
        const next = items[Math.min(items.length - 1, Math.max(0, at < 0 ? 0 : at + delta))].id;
        keyTarget.current = next;
        if (e.shiftKey && at >= 0) return extendTo(next);
        anchor.current = { id: next, base: [] };
        // A selection moves along with the keys; without one, only the photo the keys act on does.
        st.select(st.selection.length ? [next] : [], next);
      };
      const cells = st.selection.length ? st.selection : st.cursor ? [st.cursor] : [];
      const members = frames(cells);
      const targets = members.map((m) => m.id);
      switch (action && e.key !== " " ? "" : e.key) {
        case "ArrowRight":
          return move(1);
        case "ArrowLeft":
          return move(-1);
        case "ArrowDown":
          return move(cols);
        case "ArrowUp":
          return move(-cols);
        case "Enter":
          if (at >= 0) {
            e.preventDefault();
            st.openViewer(items[at].item.id);
          }
          return;
        // Space opens the photo the keys act on, wherever the grid has been scrolled to,
        // unless it has been given to something the grid does.
        case " ":
          if (at >= 0 && !e.shiftKey && (!action || action === "immersive")) {
            e.preventDefault();
            st.openViewer(items[at].item.id);
          }
          if (!action || action === "immersive") return;
      }
      const openTags = () => (e.preventDefault(), tagMenu.current?.open());
      if (action === "tags") return openTags();
      if (!targets.length) return;
      const tagAt = tagOf(action);
      if (tagAt !== null) {
        const tag = st.tags[tagAt];
        // A key for a tag that is yet to be made is the moment to make it.
        if (!tag) return openTags();
        e.preventDefault();
        return st.notify(`${st.tag(targets, tag.id) ? "tagOn" : "tagOff"}:${tag.name}`);
      }
      const stars = ratingOf(action);
      if (stars !== null) {
        void st.rate(targets, stars);
        st.flashHud(stars > 0 ? { stars, label: `${stars} ★`, tone: "gold" } : { icon: "star", label: t.ratingCleared, tone: "neutral" });
        return;
      }
      const allFlagged = (v: number) => members.every((m) => flagOf(st.flags, m) === v);
      if (action === "pick") {
        const next = allFlagged(1) ? 0 : 1;
        st.flag(targets, next);
        st.flashHud(next === 1 ? { icon: "check", label: t.pick, tone: "pick" } : { icon: "flagOff", label: t.actions.unflag, tone: "neutral" });
      } else if (action === "reject") {
        const next = allFlagged(-1) ? 0 : -1;
        st.flag(targets, next);
        st.flashHud(next === -1 ? { icon: "x", label: t.reject, tone: "reject" } : { icon: "flagOff", label: t.actions.unflag, tone: "neutral" });
      } else if (action === "unflag") {
        st.flag(targets, 0);
        st.flashHud({ icon: "flagOff", label: t.actions.unflag, tone: "neutral" });
      }
      else if (action === "next") move(1);
      else if (action === "prev") move(-1);
      else if (action === "stackNext") move(cols);
      else if (action === "stackPrev") move(-cols);
      else if (action === "compare" && targets.length > 1) st.openViewer(targets[0], targets);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, cols, indexOf, extendTo, selectAll, selecting, frames, copyCells, mobile, narrowWin]);

  const counts = useMemo(() => {
    let total = 0;
    let picked = 0;
    let rejected = 0;
    for (const it of s.items) {
      if (s.subfolder != null && it.dir !== s.subfolder) continue;
      total++;
      const f = flagOf(s.flags, it);
      if (f === 1) picked++;
      else if (f === -1) rejected++;
    }
    return { total, picked, rejected, unflagged: total - picked - rejected };
  }, [s.items, s.flags, s.subfolder]);
  /** Every rejected photo of the folder the grid is narrowed to, whatever else is filtered out. */
  const deleteRejected = () => act.deletePhotos(s.items.filter((it) => (s.subfolder == null || it.dir === s.subfolder) && flagOf(s.flags, it) === -1).map((it) => it.id), true);

  // The folders the photos are in, for showing one of them alone.
  const folders = useMemo(() => {
    const count = new Map<string, number>();
    for (const it of s.items) count.set(it.dir, (count.get(it.dir) ?? 0) + 1);
    return [...count];
  }, [s.items]);
  // How many photos carry each tag, in the folder the grid is narrowed to.
  const tagCounts = useMemo(() => {
    const count = new Map<string, number>();
    if (!s.tags.length) return count;
    for (const it of s.items) {
      if (s.subfolder != null && it.dir !== s.subfolder) continue;
      for (const id of tagsOf(s.tagged, it)) count.set(id, (count.get(id) ?? 0) + 1);
    }
    return count;
  }, [s.items, s.tagged, s.tags, s.subfolder]);
  const toggleTagFilter = (id: string) => act.setTagFilter(s.tagFilter.includes(id) ? s.tagFilter.filter((x) => x !== id) : [...s.tagFilter, id]);
  const tagLine = (item: Item) => (s.tags.length ? tagsOn(s.tags, s.tagged, item).map((tag) => `${tag.color}\t${tag.name}`).join("\n") : "");
  const here = s.folder ? folderName(s.folder) : "";
  const folderNodes = useMemo(() => (s.tree ? folderTree(s.items, here) : null), [s.tree, s.items, here]);
  /** The folder of the tree on screen, and the folders inside it; none when there are no folders inside the opened one,
   * which then looks as it always did. */
  const shownFolder = folderNodes?.root.children.length ? folderNodes.byDir.get(s.subfolder ?? "") ?? folderNodes.root : null;
  const innerFolders = shownFolder?.children ?? [];
  const hasLead = !!shownFolder && innerFolders.length > 0 && !s.loading;
  const openFolder = (dir: string) => act.setSubfolder(dir);
  const folderLabel = (dir: string) => folderNodes?.byDir.get(dir)?.name ?? here;
  // The same steps as `stepFolder`, for what the buttons say.
  const wayTo = (by: -1 | 1) => shownFolder && folderNodes
    ? destination(s.trail, shownFolder.dir, by, (dir) => folderNodes.byDir.has(dir)) : undefined;
  const backTo = wayTo(-1);
  const forwardTo = wayTo(1);
  const readingNote = s.reading ? t.readingPhotos(s.reading.done, s.reading.total) : t.readingFolder;
  const folderChoices = folders.map(([dir, n]) => ({ label: `${dir || here} · ${n}`, checked: s.subfolder === dir, onSelect: () => act.setSubfolder(dir) }));
  const folderItems: MenuItem[] = [
    { label: `${t.allFolders} · ${s.items.length}`, checked: s.subfolder == null, onSelect: () => act.setSubfolder(null) },
    "divider",
    ...folderChoices,
  ];

  const filters: { value: FlagFilter; label: React.ReactNode }[] = [
    { value: "all", label: t.filterAll },
    { value: "picked", label: <>{t.filterPicked}{counts.picked > 0 && <i>{counts.picked}</i>}</> },
    { value: "unflagged", label: t.filterUnflagged },
    { value: "rejected", label: <>{t.filterRejected}{counts.rejected > 0 && <i>{counts.rejected}</i>}</> },
  ];

  const hdrCount = useMemo(() => s.items.filter((it) => (s.subfolder == null || it.dir === s.subfolder) && s.hdr[it.id]).length, [s.items, s.hdr, s.subfolder]);
  const exifFacets = useMemo(() => {
    const typeCounts = { all: 0, raw: 0, jpg: 0, live: 0, locked: 0 };
    const focalCounts: Record<FocalBand, number> = { wide: 0, standard: 0, midtele: 0, tele: 0 };
    const camMap = new Map<string, number>();
    const lensMap = new Map<string, number>();
    for (const it of s.items) {
      if (s.subfolder != null && it.dir !== s.subfolder) continue;
      typeCounts.all++;
      if (it.raw) typeCounts.raw++;
      else typeCounts.jpg++;
      if (it.live) typeCounts.live++;
      if (it.locked) typeCounts.locked++;
      const cam = s.cameras[it.id];
      if (cam) camMap.set(cam, (camMap.get(cam) ?? 0) + 1);
      const lens = s.lenses[it.id];
      if (lens) lensMap.set(lens, (lensMap.get(lens) ?? 0) + 1);
      const band = focalBandOf(s.focals[it.id]);
      if (band) focalCounts[band]++;
    }
    const sortEntries = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return {
      typeCounts,
      focalCounts,
      cameras: sortEntries(camMap),
      lenses: sortEntries(lensMap),
      hasFocal: focalCounts.wide + focalCounts.standard + focalCounts.midtele + focalCounts.tele > 0,
    };
  }, [s.items, s.subfolder, s.cameras, s.lenses, s.focals]);
  const exifFiltering = s.typeFilter !== "all" || s.cameraFilter !== null || s.lensFilter !== null || s.focalFilter !== null;
  const showExifTypes =
    (exifFacets.typeCounts.raw > 0 && exifFacets.typeCounts.jpg > 0) || exifFacets.typeCounts.live > 0 || exifFacets.typeCounts.locked > 0 || s.typeFilter !== "all";
  const showExifSection = showExifTypes || exifFacets.hasFocal || exifFacets.cameras.length > 0 || exifFacets.lenses.length > 0 || exifFiltering;
  const starItems: MenuItem[] = [
    {
      label: t.anyStars,
      checked: s.starFilter.length === 0,
      onSelect: () => act.setStarFilter([]),
    },
    "divider" as const,
    ...[0, 1, 2, 3, 4, 5].map((n) => ({
      label: t.starsExact(n),
      checked: s.starFilter.includes(n),
      keepOpen: true,
      onSelect: () => act.toggleStarFilter(n),
    })),
    // Offered where there is something to narrow to, and always while it narrows.
    ...(hdrCount || s.hdrOnly ? ["divider" as const, { label: `${t.hdrOnly} · ${hdrCount}`, checked: s.hdrOnly, keepOpen: true, onSelect: () => act.setHdrOnly(!s.hdrOnly) }] : []),
  ];
  const filtering = s.starFilter.length > 0 || s.hdrOnly;

  const sorts: [SortBy, string][] = [
    ["name", t.sortName],
    ["time", t.sortTime],
    ["rating", t.sortRating],
    ["size", t.sortSize],
    // Photos are put in order by dragging them, which takes a mouse.
    ...(mobile ? [] : [["custom", t.sortCustom] as [SortBy, string]]),
  ];
  const custom = s.sortBy === "custom" && !mobile;
  // How the grid is ordered, and what it takes in.
  const viewItems: MenuItem[] = [
    { section: t.sort },
    ...sorts.map(([by, label]) => ({
      label,
      checked: s.sortBy === by,
      onSelect: () => {
        act.setSort(by);
        if (by === "custom") act.notify("orderHint");
      },
    })),
    ...(!custom
      ? [
          "divider" as const,
          { label: t.sortAsc, checked: !s.sortDesc, onSelect: () => act.setSettings({ sortDesc: false }) },
          { label: t.sortDesc, checked: s.sortDesc, onSelect: () => act.setSettings({ sortDesc: true }) },
          ...(s.sortBy === "time" && exifFacets.cameras.length > 1
            ? [
                "divider" as const,
                { label: t.clocksAlign, onSelect: () => act.alignClocks(s.selection) },
                ...(Object.keys(s.clocks).length ? [{ label: t.clocksReset, onSelect: act.clearClocks }] : []),
              ]
            : []),
        ]
      : s.order.length
        ? ["divider" as const, { label: t.orderReset, onSelect: act.clearOrder }]
        : []),
    "divider",
    { section: t.menuGroups.grouping },
    ...(mobile ? [] : [{ label: t.folderTreeMenu, checked: s.folderView === "tree", onSelect: () => act.setFolderView(s.folderView === "tree" ? "flat" : "tree") } as MenuItem]),
    { label: t.stackPhotos, toggle: true, checked: s.stacking, onSelect: () => act.setSettings({ stacks: !s.stacking }) },
    { label: t.stackTimelapse, toggle: true, checked: s.stackTimelapse, onSelect: () => act.setSettings({ stackTimelapse: !s.stackTimelapse }) },
    { label: t.stackSeries, toggle: true, checked: s.stackSeries, onSelect: () => act.setSettings({ stackSeries: !s.stackSeries }) },
  ];

  /** Sets one look on every selected photo; "original" only where there is a RAW. */
  const applyLook = (look: string | null) => {
    const picked = frames(s.selection.length ? s.selection : s.cursor ? [s.cursor] : []);
    const ids = (look === NO_LOOK ? picked.filter((it) => it.paths.some(isRawPath)) : picked).map((it) => it.id);
    if (!picked.length) return act.notify("selectFirst");
    if (!ids.length) return act.notify("originalNeedsRaw");
    act.setLook(ids, look);
    act.notify(`lookApplied:${ids.length}`);
  };
  const lookNames = useMemo(() => new Map(s.library.map((l) => [l.id, lookName(l, t)])), [s.library, t]);
  /** Keeps the Picture Controls the selected photos were shot with, each recipe once. */
  const saveSelectedLooks = () => {
    const picked = frames(s.selection.length ? s.selection : s.cursor ? [s.cursor] : []);
    if (!picked.length) return act.notify("selectFirst");
    void saveCameraLooks(picked.map((it) => it.paths.find(isRawPath) ?? it.id));
  };
  const lookMenu = lookPicker({
    t,
    library: s.library,
    meta: s.lookMeta,
    groups: s.lookGroups,
    sort: s.lookSort,
    original: true,
    pick: applyLook,
    extra: [
      { label: t.lookSaveFromSelection, icon: "camera", onSelect: saveSelectedLooks },
      { label: t.lookLibrary, icon: "sliders", onSelect: () => act.setSheet("looks") },
      { label: t.lookImport, icon: "plus", onSelect: importLooks },
    ],
  });

  const switchFolder = async () => {
    try {
      const dir = mobile ? await importPhotos() : await chooseFolder();
      if (dir) await act.openFolder(dir);
    } catch (e) {
      act.notify(`error:${e}`);
    }
  };

  const lookLabel = (id: string | null) => (!id ? "" : id === NO_LOOK ? t.original : (lookNames.get(id) ?? id));

  // The bar for acting on several photos at once.
  const chosen = useMemo(() => frames(s.selection).map((m) => m.id), [frames, s.selection]);
  // One folded stack is already several photos.
  // The bar floats above everything, so it would cover the viewer's dock.
  const bar = !s.viewing && (mobile ? selecting : chosen.length > 0);
  useLayoutEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const measure = () => setBarHeight(el.offsetHeight);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [bar]);
  const sharedRating = chosen.length && chosen.every((id) => (s.ratings[id] || 0) === (s.ratings[chosen[0]] || 0)) ? s.ratings[chosen[0]] || 0 : 0;
  const flagAll = (value: number) => chosen.length && act.flag(chosen, value);
  // Like a look from the toolbar, a tag goes on what is selected, or on the photo the keys act on.
  const targets = useMemo(() => frames(s.selection.length ? s.selection : s.cursor ? [s.cursor] : []), [frames, s.selection, s.cursor]);
  const editors = useMemo(() => editorMenu(targets, s, t), [targets, s.editor, s.editors, s.editorByExtension, s.editorRaw, t]);
  const anyFilter =
    s.filter !== "all" ||
    s.starFilter.length > 0 ||
    s.hdrOnly ||
    exifFiltering ||
    (!s.tree && s.subfolder != null) ||
    s.tagFilter.length > 0 ||
    s.query.trim().length > 0;
  const customSort = s.sortBy !== "name" || s.sortDesc;

  const ctxItems: MenuItem[] = useMemo(() => {
    if (!ctxMenu) return [];
    const cells = s.selection.includes(ctxMenu.cellId) ? s.selection : [ctxMenu.cellId];
    const members = frames(cells);
    const ids = members.map((m) => m.id);
    const first = members.find((m) => m.id === ctxMenu.itemId) ?? members[0];
    if (!first) return [];
    const allPicked = members.every((m) => flagOf(s.flags, m) === 1);
    const allRejected = members.every((m) => flagOf(s.flags, m) === -1);
    const anyFlagged = members.some((m) => flagOf(s.flags, m) !== 0);
    const commonRating = members.every((m) => (s.ratings[m.id] || 0) === (s.ratings[first.id] || 0)) ? s.ratings[first.id] || 0 : 0;
    const lockedCount = members.filter((m) => m.locked).length;
    const taggedCounts = new Map<string, number>();
    for (const m of members) for (const id of tagsOf(s.tagged, m)) taggedCounts.set(id, (taggedCounts.get(id) ?? 0) + 1);
    const tagItems = s.tags.map((tag) => ({
      label: tag.name,
      badge: <TagDot color={tag.color} />,
      toggle: true,
      checked: taggedCounts.get(tag.id) === members.length ? true : taggedCounts.has(tag.id) ? "mixed" as const : false,
      onSelect: () => void act.tag(ids, tag.id),
    }));
    const hint = (binding: string) => binding ? keyCaps(binding).join("") : undefined;
    return [
      { label: t.openPhoto, icon: "photo", hint: "↩", onSelect: () => act.openViewer(first.id) },
      ...(ids.length > 1 ? [{ label: ids.length > MAX_PANES ? t.compareReview(ids.length) : t.compareSelected, icon: "compare", hint: hint(s.keys.compare), onSelect: () => act.openViewer(ids[0], ids) } as MenuItem] : []),
      "divider",
      { label: t.pick, icon: "check", toggle: true, checked: allPicked, hint: hint(s.keys.pick), onSelect: () => act.flag(ids, allPicked ? 0 : 1) },
      { label: t.reject, icon: "x", toggle: true, checked: allRejected, hint: hint(s.keys.reject), onSelect: () => act.flag(ids, allRejected ? 0 : -1) },
      ...(anyFlagged ? [{ label: t.actions.unflag, icon: "flagOff", hint: hint(s.keys.unflag), onSelect: () => act.flag(ids, 0) } as MenuItem] : []),
      ...(s.twoPass ? [{ label: t.actions.defer, icon: "pause", hint: hint(s.keys.defer), onSelect: () => act.defer(ids) } as MenuItem] : []),
      {
        custom: (
          <div className="ctx-rate">
            <span className="ctx-rate-label">{t.rating}</span>
            <Stars
              value={commonRating}
              size={15}
              onChange={(n) => {
                act.rate(ids, n);
                setCtxMenu(null);
              }}
            />
          </div>
        ),
      },
      { label: t.tags, icon: "tag", search: listSearch(tagItems, t.menuGroups.searchTags, t.menuGroups.empty), items: [
        ...tagItems,
        ...(tagItems.length ? ["divider" as const] : []),
        { label: t.tagNew, icon: "plus", onSelect: () => tagMenu.current?.open() },
        ...(tagItems.length ? [{ label: t.tagManage, icon: "sliders", onSelect: () => tagMenu.current?.open(true) } as MenuItem] : []),
      ] },
      "divider",
      { label: t.menuGroups.edit, icon: "sliders", items: [
        { label: t.actions.copyEdits, icon: "copy", hint: hint(s.keys.copyEdits), onSelect: () => act.copyEdits(first.id) },
        { label: t.actions.pasteEdits, icon: "sliders", hint: hint(s.keys.pasteEdits), onSelect: () => act.pasteEdits(ids) },
        "divider",
        { label: t.actions.rotateLeft, hint: hint(s.keys.rotateLeft), onSelect: () => act.turn(ids, -1) },
        { label: t.actions.rotateRight, hint: hint(s.keys.rotateRight), onSelect: () => act.turn(ids, 1) },
      ] },
      { label: t.menuGroups.editors, icon: "openIn", items: editorMenu(members, s, t).choices },
      { label: t.menuGroups.files, icon: "folder", items: [
        { label: s.copyIncludeOriginals ? t.keyEditor.mixed : s.copyAsFiles ? t.keyEditor.jpeg : t.copyImage, icon: "copy", hint: hint(s.keys.copy), onSelect: () => void copyCells(first, cells) },
        { label: t.copyFiles(ids.length), icon: "folder", hint: hint(s.keys.copyOriginal), onSelect: () => void copyOriginals(members) },
        { label: t.revealIn(s.info?.platform), icon: "folder", hint: hint(s.keys.reveal), onSelect: () => void revealItemInDir(first.id).catch((why) => act.notify(String(why))) },
        ...(lockedCount ? [{ label: t.unlockN(lockedCount), icon: "unlock", onSelect: () => act.unlockPhotos(ids) } as MenuItem] : []),
      ] },
      { label: ids.length > 1 ? t.exportSelected : t.export, icon: "export", onSelect: () => act.setSheet("exportSelection") },
      "divider",
      { label: t.delete, icon: "trash", danger: true, hint: hint(s.keys.delete), onSelect: () => act.deletePhotos(ids) },
    ];
  }, [ctxMenu, s.selection, s.flags, s.ratings, s.tags, s.tagged, s.keys, s.twoPass, s.info?.platform, s.copyIncludeOriginals, s.copyAsFiles, frames, copyCells, s.editor, s.editors, s.editorByExtension, s.editorRaw, t]);

  const pickedPct = counts.total ? (counts.picked / counts.total) * 100 : 0;
  const rejectedPct = counts.total ? (counts.rejected / counts.total) * 100 : 0;
  const culledPct = counts.total ? Math.round(((counts.picked + counts.rejected) / counts.total) * 100) : 0;

  // Library Quick Inspector target: selected items (or cursor item when none selected).
  const inspectedMembers = targets;
  const inspectedSingle = inspectedMembers.length === 1 ? inspectedMembers[0] : null;
  const inspectedId = inspectedSingle?.id ?? null;
  useEffect(() => {
    if (showInspector && inspectedId && !s.viewing) void act.loadMeta(inspectedId);
  }, [showInspector, inspectedId, s.viewing]);

  const inspectedMeta = inspectedSingle ? s.metas[inspectedSingle.id] ?? null : null;
  const inspectedCrop = inspectedSingle ? cropOf(s.crops, inspectedSingle) : null;
  const inspectedUprightCrop: [number, number, number, number] | null = useMemo(() => {
    if (!inspectedSingle || !inspectedCrop) return null;
    const u = turnRect({ x: inspectedCrop[0], y: inspectedCrop[1], w: inspectedCrop[2], h: inspectedCrop[3] }, -turnOf(s.turns, inspectedSingle));
    return [u.x, u.y, u.w, u.h];
  }, [inspectedSingle, inspectedCrop, s.turns]);

  // Active filter chips for clear multi-facet visibility and one-click dismissal.
  const activeChips = useMemo(() => {
    const chips: { key: string; label: string; dot?: number; clear: () => void }[] = [];
    if (s.filter !== "all") {
      const lbl = s.filter === "later" ? t.passLater : s.filter === "unseen" ? t.passUnseen : s.filter === "picked" ? t.filterPicked : s.filter === "rejected" ? t.filterRejected : t.filterUnflagged;
      chips.push({ key: "flag", label: lbl, clear: () => act.setFilter("all") });
    }
    for (const n of s.starFilter) {
      chips.push({ key: `star-${n}`, label: n === 0 ? t.unrated : `${n}★`, clear: () => act.toggleStarFilter(n) });
    }
    if (s.hdrOnly) chips.push({ key: "hdr", label: "HDR", clear: () => act.setHdrOnly(false) });
    if (s.typeFilter !== "all") {
      const lbl = s.typeFilter === "raw" ? t.typeRaw : s.typeFilter === "jpg" ? t.typeJpg : s.typeFilter === "locked" ? t.locked : t.typeLive;
      chips.push({ key: "type", label: lbl, clear: () => act.setTypeFilter("all") });
    }
    if (s.focalFilter) {
      const map: Record<FocalBand, string> = { wide: t.focalWide, standard: t.focalStandard, midtele: t.focalMidTele, tele: t.focalTele };
      chips.push({ key: "focal", label: map[s.focalFilter], clear: () => act.setFocalFilter(null) });
    }
    if (s.cameraFilter) chips.push({ key: "cam", label: s.cameraFilter, clear: () => act.setCameraFilter(null) });
    if (s.lensFilter) chips.push({ key: "lens", label: s.lensFilter, clear: () => act.setLensFilter(null) });
    if (!s.tree && s.subfolder != null) chips.push({ key: "sub", label: s.subfolder || here, clear: () => act.setSubfolder(null) });
    for (const tid of s.tagFilter) {
      const tag = s.tags.find((x) => x.id === tid);
      if (tag) chips.push({ key: `tag-${tid}`, label: tag.name, dot: tag.color, clear: () => toggleTagFilter(tid) });
    }
    if (s.query.trim()) chips.push({ key: "q", label: `“${s.query.trim()}”`, clear: () => act.setQuery("") });
    return chips;
  }, [s.filter, s.starFilter, s.hdrOnly, s.typeFilter, s.focalFilter, s.cameraFilter, s.lensFilter, s.subfolder, s.tree, s.tagFilter, s.tags, s.query, here, t]);

  const toolLabel = toolLabels(t);
  const summary = activeChips.filter((chip) => chip.key !== "sub").map((chip) => chip.label).join(" · ");
  const savedFilters = useMemo(() => tools.presets.map((preset) => ({
    name: preset.name, filters: presetFilters(preset, s.tags),
  })), [tools.presets, s.tags]);
  const selectedFilters = savedFilters.length ? JSON.stringify(libraryFilters(s)) : "";
  const presetChoices = savedFilters.map(({ name, filters }) => ({
    label: name, disabled: !filters, hint: !filters ? t.libraryTools.missingTags : undefined,
    checked: JSON.stringify(filters) === selectedFilters,
    onSelect: () => { if (filters) act.applyLibraryFilters(filters); },
  }));
  const presetSearch = listSearch(presetChoices, t.menuGroups.searchPresets, t.menuGroups.empty);
  const presetItems: MenuItem[] = [
    ...presetChoices,
    ...(savedFilters.length ? ["divider" as const] : []),
    { label: t.libraryTools.newPreset, icon: "plus", onSelect: () => setPanel("presets") },
    ...(savedFilters.length ? [{ label: t.libraryTools.editPresets, icon: "sliders", onSelect: () => setPanel("presets") } as MenuItem] : []),
  ];

  // Keep More and navigation available in every layout. Conditional tools
  // have an equivalent menu item when hidden or when space runs out.
  const compactTools = box.width > 0 && box.width < (showSidebar ? 740 : 940);
  const available = tools.order.filter(availableTools(mobile));
  const customTools = available.filter((k) => !tools.hidden.includes(k)
    && !(k === "inspector" && narrowWin)
    && !(k === "size" && (window.innerWidth <= 960 || box.width < 810))
    && !(compactTools && ["size", "aspect", "inspector", "presets", "undo", "redo", "names", "refresh"].includes(k)));
  const toggleShape = () => act.setSettings({ gridAspect: s.gridAspect === "square" ? "fit" : "square" });
  const toggleNames = () => act.setSettings({ fileNames: !s.fileNames });
  const toggleInspector = () => act.setSettings({ libInspector: !s.libInspector });
  const showExport = () => act.setSheet("export");
  const slider = (
    <input className="slider size-slider" type="range" min={THUMB_MIN} max={thumbMax} step={2} value={Math.min(s.thumb, thumbMax)}
      {...tipProps(`${t.size} · ${t.pinchOrCtrl}`)} aria-label={t.size} onChange={(e) => act.setSettings({ thumb: Number(e.target.value) })} />
  );
  const buttons: Record<Tool, React.ReactNode> = {
    size: slider,
    aspect: <IconButton icon={s.gridAspect === "square" ? "gridSquare" : "gridFit"} size={17} label={t.gridToggleTip(s.gridAspect)} active={s.gridAspect === "square"} onClick={toggleShape} />,
    sort: <Menu label={t.menuGroups.sort} items={viewItems} className={customSort ? "on" : ""} button={<Icon name="sort" />} />,
    looks: <Menu label={t.lookApply} items={lookMenu.items} search={lookMenu.search} button={<Icon name="look" />} />,
    tags: <TagMenu ref={tagMenu} label={t.tagApply} targets={targets} />,
    presets: <Menu label={t.libraryTools.presets} items={presetItems} search={presetSearch} button={<Icon name="pin" size={17} />} />,
    inspector: <IconButton icon="inspector" size={17} label={showInspector ? t.libInspectorHide : t.libInspectorShow} active={showInspector} keys={[s.keys.info, s.alternateKeys.info ?? ""]} onClick={toggleInspector} />,
    export: mobile || box.width < 510 ? <IconButton icon="export" label={t.export} onClick={showExport} /> : (
      <button className="toolbar-export" aria-label={t.export} {...tipProps(t.export)} onClick={showExport}>
        <Icon name="export" size={14} /><span>{t.export}</span>
      </button>
    ),
    refresh: <IconButton icon="refresh" label={t.refresh} onClick={() => void act.refresh(true)} />,
    undo: <IconButton icon="undo" label={t.undoEdit} onClick={act.undoEdit} keys={["Mod+Z"]} />,
    redo: <IconButton icon="undo" className="redo-tool" label={t.redoEdit} onClick={act.redoEdit} keys={["Mod+Shift+Z"]} />,
    names: <IconButton icon="rename" label={t.fileNames} onClick={toggleNames} active={s.fileNames} />,
  };
  // Hidden buttons return under the same category on narrow windows and after customization.
  const hidden = (tool: Tool) => available.includes(tool) && !customTools.includes(tool);
  const locked = targets.filter((item) => item.locked).length;
  const targetIds = () => targets.map((item) => item.id);
  const hiddenHistory: MenuItem[] = [];
  if (hidden("undo")) hiddenHistory.push({ label: t.undoEdit, icon: "undo", onSelect: act.undoEdit });
  if (hidden("redo")) hiddenHistory.push({ label: t.redoEdit, icon: "forward", onSelect: act.redoEdit });
  const editItems: MenuItem[] = [
    ...hiddenHistory,
    ...(hiddenHistory.length ? ["divider" as const] : []),
    { label: t.actions.copyEdits, icon: "copy", disabled: !targets.length, onSelect: () => act.copyEdits(targets[0].id) },
    { label: t.actions.pasteEdits, icon: "sliders", disabled: !targets.length, onSelect: () => act.pasteEdits(targetIds()) },
  ];
  if (hidden("looks")) editItems.push({ label: t.lookApply, icon: "look", ...lookMenu });
  if (hidden("tags")) editItems.push({ label: t.tags, icon: "tag", onSelect: () => tagMenu.current?.open() });
  if (!mobile) editItems.push({ label: t.menuGroups.editors, icon: "openIn", items: editors.choices, disabled: !targets.length });

  const displayItems: MenuItem[] = [];
  if (hidden("size")) displayItems.push({ section: t.size }, { custom: slider }, "divider");
  if (hidden("aspect")) displayItems.push({ label: t.gridToggleTip(s.gridAspect), icon: "gridSquare", onSelect: toggleShape });
  if (hidden("inspector") && !narrowWin) displayItems.push({ label: toolLabel.inspector, checked: showInspector, onSelect: toggleInspector });
  displayItems.push(
    { label: t.fileNames, checked: s.fileNames, keepOpen: true, onSelect: toggleNames },
    { label: t.passTitle, checked: s.twoPass, keepOpen: true, onSelect: () => act.setSettings({ twoPass: !s.twoPass }) },
    { label: t.libraryTools.captions, icon: "camera", onSelect: () => setPanel("captions") },
    "divider",
    { label: t.libraryTools.toolbar, icon: "sliders", onSelect: () => setPanel("toolbar") },
  );
  if (!mobile && tools.tipsHidden) displayItems.push({ label: t.libraryTools.showTips, icon: "keyboard", onSelect: () => configure({ tipsHidden: false }) });

  const fileItems: MenuItem[] = [];
  if (mobile) fileItems.push({ label: t.transferTitle, icon: "transfer", onSelect: () => act.setSheet("transfer") });
  else fileItems.push(
    { label: t.findRaw, icon: "raw", onSelect: () => act.setSheet("findraw") },
    { label: `${t.renameTitle}…`, icon: "rename", onSelect: () => act.setSheet("rename") },
  );
  if (s.renamed) {
    const count = s.renamed.count;
    fileItems.push({ label: t.undoRename(count), icon: "undo", onSelect: () => void act.undoRename() });
  }
  if (locked) fileItems.push({ label: t.unlockN(locked), icon: "unlock", onSelect: () => act.unlockPhotos(targetIds()) });
  fileItems.push("divider", { label: t.deleteSelected, icon: "trash", danger: true, disabled: !targets.length, onSelect: () => act.deletePhotos(targetIds()) });
  if (counts.rejected) fileItems.push({ label: t.deleteRejected(counts.rejected), icon: "trash", danger: true, onSelect: deleteRejected });

  const menu: MenuItem[] = [];
  if (mobile) menu.push(
    { label: t.selectPhotos, icon: "check", onSelect: () => setSelecting(true) },
    { label: t.importPhotos, icon: "plus", onSelect: switchFolder },
  );
  else menu.push({ label: t.menuGroups.open, icon: "folder", items: [
    { label: t.openFolder, icon: "folder", onSelect: switchFolder },
    { label: t.openFile, icon: "photo", onSelect: () => void openFile(t.photoFiles) },
    ...(s.info?.apple_photos ? [{ label: `${t.applePhotosOpen}…`, icon: "allPhotos", onSelect: () => act.setSheet("photos") } as MenuItem] : []),
    "divider",
    { label: t.transferTitle, icon: "transfer", onSelect: () => act.setSheet("transfer") },
  ] });
  if (hidden("refresh")) menu.push({ label: t.refresh, icon: "refresh", onSelect: () => void act.refresh(true) });
  if (hidden("export")) menu.push({ label: t.export, icon: "export", onSelect: showExport });
  const saveItem: MenuItem = { label: saveStatus.text, icon: saveStatus.failed ? "refresh" : "save", hint: saveStatus.failed ? t.retry : undefined, onSelect: saveStatus.failed ? act.retrySession : () => act.openSettings("storage") };
  menu.push(
    "divider",
    s.twoPass ? { label: t.passTitle, icon: "play", items: [
      { label: t.passFirst, icon: "play", hint: String(passCounts.unseen), onSelect: () => act.startPass("unseen") },
      { label: t.passSecond, icon: "pause", hint: String(passCounts.later), onSelect: () => act.startPass("later") },
      "divider",
      saveItem,
    ] } : saveItem,
    { label: t.menuGroups.edit, icon: "sliders", items: editItems },
    { label: t.menuGroups.files, icon: "photo", items: fileItems },
    "divider",
  );
  if (hidden("sort")) menu.push({ label: t.menuGroups.sort, icon: "sort", items: viewItems });
  if (hidden("presets")) menu.push({ label: t.libraryTools.presets, icon: "pin", items: presetItems, search: presetSearch });
  menu.push(
    { label: t.menuGroups.display, icon: "gridSquare", items: displayItems },
    { label: t.settings, icon: "gear", onSelect: () => act.setSheet("settings") },
    "divider",
  );
  if (!mobile) menu.push({ label: t.keysTitle, icon: "keyboard", onSelect: () => act.setSheet("keys") });
  menu.push({ label: t.help, icon: "help", onSelect: () => act.setSheet("help") });

  return (
    <div className={`library ${showSidebar ? "with-sidebar" : ""} ${showInspector ? "with-inspector" : ""}`}>
      {panel && <LibraryOptions panel={panel} summary={summary} mobile={mobile} close={() => setPanel(null)} />}
      {showSidebar && (
        <aside className="lib-sidebar" aria-label={t.sidebar} style={{ width: dragWidth ?? s.sidebarWidth }} data-tauri-drag-region
          aria-busy={s.loading} inert={s.loading}>
          <SidebarContents loading={s.loading}>
          <div className="sb-top" data-tauri-drag-region>
            <Icon name="folder" size={22} fill className="sb-root-icon" />
            <div className="sb-folder-title" data-tauri-drag-region>
              <strong data-tauri-drag-region {...(s.folder ? tipProps(s.folder) : {})}>{here}</strong>
              <span data-tauri-drag-region>{s.loading ? readingNote : t.photos(s.tree ? s.items.length : counts.total)}</span>
            </div>
            <IconButton icon="folder" size={16} label={t.openFolder} onClick={switchFolder} />
            <IconButton icon="x" size={15} label={t.closeFolder} onClick={act.closeFolder} />
          </div>

          {counts.total > 0 && (
            <div className="sb-progress">
              <div className="sb-progress-head">
                <span>{t.progressSummary(counts.picked, counts.rejected)}</span>
                <b>{t.culledPct(culledPct)}</b>
              </div>
              <div className="sb-progress-track" aria-hidden="true">
                {pickedPct > 0 && <i className="picked" style={{ width: `${pickedPct}%` }} />}
                {rejectedPct > 0 && <i className="rejected" style={{ width: `${rejectedPct}%` }} />}
              </div>
            </div>
          )}

          <div className="sb-scroll">
            {folderNodes && folderNodes.root.children.length > 0 && (
              <FolderSidebar key={s.folder ?? ""} {...folderNodes} current={s.subfolder ?? ""} onOpen={openFolder}
                folded={!!folded.folders} onFold={() => toggleSection("folders")} />
            )}
            {s.twoPass && <PassPanel counts={passCounts} filter={s.filter} />}
            <section className="sb-section">
              <header>{t.sidebarFilters}</header>
              <button className={`sb-item ${s.filter === "all" ? "on" : ""}`} onClick={() => act.setFilter("all")}>
                <Icon name="allPhotos" size={15} />
                <span>{t.allPhotos}</span>
                <b>{counts.total}</b>
              </button>
              <button className={`sb-item ${s.filter === "picked" ? "on" : ""}`} onClick={() => act.setFilter("picked")}>
                <i className="sb-dot pick" />
                <span>{t.filterPicked}</span>
                <b>{counts.picked}</b>
              </button>
              <button className={`sb-item ${s.filter === "unflagged" ? "on" : ""}`} onClick={() => act.setFilter("unflagged")}>
                <i className="sb-dot neutral" />
                <span>{t.filterUnflagged}</span>
                <b>{counts.unflagged}</b>
              </button>
              <button className={`sb-item ${s.filter === "rejected" ? "on" : ""}`} onClick={() => act.setFilter("rejected")}>
                <i className="sb-dot reject" />
                <span>{t.filterRejected}</span>
                <b>{counts.rejected}</b>
              </button>
            </section>

            <section className="sb-section">
              <header>{t.sidebarRating}</header>
              <div className="sb-stars-row" role="group" aria-label={t.stars}>
                <button className={s.starFilter.length === 0 ? "on" : ""} aria-pressed={s.starFilter.length === 0} onClick={() => act.setStarFilter([])}>
                  {t.filterAll}
                </button>
                <button
                  className={s.starFilter.includes(0) ? "on" : ""}
                  aria-pressed={s.starFilter.includes(0)}
                  {...tipProps(t.unrated)}
                  onClick={() => act.toggleStarFilter(0)}
                >
                  0★
                </button>
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    className={s.starFilter.includes(n) ? "on" : ""}
                    aria-pressed={s.starFilter.includes(n)}
                    {...tipProps(t.starsExact(n))}
                    onClick={() => act.toggleStarFilter(n)}
                  >
                    {n}★
                  </button>
                ))}
              </div>
              {(hdrCount > 0 || s.hdrOnly) && (
                <button className={`sb-item ${s.hdrOnly ? "on" : ""}`} onClick={() => act.setHdrOnly(!s.hdrOnly)}>
                  <span className="sb-badge">HDR</span>
                  <span>{t.hdrOnly}</span>
                  <b>{hdrCount}</b>
                </button>
              )}
            </section>

            {!s.tree && s.deep && folders.length > 1 && (
              <section className={`sb-section ${folded.folders ? "folded" : ""}`}>
                <header>
                  <button className="sb-fold" onClick={() => toggleSection("folders")} aria-expanded={!folded.folders}>
                    <Icon name={folded.folders ? "chevronRight" : "chevronDown"} size={11} />
                    <span>{t.sidebarFolders}</span>
                  </button>
                </header>
                {!folded.folders && (
                  <>
                    <button className={`sb-item ${s.subfolder == null ? "on" : ""}`} onClick={() => act.setSubfolder(null)}>
                      <Icon name="tree" size={15} />
                      <span>{t.allFolders}</span>
                      <b>{s.items.length}</b>
                    </button>
                    {folders.map(([dir, n]) => (
                      <button key={dir} className={`sb-item ${s.subfolder === dir ? "on" : ""}`} onClick={() => act.setSubfolder(dir)}>
                        <Icon name="folder" size={15} />
                        <span>{dir || here}</span>
                        <b>{n}</b>
                      </button>
                    ))}
                  </>
                )}
              </section>
            )}

            <section className={`sb-section ${folded.tags ? "folded" : ""}`}>
              <header>
                <button className="sb-fold" onClick={() => toggleSection("tags")} aria-expanded={!folded.tags}>
                  <Icon name={folded.tags ? "chevronRight" : "chevronDown"} size={11} />
                  <span>{t.tags}</span>
                </button>
                {s.tagFilter.length > 0 && (
                  <button className="sb-clear" onClick={() => act.setTagFilter([])}>
                    {t.tagFilterClear}
                  </button>
                )}
              </header>
              {!folded.tags &&
                (s.tags.length > 0 ? (
                  s.tags.map((tag) => (
                    <button
                      key={tag.id}
                      className={`sb-item ${s.tagFilter.includes(tag.id) ? "on" : ""}`}
                      aria-pressed={s.tagFilter.includes(tag.id)}
                      onClick={() => toggleTagFilter(tag.id)}
                    >
                      <TagDot color={tag.color} />
                      <span>{tag.name}</span>
                      <b>{tagCounts.get(tag.id) ?? 0}</b>
                    </button>
                  ))
                ) : (
                  <button className="sb-item dim" onClick={() => tagMenu.current?.open()}>
                    <Icon name="plus" size={14} />
                    <span>{t.tagNew}</span>
                  </button>
                ))}
            </section>

            {showExifSection && (
              <section className={`sb-section sb-exif ${folded.exif ? "folded" : ""}`}>
                <header>
                  <button className="sb-fold" onClick={() => toggleSection("exif")} aria-expanded={!folded.exif}>
                    <Icon name={folded.exif ? "chevronRight" : "chevronDown"} size={11} />
                    <span>{t.sidebarExif}</span>
                  </button>
                  {exifFiltering && (
                    <button
                      className="sb-clear"
                      onClick={() => {
                        act.setTypeFilter("all");
                        act.setCameraFilter(null);
                        act.setLensFilter(null);
                        act.setFocalFilter(null);
                      }}
                    >
                      {t.tagFilterClear}
                    </button>
                  )}
                </header>

                {!folded.exif && (
                  <>
                    {showExifTypes && (
                      <div className="sb-pills-row" role="group" aria-label={t.filterType}>
                        {(
                          [
                            ["all", t.typeAll, exifFacets.typeCounts.all],
                            ...(exifFacets.typeCounts.raw > 0 || s.typeFilter === "raw" ? [["raw", t.typeRaw, exifFacets.typeCounts.raw]] : []),
                            ...(exifFacets.typeCounts.jpg > 0 || s.typeFilter === "jpg" ? [["jpg", t.typeJpg, exifFacets.typeCounts.jpg]] : []),
                            ...(exifFacets.typeCounts.live > 0 || s.typeFilter === "live" ? [["live", t.typeLive, exifFacets.typeCounts.live]] : []),
                            ...(exifFacets.typeCounts.locked > 0 || s.typeFilter === "locked" ? [["locked", t.locked, exifFacets.typeCounts.locked]] : []),
                          ] as [TypeFilter, string, number][]
                        ).map(([kind, label, count]) => (
                          <button
                            key={kind}
                            className={s.typeFilter === kind ? "on" : ""}
                            aria-pressed={s.typeFilter === kind}
                            onClick={() => act.setTypeFilter(s.typeFilter === kind && kind !== "all" ? "all" : kind)}
                          >
                            {label}
                            {kind !== "all" && <i>{count}</i>}
                          </button>
                        ))}
                      </div>
                    )}

                    {(exifFacets.hasFocal || s.focalFilter !== null) && (
                      <>
                        <div className="sb-sublabel">{t.filterFocal}</div>
                        <div className="sb-pills-row" role="group" aria-label={t.filterFocal}>
                          {(
                            [
                              ["wide", t.focalWide],
                              ["standard", t.focalStandard],
                              ["midtele", t.focalMidTele],
                              ["tele", t.focalTele],
                            ] as [FocalBand, string][]
                          )
                            .filter(([band]) => exifFacets.focalCounts[band] > 0 || s.focalFilter === band)
                            .map(([band, label]) => (
                              <button
                                key={band}
                                className={s.focalFilter === band ? "on" : ""}
                                aria-pressed={s.focalFilter === band}
                                onClick={() => act.setFocalFilter(s.focalFilter === band ? null : band)}
                              >
                                {label}
                                <i>{exifFacets.focalCounts[band]}</i>
                              </button>
                            ))}
                        </div>
                      </>
                    )}

                    {(exifFacets.cameras.length > 0 || s.cameraFilter !== null) && (
                      <>
                        <div className="sb-sublabel">{t.filterCamera}</div>
                        {exifFacets.cameras.map(([name, count]) => (
                          <button
                            key={name}
                            className={`sb-item ${s.cameraFilter === name ? "on" : ""}`}
                            aria-pressed={s.cameraFilter === name}
                            {...tipProps(name)}
                            onClick={() => act.setCameraFilter(s.cameraFilter === name ? null : name)}
                          >
                            <Icon name="camera" size={14} />
                            <span>{name}</span>
                            <b>{count}</b>
                          </button>
                        ))}
                      </>
                    )}

                    {(exifFacets.lenses.length > 0 || s.lensFilter !== null) && (
                      <>
                        <div className="sb-sublabel">{t.filterLens}</div>
                        {exifFacets.lenses.map(([name, count]) => (
                          <button
                            key={name}
                            className={`sb-item ${s.lensFilter === name ? "on" : ""}`}
                            aria-pressed={s.lensFilter === name}
                            {...tipProps(name)}
                            onClick={() => act.setLensFilter(s.lensFilter === name ? null : name)}
                          >
                            <Icon name="aperture" size={14} />
                            <span>{name}</span>
                            <b>{count}</b>
                          </button>
                        ))}
                      </>
                    )}
                  </>
                )}
              </section>
            )}
          </div>

          <div className="sb-footer">
            <SaveStatus status={saveStatus} />
            {counts.rejected > 0 && (
              <button className="sb-danger" onClick={deleteRejected}>
                <Icon name="trash" size={14} />
                <span>{t.deleteRejected(counts.rejected)}</span>
              </button>
            )}
            <div className="sb-tools">
              <button className="sb-tool" onClick={() => act.setPaletteOpen(true)} {...tipProps(t.commandPalette, ["Mod+K"])}>
                <Icon name="command" size={13} />
                <span>{t.commandPalette}</span>
              </button>
              <button className="sb-tool" onClick={() => act.setSheet("settings")} {...tipProps(t.settings, ["Mod+,"])}>
                <Icon name="gear" size={13} />
                <span>{t.settings}</span>
              </button>
            </div>
          </div>
          </SidebarContents>
          <div
            className={`sb-resizer ${dragWidth !== null ? "dragging" : ""}`}
            role="separator"
            aria-orientation="vertical"
            onPointerDown={startSidebarResize}
            onDoubleClick={() => act.setSettings({ sidebarWidth: 232 })}
          />
        </aside>
      )}

      <div className="lib-main">
        <header className="toolbar glass" ref={header} data-tauri-drag-region>
          <div className="toolbar-row" data-tauri-drag-region>
            <div className="toolbar-side" data-tauri-drag-region>
              {!mobile && !narrowWin && (
                <IconButton
                  icon="sidebar"
                  size={17}
                  label={showSidebar ? t.sidebarHide : t.sidebarShow}
                  active={showSidebar}
                  keys={["Mod+\\"]}
                  onClick={() => act.setSettings({ sidebar: !s.sidebar })}
                />
              )}
              <IconButton icon="back" label={mobile ? t.back : backTo == null ? t.backToStart : t.backTo(folderLabel(backTo))} onClick={() => act.stepFolder(-1)} />
              {shownFolder && (
                <IconButton icon="forward" className="folder-forward" label={forwardTo == null ? t.forward : t.forwardTo(folderLabel(forwardTo))} disabled={forwardTo == null} onClick={() => act.stepFolder(1)} />
              )}
              <div className="toolbar-title" data-tauri-drag-region>
                {shownFolder ? (
                  <Menu
                    className="folder-path"
                    align="left"
                    label={`${shownFolder.name}, ${t.folderPath}`}
                    items={[...folderPath(shownFolder.dir, here, openFolder), "divider", { label: t.closeFolder, icon: "x", onSelect: act.closeFolder }]}
                    button={<><strong>{shownFolder.name}</strong><Icon name="chevronDown" size={12} /></>}
                  />
                ) : <strong data-tauri-drag-region>
                  {showSidebar
                    ? s.subfolder
                      ? s.subfolder
                      : s.filter === "unseen" ? t.passUnseen : s.filter === "later" ? t.passLater : s.filter === "picked"
                        ? t.filterPicked
                        : s.filter === "unflagged"
                          ? t.filterUnflagged
                          : s.filter === "rejected"
                            ? t.filterRejected
                            : t.allPhotos
                    : here}
                </strong>}
                <span data-tauri-drag-region>
                  {s.loading
                    ? readingNote
                    : shownFolder
                      ? [
                          shownFolder.dir && t.folderIn(folderLabel(parentDir(shownFolder.dir) ?? "")),
                          (shownFolder.own > 0 || !innerFolders.length) && `${t.photos(photoCount)}${anyFilter && photoCount !== shownFolder.own ? ` / ${shownFolder.own}` : ""}`,
                          innerFolders.length > 0 && t.folderCount(innerFolders.length),
                        ].filter(Boolean).join(" · ")
                      : `${!showSidebar && s.subfolder ? `${s.subfolder} · ` : ""}${t.photos(photoCount)}${anyFilter && photoCount !== s.items.length ? ` / ${s.items.length}` : ""}`}
                </span>
              </div>
            </div>

            {!showSidebar ? (
              <Segmented className="toolbar-filter" value={s.filter} options={filters} onChange={act.setFilter} />
            ) : (
              <div className="toolbar-center">
                <label className={`lib-search ${s.query ? "has-value" : ""}`}>
                  <Icon name="search" size={14} />
                  <input
                    ref={searchInput}
                    type="text"
                    value={s.query}
                    placeholder={t.searchPhotos}
                    aria-label={t.searchPhotos}
                    spellCheck={false}
                    onChange={(e) => act.setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && !isComposing(e.nativeEvent)) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (s.query) act.setQuery("");
                        else e.currentTarget.blur();
                      }
                    }}
                  />
                  {s.query ? (
                    <button className="lib-search-clear" aria-label={t.clearSearch} onClick={() => act.setQuery("")}>
                      <Icon name="x" size={12} />
                    </button>
                  ) : (
                    <span className="lib-search-hint" aria-hidden="true">
                      {s.info?.platform === "windows" || s.info?.platform === "linux" ? "Ctrl+F" : "⌘F"}
                    </span>
                  )}
                </label>
                <button className="cmd-trigger" onClick={() => act.setPaletteOpen(true)} {...tipProps(t.commandPalette, ["Mod+K"])} aria-label={t.commandPalette}>
                  {s.info?.platform === "windows" || s.info?.platform === "linux" ? (
                    <span>Ctrl K</span>
                  ) : (
                    <>
                      <Icon name="command" size={13} />
                      <span>K</span>
                    </>
                  )}
                </button>
              </div>
            )}

            <div className="toolbar-side end library-tools" data-tauri-drag-region>
              {!showSidebar && folderNodes && folderNodes.root.children.length > 0 && (
                <Menu
                  label={t.sidebarFolders}
                  align="left"
                  items={folderMenu(folderNodes.root, s.subfolder ?? "", openFolder, t.folderThis)}
                  search={{ placeholder: t.folderFind, find: (q) => findFolders(folderNodes.byDir, q, s.subfolder ?? "", openFolder) }}
                  button={<Icon name="tree" />}
                  className={s.subfolder ? "on" : ""}
                />
              )}
              {!s.tree && !showSidebar && s.deep && folders.length > 1 && (
                <Menu label={t.subfolderPick} align="left" items={folderItems} search={listSearch(folderChoices, t.folderFind, t.menuGroups.empty)} button={<Icon name="tree" />} className={s.subfolder != null ? "on" : ""} />
              )}
              {!showSidebar && (
                <Menu
                  label={t.stars}
                  items={starItems}
                  className={`${filtering ? "on" : ""} ${s.starFilter.length > 1 || s.hdrOnly ? "wide" : ""}`}
                  button={
                    <>
                      <Icon name="star" fill={filtering} />
                      {s.starFilter.length > 0 && <b>{s.starFilter.join(",")}</b>}
                      {s.hdrOnly && <b>HDR</b>}
                    </>
                  }
                />
              )}
              {customTools.filter((key) => key !== "inspector").map((key, i) => (
                <Fragment key={key}>
                  {key === "export" && i > 0 && <i className="toolbar-sep" />}
                  {buttons[key]}
                </Fragment>
              ))}
              {!customTools.includes("tags") && <div className="hidden-tag-anchor">{buttons.tags}</div>}
              <Menu label={t.more} items={menu} button={<Icon name="more" />} />
              {/* At the end, where the open panel has it too: a second click takes it back. */}
              {customTools.includes("inspector") && !showInspector && buttons.inspector}
            </div>
          </div>

          {!mobile && <FolderTabs />}
          {savedFilters.length > 0 && (
            <div className="library-presets" role="group" aria-label={t.libraryTools.presets}>
              <Icon name="pin" size={13} />
              {savedFilters.map(({ name, filters }) => (
                <button key={name} disabled={!filters} aria-pressed={JSON.stringify(filters) === selectedFilters}
                  {...tipProps(filters ? name : t.libraryTools.missingTags)}
                  onClick={() => filters && act.applyLibraryFilters(filters)}>{name}</button>
              ))}
              <button className="edit-presets" aria-label={t.libraryTools.editPresets} {...tipProps(t.libraryTools.editPresets)} onClick={() => setPanel("presets")}>
                <Icon name="sliders" size={14} />
              </button>
            </div>
          )}

          {activeChips.length > 0 && !mobile && (
            <div className="active-filters" role="region" aria-label={t.sidebarFilters}>
              {activeChips.map((chip) => (
                <button key={chip.key} className="filter-pill" onClick={chip.clear}>
                  {chip.dot != null && <TagDot color={chip.dot} />}
                  <span>{chip.label}</span>
                  <Icon name="x" size={11} />
                </button>
              ))}
              {summary && (
                <button className="preset-save" {...tipProps(t.libraryTools.newPreset)} aria-label={t.libraryTools.newPreset} onClick={() => setPanel("presets")}>
                  <Icon name="plus" size={12} />{t.libraryTools.save}
                </button>
              )}
              {s.hiddenCount > 0 && <span className="filter-hidden-count">{t.hiddenSelected(s.hiddenCount)}</span>}
              {activeChips.length > 1 && (
                <button className="filter-pill-reset" onClick={act.clearFilters}>
                  {t.resetFilters}
                </button>
              )}
            </div>
          )}

          {!showSidebar && s.tags.length > 0 && (
            <div className="tag-bar" role="group" aria-label={t.tags}>
              {s.tags.map((tag) => (
                <button key={tag.id} className={s.tagFilter.includes(tag.id) ? "on" : ""} aria-pressed={s.tagFilter.includes(tag.id)} onClick={() => toggleTagFilter(tag.id)}>
                  <TagDot color={tag.color} />
                  {tag.name}
                  <i>{tagCounts.get(tag.id) ?? 0}</i>
                </button>
              ))}
              {s.tagFilter.length > 0 && (
                <button className="clear" aria-label={t.tagFilterClear} {...tipProps(t.tagFilterClear)} onClick={() => act.setTagFilter([])}>
                  <Icon name="x" size={13} />
                </button>
              )}
            </div>
          )}
        </header>

        <div className="grid-scroller" ref={scroller} onScroll={(e) => onScroll(e.currentTarget.scrollTop)} onPointerDown={mobile ? undefined : onPointerDown}>
          {hasLead && (
            <div className="folder-lead" ref={leadRef} style={{ marginTop: box.head, padding: `${pad}px ${pad}px 0` }}>
              <FolderCards folders={innerFolders} onOpen={openFolder} canFold={shownFolder.own > 0} />
              {shownFolder.own > 0 && (
                <h5>
                  {t.folderPhotos}
                  <i>{anyFilter && photoCount !== shownFolder.own ? `${photoCount} / ${shownFolder.own}` : shownFolder.own}</i>
                </h5>
              )}
              {shownFolder.own > 0 && items.length === 0 && (
                <p className="folder-lead-note">
                  {t.emptyFilter}
                  {anyFilter && (
                    <button className="button" onClick={act.clearFilters}>
                      {t.resetFilters}
                    </button>
                  )}
                </p>
              )}
            </div>
          )}
          <div
            className={`grid ${bar ? "selecting" : ""} ${s.gridAspect === "square" ? "mode-square" : "mode-fit"}`}
            ref={gridRef}
            style={{ height: rows * pitch - GAP + pad * 2 + (bar ? barHeight + BAR_MARGIN : 0), marginTop: hasLead ? 0 : box.head }}
          >
            {shown.map((entry, k) => {
              const i = first * cols + k;
              const { item, stack } = entry;
              return (
                <Cell
                  key={entry.id}
                  overscan={i < row * cols || i >= viewportEnd * cols}
                  id={entry.id}
                  item={item}
                  stack={stack?.kind ?? null}
                  stackKey={stack?.key ?? ""}
                  stackOpen={!!stack?.open}
                  stackIndex={stack?.index ?? 0}
                  stackTotal={stack?.total ?? 0}
                  stackLabel={!stack ? "" : [
                    t[stackDisplay[stack.kind].label],
                    stack.open ? t.stackFold : t.stackOpen(stack.total, t[stackDisplay[stack.kind].toggle]),
                  ].join(" · ")}
                  lockedLabel={item.locked ? t.lockedTip(s.info?.platform === "macos") : ""}
                  rating={s.ratings[item.id] || 0}
                  flag={flagOf(s.flags, item)}
                  look={lookLabel(lookOf(s.looks, item))}
                  ev={exposureOf(s.exposures, item)}
                  hdr={!!s.hdr[item.id]}
                  tags={tagLine(item)}
                  turn={turnOf(s.turns, item)}
                  name={s.fileNames ? item.name : ""}
                  caption={tools.captions.length ? captionText(tools.captions, s.gridExif?.[item.id], s.focals[item.id], s.cameras[item.id], s.lenses[item.id], s.dates[item.id], dateFormat) : ""}
                  square={s.gridAspect === "square"}
                  selected={selected.has(entry.id)}
                  lifted={!!lifted?.has(entry.id)}
                  cursor={entry.id === s.cursor}
                  size={size}
                  height={height}
                  left={pad + (i % cols) * colPitch}
                  top={pad + Math.floor(i / cols) * pitch}
                  checkLabel={t.selectPhoto}
                  pickLabel={t.pick}
                  rejectLabel={t.reject}
                  onPress={onPress}
                  onCheck={onCheck}
                  onOpen={onOpen}
                  onQuickFlag={mobile ? undefined : onQuickFlag}
                  onContext={mobile ? undefined : onContext}
                  onStack={onStack}
                  onHold={mobile ? onHold : undefined}
                />
              );
            })}
            {drop && <div className="drop-mark" style={{ left: drop.left, top: drop.top, height: drop.height }} />}
            {marquee && <div className="marquee" style={{ left: marquee.x0, top: marquee.y0, width: marquee.x1 - marquee.x0, height: marquee.y1 - marquee.y0 }} />}
          </div>
          {s.loading && (
            <div className="empty">
              <span className="spinner" />
              <p>{readingNote}</p>
            </div>
          )}
          {!s.loading && items.length === 0 && !innerFolders.length && (
            <div className="empty">
              <Icon name="folder" size={44} />
              <p>{s.items.length ? t.emptyFilter : t.emptyFolder}</p>
              {s.items.length > 0 && anyFilter && (
                <button className="button" onClick={act.clearFilters}>
                  {t.resetFilters}
                </button>
              )}
            </div>
          )}
        </div>

        {!mobile && !tools.tipsHidden && !s.loading && s.items.length > 0 && <LibraryTips />}
        {ctxMenu && !s.viewing && <ContextMenu x={ctxMenu.x} y={ctxMenu.y} label={t.selectedCount(chosen.length)} items={ctxItems} onClose={() => setCtxMenu(null)} />}

        {bar && (
          <div ref={barRef} className={`selection-bar glass ${box.width <= NARROW ? "rows" : ""}`} role="toolbar" aria-label={t.selectedCount(chosen.length)}>
            <IconButton icon="x" size={18} label={mobile ? t.done : t.deselect} className="deselect" onClick={clearSelection} keys={mobile ? undefined : ["Escape"]} />
            <strong>{t.selectedCount(chosen.length)}</strong>
            <button className="text-button select-all" onClick={selectAll}>
              {t.selectAll}
            </button>
            <i className="bar-sep" />
            <Stars value={sharedRating} size={17} onChange={(n) => chosen.length && act.rate(chosen, n)} />
            <span className="selection-flags">
              <button className="flag-button pick" {...tipProps(t.pick)} aria-label={t.pick} onClick={() => flagAll(1)}>
                <Icon name="check" size={15} />
              </button>
              <button className="flag-button reject" {...tipProps(t.reject)} aria-label={t.reject} onClick={() => flagAll(-1)}>
                <Icon name="x" size={15} />
              </button>
              <button className="flag-button" {...tipProps(t.actions.unflag)} aria-label={t.actions.unflag} onClick={() => flagAll(0)}>
                <Icon name="flagOff" size={15} />
              </button>
            </span>
            <i className="bar-sep" />
            <Menu label={t.recipeSync} up items={[
              { label: t.actions.copyEdits, icon: "copy", disabled: chosen.length !== 1, onSelect: () => act.copyEdits(chosen[0]) },
              { label: t.actions.pasteEdits, icon: "sliders", onSelect: () => act.pasteEdits(chosen) },
              ...(s.twoPass ? [{ label: t.actions.defer, icon: "pause", onSelect: () => act.defer(chosen) } as MenuItem] : []),
            ]} button={<Icon name="sliders" size={17} />} />
            <IconButton icon="rotate" label={t.actions.rotateRight} onClick={() => act.turn(chosen, 1)} />
            {chosen.length > 1 && (
              <IconButton icon="compare" label={chosen.length > MAX_PANES ? t.compareReview(chosen.length) : t.compareSelected} onClick={() => act.openViewer(chosen[0], chosen)} />
            )}
            {!mobile && <IconButton icon="openIn" label={editors.label} keys={[s.keys.editor]} onClick={() => void editIn(targets)} />}
            {s.info?.save_to_photos && <IconButton icon="save" label={t.saveToPhotos} onClick={() => act.saveToPhotos(frames(s.selection))} />}
            <IconButton icon="export" label={t.exportSelected} disabled={!chosen.length} onClick={() => act.setSheet("exportSelection")} />
            <IconButton icon="trash" label={t.delete} className="danger" onClick={() => act.deletePhotos(chosen)} />
          </div>
        )}
      </div>

      {showInspector && (
        <aside className="lib-inspector" aria-label={t.info}>
          <header className="lib-insp-head" data-tauri-drag-region>
            <h2>{t.info}</h2>
            {buttons.inspector}
          </header>
          {inspectedSingle ? (
            <PhotoInspector
              item={inspectedSingle}
              meta={inspectedMeta}
              variant="library"
              crop={inspectedUprightCrop}
              tags={tagsOn(s.tags, s.tagged, inspectedSingle)}
              histogram={(() => {
                const look = lookOf(s.looks, inspectedSingle);
                const ev = exposureOf(s.exposures, inspectedSingle);
                const curve = curveOf(s.curves, inspectedSingle);
                const raw = inspectedSingle.paths.find(isRawPath);
                const nikon = !!s.info?.nikon_sdk && !!raw && isNefPath(raw);
                // As the viewer renders it (`fullUrlOf`).
                if ((nikon && look) || ev !== 0 || curve) return { ...lookSource(inspectedSingle, { mobile: !!s.info?.mobile, nikon: !!s.info?.nikon_sdk }), look, ev, curve };
                return { path: inspectedSingle.id, look, edge: 0, ev };
              })()}
              rating={s.ratings[inspectedSingle.id] || 0}
              flag={flagOf(s.flags, inspectedSingle)}
              onRate={(n) => void act.rate([inspectedSingle.id], n)}
              onFlag={(v) => act.flag([inspectedSingle.id], v)}
              onOpenViewer={() => act.openViewer(inspectedSingle.id)}
              onOpenTags={() => tagMenu.current?.open()}
              onApplyCameraCrop={(c) => {
                act.setCrop([inspectedSingle.id], [c.x, c.y, c.w, c.h]);
                act.notify(t.cameraCropApplied);
              }}
              onReveal={() => void revealItemInDir(inspectedSingle.id).catch((why) => act.notify(String(why)))}
            />
          ) : inspectedMembers.length > 1 ? (
            <BatchInspector
              items={inspectedMembers}
              onRate={(n) => void act.rate(inspectedMembers.map((m) => m.id), n)}
              onFlag={(v) => act.flag(inspectedMembers.map((m) => m.id), v)}
              onCompare={() => act.openViewer(inspectedMembers[0].id, inspectedMembers.map((m) => m.id))}
              onRotate={() => act.turn(inspectedMembers.map((m) => m.id), 1)}
              onExport={() => {
                if (!s.selection.length && s.cursor) act.select([s.cursor]);
                act.setSheet("exportSelection");
              }}
              onDelete={() => act.deletePhotos(inspectedMembers.map((m) => m.id))}
            />
          ) : (
            <div className="lib-insp-empty">
              <Icon name="inspector" size={28} />
              <p>{t.libInspectorEmpty}</p>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
