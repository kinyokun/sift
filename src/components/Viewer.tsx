import { getCurrentWindow } from "@tauri-apps/api/window";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { NO_LOOK, api, fileName, isHeifPath, isNefPath, isRawPath, type Item, type Meta } from "../lib/api";
import { copyOriginals, copyPicture } from "../lib/clipboard";
import { PassStatus } from "./PassPanel";
import { editIn, editorMenu } from "../lib/editor";
import { cycleLooks, importLooks, lookName as nameOfLook, lookPicker, saveCameraLooks } from "../lib/looks";
import { useT } from "../lib/i18n";
import { tiltOf } from "../lib/level";
import { APPLE, NO_KEYS, RATE_ACTIONS, actionFor, heldTooLong, isTyping, keyCaps, keyOf, ratingOf, tagOf, type Action } from "../lib/shortcuts";
import { CURVE_PRESETS, LINEAR, encodeCurve, isLinear, parseCurve, type Point } from "../lib/curve";
import { cropOf, curveOf, exposureOf, flagOf, lookOf, stackEnabled, turnOf, unsettledEdits, useStore, wheelModeOf } from "../lib/store";
import { fitCrop, turnRect, turnedSize } from "../lib/turn";
import { IconButton, Menu, NumberSlider, Stars, tipProps, type MenuItem } from "../ui/controls";
import { Icon } from "../ui/Icon";
import { CROP_RATIOS, GUIDE_MODES, ROTATABLE_GUIDES, centeredCrop, parseRatio, ratioOf, swapRatio, type Crop } from "./Overlay";
import { CurveEditor } from "./CurveEditor";
import { PhotoInspector, exposureLine, formatShutter } from "./Inspector";
import { LookWall } from "./LookWall";
import { LiveEditor, LiveMovie, LivePreview, MIN_LIVE_FRAMES, type LiveDraft } from "./Live";
import { StackStrip } from "./StackStrip";
import { Filmstrip } from "./Filmstrip";
import { FaceControls, FaceWall, useFaceReview } from "./FaceReview";
import { ComparePicker, MAX_PANES, ReviewBar, SLOT_BAR, SlotBar, paneGrid, useCompareScope } from "./Compare";
import { chooseRound, firstRound, forgetReview, saveReview, type Round } from "../lib/reviewProgress";
import { useReviewNotice, useStartingReview } from "./ResumeReview";
import { Pane, fullUrlOf, lookSource, screenUrlOf, wheelNotch, type Nudge, type PaneHandle, type PaneStatus } from "./Pane";
import { TagDot, TagMenu, tagsOn, type TagMenuHandle } from "./Tags";

export { exposureLine, formatShutter };

/** A photo's size in pixels as it is shown: upright, then turned. */
function shownSize(meta: Meta, turn: number): { w: number; h: number } {
  const upright = meta.orientation >= 5 ? { w: meta.preview_height, h: meta.preview_width } : { w: meta.preview_width, h: meta.preview_height };
  return turnedSize({ w: upright.w || 3, h: upright.h || 2 }, turn);
}

/** Unconfirmed crops of the photos left while one was being drawn, by photo: going back finds it as it was. */
const drafts = new Map<string, { crop: Crop; ratio: string }>();

/** Crop shapes typed in that the crop menu keeps offering. */
const MAX_CROP_RATIOS = 6;
const PORTRAIT_RATIOS = CROP_RATIOS.filter((id) => {
  const ratio = ratioOf(id);
  return ratio && ratio < 1;
});
const WIDE_AND_SQUARE = CROP_RATIOS.filter((id) => (ratioOf(id) ?? 0) >= 1);

/** The crop's shape as text to type over: a ratio such as 16:9 is taken on Return. */
function RatioField(props: { label: string; name: string; hint: string; focus: boolean; onFocused: () => void; onRatio: (id: string) => void }) {
  const [text, setText] = useState(props.label);
  const [bad, setBad] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setText(props.label);
    setBad(false);
  }, [props.label]);
  useEffect(() => {
    if (!props.focus) return;
    input.current?.focus();
    props.onFocused();
  }, [props.focus]);
  return (
    <input
      ref={input}
      className={`ratio ${bad ? "bad" : ""}`}
      value={text}
      size={7}
      placeholder="W:H"
      spellCheck={false}
      autoComplete="off"
      aria-label={props.name}
      aria-invalid={bad}
      {...tipProps(props.hint)}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => {
        setText(e.target.value);
        setBad(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const id = parseRatio(text);
          if (!id) return setBad(true);
          props.onRatio(id);
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        setText(props.label);
        setBad(false);
      }}
    />
  );
}
/** Frames one Live Photo holds at most; the backend refuses more. */
const MAX_LIVE_FRAMES = 600;
/** Photos fetched ahead in the direction of travel, so a held key finds its pictures there; a phone turns one page at a time. */
const AHEAD = 3;
/** Page turns asked for one by one (wheel notches, swipes, clicks) that may wait for their pictures. */
const TURNS_AHEAD = 6;
/** A picture that has taken longer than this no longer holds a page turn up. */
const TURN_PATIENCE_MS = 2000;
/** Pages turned faster than this are being passed, not looked at: the full-size picture of the
 * next one is then only decoded once a photo is rested on for as long. */
const HURRY_MS = 250;
/** RAW exposure typed or stepped with keys is saved once it has stood this long. */
const EV_SETTLE_MS = 300;

/** What can be done during a slideshow without stopping it. */
const SLIDESHOW_KEEPS: Action[] = ["next", "prev", "stackNext", "stackPrev", "pick", "reject", "unflag", "copy", "reveal", "fullscreen"];

/** A photo's picture and metadata, fetched before the page is turned to it. */
type Ahead = { url: string; picture: HTMLImageElement; since: number; done: boolean };

