import { useEffect, useRef, useState } from "react";
import type { AfBox } from "../lib/api";
import { fitCrop, moveCrop, resizeCrop } from "../lib/turn";

/** Crop rectangle in normalised image coordinates, and how far (degrees clockwise) the photo is straightened under it. */
export type Crop = { x: number; y: number; w: number; h: number; angle?: number };

/** Guide modes that have more than one orientation. */
export const ROTATABLE_GUIDES = [3, 5];
export const GUIDE_MODES = 7;

/** The crop shapes offered in the menu: "original" keeps the photo's own, "free" any. */
export const CROP_RATIOS = ["original", "1:1", "4:5", "3:4", "2:3", "9:16", "3:2", "16:9", "free"];

/** The pixel aspect ratio of a crop shape: 0 for the photo's own, null for any, else width over height. */
export function ratioOf(id: string): number | null {
  if (id === "original") return 0;
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(id);
  return m ? Number(m[1]) / Number(m[2]) : null;
}

/** A typed-in ratio as a crop shape ("16:9"): two numbers with ":", "x", "×", "/" or a space
 * between them, or one for so many to 1. Null for anything else or a shape too extreme to use. */
export function parseRatio(text: string): string | null {
  const parts = text.trim().split(/\s*[:x×*/：\s]\s*/i).filter(Boolean);
  if (parts.length < 1 || parts.length > 2 || parts.some((p) => !/^\d*\.?\d+$/.test(p))) return null;
  const [w, h] = [Number(parts[0]), Number(parts[1] ?? 1)];
  if (!(w > 0 && h > 0) || w / h > 20 || h / w > 20) return null;
  return `${w}:${h}`;
}

/** The same shape on its side; a free crop has none. */
export function swapRatio(id: string, imageW: number, imageH: number): string | null {
  if (id === "free") return null;
  if (id === "original") {
    const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
    const [w, h] = [Math.round(imageW), Math.round(imageH)];
    const d = gcd(w, h) || 1;
    return `${h / d}:${w / d}`;
  }
  const [w, h] = id.split(":");
  return `${h}:${w}`;
}

