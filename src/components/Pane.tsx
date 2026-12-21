import { getCurrentWindow, LogicalPosition } from "@tauri-apps/api/window";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { NO_LOOK, imageUrl, isHeifPath, isNefPath, isRawPath, isWebPicture, type CropBox, type Item, type Meta } from "../lib/api";
import { CurvePreview } from "./CurvePreview";
import { tiltOf } from "../lib/level";
import type { WheelMode } from "../lib/store";
import { ZOOM_PAST, ZOOM_REST_MS } from "../lib/wheelSize";
import { spin, turnPoint, turnRect, turnStyle, turnedSize } from "../lib/turn";
import { Overlay, type Crop } from "./Overlay";

export type View = { scale: number; tx: number; ty: number };
/** A user gesture expressed relative to the image, for mirroring to a linked pane. */
export type Nudge = { factor: number; dx: number; dy: number };

export type PaneHandle = {
  fit: (relay?: boolean) => void;
  /** Toggles between fit and one image pixel per device pixel. */
  toggleActual: () => void;
  /** Centres on a normalised image point at one image pixel per CSS pixel. */
  zoomTo: (nx: number, ny: number) => void;
  /** Zooms in (`steps` > 0) or out by steps of the usual zoom levels, about the middle of the pane. */
  zoomStep: (steps: number) => void;
  nudge: (n: Nudge) => void;
  isZoomed: () => boolean;
};

type Props = {
  item: Item;
  meta: Meta | null;
  active: boolean;
  dimmed: boolean;
  insets: { top: number; bottom: number };
  mobile: boolean;
  wheel: WheelMode;
  /** How far one notch of the wheel scrolls (`wheelNotch`). */
  notch: number;
  /** A double click leaves the photo instead of zooming into it. */
  onBack?: () => void;
  /** Pictures smaller than the pane are enlarged to fill it (`Settings.upscale`). */
  upscale: boolean;
  autoDevelop: boolean;
  /** HDR photos are shown in HDR (`Settings.showHdr`). */
  hdr: boolean;
  /** Nikon's SDK is installed: NEF looks come from it. */
  nikon: boolean;
  /** Look chosen for this photo: a library look, `NO_LOOK`, or null for as shot. */
  look: string | null;
  lookRevision?: string;
  /** Confirmed crop: only this part of the photo is shown. */
  frame: CropBox | null;
  /** Quarter turns clockwise the photo was given. */
  turn: number;
  onSwipeV?: (direction: 1 | -1) => void;
  showAf: boolean;
  /** Draw the camera's level over the photo. */
  showLevel?: boolean;
  /** Mark blown highlights and crushed shadows on the photo. */
  clip?: boolean;
  /** Saved exposure compensation in EV: a RAW file is developed with it (by Nikon's SDK for a NEF), other photos get it on their pixels. */
  savedEv?: number;
  /** Live desired exposure compensation in EV (including an active slider drag). */
  ev?: number;
  /** Committed tone curve (`x,y,x,y,…`), rendered by the app (by Nikon's SDK for a NEF). */
  curve?: string | null;
  /** The curve being drawn, shown at once on a quick copy of the picture until the render has it; undefined while none is. */
  draftCurve?: string | null;
  guides: number;
  flip: number;
  crop: Crop | null;
  cropRatio: number | null;
  onCrop: (crop: Crop) => void;
  onActivate: () => void;
  /** How to move a desktop window with its title bar hidden. */
  windowDrag?: "native" | "position";
  onNudge?: (n: Nudge) => void;
  onSwipe?: (direction: 1 | -1) => void;
  onZoom?: (percent: number, fit: boolean) => void;
  /** Ctrl + wheel or a pinch went on zooming out of a photo that already fits. */
  onZoomOut?: () => void;
  onStatus?: (status: PaneStatus) => void;
  /** The photo's picture has been on screen for a frame, or will never be. */
  onShown?: (id: string, success: boolean) => void;
};

export type PaneStatus = "developing" | "original" | "look" | "ev" | "curve" | "failed" | null;

/** The file and size a look is rendered from. Looks start from the RAW when
 * there is one, so they are not stacked on the in-camera look. */
export function lookSource(item: Item, opts: { mobile: boolean; nikon: boolean }): { path: string; edge: number } {
  const raw = item.paths.find(isRawPath);
  // Nikon's engine takes about a second at this size and far longer above it; exports are full size.
  if (opts.nikon && raw && isNefPath(raw)) return { path: raw, edge: NIKON_SCREEN_EDGE };
  return { path: raw ?? item.id, edge: opts.mobile ? MOBILE_FULL_EDGE : 0 };
}

const TINY_PREVIEW_EDGE = 2048;

/** Full-resolution URL for a photo, shared with the viewer's read-ahead. */
export function fullUrlOf(
  item: Item,
  meta: Meta | null,
  opts: { mobile: boolean; autoDevelop: boolean; hdr: boolean; nikon: boolean; look: string | null; lookRevision?: string; savedEv?: number; curve?: string | null; zoomed?: boolean },
): string {
  const raw = item.paths.find(isRawPath);
  const source = lookSource(item, opts);
  // Exposure is developed from the RAW when there is one, else put on the photo's pixels.
  const ev = opts.savedEv && Math.abs(opts.savedEv) >= 0.05 ? Math.round(opts.savedEv * 10) / 10 : 0;
  if ((opts.nikon && raw && isNefPath(raw) && opts.look) || ev || opts.curve) {
    // Exposure and a curve alone are developed at screen size until the photo is zoomed: a full-size
    // picture is several times the work, and decoding it holds the webview up for a moment.
    const edge = source.edge || (opts.look || opts.zoomed ? 0 : TONE_SCREEN_EDGE);
    return imageUrl("look", source.path, item.mtime, edge, opts.look ?? undefined, false, ev, opts.curve, opts.lookRevision);
  }
  if (opts.look === NO_LOOK && raw) return imageUrl("orig", raw, item.mtime);
  if (opts.look && opts.look !== NO_LOOK) return imageUrl("look", source.path, item.mtime, source.edge, opts.look, false, 0, null, opts.lookRevision);
  if (meta?.raw && meta.low_res && opts.autoDevelop) {
    const tinyPreview = Math.max(meta.preview_width, meta.preview_height) <= TINY_PREVIEW_EDGE;
    if (tinyPreview || opts.zoomed) return imageUrl("dev", item.id, item.mtime);
  }
  if (shownWhole(item)) return wholeUrl(item, opts.hdr);
  return opts.mobile ? imageUrl("screen", item.id, item.mtime, MOBILE_FULL_EDGE, undefined, !opts.hdr) : imageUrl("full", item.id, item.mtime, 0, undefined, !opts.hdr);
}