export function Viewer() {
  const t = useT();
  const { viewer, scoped, setIndex, readIndex, release } = useCompareScope();
  const folder = useStore((s) => s.folder);
  const startRound = useStartingReview(folder, viewer.ids);
  const reviewing = scoped && (viewer.ids.length > MAX_PANES || !!startRound);
  const [round, setRound] = useState<Round>(startRound || firstRound);
  const [failedPreview, setFailedPreview] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [pinned, setPinned] = useState<number | null>(null);
  useEffect(() => {
    if (reviewing && folder && !saveReview(folder, viewer.ids, round)) useStore.getState().notify(t.reviewStorageFailed);
  }, [folder, reviewing, round, viewer.ids]);
  const [reviewShown, setReviewShown] = useState<string[]>([]);
  const finalRound = reviewing && round.next >= viewer.ids.length;
  const byId = useStore((s) => s.itemById);
  // If a file disappears while comparing, leave the saved decisions intact.
  // The grid offers recovery and identifies the number of missing files.
  const previousReview = useRef<{ folder: string; ids: string[] } | null>(null);
  useEffect(() => {
    const old = previousReview.current;
    previousReview.current = reviewing && folder ? { folder, ids: viewer.ids } : null;
    if (!reviewing && old && old.folder === folder && old.ids.some((id) => !byId.has(id))) useStore.getState().closeViewer();
  }, [reviewing, folder, viewer.ids, byId]);
  const metas = useStore((s) => s.metas);
  const ratings = useStore((s) => s.ratings);
  const flags = useStore((s) => s.flags);
  const looks = useStore((s) => s.looks);
  const exposures = useStore((s) => s.exposures);
  const curves = useStore((s) => s.curves);
  const library = useStore((s) => s.library);
  const revisions = useMemo(() => new Map(library.map((l) => [l.id, l.revision])), [library]);
  const crops = useStore((s) => s.crops);
  const quarters = useStore((s) => s.turns);
  const tags = useStore((s) => s.tags);
  const tagged = useStore((s) => s.tagged);
  const settings = useStore((s) => s.settings);
  const info = useStore((s) => s.info);
  const stacks = useStore((s) => s.stacks);
  const stackOf = useStore((s) => s.stackOf);
  const mobile = !!info?.mobile;

  const [guides, setGuides] = useState(0);
  const [flip, setFlip] = useState(0);
  const [cropRatio, setCropRatio] = useState<string | null>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (cropRatio) confirmButton.current?.focus({ preventScroll: true });
  }, [cropRatio]);
  const [draftCrop, setDraftCrop] = useState<Crop | null>(null);
  const [focusRatio, setFocusRatio] = useState(false);
  const [eye, setEye] = useState(false);
  // Compare: the first pane is the viewer's own position, these are the others.
  const [extra, setExtra] = useState<number[]>(() => scoped && !reviewing ? viewer.ids.map((_, i) => i).slice(1) : []);
  const [link, setLink] = useState(true);
  const [curtain, setCurtain] = useState(false);
  const [split, setSplit] = useState(50);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [draftEv, setDraftEv] = useState<{ id: string; value: number } | null>(null);
  const evCommitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingEv = useRef<{ ids: string[]; value: number } | null>(null);
  const evHeld = useRef(false);
  const [showEv, setShowEv] = useState(false);
  // The curve being drawn, shown at once and saved when the point is let go.
  const [draftCurve, setDraftCurve] = useState<{ id: string; points: Point[] } | null>(null);
  const [showCurve, setShowCurve] = useState(false);
  const [active, setActive] = useState(0);
  const [picking, setPicking] = useState<number | null>(null);
  // A refresh of the folder can take photos out of the viewer: the other panes follow their photos, not their places.
  const [paneIds, setPaneIds] = useState(viewer.ids);
  if (paneIds !== viewer.ids) {
    setPaneIds(viewer.ids);
    const moved = extra.map((i) => viewer.ids.indexOf(paneIds[i])).filter((i) => i >= 0);
    if (moved.length !== extra.length) setPinned(null);
    if (active > moved.length || moved.length !== extra.length || moved.some((i, k) => i !== extra[k])) {
      setExtra(moved);
      setActive((a) => Math.min(a, moved.length));
      setPicking(null);
    }
  }
  const [statuses, setStatuses] = useState<PaneStatus[]>([]);
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const [floatingInfo, setFloatingInfo] = useState(false);
  const [immersive, setImmersive] = useState(false);
  const [wall, setWall] = useState(false);
  const [zoom, setZoom] = useState({ percent: 0, fit: true });
  const [live, setLive] = useState<LiveDraft | null>(null);
  const liveRef = useRef(live);
  liveRef.current = live;
  const peeking = useRef(false);
  const [liveStep, setLiveStep] = useState(0.1);
  const [liveReady, setLiveReady] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [saving, setSaving] = useState(false);
  // On desktop the info sidebar stays open across photos and sessions.
  const showInfo = mobile ? floatingInfo : settings.infoPinned;
  const toggleInfo = () => (mobile ? setFloatingInfo((v) => !v) : useStore.getState().setSettings({ infoPinned: !settings.infoPinned }));
  const ahead = useRef(new Map<string, Ahead>());
  const aheadFull = useRef<HTMLImageElement | null>(null);
  const landed = useRef(0);
  /** Which way the pages were last turned. */
  const heading = useRef(1);
  /** The photo each pane has had on screen for a frame. */
  const shown = useRef<(string | undefined)[]>([]);
  /** The photo the pane in use was given, and when. */
  const placed = useRef({ id: "", at: 0 });
  /** Page turns still to make. */
  const turns = useRef({ steps: 0, stacks: false, timer: 0 });
  const pump = useRef(() => {});
  const [insets, setInsets] = useState({ top: 0, bottom: 0 });

  const panes = [useRef<PaneHandle>(null), useRef<PaneHandle>(null), useRef<PaneHandle>(null), useRef<PaneHandle>(null)];
  const stage = useRef<HTMLDivElement>(null);
  const topBar = useRef<HTMLElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const tagMenu = useRef<TagMenuHandle>(null);

  const compare = reviewing || extra.length > 0;
  const indices = reviewing ? (finalRound ? [round.best] : [round.best, round.next]) : [viewer.index, ...extra];
  // The reference can still be inspected. Navigation targets the other pane.
  const moving = pinned === active ? 1 - active : active;
  const reference = pinned === null ? undefined : indices[pinned];
  const togglePin = (slot: number) => {
    setPicking(null);
    setPinned(pinned === slot ? null : slot);
    if (pinned !== slot) setActive(1 - slot);
  };
  const slotItems = indices.map((i) => byId.get(viewer.ids[i]));
  const reviewReady = reviewing && slotItems.every((it, i) => it && reviewShown[i] === it.id);
  const slotKey = slotItems.map((it) => it?.id).join("\n");
  const leftItem = slotItems[0];
  const current = slotItems[active] ?? leftItem;
  const currentMeta = current ? metas[current.id] ?? null : null;
  // Always fit from the box the user drew. Releasing and picking up the slider again
  // must not progressively shrink the crop or lose its original position.
  const crop = draftCrop && current && currentMeta
    ? fitCrop(draftCrop, draftCrop.angle ?? 0, shownSize(currentMeta, turnOf(quarters, current)))
    : draftCrop;
  const status = statuses[active] ?? null;

  /** Starts fetching a photo's picture and metadata, or finds the fetch that is under way. */
  const fetchAhead = (item: Item): Ahead => {
    const url = screenUrlOf(item, useStore.getState().settings.showHdr);
    const known = ahead.current.get(item.id);
    if (known?.url === url) {
      // Refresh recency in LRU order.
      ahead.current.delete(item.id);
      ahead.current.set(item.id, known);
      return known;
    }
    const picture = new Image();
    picture.decoding = "async";
    picture.src = url;
    const entry: Ahead = { url, picture, since: performance.now(), done: false };
    ahead.current.set(item.id, entry);
    const decoded = picture.decode?.() ?? new Promise<void>((arrived) => (picture.onload = picture.onerror = () => arrived()));
    // A picture that cannot be had is not waited for either.
    Promise.all([decoded.catch(() => {}), useStore.getState().loadMeta(item.id)]).then(() => {
      entry.done = true;
      pump.current();
    });
    return entry;
  };

  // Metadata for what is on screen, and the photos either side of the pane in use fetched ahead,
  // further the way the pages are being turned.
  useEffect(() => {
    const st = useStore.getState();
    slotItems.forEach((it) => it && st.loadMeta(it.id));
    const at = reviewing ? round.next : indices[moving] ?? viewer.index;
    const dir = reviewing ? 1 : heading.current;
    const beside = (d: number) => byId.get(viewer.ids[at + d]);
    const near = [...Array.from({ length: mobile ? 1 : AHEAD }, (_, i) => beside((i + 1) * dir)), beside(-dir)].filter((it) => !!it);
    near.forEach(fetchAhead);
    // Retain a small LRU of decoded Image objects so rapid back-and-forth A/B
    // culling never triggers re-decodes while staying bounded in memory.
    const maxCached = mobile ? 4 : 12;
    const pinned = new Set([...slotItems.filter((it): it is Item => !!it).map((it) => it.id), ...near.map((it) => it.id)]);
    for (const id of [...ahead.current.keys()]) {
      if (ahead.current.size <= maxCached) break;
      if (!pinned.has(id)) ahead.current.delete(id);
    }
    // A photo that is looked at rather than passed has the next one decoded at full size too,
    // so stepping on is sharp at once.
    const next = beside(dir);
    const hurried = performance.now() - landed.current < HURRY_MS;
    landed.current = performance.now();
    let passed = false;
    const timer = setTimeout(async () => {
      if (!next) return;
      const meta = await st.loadMeta(next.id);
      if (passed) return;
      const now = useStore.getState();
      const nextLook = lookOf(now.looks, next);
      const nextEv = exposureOf(now.exposures, next);
      const nextCurve = curveOf(now.curves, next);
      // Skip pre-decoding full resolution for HEIC / HDR HEIC photos while browsing fitted,
      // matching Pane's lazy-on-zoom strategy so Apple Photos browsing stays stutter-free.
      if (!nextLook && !nextEv && !nextCurve && (isHeifPath(next.id) || (settings.showHdr && !!meta?.hdr))) return;
      const full = new Image();
      full.decoding = "async";
      full.src = fullUrlOf(next, meta, { mobile, autoDevelop: settings.autoDevelop, hdr: settings.showHdr, nikon: !!now.info?.nikon_sdk, look: nextLook, lookRevision: nextLook ? now.library.find((l) => l.id === nextLook)?.revision : undefined, savedEv: nextEv, curve: nextCurve });
      full.decode?.().catch(() => {});
      aheadFull.current = full;
    }, hurried ? HURRY_MS : 0);
    return () => {
      passed = true;
      clearTimeout(timer);
    };
  }, [slotKey, moving, scoped]);

  // The frames of the stack the photo on screen is in, as far as the viewer holds them.
  const inViewer = useMemo(() => new Set(viewer.ids), [viewer.ids]);
  const stackFor = (id: string) => {
    const at = stackOf[id];
    const group = at && stacks[at[0]];
    return group && stackEnabled(group.kind, settings) ? group : undefined;
  };
  const stack = current && stackFor(current.id);
  const stackFrames = useMemo(() => {
    const frames = (stack?.ids ?? []).filter((id) => inViewer.has(id)).map((id) => byId.get(id)!).filter(Boolean);
    return frames.length > 1 ? frames : [];
  }, [stack, inViewer, byId]);
  const showStrip = !reviewing && stackFrames.length > 0 && !crop && !immersive;
  // Burst frames picked in the strip to be edited together; another stack forgets them.
  const [picked, setPicked] = useState<string[]>([]);
  const stackKey = stack?.ids[0];
  useEffect(() => setPicked([]), [stackKey]);
  /** The photos an edit made in the viewer goes to: every picked frame when the one on screen is among them. */
  const editTargets = (it: Item) => (picked.length > 1 && picked.includes(it.id) ? picked : [it.id]);
  const filmstripItems = useMemo(() => reviewing ? [] : viewer.ids.map((id) => byId.get(id)!).filter(Boolean), [reviewing, viewer.ids, byId]);
  const showFilmstrip = !reviewing && !mobile && !immersive && !crop && !live && !showStrip && settings.filmstrip && filmstripItems.length > 1;

  useLayoutEffect(() => {
    const measure = () => {
      const band = strip.current ? strip.current.offsetHeight + 10 : 0;
      setInsets(immersive ? { top: 0, bottom: 0 } : { top: topBar.current?.offsetHeight ?? 0, bottom: (dock.current?.offsetHeight ?? 0) + 20 + band });
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (topBar.current) ro.observe(topBar.current);
    if (dock.current) ro.observe(dock.current);
    if (strip.current) ro.observe(strip.current);
    return () => ro.disconnect();
  }, [immersive, compare, showInfo, showStrip, showFilmstrip, showEv, showCurve, !!crop, !!live]);

  useEffect(() => {
    if (immersive) document.documentElement.dataset.immersive = "1";
    else delete document.documentElement.dataset.immersive;
    return () => {
      delete document.documentElement.dataset.immersive;
    };
  }, [immersive]);

  // Cache fullscreen state before the gesture. A native drag must start
  // during the mouse event, without waiting on a window query.
  const [windowed, setWindowed] = useState(false);
  useEffect(() => {
    if (mobile || !immersive) {
      setWindowed(false);
      return;
    }
    const win = getCurrentWindow();
    let request = 0;
    const sync = () => {
      const id = ++request;
      win.isFullscreen()
        .then((full) => {
          if (id === request) setWindowed(!full);
        })
        .catch(() => {
          if (id === request) setWindowed(false);
        });
    };
    sync();
    window.addEventListener("resize", sync);
    return () => {
      ++request;
      window.removeEventListener("resize", sync);
    };
  }, [mobile, immersive]);

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setStageSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const faceReview = useFaceReview(eye, slotItems, panes, active, compare && (link || curtain));

  // An unconfirmed crop belongs to the photo it was started on, and is still there when the viewer comes back to it.
  const cropNow = useRef({ crop: draftCrop, ratio: cropRatio });
  cropNow.current = { crop: draftCrop, ratio: cropRatio };
  const cropFor = useRef<string | undefined>(undefined);
  const keepDraft = () => {
    const { crop: c, ratio } = cropNow.current;
    const id = cropFor.current;
    if (!id) return;
    if (c && ratio) drafts.set(id, { crop: c, ratio });
    else drafts.delete(id);
  };
  useEffect(() => {
    if (reviewing || cropFor.current === current?.id) return;
    keepDraft();
    cropFor.current = current?.id;
    const back = current ? drafts.get(current.id) : undefined;
    setDraftCrop(back?.crop ?? null);
    setCropRatio(back?.ratio ?? null);
  }, [current?.id, reviewing]);
  useEffect(() => keepDraft, []);

  const toggleEye = () => {
    const next = !eye;
    if (eye) panes.forEach((p) => p.current?.fit());
    setEye(next);
    useStore.getState().flashHud({ icon: "eye", label: t.eyeZoom, tone: next ? "tint" : "neutral" });
  };

  const extraNow = useRef(extra);
  extraNow.current = extra;
  // A selection can already fill every pane. Swap places instead of showing the same photo twice.
  const movePane = useCallback((slot: number, index: number) => {
    const positions = [readIndex(), ...extraNow.current];
    const other = scoped ? positions.indexOf(index) : -1;
    if (other >= 0) positions[other] = positions[slot];
    positions[slot] = index;
    if (slot !== 0 || other > 0) setExtra((extraNow.current = positions.slice(1)));
    if (slot === 0 || other === 0) setIndex(positions[0]);
  }, [readIndex, scoped, setIndex]);

  /** Puts the photo at `index` in one pane; the first pane is the viewer's own position. */
  const setSlot = useCallback(
    (slot: number, index: number) => {
      // A photo chosen by hand is where the pages turn from; those still to turn are forgotten.
      turns.current.steps = 0;
      if (reviewing || index < 0 || index >= viewer.ids.length || index === reference) return;
      const target = slot === pinned ? 1 - slot : slot;
      if (target !== slot) setActive(target);
      movePane(target, index);
    },
    [viewer.ids.length, reviewing, movePane, pinned, reference],
  );

  /** Shows another photo in the pane that has the keyboard. */
  const show = useCallback((index: number) => setSlot(active, index), [setSlot, active]);

  /** Where a step leaves the stack at `from` for the one after or before it; a photo on its own is a stack of one. */
  const stackBeside = (ids: string[], from: number, delta: number) => {
    const key = (i: number) => stackFor(ids[i]) ?? ids[i];
    let i = from + delta;
    while (i >= 0 && i < ids.length && key(i) === key(from)) i += delta;
    // Going back lands on the first frame of the stack before.
    while (delta < 0 && i > 0 && key(i - 1) === key(i)) i--;
    return i;
  };

  // Makes the next page turn that was asked for, once the photo it leads to has arrived and the
  // one on screen has been shown: holding a key or spinning the wheel passes no photo unseen and
  // never shows an empty pane. The photos are fetched ahead, so a turn normally waits for nothing.
  pump.current = () => {
    const q = turns.current;
    clearTimeout(q.timer);
    if (!q.steps || reviewing || !useStore.getState().viewer) return;
    const dir = q.steps > 0 ? 1 : -1;
    const at = moving === 0 ? readIndex() : extraNow.current[moving - 1];
    let to = q.stacks ? stackBeside(viewer.ids, at, dir) : at + dir;
    if (to === reference) to += dir;
    const next = byId.get(viewer.ids[to]);
    // The end of the folder.
    if (!next) return void (q.steps = 0);
    // Each of the two pictures is waited for, but not for ever.
    const coming = fetchAhead(next);
    const awaited = [...(coming.done ? [] : [coming.since]), ...(shown.current[moving] === viewer.ids[at] ? [] : [placed.current.at])];
    const wait = awaited.length ? Math.max(...awaited) + TURN_PATIENCE_MS - performance.now() : 0;
    if (wait > 0) {
      q.timer = window.setTimeout(() => pump.current(), wait);
      return;
    }
    q.steps -= dir;
    heading.current = dir;
    placed.current = { id: next.id, at: performance.now() };
    if (moving !== active) setActive(moving);
    movePane(moving, to);
    if (q.steps) q.timer = window.setTimeout(() => pump.current(), TURN_PATIENCE_MS);
  };
  useEffect(() => {
    turns.current.steps = 0;
  }, [active, scoped, pinned]);
  useEffect(() => () => clearTimeout(turns.current.timer), []);

  /** Turns a page in the pane that has the keyboard, or with `stacks` goes on to the next
   * stack. Steps asked for one by one are all made, a few of them waiting their turn; a key
   * that is `held` asks to keep going, not for a page per repeat. */
  const step = useCallback((delta: number, held = false, stacks = false) => {
    if (reviewing) return;
    const q = turns.current;
    const dir = delta > 0 ? 1 : -1;
    // Turning the other way forgets what was still to come.
    const onward = q.stacks === stacks && Math.sign(q.steps) === dir;
    q.steps = !onward ? dir : held ? q.steps : Math.max(-TURNS_AHEAD, Math.min(TURNS_AHEAD, q.steps + dir));
    q.stacks = stacks;
    pump.current();
  }, [reviewing]);

  // Making a Live Photo from the burst on screen. A file that is a second copy
  // of an exposure is not a frame of it. Indices are into `liveSource`.
  const copies = stack?.copies;
  const liveSource = useMemo(() => stackFrames.filter((f) => !copies?.[f.id]), [stackFrames, copies]);
  const liveFrames = live ? liveSource.slice(live.start, live.end + 1) : [];
  const liveHasRaw = liveFrames.some((f) => f.paths.some(isRawPath));
  // The movie is turned as its still is.
  const liveTurn = live && liveSource[live.cover] ? turnOf(quarters, liveSource[live.cover]) : 0;
  const startLive = () => {
    if (!current) return;
    const origin = copies?.[current.id] ?? current.id;
    const at = Math.max(0, liveSource.findIndex((f) => f.id === origin));
    // The editor works on one photo: the burst frame of the pane in use.
    if (compare || origin !== current.id) setIndex(viewer.ids.indexOf(origin));
    setExtra([]);
    setPinned(null);
    setActive(0);
    setPicking(null);
    panes[0].current?.fit();
    // Frames picked in the strip are the range; otherwise a very long burst starts as the stretch around the frame on screen.
    const chosen = liveSource.map((f, i) => (picked.includes(f.id) ? i : -1)).filter((i) => i >= 0);
    if (chosen.length >= MIN_LIVE_FRAMES) {
      const start = chosen[0];
      const end = Math.min(chosen[chosen.length - 1], start + MAX_LIVE_FRAMES - 1);
      setLive({ start, end, cover: at >= start && at <= end ? at : start });
    } else {
      const start = Math.max(0, Math.min(at - MAX_LIVE_FRAMES / 2, liveSource.length - MAX_LIVE_FRAMES));
      setLive({ start, end: Math.min(liveSource.length, start + MAX_LIVE_FRAMES) - 1, cover: at });
    }
    setLiveReady(0);
    setPlaying(false);
    api
      .livePhotoPace(liveSource.map((f) => f.id))
      .then(setLiveStep)
      .catch(() => {});
  };
  const endLive = () => {
    setLive(null);
    setPlaying(false);
  };
  const changeLive = (next: LiveDraft) => {
    if (next.end - next.start >= MAX_LIVE_FRAMES) return;
    liveRef.current = next;
    setLive(next);
    if (!peeking.current && next.cover !== live?.cover) {
      setPlaying(false);
      show(viewer.ids.indexOf(liveSource[next.cover].id));
    }
  };
  /** While an end of the range is dragged the photo shows that end; afterwards the still again. */
  const peek = (index: number | null) => {
    if (index !== null) setPlaying(false);
    peeking.current = index !== null;
    const frame = liveSource[index ?? liveRef.current?.cover ?? 0];
    if (frame) show(viewer.ids.indexOf(frame.id));
  };
  const saveLive = async () => {
    if (settings.localOnly) return useStore.getState().notify("readOnly");
    if (!live || saving) return;
    setSaving(true);
    setPlaying(false);
    try {
      const st = useStore.getState();
      // Each frame as it was edited while culling: its look, exposure, curve and crop.
      const edits = liveFrames.map((f) => ({ files: f.paths, look: lookOf(st.looks, f), ev: exposureOf(st.exposures, f), curve: curveOf(st.curves, f), crop: cropOf(st.crops, f) }));
      const saved = await api.saveLivePhoto(liveFrames.map((f) => f.id), live.cover - live.start, liveTurn, settings.liveHeif, edits, liveHasRaw && settings.liveRaw);
      endLive();
      useStore.getState().notify(`${info?.platform === "macos" ? "livePhotoSaved" : "livePhotoSavedElsewhere"}:${fileName(saved)}`);
      useStore.getState().refresh();
    } catch (e) {
      useStore.getState().notify(`livePhotoFailed:${e}`);
    } finally {
      setSaving(false);
    }
  };
  // Stepping to another frame of the burst makes it the still; leaving the burst ends the editing.
  const currentId = current?.id;
  useEffect(() => {
    const draft = liveRef.current;
    if (!draft || peeking.current || !currentId) return;
    const at = liveSource.findIndex((f) => f.id === (copies?.[currentId] ?? currentId));
    if (at < 0) return endLive();
    if (at !== draft.cover) setLive({ start: Math.min(draft.start, at), end: Math.max(draft.end, at), cover: at });
  }, [currentId, liveSource, copies]);

  const curtainOn = curtain && compare && indices.length === 2;

  const goToRound = (next: Round) => {
    setRound(next);
    setActive(0);
    setIndex(next.best);
    if (next.next >= viewer.ids.length) setImmersive(false);
  };
  const choose = (second: boolean) => {
    if (!reviewReady || finalRound) return;
    goToRound(chooseRound(round, second));
  };
  const undoRound = () => { if (round.previous) goToRound(round.previous); };
  const confirmPick = () => {
    const st = useStore.getState();
    if (!finalRound || !reviewReady || !leftItem || !st.itemById.has(leftItem.id)) return;
    if (flagOf(st.flags, leftItem) !== 1) st.flag([leftItem.id], 1);
    if (folder) {
      if (!forgetReview(folder)) st.notify(t.reviewStorageFailed);
      useReviewNotice.setState({ finished: { folder, ids: viewer.ids, round } });
    }
    st.closeViewer();
  };

  /** Leaves compare on the photo of the pane in use. */
  const endCompare = () => {
    if (reviewing) return useStore.getState().closeViewer();
    if (active > 0) setIndex(indices[active]);
    release();
    setPinned(null);
    setExtra([]);
    setCurtain(false);
    setActive(0);
    setPicking(null);
  };

  /** Compares `n` photos. Panes that stay keep their photos; new ones take the
   * photos after the last one shown (before the first, near the end of the folder). */
  const setPaneCount = (n: number) => {
    if (reviewing) return;
    if (n <= 1) return endCompare();
    if (n !== 2) {
      setCurtain(false);
      setPinned(null);
    }
    const next = indices.slice(0, n);
    const used = new Set(next);
    let after = Math.max(...next) + 1;
    let before = Math.min(...next) - 1;
    while (next.length < n) {
      while (used.has(after)) after++;
      while (used.has(before)) before--;
      // A folder with fewer photos than panes shows the last one again.
      const unused = scoped ? viewer.ids.findIndex((_, i) => !used.has(i)) : -1;
      const index = after < viewer.ids.length ? after++ : before >= 0 ? before-- : unused >= 0 ? unused : next[next.length - 1];
      used.add(index);
      next.push(index);
    }
    setExtra(next.slice(1));
    setActive((a) => Math.min(a, n - 1));
    if (picking !== null && picking >= n) setPicking(null);
  };

  const toggleCompare = () => (compare ? endCompare() : setPaneCount(2));
  const paneLimit = scoped ? Math.min(MAX_PANES, viewer.ids.length) : MAX_PANES;
  const cyclePanes = () => setPaneCount(!compare || indices.length >= paneLimit ? 2 : indices.length + 1);
  const toggleCurtain = () => {
    if (!compare || indices.length !== 2) return;
    if (curtainOn) {
      setCurtain(false);
    } else {
      setCurtain(true);
      setLink(true);
      setSplit(50);
      requestAnimationFrame(() => {
        panes[0].current?.fit(false);
        panes[1].current?.fit(false);
      });
    }
  };
  const startSplitDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    setDraggingSplit(true);
    const update = (clientX: number) => {
      const rect = stage.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const pct = ((clientX - rect.left) / rect.width) * 100;
      setSplit(Math.max(2, Math.min(98, pct)));
    };
    update(e.clientX);
    const onMove = (ev: PointerEvent) => update(ev.clientX);
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      setDraggingSplit(false);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  /** Starts (or, with `null`, abandons) a crop on the current photo. Nothing
   * changes until it is confirmed. Editing always shows the whole frame. */
  const chooseCrop = (id: string | null) => {
    setCropRatio(id);
    const meta = current ? metas[current.id] : null;
    if (!id || !meta || !current) return setDraftCrop(null);
    const size = shownSize(meta, turnOf(quarters, current));
    const saved = cropOf(crops, current);
    const keep = id === "free" || (saved && !cropRatio);
    // A photo that is being straightened stays so with another shape of crop.
    const angle = crop?.angle ?? saved?.[4] ?? 0;
    const box = saved && keep ? { x: saved[0], y: saved[1], w: saved[2], h: saved[3] } : centeredCrop(size.w, size.h, ratioOf(id));
    setDraftCrop({ ...box, angle });
  };

  const confirmCrop = () => {
    if (!current || !crop) return;
    // Keep the exact angle the crop was fitted to, including a typed hundredth of a degree.
    const angle = crop.angle ?? 0;
    const whole = crop.w > 0.999 && crop.h > 0.999 && !angle;
    useStore.getState().setCrop(editTargets(current), whole ? null : angle ? [crop.x, crop.y, crop.w, crop.h, angle] : [crop.x, crop.y, crop.w, crop.h]);
    chooseCrop(null);
  };

  const straighten = (angle: number) => {
    setDraftCrop((box) => box && { ...box, angle });
  };

  /** Turns the photo on screen by quarter turns, clockwise for positive `by`; a crop being drawn turns with it. */
  const rotate = (by: number) => {
    if (!current) return;
    useStore.getState().turn(editTargets(current), by);
    if (draftCrop) setDraftCrop(turnRect(draftCrop, by));
    useStore.getState().flashHud({ icon: "rotate", label: by > 0 ? t.actions.rotateRight : t.actions.rotateLeft, tone: "neutral" });
  };

  const resetCrop = () => {
    if (current) useStore.getState().setCrop(editTargets(current), null);
    chooseCrop(null);
  };

  /** Crops to a ratio that was typed in, and keeps it in the menu. */
  const typeRatio = (id: string) => {
    if (!CROP_RATIOS.includes(id)) {
      const kept = useStore.getState().settings.cropRatios;
      useStore.getState().setSettings({ cropRatios: [id, ...kept.filter((r) => r !== id)].slice(0, MAX_CROP_RATIOS) });
    }
    chooseCrop(id);
  };

  /** Turns the crop's shape on its side. */
  const swapCrop = () => {
    const meta = current ? metas[current.id] : null;
    if (!cropRatio || !meta || !current) return;
    const size = shownSize(meta, turnOf(quarters, current));
    const id = swapRatio(cropRatio, size.w, size.h);
    if (id) chooseCrop(id);
  };

  /** Starts a crop, if none is being drawn, with the ratio field ready to type in. */
  const customRatio = () => {
    if (!cropRatio && current) chooseCrop(cropOf(crops, current) ? "free" : "original");
    setFocusRatio(true);
  };

  /** Steps through: as shot, original (RAW only), then the starred looks, or every look when none is starred. */
  const cycleLook = (delta: number) => {
    if (!current) return;
    const { lookMeta, lookSort } = useStore.getState().settings;
    const options: (string | null)[] = [null, ...(current.paths.some(isRawPath) ? [NO_LOOK] : []), ...cycleLooks(library, lookMeta, lookSort, t)];
    const at = Math.max(0, options.indexOf(lookOf(looks, current)));
    useStore.getState().setLook(editTargets(current), options[(at + delta + options.length) % options.length]);
  };

  const cycleGuides = (delta: number) =>
    setGuides((g) => {
      const next = (g + delta + GUIDE_MODES) % GUIDE_MODES;
      useStore.getState().flashHud({ icon: "guides", label: `${t.guides}: ${t.guideNames[next]}`, tone: next ? "tint" : "neutral" });
      return next;
    });
  const rotateGuides = () => setFlip((f) => (f + 1) % 4);

  /** After marking a photo, optionally move on (not while comparing). The photo was looked at,
   * and the next key is meant for the next one, so this page turns without waiting for its picture. */
  const advance = () => {
    const at = useStore.getState().viewer?.index;
    const s = useStore.getState();
    if ((!settings.autoAdvance && !s.viewer?.pass) || compare || at === undefined) return;
    if (s.viewer?.pass && at + 1 === s.viewer.ids.length) {
      s.closeViewer();
      s.notify("passDone");
      return;
    }
    heading.current = 1;
    setSlot(0, at + 1);
  };

  const setFlag = (value: number) => {
    if (!current) return;
    const clear = flagOf(flags, current) === value;
    const next = clear ? 0 : value;
    const st = useStore.getState();
    st.flag([current.id], next);
    st.flashHud(
      next === 1
        ? { icon: "check", label: t.pick, tone: "pick" }
        : next === -1
          ? { icon: "x", label: t.reject, tone: "reject" }
          : { icon: "flagOff", label: t.actions.unflag, tone: "neutral" },
    );
    if (!clear) advance();
  };

  const setRating = (n: number) => {
    if (!current) return;
    const st = useStore.getState();
    st.rate([current.id], n);
    st.flashHud(n > 0 ? { stars: n, label: `${n} ★`, tone: "gold" } : { icon: "star", label: t.ratingCleared, tone: "neutral" });
    if (n > 0) advance();
  };

  /** Puts one of the folder's tags on the current photo, or takes it off. */
  const toggleTag = (at: number) => {
    const st = useStore.getState();
    const tag = st.tags[at];
    // A key for a tag that is yet to be made is the moment to make it.
    if (!tag || !current) return openTags();
    st.notify(`${st.tag([current.id], tag.id) ? "tagOn" : "tagOff"}:${tag.name}`);
  };

  const openTags = () => {
    setImmersive(false);
    tagMenu.current?.open();
  };

  /** Sets the look of the current photo; it is remembered and used on export. */
  const chooseLook = (look: string | null) => {
    if (!current) return;
    if (look === NO_LOOK && !current.paths.some(isRawPath)) return useStore.getState().notify("originalNeedsRaw");
    useStore.getState().setLook(editTargets(current), look);
  };

  const toggleOriginal = () => chooseLook(current && lookOf(looks, current) === NO_LOOK ? null : NO_LOOK);

  /** Saves the Picture Control the current photo was shot with to the look library. */
  const saveCameraLook = async () => {
    if (!current) return;
    await saveCameraLooks([current.paths.find(isRawPath) ?? current.id]);
  };

  const toggleClipping = () => {
    const next = !settings.clipping;
    const st = useStore.getState();
    st.setSettings({ clipping: next });
    st.flashHud({ icon: "clip", label: t.clipping, tone: next ? "tint" : "neutral" });
  };

  const toggleLevel = () => {
    const next = !settings.level;
    const st = useStore.getState();
    if (next && tiltOf(currentMeta) === null) st.notify("noLevelData");
    else st.flashHud({ icon: "level", label: t.level, tone: next ? "tint" : "neutral" });
    st.setSettings({ level: next });
  };

  const toggleAf = () => {
    const next = !settings.focusPoints;
    const st = useStore.getState();
    if (next && !currentMeta?.af) st.notify("noFocusData");
    else st.flashHud({ icon: "focus", label: t.focusPoints, tone: next ? "tint" : "neutral" });
    st.setSettings({ focusPoints: next });
  };

  // Flush any pending Nikon RAW EV slider commit when switching photos or unmounting,
  // and reset temporary non-Nikon EV preview on photo switch.
  const flushPendingEv = useCallback(() => {
    if (evCommitTimer.current) {
      clearTimeout(evCommitTimer.current);
      evCommitTimer.current = null;
    }
    const p = pendingEv.current;
    if (p) {
      pendingEv.current = null;
      useStore.getState().setExposure(p.ids, p.value);
      if (p.value === 0) setDraftEv(null);
    }
  }, []);
  useEffect(() => {
    flushPendingEv();
    setDraftEv(null);
    setDraftCurve(null);
  }, [current?.id, flushPendingEv]);
  useEffect(() => {
    unsettledEdits.add(flushPendingEv);
    return () => {
      unsettledEdits.delete(flushPendingEv);
      flushPendingEv();
    };
  }, [flushPendingEv]);

  const copyImage = () => {
    if (!current || mobile) return;
    flushPendingEv();
    void copyPicture(current);
  };

  /** Opens the export sheet on the photo on screen, with its exposure as last set. */
  const exportPhoto = () => {
    if (!current) return;
    flushPendingEv();
    useStore.getState().setSheet("export");
  };

  const reveal = () => {
    if (current && !mobile) revealItemInDir(current.id).catch((e) => useStore.getState().notify(`error:${e}`));
  };

  // The slideshow takes the whole screen, and gives the window and the controls back as they were.
  const [slideshow, setSlideshow] = useState(false);
  const beforeSlideshow = useRef<{ immersive: boolean; fullscreen: boolean }>({ immersive: false, fullscreen: true });
  const startSlideshow = () => {
    if (mobile || crop || live || slideshow || reviewing) return;
    if (compare) endCompare();
    setEye(false);
    // Each photo is shown whole, and a zoom held from photo to photo ends.
    panes.forEach((p) => p.current?.fit());
    const before = { immersive, fullscreen: true };
    beforeSlideshow.current = before;
    setImmersive(true);
    setSlideshow(true);
    const win = getCurrentWindow();
    win
      .isFullscreen()
      .then((full) => {
        // Stopped before the window answered.
        if (full || beforeSlideshow.current !== before) return;
        before.fullscreen = false;
        return win.setFullscreen(true);
      })
      .catch(() => {});
    useStore.getState().notify("slideshow");
  };
  const stopSlideshow = () => {
    const before = beforeSlideshow.current;
    beforeSlideshow.current = { immersive: false, fullscreen: true };
    setSlideshow(false);
    setImmersive(before.immersive);
    if (!before.fullscreen) getCurrentWindow().setFullscreen(false).catch(() => {});
  };
  // Leaving the viewer in the middle of one leaves full screen too.
  useEffect(
    () => () => {
      if (!beforeSlideshow.current.fullscreen) getCurrentWindow().setFullscreen(false).catch(() => {});
    },
    [],
  );
  // Each photo stays for its time once it is on screen; after the last, the first comes round again.
  useEffect(() => {
    if (!slideshow) return;
    const timer = setTimeout(() => {
      const now = useStore.getState().viewer;
      if (!now) return;
      if (now.index < now.ids.length - 1) step(1);
      else setSlot(0, 0);
    }, settings.slideshowSeconds * 1000);
    return () => clearTimeout(timer);
  }, [slideshow, viewer.index, settings.slideshowSeconds]);

  // Ref-hosted single global keydown registration so Viewer renders never churn window listeners.
  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  onKeyRef.current = (e: KeyboardEvent) => {
      const st = useStore.getState();
      if (st.sheet || st.paletteOpen || e.isComposing || isTyping(e) || !current) return;
      if (faceReview.inGrid) return;
      if (wall) {
        // The wall takes the keyboard: its own key or Escape closes it.
        if (e.key === "Escape" || actionFor(st.settings.keys, e, st.settings.alternateKeys) === "wall") {
          e.preventDefault();
          setWall(false);
        }
        return;
      }
      if (e.key === " " && live && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        if (!saving) {
          setPlaying((v) => {
            if (!v) panes[0].current?.fit();
            return !v;
          });
        }
        return;
      }
      if (e.key === "Enter" && crop) {
        e.preventDefault();
        return confirmCrop();
      }
      if (e.key === "Escape") {
        // An Escape the page leaves alone goes back to macOS, which takes a full-screen window out of full screen.
        e.preventDefault();
        if (slideshow) stopSlideshow();
        else if (crop) chooseCrop(null);
        else if (live) endLive();
        else if (showCurve) setShowCurve(false);
        else if (showEv) setShowEv(false);
        else if (immersive) setImmersive(false);
        else if (picking !== null) setPicking(null);
        else if (picked.length) setPicked([]);
        else if (compare) endCompare();
        else st.closeViewer();
        return;
      }
      const action = actionFor(st.settings.keys, e, st.settings.alternateKeys);
      if (!action && faceReview.faces.length > 1 && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey &&
          (e.code === "BracketLeft" || e.code === "BracketRight")) {
        e.preventDefault();
        faceReview.step(e.code === "BracketLeft" ? -1 : 1);
        return;
      }
      if (reviewing) {
        const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && keyOf(e) === "Z") {
          e.preventDefault();
          if (!e.repeat) undoRound();
          return;
        }
        if (plain && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
          e.preventDefault();
          if (!e.repeat) choose(e.key === "ArrowRight" || e.key === "ArrowDown");
          return;
        }
        if (plain && e.key === "Enter" && finalRound && !(e.target as Element)?.closest?.("button:not(.review-confirm)")) {
          e.preventDefault();
          if (!e.repeat) confirmPick();
          return;
        }
        // Only the confirmation marks a photo. Edits, deletes and page turns stay outside a round.
        if (action && !["eye", "zoom", "af", "clipping", "level", "guides", "guidesPrev", "flip", "compare", "side", "link", "info", "immersive", "zoomIn", "zoomOut", "copy", "copyOriginal", "reveal", "fullscreen"].includes(action)) {
          e.preventDefault();
          return;
        }
      }
      if (!action) {
        const mod = APPLE ? e.metaKey : e.ctrlKey;
        if (mod && !e.altKey && keyOf(e) === "0") {
          e.preventDefault();
          return panes[active].current?.fit();
        }
        // Arrow keys always step (up and down through a burst), unless they were assigned to something.
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key === "ArrowRight") return step(1, e.repeat);
        if (e.key === "ArrowLeft") return step(-1, e.repeat);
        if (e.key === "ArrowDown") return step(1, e.repeat, true);
        if (e.key === "ArrowUp") return step(-1, e.repeat, true);
        if (e.key === "Home" || e.key === "End") {
          e.preventDefault();
          const edge = e.key === "Home" ? 0 : viewer.ids.length - 1;
          return setSlot(active, edge === reference ? edge + (edge ? -1 : 1) : edge);
        }
        // + is = with Shift on most keyboards, and a key of its own on the number pad.
        if (e.key === "+") return panes[active].current?.zoomStep(1);
        if (e.key === "?") return st.setSheet("keys");
        return;
      }
      // Text chosen in the info panel is what the key copies.
      if ((action === "copy" || action === "copyOriginal") && getSelection()?.toString()) return;
      e.preventDefault();
      if (heldTooLong(action, e)) return;
      // The slideshow goes on while photos are marked and turned past; anything else is looked at by hand.
      if (slideshow && !SLIDESHOW_KEEPS.includes(action) && ratingOf(action) === null && tagOf(action) === null) {
        stopSlideshow();
        if (action === "slideshow" || action === "immersive") return;
      }
      const stars = ratingOf(action);
      if (stars !== null) return setRating(stars);
      const tagAt = tagOf(action);
      if (tagAt !== null) return toggleTag(tagAt);
      switch (action) {
        case "defer":
          return st.settings.twoPass ? st.defer([current.id]) : undefined;
        case "copyEdits":
          flushPendingEv();
          return st.copyEdits(current.id);
        case "pasteEdits":
          if (!crop && !live) st.pasteEdits([current.id]);
          return;
        case "tags":
          return openTags();
        case "next":
          return step(1, e.repeat);
        case "prev":
          return step(-1, e.repeat);
        case "stackNext":
          return step(1, e.repeat, true);
        case "stackPrev":
          return step(-1, e.repeat, true);
        case "pick":
          return setFlag(1);
        case "reject":
          return setFlag(-1);
        case "unflag":
          return st.flag([current.id], 0);
        case "delete":
          // Not out from under a crop or a Live Photo in the making.
          if (!crop && !live) st.deletePhotos([current.id]);
          return;
        case "eye":
          return toggleEye();
        case "zoom":
          return panes[active].current?.toggleActual();
        case "af":
          return toggleAf();
        case "original":
          return toggleOriginal();
        case "lookNext":
          return cycleLook(1);
        case "lookPrev":
          return cycleLook(-1);
        case "wall":
          return setWall(true);
        case "clipping":
          return toggleClipping();
        case "level":
          return toggleLevel();
        case "guides":
          return cycleGuides(1);
        case "guidesPrev":
          return cycleGuides(-1);
        case "flip":
          return rotateGuides();
        case "crop":
          return chooseCrop(cropRatio ? null : current && cropOf(crops, current) ? "free" : "original");
        case "rotateLeft":
          return rotate(-1);
        case "rotateRight":
          return rotate(1);
        case "editor":
          return void editIn([current]);
        case "compare":
          return toggleCompare();
        case "panes":
          return cyclePanes();
        case "side":
          if (compare) setActive((a) => (a + 1) % indices.length);
          return;
        case "link":
          return setLink((v) => !v);
        case "info":
          return toggleInfo();
        case "immersive":
          return setImmersive((v) => !v);
        case "zoomIn":
          return panes[active].current?.zoomStep(1);
        case "zoomOut":
          return panes[active].current?.zoomStep(-1);
        case "slideshow":
          return startSlideshow();
        case "copy":
          return copyImage();
        case "copyOriginal":
          return void copyOriginals([current.id]);
        case "reveal":
          return reveal();
      }
    };
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKeyRef.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  if (!leftItem || !current) return null;
  shown.current.length = indices.length;
  if (placed.current.id !== current.id) placed.current = { id: current.id, at: performance.now() };

  const relay = (from: number) => (n: Nudge) => {
    if (compare && (link || curtainOn)) panes.forEach((p, i) => i !== from && i < indices.length && p.current?.nudge(n));
  };
  const sdk = !!info?.nikon_sdk;
  // A RAW file is developed again with its exposure (by Nikon's SDK for a NEF); other photos get it on their pixels.
  const canRawEv = current.paths.some(isRawPath);
  const nikonDevelops = sdk && current.paths.some(isNefPath);
  const savedCurve = curveOf(curves, current);
  const shownPoints = draftCurve?.id === current.id ? draftCurve.points : (parseCurve(savedCurve) ?? LINEAR);
  const changeCurve = (points: Point[], done: boolean) => {
    const id = current.id;
    if (!done) return setDraftCurve({ id, points });
    useStore.getState().setCurve(editTargets(current), encodeCurve(points));
    setDraftCurve(null);
  };
  const curveTag = nikonDevelops ? "Nikon SDK" : canRawEv ? "RAW" : "";
  const savedEv = exposureOf(exposures, current);
  const activeEv = draftEv?.id === current.id ? draftEv.value : savedEv;
  // While the slider is held only the quick preview follows it: every value saved would develop the
  // RAW again, save the folder and write the sidecar, and pauses in a drag would set that off.
  const changeEv = (next: number) => {
    const rounded = Math.round(next * 10) / 10;
    setDraftEv({ id: current.id, value: rounded });
    if (evCommitTimer.current) clearTimeout(evCommitTimer.current);
    evCommitTimer.current = null;
    pendingEv.current = { ids: editTargets(current), value: rounded };
    if (evHeld.current) return;
    if (rounded === 0) return flushPendingEv();
    evCommitTimer.current = setTimeout(flushPendingEv, EV_SETTLE_MS);
  };
  const holdEv = () => {
    evHeld.current = true;
    // The slider may be let go of outside itself.
    const release = () => {
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
      evHeld.current = false;
      flushPendingEv();
    };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
  };

  const windowDrag = info?.platform === "macos" ? "position" as const : "native" as const;
  const paneProps = {
    insets,
    mobile,
    upscale: settings.upscale,
    wheel: wheelModeOf(settings, info?.platform),
    notch: wheelNotch(info?.platform),
    windowDrag: windowed && immersive && !mobile && !slideshow && !crop && !live ? windowDrag : undefined,
    onBack: settings.doubleClick === "back" && !crop && !live ? () => useStore.getState().closeViewer() : undefined,
    // Zooming out of a photo that fits goes back to the grid, as zooming into the grid came here.
    onZoomOut: crop || live || mobile || compare ? undefined : () => useStore.getState().closeViewer(),
    autoDevelop: settings.autoDevelop,
    hdr: settings.showHdr,
    nikon: sdk,
    showAf: settings.focusPoints,
    showLevel: settings.level,
    clip: settings.clipping,
    guides,
    flip,
    crop,
    cropRatio: cropRatio ? ratioOf(cropRatio) : null,
    onCrop: setDraftCrop,
  };

  const savedCrop = cropOf(crops, current);
  // The info panel shows the crop on the upright photo, and the histogram counts what is inside it (straightening left aside).
  const unturned = savedCrop && turnRect({ x: savedCrop[0], y: savedCrop[1], w: savedCrop[2], h: savedCrop[3] }, -turnOf(quarters, current));
  const uprightCrop: [number, number, number, number] | null = unturned && [unturned.x, unturned.y, unturned.w, unturned.h];
  const currentTags = tagsOn(tags, tagged, current);
  const ratioItem = (id: string): MenuItem => ({
    label: id === "original" ? t.cropOriginal : id === "free" ? t.cropFree : id,
    checked: cropRatio === id,
    onSelect: () => chooseCrop(id),
  });
  const ratios = (label: string, ids: string[]): MenuItem => {
    const active = cropRatio && ids.includes(cropRatio) ? cropRatio : null;
    return { label, icon: "crop", hint: active ?? undefined, checked: !!active, items: ids.map(ratioItem) };
  };
  const recent = settings.cropRatios.filter((id) => !CROP_RATIOS.includes(id));
  // Swapping the sides can produce a ratio that has never been entered.
  if (cropRatio && !CROP_RATIOS.includes(cropRatio) && !recent.includes(cropRatio)) recent.unshift(cropRatio);
  const cropItems: MenuItem[] = [
    ratioItem("original"),
    ratioItem("free"),
    { label: t.cropCustom, icon: "sliders", onSelect: customRatio },
    "divider",
    ...WIDE_AND_SQUARE.map(ratioItem),
    ratios(t.portraitRatios, PORTRAIT_RATIOS),
    ...(recent.length > 1 ? [ratios(t.recentRatios, recent)] : recent.map(ratioItem)),
    ...(cropRatio || savedCrop ? ["divider" as const] : []),
    ...(cropRatio ? [{ label: t.cancelCrop, icon: "x", onSelect: () => chooseCrop(null) }] : []),
    ...(savedCrop ? [{ label: t.cropReset, icon: "undo", onSelect: resetCrop }] : []),
  ];
  const currentTilt = tiltOf(currentMeta);
  const flag = flagOf(flags, current);
  const position = indices[active];
  const closePicker = () => setPicking(null);
  const { cols, rows } = paneGrid(indices.length, stageSize.w, stageSize.h);
  /** The chrome only covers the panes along the top and bottom edges. */
  const rowOf = (i: number) => (curtainOn ? 0 : Math.floor(i / cols));
  const barTop = (i: number) => (curtainOn || rowOf(i) === 0 ? insets.top : 0);
  const insetsOf = (i: number) => ({
    top: barTop(i) + (compare ? SLOT_BAR : 0),
    bottom: curtainOn || rowOf(i) === rows - 1 ? insets.bottom : 0,
  });
  const marks: Record<string, number[]> = {};
  if (compare) slotItems.forEach((it, i) => it && (marks[it.id] ??= []).push(i + 1));
  const reportStatus = (i: number) => (s: PaneStatus) =>
    setStatuses((prev) => {
      if (prev[i] === s) return prev;
      const next = [...prev];
      next[i] = s;
      return next;
    });
  const docked = showInfo && !mobile && !immersive;
  // Hovering a control names its shortcut, where there is a keyboard.
  const keys = mobile ? NO_KEYS : settings.keys;
  const look = currentMeta?.look;
  const currentLook = lookOf(looks, current);
  const chosenLook = library.find((l) => l.id === currentLook);
  // The histogram follows what is on screen (look + EV); a look or RAW EV still rendering is not asked for twice.
  const lookFrom = lookSource(current, { mobile, nikon: sdk });
  const histEv = savedEv;
  const rendered = !!currentLook || savedEv !== 0 || !!savedCurve;
  const histogramOf = !rendered
    ? { path: current.id, look: null, edge: 0, ev: histEv }
    : status
      ? null
      : { ...lookFrom, look: currentLook, ev: histEv, curve: savedCurve };
  // Looks go by their name alone: who renders them is not part of what they are called.
  const lookName = currentLook === NO_LOOK ? t.original : chosenLook && nameOfLook(chosenLook, t);
  const evBadge = savedEv !== 0 ? `${savedEv > 0 ? "+" : ""}${savedEv.toFixed(1)} EV` : "";
  const idlePill = [lookName, evBadge, savedCurve ? t.toneCurve : ""].filter(Boolean).join(" · ");
  const pill =
    status === "developing"
      ? t.developing
      : status === "original"
        ? t.originalLoading
        : status === "look"
          ? t.lookRendering
          : status === "ev"
            ? t.exposureRendering
            : status === "curve"
              ? t.curveRendering
              : status === "failed"
              ? t.developFailed
              : idlePill;
  // The Picture Control the photo was shot with can be kept, unless the library already has one of its name.
  const saveLook = look && !library.some((l) => l.nikon && !l.preset && l.name.localeCompare(look.name, undefined, { sensitivity: "base" }) === 0) ? saveCameraLook : undefined;
  const hintOf = (binding?: string) => (binding ? keyCaps(binding).join("") : undefined);
  const overlayActive = settings.clipping || (settings.level && currentTilt !== null) || guides > 0;
  const overlayItems: MenuItem[] = [
    { label: t.clipping, icon: "clip", checked: settings.clipping, hint: hintOf(keys.clipping), onSelect: toggleClipping },
    { label: t.level, icon: "level", checked: settings.level && currentTilt !== null, hint: hintOf(keys.level), onSelect: toggleLevel },
    "divider",
    {
      label: t.guides, icon: "guides", checked: guides > 0, hint: t.guideNames[guides],
      items: t.guideNames.map((label, i) => ({ label, checked: guides === i, onSelect: () => setGuides(i) })),
    },
    ...(ROTATABLE_GUIDES.includes(guides) ? [{ label: t.guidesRotate, icon: "rotate", hint: hintOf(keys.flip), keepOpen: true, onSelect: rotateGuides }] : []),
  ];
  const editItems: MenuItem[] = [
    { label: t.actions.copyEdits, icon: "copy", hint: hintOf(keys.copyEdits), onSelect: () => useStore.getState().copyEdits(current.id) },
    { label: t.actions.pasteEdits, icon: "sliders", hint: hintOf(keys.pasteEdits), disabled: !!crop || !!live, onSelect: () => useStore.getState().pasteEdits([current.id]) },
  ];
  // Name the actual destination of the shortcut, keeping a manual override available.
  const editors = editorMenu([current], settings, t, true);
  const desktopItems: MenuItem[] = mobile ? [] : [
    { label: settings.copyIncludeOriginals ? t.keyEditor.mixed : settings.copyAsFiles ? t.keyEditor.jpeg : t.copyImage, icon: "copy", hint: hintOf(keys.copy), onSelect: copyImage },
    ...(info?.platform === "windows" ? [{ label: t.copyFiles(1), icon: "folder", hint: hintOf(keys.copyOriginal), onSelect: () => void copyOriginals([current.id]) }] : []),
    "divider",
    { label: t.menuGroups.edit, icon: "sliders", items: editItems },
    ...(editors.automatic ? [{ label: editors.label, icon: "openIn", hint: hintOf(keys.editor), onSelect: () => void editIn([current]) }] : []),
    { label: editors.automatic ? t.moreEditors : t.menuGroups.editors, icon: "openIn", items: editors.choices },
    "divider",
    { label: t.slideshow, icon: "play", hint: hintOf(keys.slideshow), disabled: !!crop || !!live, onSelect: startSlideshow },
    { label: t.revealIn(info?.platform), icon: "folder", hint: hintOf(keys.reveal), onSelect: reveal },
  ];
  const viewerMoreItems: MenuItem[] = [
    ...(settings.twoPass ? [{ label: t.actions.defer, icon: "pause", hint: hintOf(keys.defer), onSelect: () => useStore.getState().defer([current.id]) } as MenuItem] : []),
    ...(mobile ? editItems : desktopItems),
    "divider",
    { label: t.delete, icon: "trash", danger: true, hint: hintOf(keys.delete), disabled: !!crop || !!live, onSelect: () => useStore.getState().deletePhotos([current.id]) },
  ];
  const lookMenu = lookPicker({
    t,
    library,
    meta: settings.lookMeta,
    groups: settings.lookGroups,
    sort: settings.lookSort,
    current: currentLook,
    original: current.paths.some(isRawPath),
    pick: chooseLook,
    compare: library.length ? { label: t.lookWall, icon: "wall", hint: hintOf(keys.wall), onSelect: () => setWall(true) } : undefined,
    extra: [
      ...(saveLook ? [{ label: t.lookSaveFromPhoto, icon: "camera", onSelect: saveLook }] : []),
      { label: t.lookLibrary, icon: "sliders", onSelect: () => useStore.getState().setSheet("looks") },
      { label: t.lookImport, icon: "plus", onSelect: importLooks },
    ],
  });

  return (
    <div className={`viewer ${reviewing ? "reviewing" : ""} ${immersive ? "immersive" : ""} ${slideshow ? "slideshow" : ""} ${compare ? "comparing" : ""} ${docked ? "with-info" : ""}`}>
      {!immersive && !crop && !compare && !live && <PassStatus />}
      <div className="viewer-main">
        <div
          className={`stage ${curtainOn ? "curtain" : `panes-${indices.length}`}`}
          ref={stage}
          style={curtainOn ? undefined : { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}
        >
          {slotItems.map(
            (item, i) =>
              item && (
                <div
                  className={`slot ${curtainOn ? (i === 0 ? "curtain-left" : "curtain-right") : ""}`}
                  style={curtainOn && i === 0 ? { clipPath: `inset(0 ${100 - split}% 0 0)` } : undefined}
                  key={i}
                >
                  <Pane
                    key={attempt}
                    ref={panes[i]}
                    item={item}
                    meta={metas[item.id] ?? null}
                    active={!curtainOn && active === i}
                    dimmed={!scoped && flagOf(flags, item) === -1}
                    look={lookOf(looks, item)}
                    lookRevision={revisions.get(lookOf(looks, item) ?? "")}
                    savedEv={exposureOf(exposures, item)}
                    curve={curveOf(curves, item)}
                    draftCurve={active === i && draftCurve?.id === item.id ? (isLinear(draftCurve.points) ? null : encodeCurve(draftCurve.points)) : undefined}
                    ev={active === i && draftEv?.id === item.id ? draftEv.value : exposureOf(exposures, item)}
                    frame={crop ? null : cropOf(crops, item)}
                    turn={turnOf(quarters, item)}
                    onSwipeV={reviewing ? undefined : cycleLook}
                    {...paneProps}
                    insets={insetsOf(i)}
                    crop={active === i ? crop : null}
                    onActivate={() => setActive(i)}
                    onNudge={relay(i)}
                    onSwipe={step}
                    onZoom={(percent, fit) => active === i && setZoom({ percent, fit })}
                    onStatus={reportStatus(i)}
                    onShown={(id, success) => {
                      shown.current[i] = id;
                      if (success && !compare && i === 0) useStore.getState().noteShown(id);
                      if (reviewing && !success) setFailedPreview(id);
                      if (reviewing && success) setReviewShown((seen) => {
                        if (seen[i] === id) return seen;
                        const next = [...seen];
                        next[i] = id;
                        return next;
                      });
                      pump.current();
                    }}
                  />
                  {reviewing && failedPreview === item.id && reviewShown[i] !== item.id && (
                    <button className="review-retry button solid" onClick={() => { setFailedPreview(null); setAttempt((n) => n + 1); }}>
                      {t.reviewUnavailable}
                    </button>
                  )}
                  {compare && !curtainOn && !immersive && (
                    <SlotBar
                      review={reviewing}
                      number={i + 1}
                      item={item}
                      index={indices[i]}
                      total={viewer.ids.length}
                      active={active === i}
                      picking={picking === i}
                      top={barTop(i)}
                      onActivate={() => setActive(i)}
                      pinned={pinned === i}
                      reference={reference}
                      onPin={!reviewing && indices.length === 2 ? () => togglePin(i) : undefined}
                      onStep={(d) => setSlot(i, indices[i] + (indices[i] + d === reference ? 2 * d : d))}
                      onPick={() => setPicking(picking === i ? null : i)}
                    />
                  )}
                  {compare && !curtainOn && picking === i && (
                    <ComparePicker
                      items={viewer.ids.filter((_, j) => j !== reference).map((id) => byId.get(id)!).filter(Boolean)}
                      current={item.id}
                      marks={marks}
                      top={barTop(i)}
                      bottom={insetsOf(i).bottom}
                      onChoose={(id) => {
                        setSlot(i, viewer.ids.indexOf(id));
                        setActive(i);
                        setPicking(null);
                      }}
                      onClose={closePicker}
                    />
                  )}
                </div>
              ),
          )}
          {curtainOn && (
            <>
              <div
                className={`curtain-divider ${draggingSplit ? "dragging" : ""}`}
                style={{ left: `${split}%` }}
                role="slider"
                aria-label={t.compareCurtain}
                aria-valuemin={2}
                aria-valuemax={98}
                aria-valuenow={Math.round(split)}
                {...tipProps(t.curtainDragHint)}
                onPointerDown={startSplitDrag}
                onDoubleClick={() => setSplit(50)}
              >
                <div className="curtain-handle">
                  <Icon name="back" size={12} />
                  <Icon name="forward" size={12} />
                </div>
                {draggingSplit && <span className="curtain-pct">{Math.round(split)}%</span>}
              </div>
              {!immersive &&
                slotItems.map(
                  (item, i) =>
                    item && (
                      <SlotBar
                        key={`cbar-${i}`}
                        number={i + 1}
                        item={item}
                        index={indices[i]}
                        total={viewer.ids.length}
                        active={active === i}
                        picking={picking === i}
                        top={insets.top}
                        align={i === 0 ? "left" : "right"}
                        onActivate={() => setActive(i)}
                        pinned={pinned === i}
                        reference={reference}
                        onPin={!reviewing && indices.length === 2 ? () => togglePin(i) : undefined}
                        onStep={(d) => setSlot(i, indices[i] + (indices[i] + d === reference ? 2 * d : d))}
                        onPick={() => setPicking(picking === i ? null : i)}
                      />
                    ),
                )}
              {picking !== null && slotItems[picking] && (
                <ComparePicker
                  items={viewer.ids.filter((_, j) => j !== reference).map((id) => byId.get(id)!).filter(Boolean)}
                  current={slotItems[picking]!.id}
                  marks={marks}
                  top={insets.top}
                  bottom={insets.bottom}
                  align={picking === 0 ? "left" : "right"}
                  onChoose={(id) => {
                    setSlot(picking, viewer.ids.indexOf(id));
                    setActive(picking);
                    setPicking(null);
                  }}
                  onClose={closePicker}
                />
              )}
            </>
          )}
        </div>

        {live && <LivePreview frames={liveFrames} step={liveStep} turn={liveTurn} playing={playing} area={insets} onReady={setLiveReady} onPause={() => setPlaying(false)} />}
        {!live && !compare && !crop && !immersive && leftItem.live && (
          <LiveMovie item={leftItem} area={insets} turn={turnOf(quarters, leftItem)} onPlay={() => panes[0].current?.fit()} />
        )}

        {pill && <div className={`status-pill glass ${!status ? "quiet" : ""}`}>{pill}</div>}

        {!mobile && !immersive && !compare && (
          <>
            <button className="edge prev" aria-label={t.actions.prev} disabled={position === 0} onClick={() => step(-1)}>
              <Icon name="back" size={22} />
            </button>
            <button className="edge next" aria-label={t.actions.next} disabled={position >= viewer.ids.length - 1} onClick={() => step(1)}>
              <Icon name="forward" size={22} />
            </button>
          </>
        )}

        <div className="dock" ref={dock}>
          {((showStrip && stack) || showFilmstrip || ((showEv || showCurve) && !crop && !live)) && (
            <div className="stack-strip-holder" ref={strip}>
              {showCurve && !crop && !live && (
                <div className="curve-bar glass">
                  <CurveEditor points={shownPoints} label={t.toneCurve} onChange={changeCurve} />
                  <div className="curve-side">
                    <div className="curve-head" {...tipProps(t.toneCurveHint)}>
                      <Icon name="curve" size={15} />
                      <span>{t.toneCurve}</span>
                      {curveTag && <em className="ev-mode-tag">{savedCurve ? t.exposureSaved : curveTag}</em>}
                    </div>
                    <div className="segmented curve-presets" role="group" aria-label={t.toneCurve}>
                      {CURVE_PRESETS.map((p) => {
                        const on = encodeCurve(shownPoints) === encodeCurve(p.points);
                        return (
                          <button key={p.id} className={on ? "on" : ""} aria-pressed={on} onClick={() => changeCurve(p.points, true)}>
                            {t.curvePresets[p.id]}
                          </button>
                        );
                      })}
                    </div>
                    <div className="curve-actions">
                      {savedCurve && (
                        <button className="button" onClick={() => changeCurve(LINEAR, true)}>
                          {t.exposureReset}
                        </button>
                      )}
                      <IconButton icon="x" size={14} label={t.cancel} onClick={() => setShowCurve(false)} />
                    </div>
                  </div>
                </div>
              )}
              {showEv && !crop && !live && (
                <div
                  className={`ev-bar glass ${canRawEv ? "raw-ev" : ""}`}
                  {...tipProps(canRawEv ? t.rawExposureHint : t.photoExposureHint)}
                  onPointerDownCapture={(e) => (e.target as HTMLElement).matches("input[type=range]") && holdEv()}
                >
                  <Icon name="exposure" size={15} />
                  <span>{canRawEv ? t.rawExposure : t.photoExposure}</span>
                  {(canRawEv || savedEv !== 0) && <em className="ev-mode-tag">{savedEv !== 0 ? t.exposureSaved : nikonDevelops ? "Nikon SDK" : "RAW"}</em>}
                  <NumberSlider
                    label={canRawEv ? t.rawExposure : t.photoExposure}
                    min={canRawEv ? -5 : -2}
                    max={canRawEv ? 5 : 2}
                    step={0.1}
                    digits={1}
                    unit=" EV"
                    value={activeEv}
                    onChange={changeEv}
                    onDoubleClick={() => changeEv(0)}
                  />
                  {activeEv !== 0 && (
                    <button className="button" onClick={() => changeEv(0)}>
                      {t.exposureReset}
                    </button>
                  )}
                  <IconButton icon="x" size={14} label={t.cancel} onClick={() => setShowEv(false)} />
                </div>
              )}
              {showStrip && stack && (
                live ? (
                  <LiveEditor
                    frames={liveSource}
                    draft={live}
                    step={liveStep}
                    turn={liveTurn}
                    playing={playing}
                    ready={liveReady}
                    saving={saving}
                    heif={settings.liveHeif}
                    onHeif={(liveHeif) => useStore.getState().setSettings({ liveHeif })}
                    raw={liveHasRaw ? settings.liveRaw : undefined}
                    onRaw={(liveRaw) => useStore.getState().setSettings({ liveRaw })}
                    onChange={changeLive}
                    onPeek={peek}
                    onPlay={() =>
                      setPlaying((v) => {
                        if (!v) panes[0].current?.fit();
                        return !v;
                      })
                    }
                    onCancel={endLive}
                    onSave={saveLive}
                  />
                ) : (
                  <StackStrip
                    kind={stack.kind}
                    frames={stackFrames}
                    current={current.id}
                    marks={compare ? marks : undefined}
                    onChoose={(id) => {
                      // Looking at a frame that is not picked lets the picked ones go.
                      if (!picked.includes(id)) setPicked([]);
                      show(viewer.ids.indexOf(id));
                    }}
                    picked={picked}
                    onPick={compare ? undefined : (ids) => setPicked(ids.length > 1 ? ids : [])}
                    onLivePhoto={stack.kind === "burst" && liveSource.length >= MIN_LIVE_FRAMES && info?.live_photo && !mobile ? startLive : undefined}
                  />
                )
              )}
              {showFilmstrip && (
                <Filmstrip
                  items={filmstripItems}
                  current={current.id}
                  marks={compare ? marks : undefined}
                  onChoose={(idx) => setSlot(active, idx)}
                />
              )}
            </div>
          )}
          {crop && (
            <div className="crop-bar glass">
              {cropRatio && (
                <div className="ratio-field">
                  <RatioField
                    label={cropRatio === "original" ? t.cropOriginal : cropRatio === "free" ? t.cropFree : cropRatio}
                    name={t.cropRatio}
                    hint={t.cropRatioHint}
                    focus={focusRatio}
                    onFocused={() => setFocusRatio(false)}
                    onRatio={typeRatio}
                  />
                  <IconButton icon="swap" label={t.cropSwap} size={16} disabled={cropRatio === "free"} onClick={swapCrop} />
                </div>
              )}
              <div className="straighten" {...tipProps(t.straightenHint)}>
                <span>{t.straighten}</span>
                <NumberSlider
                  label={t.straighten}
                  min={-45}
                  max={45}
                  step={0.1}
                  digits={2}
                  unit="°"
                  value={crop.angle ?? 0}
                  onChange={straighten}
                  onDoubleClick={() => straighten(0)}
                />
              </div>
              {currentTilt !== null && (
                <button className="button" {...tipProps(t.straightenLevelHint(currentTilt.toFixed(1)))} onClick={() => straighten(Math.max(-45, Math.min(45, Math.round(currentTilt * 10) / 10)))}>
                  {t.straightenLevel}
                </button>
              )}
              <i className="bar-sep" />
              {savedCrop && (
                <button className="button" onClick={resetCrop}>
                  {t.cropReset}
                </button>
              )}
              <button className="button" onClick={() => chooseCrop(null)}>
                {t.cancel}
              </button>
              <button ref={confirmButton} className="button primary" onClick={confirmCrop}>
                {t.cropConfirm}
              </button>
            </div>
          )}

          {faceReview.faces.length > 1 && !live && !crop && <FaceControls review={faceReview} />}
          {reviewing ? (
            <>
              <ReviewBar
                round={round}
                count={viewer.ids.length}
                vertical={cols === 1}
                mobile={mobile}
                ready={reviewReady}
                choose={choose}
                undo={undoRound}
                confirm={confirmPick}
                cancel={endCompare}
              />
              <div className="dock-capsule glass">
                <IconButton icon="focus" label={t.focusPoints} active={settings.focusPoints && !!currentMeta?.af} onClick={toggleAf} keys={[keys.af]} />
                <IconButton icon="eye" label={t.eyeZoom} active={eye} onClick={toggleEye} keys={[keys.eye]} />
                {!finalRound && <IconButton icon="link" label={t.link} active={link} onClick={() => setLink(!link)} keys={[keys.link]} />}
              </div>
            </>
          ) : (
          <>
          <div className="dock-capsule glass">
            <Stars value={ratings[current.id] || 0} onChange={setRating} size={19} tips={RATE_ACTIONS.slice(1).map((a) => ({ label: t.actions[a], key: keys[a] }))} />
            <i className="dock-sep" />
            <IconButton icon="check" label={t.pick} active={flag === 1} className="pick" onClick={() => setFlag(1)} keys={[keys.pick]} />
            <IconButton icon="x" label={t.reject} active={flag === -1} className="reject" onClick={() => setFlag(-1)} keys={[keys.reject]} />
            <TagMenu ref={tagMenu} label={t.tags} targets={[current]} up keys={[keys.tags]} />
          </div>

          <div className="dock-capsule glass dock-tools">
            <IconButton icon="focus" label={t.focusPoints} active={settings.focusPoints && !!currentMeta?.af} onClick={toggleAf} keys={[keys.af]} />
            <IconButton icon="eye" label={t.eyeZoom} active={eye} onClick={toggleEye} keys={[keys.eye]} />
            <Menu label={t.overlays} up className={overlayActive ? "on" : ""} items={overlayItems} button={<Icon name="guides" />} keys={[keys.guides]} />
            <i className="dock-sep" />
            <Menu
              label={t.looks}
              up
              className={`${currentLook ? "on" : ""} ${lookName ? "dock-look-pill" : ""}`}
              items={lookMenu.items}
              search={lookMenu.search}
              button={
                <>
                  <Icon name="look" />
                  {!mobile && lookName && <span className="dock-pill-label">{lookName}</span>}
                </>
              }
              keys={[keys.lookPrev, keys.lookNext]}
            />
            <button
              className={`icon-button ${showEv || activeEv !== 0 ? "on" : ""} ${activeEv !== 0 ? "dock-ev-pill" : ""}`}
              aria-label={canRawEv ? t.rawExposure : t.photoExposure}
              aria-pressed={showEv || activeEv !== 0}
              {...tipProps(canRawEv ? t.rawExposureHint : t.photoExposureHint)}
              onClick={() => setShowEv((v) => !v)}
            >
              <Icon name="exposure" size={18} />
              {!mobile && activeEv !== 0 && <span className="dock-pill-label">{`${activeEv > 0 ? "+" : ""}${activeEv.toFixed(1)} EV`}</span>}
            </button>
            <IconButton icon="curve" label={t.toneCurve} active={showCurve || !!savedCurve} onClick={() => setShowCurve((v) => !v)} />
            <Menu label={t.crop} up className={cropRatio || savedCrop ? "on" : ""} items={cropItems} button={<Icon name="crop" />} keys={[keys.crop]} />
            <IconButton icon="rotate" label={t.actions.rotateRight} onClick={() => rotate(1)} keys={[keys.rotateRight]} />
            <i className="dock-sep" />
            <IconButton icon="compare" label={t.compare} active={compare} onClick={toggleCompare} keys={[keys.compare]} />
          </div>
          {compare && (
            <div className="dock-capsule glass">
              {indices.length === 2 && (
                <IconButton icon="curtain" label={curtainOn ? t.compareSideBySide : t.compareCurtain} active={curtainOn} onClick={toggleCurtain} />
              )}
              {!curtainOn && <IconButton icon="link" label={t.link} active={link} onClick={() => setLink(!link)} keys={[keys.link]} />}
              <div className="segmented pane-count" role="group" aria-label={t.actions.panes}>
                {[2, 3, 4].filter((n) => n <= paneLimit).map((n) => (
                  <button key={n} className={indices.length === n ? "on" : ""} aria-pressed={indices.length === n} {...tipProps(t.comparePanes(n), [keys.panes])} onClick={() => setPaneCount(n)}>
                    {n}
                  </button>
                ))}
              </div>
              {scoped && (
                <button className="button compare-scope" aria-label={t.compareFree} {...tipProps(t.compareFree)} onClick={() => { setPicking(null); release(); }}>
                  {t.compareScope}<Icon name="x" size={12} />
                </button>
              )}
            </div>
          )}
          </>
          )}
        </div>
      </div>

      {docked && (
        <PhotoInspector
          item={current}
          meta={currentMeta}
          variant="viewer-docked"
          crop={uprightCrop}
          tags={currentTags}
          histogram={histogramOf}
          clippingOn={settings.clipping}
          onToggleClipping={toggleClipping}
          onOpenTags={openTags}
          onSaveLook={saveLook}
          onApplyCameraCrop={(c) => {
            useStore.getState().setCrop(editTargets(current), [c.x, c.y, c.w, c.h]);
            useStore.getState().notify(t.cameraCropApplied);
          }}
          onReveal={mobile ? undefined : reveal}
        />
      )}
      {showInfo && mobile && !immersive && (
        <PhotoInspector
          item={current}
          meta={currentMeta}
          variant="viewer-floating"
          crop={uprightCrop}
          tags={currentTags}
          histogram={histogramOf}
          clippingOn={settings.clipping}
          onToggleClipping={toggleClipping}
          onOpenTags={openTags}
          onSaveLook={saveLook}
          onApplyCameraCrop={(c) => {
            useStore.getState().setCrop(editTargets(current), [c.x, c.y, c.w, c.h]);
            useStore.getState().notify(t.cameraCropApplied);
          }}
        />
      )}
      {faceReview.inGrid && currentMeta && (
        <FaceWall review={faceReview} item={current} meta={currentMeta} turn={turnOf(quarters, current)} />
      )}
      {wall && (
        <LookWall
          item={current}
          source={lookFrom}
          looks={library}
          current={currentLook}
          raw={current.paths.some(isRawPath)}
          turn={turnOf(quarters, current)}
          ev={savedEv}
          curve={savedCurve}
          onChoose={(id) => {
            chooseLook(id);
            setWall(false);
          }}
          onClose={() => setWall(false)}
        />
      )}

      <header className="viewer-bar" ref={topBar} data-tauri-drag-region>
        <div className="viewer-bar-start" data-tauri-drag-region>
          <IconButton icon="back" label={t.back} className="viewer-back-btn" onClick={() => useStore.getState().closeViewer()} keys={mobile ? undefined : ["Escape"]} />
          <div className="viewer-title" data-tauri-drag-region>
            <strong data-tauri-drag-region>{current.name}</strong>
            <span data-tauri-drag-region>
              {position + 1} / {viewer.ids.length}
              {current.dir && ` · ${current.dir}`}
              {current.raw && <em>{!current.paired ? "RAW" : current.paths.some(isHeifPath) ? "RAW+HEIF" : "RAW+JPG"}</em>}
              {current.live && <em>LIVE</em>}
              {look?.custom && <em className="recipe">{look.name}</em>}
              {savedCrop && <em>{t.cropped}</em>}
              {currentTags.map((tag) => (
                <em className="tag" key={tag.id}>
                  <TagDot color={tag.color} />
                  {tag.name}
                </em>
              ))}
            </span>
          </div>
        </div>
        {!docked && !mobile && currentMeta && exposureLine(currentMeta) && (
          <div className="viewer-exif-pill glass" data-tauri-drag-region>
            <span>{exposureLine(currentMeta)}</span>
          </div>
        )}
        <div className="viewer-bar-end glass" data-tauri-drag-region>
          {zoom.percent > 0 && (
            <button
              className={`zoom-pill ${!zoom.fit ? "zoomed" : ""}`}
              onClick={() => panes[active].current?.toggleActual()}
              {...tipProps(`${t.actions.zoom} · ${zoom.fit ? t.zoomToggleActual : t.zoomToggleFit}`, [keys.zoom])}
            >
              {zoom.percent}%
            </button>
          )}
          {!mobile && (
            <IconButton
              icon="command"
              size={15}
              label={t.commandPalette}
              keys={["Mod+K"]}
              onClick={() => useStore.getState().setPaletteOpen(true)}
            />
          )}
          {info?.save_to_photos && <IconButton icon="save" label={t.saveToPhotos} onClick={() => useStore.getState().saveToPhotos([current])} />}
          {!reviewing && <IconButton icon="export" label={t.exportPhoto} disabled={!!crop || !!live} onClick={exportPhoto} />}
          {!mobile && filmstripItems.length > 1 && (
            <IconButton
              icon="filmstrip"
              label={settings.filmstrip ? t.filmstripHide : t.filmstripShow}
              active={settings.filmstrip}
              onClick={() => useStore.getState().setSettings({ filmstrip: !settings.filmstrip })}
            />
          )}
          <IconButton icon="inspector" label={t.info} active={showInfo} onClick={toggleInfo} keys={[keys.info]} />
          {!reviewing && <Menu label={t.more} items={viewerMoreItems} button={<Icon name="more" />} />}
        </div>
      </header>
    </div>
  );
}