/** Largest centred crop with the given pixel aspect ratio. */
export function centeredCrop(imageW: number, imageH: number, ratio: number | null): Crop {
  if (!ratio) return ratio === null ? { x: 0.08, y: 0.08, w: 0.84, h: 0.84 } : { x: 0, y: 0, w: 1, h: 1 };
  const imageRatio = imageW / imageH;
  const w = ratio >= imageRatio ? 1 : ratio / imageRatio;
  const h = ratio >= imageRatio ? imageRatio / ratio : 1;
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

const PHI = (1 + Math.sqrt(5)) / 2;
const MIN_CROP = 0.06;
/** Smallest side of a drawn focus area, in screen pixels. */
const MIN_AF_SIZE = 14;

/** Golden spiral inside a PHI x 1 rectangle, as quarter arcs through shrinking squares. */
function spiralPath(): string {
  let [x, y, w, h] = [0, 0, PHI, 1];
  let d = `M${x} ${y + h}`;
  for (let i = 0; i < 9; i++) {
    const side = i % 2 === 0 ? h : w;
    let end: [number, number];
    switch (i % 4) {
      case 0:
        end = [x + h, y];
        x += h;
        w -= h;
        break;
      case 1:
        end = [x + w, y + w];
        y += w;
        h -= w;
        break;
      case 2:
        end = [x + w - h, y + h];
        w -= h;
        break;
      default:
        end = [x, y + h - w];
        h -= w;
    }
    d += ` A${side} ${side} 0 0 1 ${end[0]} ${end[1]}`;
  }
  return d;
}
const SPIRAL = spiralPath();

function Guides(props: { mode: number; flip: number; x: number; y: number; w: number; h: number }) {
  const { mode, x, y, w, h } = props;
  const line = (x1: number, y1: number, x2: number, y2: number, key: string) => (
    <line key={key} x1={x + x1 * w} y1={y + y1 * h} x2={x + x2 * w} y2={y + y2 * h} />
  );
  let shapes: React.ReactNode = null;
  if (mode === 1 || mode === 2) {
    const a = mode === 1 ? 1 / 3 : 1 - 1 / PHI;
    shapes = [line(a, 0, a, 1, "v1"), line(1 - a, 0, 1 - a, 1, "v2"), line(0, a, 1, a, "h1"), line(0, 1 - a, 1, 1 - a, "h2")];
  } else if (mode === 3) {
    const fx = props.flip === 1 || props.flip === 2;
    const fy = props.flip >= 2;
    const sx = (fx ? -w : w) / PHI;
    const sy = fy ? -h : h;
    shapes = <path d={SPIRAL} transform={`matrix(${sx} 0 0 ${sy} ${fx ? x + w : x} ${fy ? y + h : y})`} />;
  } else if (mode === 4) {
    shapes = [line(0, 0, 1, 1, "d1"), line(1, 0, 0, 1, "d2")];
  } else if (mode === 5) {
    // Golden triangle: one diagonal plus a perpendicular from each other corner.
    const rising = props.flip % 2 === 0;
    const [a, b] = rising ? [[0, h], [w, 0]] : [[0, 0], [w, h]];
    const corners = rising ? [[0, 0], [w, h]] : [[w, 0], [0, h]];
    const len2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
    const px = (p: number[], key: string, q: number[]) => <line key={key} x1={x + p[0]} y1={y + p[1]} x2={x + q[0]} y2={y + q[1]} />;
    shapes = [
      px(a, "diag", b),
      ...corners.map((c, i) => {
        const t = ((c[0] - a[0]) * (b[0] - a[0]) + (c[1] - a[1]) * (b[1] - a[1])) / len2;
        return px(c, `p${i}`, [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
      }),
    ];
  } else if (mode === 6) {
    shapes = [line(0.5, 0, 0.5, 1, "cv"), line(0, 0.5, 1, 0.5, "ch")];
  }
  return (
    <>
      <g className="guide shadow">{shapes}</g>
      <g className="guide">{shapes}</g>
    </>
  );
}

/** Where the true horizon runs, drawn through the middle of what is shown, against marks of
 * the frame's own level. It turns green once the photo is straightened to it. The figures sit
 * by the right-hand mark, clear of a focus area in the middle. */
function Level(props: { horizon: number; pitch: number | null; x: number; y: number; w: number; h: number }) {
  const { horizon, pitch, x, y, w, h } = props;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const r = Math.max(40, Math.min(w, h) * 0.3);
  const tick = Math.min(28, r / 3);
  const flat = Math.abs(horizon) < 0.25;
  const label = `${Math.abs(horizon).toFixed(1)}°${pitch == null ? "" : `   ${pitch >= 0 ? "▲" : "▼"} ${Math.abs(pitch).toFixed(1)}°`}`;
  const shapes = (
    <>
      <line x1={cx - r - 8 - tick} y1={cy} x2={cx - r - 8} y2={cy} />
      <line x1={cx + r + 8} y1={cy} x2={cx + r + 8 + tick} y2={cy} />
      <line x1={cx - r} y1={cy} x2={cx + r} y2={cy} transform={`rotate(${horizon} ${cx} ${cy})`} />
      <circle cx={cx} cy={cy} r={3} />
    </>
  );
  return (
    <g className={`level ${flat ? "flat" : ""}`}>
      <g className="shadow">{shapes}</g>
      <g>{shapes}</g>
      <text x={cx + r + 8 + tick} y={cy - 10} textAnchor="end" fontSize={12}>
        {label}
      </text>
    </g>
  );
}
type Props = {
  /** Size of the photo on screen, in CSS pixels. The overlay is drawn in
   * screen space so lines keep their width at any zoom level. */
  width: number;
  height: number;
  /** Size of the photo in image pixels, for the crop read-out. */
  pixelWidth: number;
  pixelHeight: number;
  af: AfBox[] | null;
  guides: number;
  flip: number;
  crop: Crop | null;
  /** The photo is straightened by this many degrees: the crop stays on it. */
  angle: number;
  cropRatio: number | null;
  onCrop: (crop: Crop) => void;
  /** Degrees clockwise the true horizon runs on screen, and the camera's pitch; null hides the level. */
  level?: { horizon: number; pitch: number | null } | null;
  style?: React.CSSProperties;
};

export function Overlay(props: Props) {
  const { width: W, height: H } = props;
  const drag = useRef<{ kind: string; startX: number; startY: number; base: Crop; at: Crop; frame: number } | null>(null);
  // While a drag lasts the crop lives here, drawn at most once a frame, and goes up to the viewer
  // when it ends: the viewer and everything in it are not drawn again on every pointer move.
  const [dragged, setDragged] = useState<Crop | null>(null);
  const crop = dragged ?? props.crop;
  useEffect(() => () => cancelAnimationFrame(drag.current?.frame ?? 0), []);

  const begin = (kind: string) => (e: React.PointerEvent) => {
    if (!crop || e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    // From a crop that fits, so the drag has somewhere to start from.
    const base = fitCrop(crop, props.angle, { w: W, h: H });
    drag.current = { kind, startX: e.clientX, startY: e.clientY, base, at: base, frame: 0 };
  };
  const show = (next: Crop) => {
    const d = drag.current;
    if (!d) return;
    d.at = next;
    if (!d.frame) d.frame = requestAnimationFrame(() => {
      if (drag.current !== d) return;
      d.frame = 0;
      setDragged(d.at);
    });
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    const dx = (e.clientX - d.startX) / W;
    const dy = (e.clientY - d.startY) / H;
    const b = d.base;
    const size = { w: W, h: H };
    // Where the pointer asks for, worked out afresh from where the drag began, so going on past
    // an edge holds the crop there and never pulls it back.
    if (d.kind === "move") {
      show(moveCrop(b, b.x + dx, b.y + dy, props.angle, size));
      return;
    }
    // Resize from a corner; the opposite corner stays put.
    const left = d.kind.includes("w");
    const top = d.kind.includes("n");
    const anchor: [number, number] = [left ? b.x + b.w : b.x, top ? b.y + b.h : b.y];
    const to: [number, number] = [(left ? b.x : b.x + b.w) + dx, (top ? b.y : b.y + b.h) + dy];
    const ratio = props.cropRatio === 0 ? W / H : props.cropRatio;
    // Normalised aspect: pixel ratio adjusted for the image's own shape.
    const next = resizeCrop(b, anchor, to, [left ? -1 : 1, top ? -1 : 1], ratio ? ratio / (W / H) : null, Math.min(MIN_CROP, b.w, b.h), props.angle, size);
    if (next) show(next);
  };
  const end = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    cancelAnimationFrame(d.frame);
    drag.current = null;
    if (d.at !== d.base) props.onCrop(d.at);
    setDragged(null);
  };

  const region = crop ? { x: crop.x * W, y: crop.y * H, w: crop.w * W, h: crop.h * H } : { x: 0, y: 0, w: W, h: H };
  const handle = 11;
  const corners: [string, number, number][] = crop
    ? [
        ["nw", region.x, region.y],
        ["ne", region.x + region.w, region.y],
        ["sw", region.x, region.y + region.h],
        ["se", region.x + region.w, region.y + region.h],
      ]
    : [];

  return (
    <svg className="overlay" viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={props.style}>
      {crop && (
        <path className="crop-mask" fillRule="evenodd" d={`M0 0H${W}V${H}H0Z M${region.x} ${region.y}h${region.w}v${region.h}h${-region.w}Z`} />
      )}
      {props.guides > 0 && <Guides mode={props.guides} flip={props.flip} {...region} />}
      {props.level && <Level {...props.level} {...region} />}
      {props.af?.map((b, i) => {
        // Small areas (pinpoint AF, or any area on a zoomed-out photo) are
        // drawn at a minimum size around their centre so they stay visible.
        const w = Math.max(b.w * W, MIN_AF_SIZE);
        const h = Math.max(b.h * H, MIN_AF_SIZE);
        const x = (b.x + b.w / 2) * W - w / 2;
        const y = (b.y + b.h / 2) * H - h / 2;
        return (
          <g key={i} className={`af ${b.focused ? "focused" : ""}`}>
            <rect className="shadow" x={x} y={y} width={w} height={h} rx={2} />
            <rect x={x} y={y} width={w} height={h} rx={2} />
          </g>
        );
      })}
      {crop && (
        <g className="crop" onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
          <rect className="crop-body" x={region.x} y={region.y} width={region.w} height={region.h} onPointerDown={begin("move")} />
          <rect className="crop-frame" x={region.x} y={region.y} width={region.w} height={region.h} />
          {corners.map(([id, cx, cy]) => (
            <rect key={id} className={`crop-handle ${id}`} x={cx - handle} y={cy - handle} width={handle * 2} height={handle * 2} rx={handle / 2.500} onPointerDown={begin(id)} />
          ))}
          <text className="crop-label" x={region.x + 8} y={region.y + 18} fontSize={12}>
            {Math.round(crop.w * props.pixelWidth)} × {Math.round(crop.h * props.pixelHeight)}
          </text>
        </g>
      )}
    </svg>
  );
}