const SCREEN_EDGE = 2048;
/** A PNG, WebP, GIF or BMP up to this size is shown from the file itself from the start, so that what is
 * transparent stays so and what moves moves; a scaled JPEG of it would have neither. */
const WHOLE_MAX_BYTES = 32 << 20;

const shownWhole = (item: Item) => isWebPicture(item.id) && item.size <= WHOLE_MAX_BYTES;
const wholeUrl = (item: Item, hdr: boolean) => imageUrl("full", item.id, item.mtime, 0, undefined, !hdr);

/** The picture a photo is first shown with: quick to get, and what the viewer fetches ahead of a page turn. */
export const screenUrlOf = (item: Item, hdr: boolean) => (shownWhole(item) ? wholeUrl(item, hdr) : imageUrl("screen", item.id, item.mtime, SCREEN_EDGE, undefined, !hdr));
const MOBILE_FULL_EDGE = 4096;
const NIKON_SCREEN_EDGE = 2560;
/** Long edge of a photo developed again for its exposure or tone curve while it fits the pane. */
const TONE_SCREEN_EDGE = 3072;
const MAX_SCALE = 8;
/** A picture can always be zoomed to this many times the size that fills the pane, however small it is. */
const MAX_FILL_ZOOM = 4;
/** Zoom levels the keys step through, in screen pixels per picture pixel. */
const ZOOM_STEPS = [0.05, 0.1, 0.125, 1 / 6, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];
/** Beyond this many screen pixels per picture pixel each pixel is drawn as a square, not smoothed into the next. */
const PIXELATED_FROM = 2;
// In a zoomed photo keep a title-bar-sized strip at the top of the window.
const WINDOW_DRAG_HEIGHT = 32;
const SWIPE_DISTANCE = 56;
const DOUBLE_TAP_MS = 300;
/** A second tap this far from the first is a new tap, not a double tap. */
const DOUBLE_TAP_SLOP = 36;
/** Two-finger trackpad travel that turns the page while the photo fits the pane. */
const WHEEL_SWIPE_DISTANCE = 70;
/** A trackpad scroll (and its momentum tail) ends after this much silence. */
const WHEEL_QUIET_MS = 160;
/** Wheel events further apart than this are separate notches; a trackpad sends one every frame. */
const WHEEL_NOTCH_MS = 40;

/** How far one notch of a mouse wheel scrolls, in the page's pixels. Windows does not speed
 * the wheel up and reports a notch as 100 pixels of the screen, so fewer on a scaled display;
 * macOS reports points, and a hundred of them is a fair page for a trackpad too. */
export function wheelNotch(platform: string | undefined): number {
  return platform === "macos" ? 100 : 100 / devicePixelRatio;
}
/** Glide after a flick: speed halves roughly every 225 ms and stops below this (px/ms). */
const GLIDE_DECAY_MS = 325;
const GLIDE_MIN_SPEED = 0.03;
const GLIDE_START_SPEED = 0.15;
/** Wait this long on a photo before fetching full resolution (and the clipping mask), so fast flipping stays light. */
const FULL_RES_DELAY_MS = 140;

/** The scale at which a picture of size `d` fills the room left in a pane of size `s` between the bars. */
function fillScale(d: { w: number; h: number }, s: { w: number; h: number }, ins: { top: number; bottom: number }): number {
  return Math.min(s.w / d.w, Math.max(1, s.h - ins.top - ins.bottom) / d.h);
}

function orientedSize(meta: Meta): { w: number; h: number } | null {
  let [w, h] = [meta.preview_width, meta.preview_height];
  if (meta.low_res && meta.exif.width && meta.exif.height) [w, h] = [meta.exif.width, meta.exif.height];
  if (!w || !h) return null;
  return meta.orientation >= 5 ? { w: h, h: w } : { w, h };
}

