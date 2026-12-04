/** Tone curves as `curve.rs` has them: up to [MAX_POINTS] points (input, output) on a 0-255 square, joined by
 * a natural cubic spline and flat beyond the ends, moving each pixel's brightness (Rec. 601 luma). Saved and sent
 * as `x,y,x,y,…`. */

export type Point = [number, number];

export const MAX_POINTS = 20;
export const LINEAR: Point[] = [
  [0, 0],
  [255, 255],
];

/** Lightroom's own contrast curves. */
export const CURVE_PRESETS: { id: "linear" | "medium" | "strong"; points: Point[] }[] = [
  { id: "linear", points: LINEAR },
  { id: "medium", points: [[0, 0], [32, 22], [64, 56], [128, 128], [192, 196], [255, 255]] },
  { id: "strong", points: [[0, 0], [32, 16], [64, 50], [128, 128], [192, 202], [255, 255]] },
];

/** Points sorted by input, whole numbers in 0-255, the first of any with the same input kept; null for too few or too many. */
export function cleanPoints(points: Point[]): Point[] | null {
  const byX = [...points]
    .map(([x, y]) => [Math.round(Math.min(255, Math.max(0, x))), Math.round(Math.min(255, Math.max(0, y)))] as Point)
    .sort((a, b) => a[0] - b[0])
    .filter((p, i, all) => i === 0 || p[0] !== all[i - 1][0]);
  return byX.length >= 2 && byX.length <= MAX_POINTS ? byX : null;
}

export function parseCurve(s: string | null | undefined): Point[] | null {
  if (!s) return null;
  const n = s.split(",").map((v) => Number(v.trim()));
  if (n.length % 2 || n.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) return null;
  const points: Point[] = [];
  for (let i = 0; i < n.length; i += 2) points.push([n[i], n[i + 1]]);
  return cleanPoints(points);
}

export const encodeCurve = (points: Point[]) => points.map((p) => `${p[0]},${p[1]}`).join(",");

export const isLinear = (points: Point[]) => points[0][0] === 0 && points[0][1] === 0 && points[points.length - 1][0] === 255 && points[points.length - 1][1] === 255 && points.every((p) => p[0] === p[1]);

/** The curve at every level 0-255. */
export function curveTable(points: Point[]): Float32Array {
  const n = points.length;
  const x = points.map((p) => p[0]);
  const y = points.map((p) => p[1]);
  // Second derivatives of the natural spline (zero at both ends).
  const m = new Array<number>(n).fill(0);
  if (n >= 3) {
    const h = x.slice(1).map((v, i) => v - x[i]);
    const diag = new Array<number>(n).fill(0);
    const rhs = new Array<number>(n).fill(0);
    for (let i = 1; i < n - 1; i++) {
      diag[i] = 2 * (h[i - 1] + h[i]);
      rhs[i] = 6 * ((y[i + 1] - y[i]) / h[i] - (y[i] - y[i - 1]) / h[i - 1]);
    }
    for (let i = 2; i < n - 1; i++) {
      const k = h[i - 1] / diag[i - 1];
      diag[i] -= k * h[i - 1];
      rhs[i] -= k * rhs[i - 1];
    }
    for (let i = n - 2; i >= 1; i--) m[i] = (rhs[i] - h[i] * m[i + 1]) / diag[i];
  }
  const table = new Float32Array(256);
  let i = 0;
  for (let v = 0; v < 256; v++) {
    if (v <= x[0]) table[v] = y[0];
    else if (v >= x[n - 1]) table[v] = y[n - 1];
    else {
      while (x[i + 1] < v) i++;
      const hh = x[i + 1] - x[i];
      const a = x[i + 1] - v;
      const b = v - x[i];
      const f = (m[i] * a ** 3) / (6 * hh) + (m[i + 1] * b ** 3) / (6 * hh) + ((y[i] - (m[i] * hh * hh) / 6) * a) / hh + ((y[i + 1] - (m[i + 1] * hh * hh) / 6) * b) / hh;
      table[v] = Math.min(255, Math.max(0, f));
    }
  }
  return table;
}

/** Puts the curve on RGBA pixels as `Curve::apply` does: each pixel's luma through the curve, the change added to every channel. */
export function applyCurve(data: Uint8ClampedArray, points: Point[]) {
  const t = curveTable(points);
  // Shifts at 1/16 of a level, so the loop below does no division.
  const steps = 16;
  const shift = new Float32Array(255 * steps + 1);
  for (let k = 0; k < shift.length; k++) {
    const yv = k / steps;
    const j = Math.min(254, Math.floor(yv));
    shift[k] = t[j] + (t[j + 1] - t[j]) * (yv - j) - yv;
  }
  for (let p = 0; p < data.length; p += 4) {
    const luma = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    const s = shift[(luma * steps + 0.5) | 0];
    data[p] += s;
    data[p + 1] += s;
    data[p + 2] += s;
  }
}