export const Pane = forwardRef<PaneHandle, Props>(function Pane(props, ref) {
  const { item, meta, insets } = props;
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  // The size of the pictures as they arrive (upright), and of the photo once turned.
  const [upright, setDims] = useState<{ w: number; h: number } | null>(null);
  const turn = props.turn;
  const fullDims = useMemo(() => upright && turnedSize(upright, turn), [upright, turn]);
  const frame = props.frame;
  // A straightened photo turns about its centre, confirmed or while its crop is being drawn.
  const angle = frame?.[4] ?? props.crop?.angle ?? 0;
  // Everything below works on the visible part of the photo: the whole frame, or its confirmed crop.
  const dims = useMemo(
    () => (fullDims && frame ? { w: fullDims.w * frame[2], h: fullDims.h * frame[3] } : fullDims),
    [fullDims, frame?.[0], frame?.[1], frame?.[2], frame?.[3]],
  );
  const [view, setViewState] = useState<View>({ scale: 1, tx: 0, ty: 0 });
  const [fitMode, setFitMode] = useState(true);
  // The photo whose full-size picture is wanted. Kept by photo, so the one after it never starts
  // out wanted for a render and fetches a picture nobody waited for.
  const [fullOf, setFullOf] = useState<string | null>(null);
  const wantFull = fullOf === item.id;
  // Once the user zooms into a photo (e.g. a 40MP Fujifilm RAF with a 4416px preview),
  // keep its full-sensor RAW development active for this photo so zooming back out and in stays instant.
  const [zoomedOf, setZoomedOf] = useState<string | null>(null);
  const zoomed = !fitMode || zoomedOf === item.id;
  // Which full-size image has arrived (or failed). Keyed by URL, so switching
  // photo or look can never leave a stale "ready" or "loading" behind.
  const [readyUrl, setReadyUrl] = useState<string | null>(null);
  // Last successfully loaded full URL for the current photo (along with the RAW EV baked into it),
  // kept visible while upgrading from an embedded preview (`full`) to full-sensor RAW (`dev`), look, or new EV.
  const [settledFull, setSettledFull] = useState<{ id: string; url: string; ev: number; curve: string | null } | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  // `view` and `fitMode` in here run ahead of the painted state during a
  // gesture, so a render must not write the older state values back.
  const live = useRef({ view, dims, upright, fullDims, frame, turn, angle, size, fitMode, insets, id: item.id, upscale: props.upscale, fullUrl: "" });
  Object.assign(live.current, { dims, upright, fullDims, frame, turn, angle, size, insets, id: item.id, upscale: props.upscale });
  /** The zoom the next photo opens at: the scale and the point of the photo in the middle of the pane,
   * as the user last left them; null while the photo fits. */
  const held = useRef<{ scale: number; nx: number; ny: number } | null>(null);
  /** The zoom a new photo is to be given once its size is known. */
  const pending = useRef<typeof held.current>(null);
  /** Set while a new photo is given the zoom of the one before, which is not the user zooming. */
  const restoring = useRef(false);

  const hasRaw = item.paths.some(isRawPath);
  const committedEv = props.savedEv && Math.abs(props.savedEv) >= 0.05 ? Math.round(props.savedEv * 10) / 10 : 0;
  const committedCurve = props.curve || null;
  const original = props.look === NO_LOOK && hasRaw;
  const styled = !!props.look && props.look !== NO_LOOK;
  const evActive = committedEv !== 0;
  const curveActive = !!committedCurve;
  // Rendered by the app rather than shown from the file as it is.
  const toned = original || styled || evActive || curveActive;
  const wantDev = !!meta?.raw && meta.low_res && props.autoDevelop && (Math.max(meta.preview_width, meta.preview_height) <= TINY_PREVIEW_EDGE || zoomed);
  const isInterimPreview = !!meta?.raw && meta.low_res && props.autoDevelop && !wantDev && !toned;
  const develop = toned || wantDev;
  const screenUrl = screenUrlOf(item, props.hdr);
  const fullUrl = fullUrlOf(item, meta, { ...props, savedEv: committedEv, curve: committedCurve, zoomed });
  live.current.fullUrl = fullUrl;
  // A picture shown from the file itself from the start has nothing larger to come.
  const fullSame = fullUrl === screenUrl;
  const fullReady = fullSame || readyUrl === fullUrl;
  const prevFullUrl = settledFull?.id === item.id && settledFull.url !== fullUrl ? settledFull.url : null;
  // The clipping warning is taken from what is on screen; a look or EV still
  // rendering is not asked for a second time.
  const clipEv = committedEv;
  const clipFrom = toned ? { ...lookSource(item, props), look: props.look ?? undefined } : { path: item.id, edge: 0, look: undefined };
  const clipUrl = props.clip && wantFull && (fullReady || !toned) ? imageUrl("clip", clipFrom.path, item.mtime, clipFrom.edge, clipFrom.look, false, clipEv, committedCurve, props.lookRevision) : null;
  // A curve not yet in the picture on screen is put on a quick copy of the picture without one, in the
  // webview, until the render arrives: while it is drawn, and on a photo that has one until then.
  const desiredCurve = props.draftCurve !== undefined ? props.draftCurve : committedCurve;
  const paintedCurve = fullReady ? committedCurve : prevFullUrl && settledFull ? settledFull.curve : null;
  const previewBase = !props.look && !committedEv ? screenUrl : imageUrl("look", lookSource(item, props).path, item.mtime, lookSource(item, props).edge || SCREEN_EDGE, props.look ?? undefined, false, committedEv, null, props.lookRevision);
  const curvePreview = wantFull && desiredCurve !== paintedCurve;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitView = useCallback((d: { w: number; h: number }, s: { w: number; h: number }, ins: { top: number; bottom: number }): View => {
    const availH = Math.max(1, s.h - ins.top - ins.bottom);
    // A small picture is shown at its own size, a picture pixel to a point of the screen, unless it is to be enlarged.
    const fill = fillScale(d, s, ins);
    const scale = live.current.upscale ? fill : Math.min(1, fill);
    return { scale, tx: (s.w - d.w * scale) / 2, ty: ins.top + (availH - d.h * scale) / 2 };
  }, []);

  /** How far in a picture zooms: eight times its own size, and further for one much smaller than the pane. */
  const maxScale = () => {
    const { dims: d, size: s, insets: ins } = live.current;
    return d ? Math.max(MAX_SCALE, fillScale(d, s, ins) * MAX_FILL_ZOOM) : MAX_SCALE;
  };

  const clamp = useCallback(
    (v: View): View => {
      const { dims: d, size: s, insets: ins } = live.current;
      if (!d) return v;
      const fit = fitView(d, s, ins);
      const scale = Math.min(maxScale(), Math.max(fit.scale, v.scale));
      const [iw, ih] = [d.w * scale, d.h * scale];
      const tx = iw <= s.w ? (s.w - iw) / 2 : Math.min(0, Math.max(s.w - iw, v.tx));
      const availH = s.h - ins.top - ins.bottom;
      const ty = ih <= availH ? ins.top + (availH - ih) / 2 : Math.min(ins.top, Math.max(s.h - ins.bottom - ih, v.ty));
      return { scale, tx, ty };
    },
    [fitView],
  );

  const report = (v: View, fit: boolean) => props.onZoom?.(Math.round(v.scale * devicePixelRatio * 100), fit);

  // Gestures fire several times per frame; the view is tracked in `live`
  // straight away and painted once per frame.
  const paint = useRef(0);
  const flush = useRef(() => {});
  flush.current = () => {
    paint.current = 0;
    const { view: v, fitMode: fit } = live.current;
    setViewState(v);
    setFitMode(fit);
    report(v, fit);
  };
  useEffect(() => () => cancelAnimationFrame(paint.current), []);

  /** Applies a view; user-driven changes are mirrored to a linked pane. */
  const apply = useCallback(
    (next: View, fromUser: boolean) => {
      const { view: old, dims: d, size: s, insets: ins } = live.current;
      if (!d) return;
      const v = clamp(next);
      const isFit = v.scale <= fitView(d, s, ins).scale * 1.001;
      if (!restoring.current) {
        if (!isFit) {
          setFullOf(live.current.id);
          setZoomedOf(live.current.id);
        }
        held.current = isFit ? null : { scale: v.scale, nx: (s.w / 2 - v.tx) / v.scale / d.w, ny: (s.h / 2 - v.ty) / v.scale / d.h };
      }
      live.current.view = v;
      live.current.fitMode = isFit;
      if (!paint.current) paint.current = requestAnimationFrame(() => flush.current());
      if (fromUser && props.onNudge) {
        const centre = (q: View) => [(s.w / 2 - q.tx) / q.scale / d.w, (s.h / 2 - q.ty) / q.scale / d.h];
        const [a, b] = [centre(old), centre(v)];
        props.onNudge({ factor: v.scale / old.scale, dx: b[0] - a[0], dy: b[1] - a[1] });
      }
    },
    [clamp, fitView, props.onNudge, props.onZoom],
  );

  const zoomAt = useCallback(
    (cx: number, cy: number, scale: number, fromUser = true) => {
      const { view: v } = live.current;
      const k = Math.min(maxScale(), scale) / v.scale;
      apply({ scale: v.scale * k, tx: cx - (cx - v.tx) * k, ty: cy - (cy - v.ty) * k }, fromUser);
    },
    [apply],
  );

  const centreOn = useCallback(
    (nx: number, ny: number, scale: number, fromUser: boolean) => {
      const { dims: d, size: s } = live.current;
      if (!d) return;
      apply({ scale, tx: s.w / 2 - nx * d.w * scale, ty: s.h / 2 - ny * d.h * scale }, fromUser);
    },
    [apply],
  );

  // New photo: reset to fit and take the size from metadata, before it is painted in the
  // shape and place of the photo before. A photo that was zoomed into hands its zoom on.
  const lastId = useRef(item.id);
  useLayoutEffect(() => {
    const changed = lastId.current !== item.id;
    if (changed) {
      lastId.current = item.id;
      pending.current = held.current;
      setFitMode(true);
      live.current.fitMode = true;
      setZoomedOf(held.current ? item.id : null);
    }
    setDims(meta ? orientedSize(meta) : null);
    // For HEIC / HDR HEIC, the 2048px `screen` rendition is already crisp when fitted;
    // defer full-res decoding (and full-res HDR gain-map generation) until zoomed, cropped,
    // look-styled, or clipping-checked so flipping through Apple Photos stays stutter-free.
    const heavy = !props.look && !committedEv && !committedCurve && !props.clip && !props.crop && (isHeifPath(item.id) || (props.hdr && !!meta?.hdr));
    if (!heavy || held.current || !live.current.fitMode) {
      const timer = setTimeout(() => setFullOf(item.id), FULL_RES_DELAY_MS);
      return () => clearTimeout(timer);
    }
  }, [item.id, meta]);

  // Trigger full-resolution load immediately when look, RAW EV, a curve, clipping, or crop becomes active.
  useEffect(() => {
    if ((props.look || committedEv || committedCurve || props.draftCurve !== undefined || props.clip || props.crop) && fullOf !== item.id) setFullOf(item.id);
  }, [item.id, props.look, committedEv, committedCurve, props.draftCurve, props.clip, props.crop]);

  // Keep a fitted image fitted when the pane or the chrome changes size.
  useLayoutEffect(() => {
    if (!dims || !size.w) return;
    const kept = pending.current;
    if (kept) {
      pending.current = null;
      // The full-size picture still waits for the usual delay, so holding a key down stays light.
      restoring.current = true;
      centreOn(kept.nx, kept.ny, kept.scale, false);
      restoring.current = false;
      cancelAnimationFrame(paint.current);
      flush.current();
      return;
    }
    if (live.current.fitMode) {
      const v = fitView(dims, size, insets);
      setViewState(v);
      live.current.view = v;
      report(v, true);
    } else {
      const v = clamp(live.current.view);
      setViewState(v);
      live.current.view = v;
    }
  }, [dims, size.w, size.h, insets.top, insets.bottom, props.upscale]);

  // A look or RAW EV is shown as soon as it is chosen, without waiting for the usual delay; one that
  // comes with the photo waits like any full-size picture.
  const chosen = useRef({ id: item.id, look: props.look, ev: committedEv, curve: committedCurve });
  useEffect(() => {
    const was = chosen.current;
    if (was.id === item.id && ((props.look && was.look !== props.look) || committedEv !== was.ev || committedCurve !== was.curve)) {
      setFullOf(item.id);
    }
    chosen.current = { id: item.id, look: props.look, ev: committedEv, curve: committedCurve };
  }, [item.id, props.look, committedEv, committedCurve]);

  // The viewer turns the page only after this photo was shown: tell it once a frame with the picture is out.
  const shown = useRef(0);
  const visibleId = useRef("");
  useEffect(() => () => cancelAnimationFrame(shown.current), []);
  if (visibleId.current !== item.id) visibleId.current = "";
  const onPicture = (success: boolean) => {
    const id = item.id;
    cancelAnimationFrame(shown.current);
    shown.current = requestAnimationFrame(() => setTimeout(() => {
      if (live.current.id !== id || visibleId.current === id) return;
      if (success) visibleId.current = id;
      props.onShown?.(id, success);
    }));
  };

  // What the pane is busy with, for the viewer's status pill.
  const busy: PaneStatus = !develop
    ? null
    : failedUrl === fullUrl
      ? "failed"
      : wantFull && !fullReady
        ? styled
          ? "look"
          : original
            ? "original"
            : evActive
              ? "ev"
              : curveActive
                ? "curve"
                : "developing"
        : null;
  useEffect(() => {
    props.onStatus?.(busy);
  }, [busy, item.id]);

  useImperativeHandle(
    ref,
    () => ({
      fit: (relay = true) => {
        const { dims: d, size: s, insets: ins } = live.current;
        if (d) {
          apply(fitView(d, s, ins), relay);
          cancelAnimationFrame(paint.current);
          flush.current();
        }
      },
      toggleActual: () => {
        const { dims: d, size: s, insets: ins, fitMode: fit } = live.current;
        if (!d) return;
        if (fit) zoomAt(s.w / 2, s.h / 2, closeScale());
        else apply(fitView(d, s, ins), true);
      },
      zoomTo: (ux, uy) => {
        const { frame: f, turn: q, angle: a, fullDims: full } = live.current;
        const [tx, ty] = turnPoint(ux, uy, q);
        const [nx, ny] = full ? spin(tx, ty, a, full) : [tx, ty];
        const inside = (v: number, start: number, len: number) => Math.min(1, Math.max(0, (v - start) / len));
        centreOn(f ? inside(nx, f[0], f[2]) : nx, f ? inside(ny, f[1], f[3]) : ny, 1, false);
      },
      nudge: (n) => {
        const { view: v, dims: d, size: s } = live.current;
        if (!d) return;
        const scale = v.scale * n.factor;
        const cx = (s.w / 2 - v.tx) / v.scale / d.w + n.dx;
        const cy = (s.h / 2 - v.ty) / v.scale / d.h + n.dy;
        centreOn(cx, cy, scale, false);
      },
      zoomStep: (steps) => {
        const { view: v, size: s, insets: ins } = live.current;
        const now = v.scale * devicePixelRatio;
        const to =
          steps > 0
            ? (ZOOM_STEPS.find((z) => z > now * 1.01) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1])
            : ([...ZOOM_STEPS].reverse().find((z) => z < now / 1.01) ?? ZOOM_STEPS[0]);
        zoomAt(s.w / 2, ins.top + (s.h - ins.top - ins.bottom) / 2, to / devicePixelRatio);
      },
      isZoomed: () => !live.current.fitMode,
    }),
    [apply, centreOn, fitView, zoomAt],
  );

  const onZoomOut = useRef(props.onZoomOut);
  onZoomOut.current = props.onZoomOut;

  /** The wheel turning pages: when it last moved, which way, and how far since the last page. */
  const turning = useRef({ last: -Infinity, direction: 0, travel: 0 });
  // The listeners below are replaced whenever the viewer renders, which a zoom makes it do in the
  // middle of a gesture, so what a gesture has gathered so far lives here.
  const wheelGesture = useRef({
    // One two-finger scroll, from the first event to the end of its momentum.
    scroll: { dx: 0, turned: false, startedFit: true, quiet: 0 },
    // A pinch reported as WebKit gesture events, scaled from the zoom it started at.
    pinch: { on: false, base: 1, fromFit: false },
    // Zooming out of a photo that fits, after a rest, leaves it: see `onZoomOut`.
    out: { turned: 0, last: 0, rested: true },
  });
  useEffect(() => () => clearTimeout(wheelGesture.current.scroll.quiet), []);

  // Wheel and trackpad gestures need non-passive listeners.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const local = (e: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const { scroll, pinch, out } = wheelGesture.current;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      stopGlide();
      const { view: v, fitMode: fit } = live.current;
      const [x, y] = local(e);
      if (e.ctrlKey || e.metaKey) {
        if (e.timeStamp - out.last > ZOOM_REST_MS) out.rested = true;
        out.last = e.timeStamp;
        if (!pinch.on && fit && e.deltaY > 0 && onZoomOut.current) {
          if (!out.rested) return;
          out.turned += Math.min(30, e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1));
          if (out.turned > ZOOM_PAST) {
            out.turned = 0;
            out.rested = false;
            onZoomOut.current();
          }
          return;
        }
        out.turned = 0;
        out.rested = false;
        // A trackpad pinch arrives here in Chromium, and as gesture events in WebKit; never as both.
        if (!pinch.on) zoomAt(x, y, v.scale * Math.exp(-e.deltaY * 0.012));
        return;
      }
      if (props.wheel === "zoom") return zoomAt(x, y, v.scale * Math.exp(-e.deltaY * 0.0022));
      if (props.wheel === "turn") {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (!delta) return;
        const turn = turning.current;
        const direction = delta > 0 ? 1 : -1;
        // A notch of a wheel arrives on its own and turns a page, however little it scrolls
        // (macOS makes slow notches small). Otherwise a page is a notch of travel: in events
        // that follow each other closely (a trackpad, a wheel spinning freely), and in one
        // that stands for several notches (the browser adds up what it could not deliver).
        const alone = e.timeStamp - turn.last > WHEEL_NOTCH_MS || direction !== turn.direction;
        const travel = (alone ? 0 : turn.travel) + Math.abs(delta) * (e.deltaMode === 1 ? props.notch / 3 : e.deltaMode === 2 ? props.notch : 1);
        const pages = Math.max(alone ? 1 : 0, Math.floor(travel / props.notch));
        Object.assign(turn, { last: e.timeStamp, direction, travel: Math.max(0, travel - pages * props.notch) });
        for (let i = 0; i < pages; i++) props.onSwipe?.(direction);
        return;
      }
      if (!scroll.quiet) Object.assign(scroll, { dx: 0, turned: false, startedFit: fit });
      clearTimeout(scroll.quiet);
      scroll.quiet = window.setTimeout(() => (scroll.quiet = 0), WHEEL_QUIET_MS);
      if (!fit) {
        // A scroll that began as a page turn must not start panning the next photo.
        if (!scroll.turned) apply({ ...v, tx: v.tx - e.deltaX, ty: v.ty - e.deltaY }, true);
        return;
      }
      // While the photo fits, a sideways two-finger swipe turns the page, once per swipe.
      if (!scroll.startedFit || scroll.turned || Math.abs(e.deltaX) < Math.abs(e.deltaY)) return;
      scroll.dx += e.deltaX;
      if (Math.abs(scroll.dx) > WHEEL_SWIPE_DISTANCE) {
        scroll.turned = true;
        props.onSwipe?.(scroll.dx > 0 ? 1 : -1);
      }
    };
    // Safari/WKWebView report trackpad pinches as gesture events.
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      stopGlide();
      Object.assign(pinch, { on: true, base: live.current.view.scale, fromFit: live.current.fitMode });
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const g = e as unknown as { scale: number; clientX: number; clientY: number };
      if (pinch.fromFit && g.scale < 0.75 && onZoomOut.current) {
        pinch.fromFit = false;
        return onZoomOut.current();
      }
      const [x, y] = local(g);
      zoomAt(x, y, pinch.base * g.scale);
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      pinch.on = false;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGestureStart);
    el.addEventListener("gesturechange", onGestureChange);
    el.addEventListener("gestureend", onGestureEnd);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
      el.removeEventListener("gestureend", onGestureEnd);
    };
  }, [apply, zoomAt, props.wheel, props.notch, props.onSwipe]);

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef({
    startX: 0,
    startY: 0,
    moved: false,
    windowDrag: false,
    windowFrame: 0,
    /** A second finger took part: the gesture can no longer end as a swipe or a tap. */
    multi: false,
    loupe: null as View | null,
    /** Finger distance and midpoint of the previous pinch frame. */
    pinch: 0,
    mid: [0, 0],
    lastTap: 0,
    tapX: 0,
    tapY: 0,
    /** Speed of the current drag in px/ms, smoothed, for the glide after a flick. */
    vx: 0,
    vy: 0,
    movedAt: 0,
    glide: 0,
    /** Touch double taps are recognised here; the browser's `dblclick` is for mice only. */
    touching: false,
  });

  const stopGlide = () => {
    cancelAnimationFrame(gesture.current.glide);
    gesture.current.glide = 0;
  };
  useEffect(() => stopGlide, []);
  useEffect(() => () => cancelAnimationFrame(gesture.current.windowFrame), [props.windowDrag]);

  /** Lets a flicked photo coast to a stop. */
  const glide = () => {
    const g = gesture.current;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(48, now - last);
      last = now;
      const before = live.current.view;
      apply({ ...before, tx: before.tx + g.vx * dt, ty: before.ty + g.vy * dt }, true);
      const after = live.current.view;
      // An edge stops the motion along its axis.
      if (after.tx === before.tx) g.vx = 0;
      if (after.ty === before.ty) g.vy = 0;
      const decay = Math.exp(-dt / GLIDE_DECAY_MS);
      g.vx *= decay;
      g.vy *= decay;
      g.glide = Math.hypot(g.vx, g.vy) > GLIDE_MIN_SPEED ? requestAnimationFrame(tick) : 0;
    };
    g.glide = requestAnimationFrame(tick);
  };

  /** The zoom level for checking focus: one image pixel per screen pixel,
   * or at least a clear step in when the photo is small. */
  const closeScale = () => {
    const { dims: d, size: s, insets: ins } = live.current;
    const fit = d ? fitView(d, s, ins).scale : 1;
    return Math.max(1 / devicePixelRatio, fit * 2);
  };

  const localPoint = (e: React.PointerEvent | React.MouseEvent) => {
    const r = box.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  const onPointerDown = (e: React.PointerEvent) => {
    props.onActivate();
    const g = gesture.current;
    stopGlide();
    // The first finger down starts from a clean slate, even if an earlier
    // finger's release was never reported.
    if (e.isPrimary) pointers.current.clear();
    g.touching = e.pointerType !== "mouse";
    box.current?.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      g.startX = e.clientX;
      g.startY = e.clientY;
      g.moved = false;
      // Decide at mouse-down, so a pan crossing the top edge stays a pan.
      g.windowDrag = !!props.windowDrag && e.pointerType === "mouse" && e.button === 0 && (live.current.fitMode || e.clientY < WINDOW_DRAG_HEIGHT);
      g.multi = false;
      g.vx = g.vy = 0;
      g.movedAt = performance.now();
    }
    if (e.button === 2 && e.pointerType === "mouse") {
      // Hold the right button for a temporary close look.
      const [x, y] = localPoint(e);
      g.loupe = live.current.view;
      zoomAt(x, y, Math.max(1, live.current.view.scale * 1.500), false);
    }
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const r = box.current!.getBoundingClientRect();
      g.multi = true;
      g.windowDrag = false;
      g.pinch = Math.hypot(a.x - b.x, a.y - b.y);
      g.mid = [(a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top];
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const g = gesture.current;
    const { view: v, fitMode: fit } = live.current;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (Math.hypot(e.clientX - g.startX, e.clientY - g.startY) > 4) g.moved = true;
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const r = box.current!.getBoundingClientRect();
      const mid = [(a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top];
      const { dims: d, size: s, insets: ins } = live.current;
      if (g.pinch > 0 && d) {
        // The point that was between the fingers stays between them: zoom and drag in one step.
        const scale = Math.min(maxScale(), Math.max(fitView(d, s, ins).scale, v.scale * (dist / g.pinch)));
        const k = scale / v.scale;
        apply({ scale, tx: mid[0] - (g.mid[0] - v.tx) * k, ty: mid[1] - (g.mid[1] - v.ty) * k }, true);
      }
      g.pinch = dist;
      g.mid = mid;
      return;
    }
    if (pointers.current.size > 2) return;
    if (g.windowDrag) {
      if (!g.moved || !props.windowDrag) return;
      if (props.windowDrag === "position") {
        // After the click threshold AppKit may no longer accept a native
        // drag. Keep the original grab point under the mouse in screen points.
        const origin = new LogicalPosition(e.screenX - g.startX, e.screenY - g.startY);
        cancelAnimationFrame(g.windowFrame);
        g.windowFrame = requestAnimationFrame(() => {
          void getCurrentWindow().setPosition(origin).catch(() => {});
        });
      } else {
        // The system can consume the release. End our gesture before handoff.
        pointers.current.delete(e.pointerId);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
        void getCurrentWindow().startDragging().catch(() => {});
      }
      return;
    }
    const [dx, dy] = [e.clientX - prev.x, e.clientY - prev.y];
    const now = performance.now();
    const dt = Math.max(1, now - g.movedAt);
    g.movedAt = now;
    // Smooth the speed over the last few moves so one odd sample does not decide the glide.
    g.vx = g.vx * 0.5 + (dx / dt) * 0.5;
    g.vy = g.vy * 0.5 + (dy / dt) * 0.5;
    if (!fit) apply({ ...v, tx: v.tx + dx, ty: v.ty + dy }, !g.loupe);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const g = gesture.current;
    const wasSingle = pointers.current.size === 1;
    pointers.current.delete(e.pointerId);
    g.pinch = 0;
    if (g.loupe) {
      apply(g.loupe, false);
      g.loupe = null;
      return;
    }
    if (!wasSingle) return;
    if (g.multi) return;
    // A flick on a zoomed photo keeps moving for a moment (touch and pen; a mouse drag just stops).
    const flicked = performance.now() - g.movedAt < 60 && Math.hypot(g.vx, g.vy) > GLIDE_START_SPEED;
    if (!live.current.fitMode && e.pointerType !== "mouse" && g.moved && flicked) return glide();
    const [dx, dy] = [e.clientX - g.startX, e.clientY - g.startY];
    if (live.current.fitMode && e.pointerType !== "mouse" && Math.abs(dx) > SWIPE_DISTANCE && Math.abs(dx) > Math.abs(dy) * 1.500) {
      props.onSwipe?.(dx < 0 ? 1 : -1);
      return;
    }
    if (live.current.fitMode && e.pointerType !== "mouse" && Math.abs(dy) > SWIPE_DISTANCE && Math.abs(dy) > Math.abs(dx) * 1.500) {
      props.onSwipeV?.(dy < 0 ? 1 : -1);
      return;
    }
    if (!g.moved && e.pointerType !== "mouse") {
      const now = performance.now();
      const near = Math.hypot(e.clientX - g.tapX, e.clientY - g.tapY) < DOUBLE_TAP_SLOP;
      if (now - g.lastTap < DOUBLE_TAP_MS && near) {
        toggleAt(e);
        g.lastTap = 0;
      } else {
        g.lastTap = now;
        g.tapX = e.clientX;
        g.tapY = e.clientY;
      }
    }
  };

  const toggleAt = (e: React.PointerEvent | React.MouseEvent) => {
    const { dims: d, size: s, insets: ins, fitMode: fit } = live.current;
    if (!d) return;
    const [x, y] = localPoint(e);
    if (fit) zoomAt(x, y, closeScale());
    else apply(fitView(d, s, ins), true);
  };

  const onFullLoad = (e: React.SyntheticEvent<HTMLImageElement>, url: string) => {
    const img = e.currentTarget;
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    const photoId = item.id;
    const interim = isInterimPreview;
    const loadedEv = committedEv;
    const loadedCurve = committedCurve;
    const commit = () => {
      // Ignore if the user already moved to another photo or URL while decoding.
      if (live.current.id !== photoId || live.current.fullUrl !== url) return;
      setReadyUrl(url);
      onPicture(true);
      setSettledFull({ id: photoId, url, ev: loadedEv, curve: loadedCurve });
      // Keep true sensor dimensions intact while showing an interim mid-res embedded preview before zoom develops RAW.
      if (interim) return;
      const d = live.current.upright;
      // A developed RAW can differ slightly from the size the metadata promised.
      if (d && nw && (Math.abs(nw - d.w) > 2 || Math.abs(nh - d.h) > 2)) {
        const k = d.w / nw;
        const v = live.current.view;
        live.current.view = { ...v, scale: v.scale * k };
        setViewState(live.current.view);
        setDims({ w: nw, h: nh });
        report(live.current.view, live.current.fitMode);
      }
    };
    // Wait until the browser finishes decoding the multi-megapixel bitmap before swapping layers,
    // preventing a black flash when replacing the embedded preview with a 40-60MP developed RAW.
    if (typeof img.decode === "function") img.decode().then(commit, commit);
    else commit();
  };

  // Focus areas are recorded for the whole upright frame; turn them with the photo and move them into the crop.
  const afBoxes = useMemo(() => {
    let boxes = meta?.af?.boxes ?? null;
    if (!boxes) return boxes;
    if (turn) boxes = boxes.map((b) => turnRect(b, turn));
    if (angle && fullDims)
      boxes = boxes.map((b) => {
        const [cx, cy] = spin(b.x + b.w / 2, b.y + b.h / 2, angle, fullDims);
        return { ...b, x: cx - b.w / 2, y: cy - b.h / 2 };
      });
    if (!frame) return boxes;
    return boxes
      .map((b) => ({ ...b, x: (b.x - frame[0]) / frame[2], y: (b.y - frame[1]) / frame[3], w: b.w / frame[2], h: b.h / frame[3] }))
      .filter((b) => b.x + b.w / 2 > 0 && b.x + b.w / 2 < 1 && b.y + b.h / 2 > 0 && b.y + b.h / 2 < 1);
  }, [meta, turn, angle, fullDims, frame?.[0], frame?.[1], frame?.[2], frame?.[3]]);

  // The photo shows the scene turned the other way from the camera, then by however far it is straightened.
  const tilt = props.showLevel ? tiltOf(meta) : null;
  const levelShown = tilt === null ? null : { horizon: angle - tilt, pitch: meta?.level?.pitch ?? null };

  // Compute only the visual CSS delta between the desired live EV and the RAW EV already baked
  // into the currently painted image, so dragging feels instant and drops to 0 the frame Nikon SDK swaps in.
  const desiredEv = props.ev !== undefined && Number.isFinite(props.ev) ? props.ev : committedEv;
  const paintedEv = fullReady ? committedEv : prevFullUrl && settledFull ? settledFull.ev : 0;
  const cssEv = desiredEv - paintedEv;
  const ev = Math.abs(cssEv) > 0.001 ? cssEv : 0;
  // Photographic EV in sRGB (gamma ~2.2): 2^(ev / 2.2) shifts linear scene luminance by exact 2^ev stops.
  // Only set the CSS filter class when ev !== 0 so 0 EV keeps WKWebView's zero-overhead HDR/EDR path.
  const evStyle = ev ? ({ "--ev-gain": Math.pow(2, ev / 2.2).toFixed(4) } as React.CSSProperties) : undefined;

  return (
    <div
      ref={box}
      className={`pane ${props.active ? "active" : ""} ${props.dimmed ? "dimmed" : ""} ${ev ? "ev-preview" : ""} ${fitMode ? "" : "zoomed"} ${view.scale * devicePixelRatio > PIXELATED_FROM ? "pixels" : ""}`}
      style={evStyle}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onLostPointerCapture={onPointerUp}
      onDoubleClick={(e) => !gesture.current.touching && (props.onBack ? props.onBack() : toggleAt(e))}
      onContextMenu={(e) => e.preventDefault()}
    >
      {dims && fullDims && upright ? (
        <div
          className="canvas"
          style={{ width: dims.w, height: dims.h, transform: `translate3d(${view.tx}px, ${view.ty}px, 0) scale(${view.scale})`, ["--zoom" as string]: view.scale }}
        >
          <div
            className="canvas-full"
            style={{
              width: fullDims.w,
              height: fullDims.h,
              left: -(frame?.[0] ?? 0) * fullDims.w,
              top: -(frame?.[1] ?? 0) * fullDims.h,
              transform: angle ? `rotate(${angle}deg)` : undefined,
            }}
          >
          <div style={turnStyle(turn, upright)}>
          <img
            className={`tier ${fullSame ? "whole" : ""}`}
            style={!fullSame && fullReady ? { visibility: "hidden" } : undefined}
            src={screenUrl}
            alt=""
            draggable={false}
            decoding="async"
            onLoad={() => onPicture(true)}
            onError={() => onPicture(false)}
          />
          {prevFullUrl && !fullReady && (
            <img className="tier full ready" src={prevFullUrl} alt="" draggable={false} decoding="async" />
          )}
          {wantFull && !fullSame && (
            <img
              key={fullUrl}
              className={`tier full ${fullReady ? "ready" : ""}`}
              src={fullUrl}
              alt=""
              draggable={false}
              decoding="async"
              onLoad={(e) => onFullLoad(e, fullUrl)}
              onError={() => setFailedUrl(fullUrl)}
            />
          )}
          {curvePreview && <CurvePreview base={previewBase} curve={desiredCurve} />}
          {clipUrl && <img key={clipUrl} className="tier clip" src={clipUrl} alt="" draggable={false} decoding="async" />}
          </div>
          </div>
        </div>
      ) : (
        <img
          className="placeholder"
          src={imageUrl("thumb", item.id, item.mtime, 512)}
          alt=""
          draggable={false}
          style={turn ? { transform: `rotate(${turn * 90}deg)` } : undefined}
          onLoad={() => onPicture(true)}
          onError={() => onPicture(false)}
        />
      )}
      {dims && (
        <Overlay
          width={dims.w * view.scale}
          height={dims.h * view.scale}
          pixelWidth={dims.w}
          pixelHeight={dims.h}
          style={{ transform: `translate3d(${view.tx}px, ${view.ty}px, 0)` }}
          af={props.showAf ? afBoxes : null}
          guides={props.guides}
          flip={props.flip}
          crop={props.crop}
          angle={angle}
          cropRatio={props.cropRatio}
          onCrop={props.onCrop}
          level={levelShown}
        />
      )}
    </div>
  );
});
