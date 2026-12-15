/** Turning photos by quarter turns, and straightening them by small angles, on screen.
 * Pictures always arrive upright (as the camera says), so what the user set while culling
 * is put on them here, with CSS: nothing is rendered again to turn a photo. */

export type Size = { w: number; h: number };
export type Rect = { x: number; y: number; w: number; h: number };

/** Quarter turns clockwise, 0 to 3, from any whole number. */
export const quarter = (turn: number) => ((Math.round(turn) % 4) + 4) % 4;

/** The size of a picture of `size` once turned. */
export function turnedSize<T extends Size>(size: T, turn: number): T {
  return quarter(turn) % 2 ? { ...size, w: size.h, h: size.w } : size;
}

/** A normalised point of the upright picture, in the turned one. */
export function turnPoint(x: number, y: number, turn: number): [number, number] {
  switch (quarter(turn)) {
    case 1:
      return [1 - y, x];
    case 2:
      return [1 - x, 1 - y];
    case 3:
      return [y, 1 - x];
    default:
      return [x, y];
  }
}

/** A normalised rectangle of the upright picture, in the turned one. */
export function turnRect<T extends Rect>(r: T, turn: number): T {
  switch (quarter(turn)) {
    case 1:
      return { ...r, x: 1 - r.y - r.h, y: r.x, w: r.h, h: r.w };
    case 2:
      return { ...r, x: 1 - r.x - r.w, y: 1 - r.y - r.h };
    case 3:
      return { ...r, x: r.y, y: 1 - r.x - r.w, w: r.h, h: r.w };
    default:
      return r;
  }
}

/** Style for an element of the upright picture's size that fills a box of the turned size,
 * from that box's top left corner. */
export function turnStyle(turn: number, upright: Size): React.CSSProperties {
  const q = quarter(turn);
  const shift = [`0, 0`, `${upright.h}px, 0`, `${upright.w}px, ${upright.h}px`, `0, ${upright.w}px`][q];
  return { position: "absolute", left: 0, top: 0, width: upright.w, height: upright.h, transformOrigin: "0 0", transform: q ? `translate(${shift}) rotate(${q * 90}deg)` : undefined };
}

/** Where a normalised point of a picture of `size` goes when the picture is straightened by
 * `angle` degrees (clockwise) about its centre. */
export function spin(x: number, y: number, angle: number, size: Size): [number, number] {
  if (!angle) return [x, y];
  const a = (angle * Math.PI) / 180;
  const [dx, dy] = [(x - 0.5) * size.w, (y - 0.5) * size.h];
  return [0.5 + (dx * Math.cos(a) - dy * Math.sin(a)) / size.w, 0.5 + (dx * Math.sin(a) + dy * Math.cos(a)) / size.h];
}

/** Whether a normalised crop lies wholly on a picture of `size` straightened by `angle`: a
 * crop never takes in the empty corners the turn leaves. */
export function cropFits(c: Rect, angle: number, size: Size): boolean {
  const e = 1e-6;
  if (c.x < -e || c.y < -e || c.x + c.w > 1 + e || c.y + c.h > 1 + e) return false;
  if (!angle) return true;
  const corners: [number, number][] = [
    [c.x, c.y],
    [c.x + c.w, c.y],
    [c.x, c.y + c.h],
    [c.x + c.w, c.y + c.h],
  ];
  // A corner of the crop is on the picture when turning it back lands inside the picture.
  return corners.every(([x, y]) => {
    const [u, v] = spin(x, y, -angle, size);
    return u > -e && u < 1 + e && v > -e && v < 1 + e;
  });
}

/** Shrink about the crop's centre as the photo turns. Once the crop would be too small,
 * slide its centre just enough to stay on the photo, so it never snaps to the middle. */
export function fitCrop<T extends Rect>(c: T, angle: number, size: Size): T {
  if (cropFits(c, angle, size)) return c;
  const [cx, cy] = [c.x + c.w / 2, c.y + c.h / 2];
  const edges = bounds(angle, size);
  // Along each edge's normal, the farthest corner is this far from the crop centre.
  // Its clearance gives the largest scale at that centre and at the photo's centre.
  const reach = ({ ax, ay }: Edge) => (Math.abs(ax) * c.w + Math.abs(ay) * c.h) / 2;
  let own = 1, middle = 1;
  for (const edge of edges) {
    const { ax, ay, b } = edge;
    const r = reach(edge);
    own = Math.min(own, (b - ax * cx - ay * cy) / r);
    middle = Math.min(middle, (b - (ax + ay) / 2) / r);
  }
  const k = Math.max(own, middle * 0.6);
  const centres = edges.map((e) => ({ ...e, b: e.b - k * reach(e) }));
  const [x, y] = nearest(cx, cy, centres, size) ?? [0.5, 0.5];
  return { ...c, x: x - c.w * k / 2, y: y - c.h * k / 2, w: c.w * k, h: c.h * k };
}

/** A half-plane `ax * x + ay * y <= b` on a normalised point. */
type Edge = { ax: number; ay: number; b: number };

/** Where a normalised point may lie on a picture of `size` straightened by `angle`: inside
 * the frame and inside the turned picture, as half-planes (`spin` back is affine in the point). */
function bounds(angle: number, size: Size): Edge[] {
  const edges: Edge[] = [
    { ax: -1, ay: 0, b: 0 },
    { ax: 1, ay: 0, b: 1 },
    { ax: 0, ay: -1, b: 0 },
    { ax: 0, ay: 1, b: 1 },
  ];
  if (!angle) return edges;
  const a = (-angle * Math.PI) / 180;
  const [cos, sin, k] = [Math.cos(a), Math.sin(a), size.h / size.w];
  // u = ux * x + uy * y + u0 and v likewise, each to stay within 0..1.
  const uv: [number, number, number][] = [
    [cos, -k * sin, 0.5 - 0.5 * cos + 0.5 * k * sin],
    [sin / k, cos, 0.5 - (0.5 * sin) / k - 0.5 * cos],
  ];
  for (const [ux, uy, u0] of uv) edges.push({ ax: ux, ay: uy, b: 1 - u0 }, { ax: -ux, ay: -uy, b: u0 });
  return edges;
}

/** The edges for a corner of the crop at `(mx * x + cx, my * y + cy)` of a point `(x, y)` being solved for;
 * null when the corner cannot be on the picture whatever the point. */
function cornerEdges(edges: Edge[], mx: number, my: number, cx: number, cy: number): Edge[] | null {
  const out: Edge[] = [];
  for (const e of edges) {
    const [ax, ay, b] = [e.ax * mx, e.ay * my, e.b - e.ax * cx - e.ay * cy];
    if (Math.abs(ax) < 1e-12 && Math.abs(ay) < 1e-12) {
      if (b < -1e-9) return null;
    } else out.push({ ax, ay, b });
  }
  return out;
}

/** The point inside every edge nearest to `(x, y)` on screen (normalised points are scaled by
 * `size`), or null when there is none. The region is convex, so the answer is the point itself,
 * its foot on one edge, or where two edges meet. */
function nearest(x: number, y: number, edges: Edge[], size: Size): [number, number] | null {
  // In screen pixels, each edge scaled to unit length so a distance from it is in pixels.
  const lines = edges.map((e) => {
    const [ax, ay] = [e.ax / size.w, e.ay / size.h];
    const n = Math.hypot(ax, ay);
    return { ax: ax / n, ay: ay / n, b: e.b / n };
  });
  const inside = (px: number, py: number) => lines.every((l) => l.ax * px + l.ay * py <= l.b + 1e-7);
  const [tx, ty] = [x * size.w, y * size.h];
  if (inside(tx, ty)) return [x, y];
  let best: [number, number] | null = null;
  let bestD = Infinity;
  const consider = (px: number, py: number) => {
    const d = (px - tx) ** 2 + (py - ty) ** 2;
    if (d < bestD && inside(px, py)) [best, bestD] = [[px / size.w, py / size.h], d];
  };
  for (const l of lines) {
    const over = l.ax * tx + l.ay * ty - l.b;
    if (over > 0) consider(tx - over * l.ax, ty - over * l.ay);
  }
  for (let i = 0; i < lines.length; i++)
    for (let j = i + 1; j < lines.length; j++) {
      const [p, q] = [lines[i], lines[j]];
      const det = p.ax * q.ay - p.ay * q.ax;
      if (Math.abs(det) < 1e-9) continue;
      consider((p.b * q.ay - p.ay * q.b) / det, (p.ax * q.b - p.b * q.ax) / det);
    }
  return best;
}

/** The crop `c` with its top left corner as near to `(x, y)` as it can be while it fits a picture
 * straightened by `angle`: it slides along an edge it runs into, slanted or not. */
export function moveCrop<T extends Rect>(c: T, x: number, y: number, angle: number, size: Size): T {
  const all = bounds(angle, size);
  const edges: Edge[] = [];
  for (const [ox, oy] of [[0, 0], [c.w, 0], [0, c.h], [c.w, c.h]]) edges.push(...(cornerEdges(all, 1, 1, ox, oy) ?? []));
  const p = nearest(x, y, edges, size);
  return p ? { ...c, x: p[0], y: p[1] } : c;
}

/** The crop drawn from the corner `anchor`, which stays put, towards `to` in the direction
 * `dir` (each -1 or 1), as near to `to` as it can reach while it fits a picture straightened by
 * `angle`. With `ratio` (width over height in normalised units) it keeps that shape. Sides stay
 * at least `min`. Null when not even the smallest crop fits there. */
export function resizeCrop<T extends Rect>(c: T, anchor: [number, number], to: [number, number], dir: [number, number], ratio: number | null, min: number, angle: number, size: Size): T | null {
  const all = bounds(angle, size);
  const [ax, ay] = anchor;
  const [dx, dy] = dir;
  const rect = (qx: number, qy: number): T => ({ ...c, x: Math.min(ax, qx), y: Math.min(ay, qy), w: Math.abs(qx - ax), h: Math.abs(qy - ay) });
  if (ratio) {
    // The far corner runs along the diagonal: anchor + s * (dx * ratio, dy).
    const [ex, ey] = [dx * ratio, dy];
    let [lo, hi] = [Math.max(min, min / ratio), Infinity];
    const floor = lo;
    for (const [mx, my] of [[1, 1], [0, 1], [1, 0]]) {
      for (const e of all) {
        const coef = e.ax * ex * mx + e.ay * ey * my;
        const rhs = e.b - e.ax * ax - e.ay * ay;
        if (coef > 1e-12) hi = Math.min(hi, rhs / coef);
        else if (coef < -1e-12) lo = Math.max(lo, rhs / coef);
        else if (rhs < -1e-9) return null;
      }
    }
    if (hi < lo || hi < floor) return null;
    // The pointer's foot on the diagonal, on screen.
    const [wx, wy] = [ex * size.w, ey * size.h];
    const want = ((to[0] - ax) * size.w * wx + (to[1] - ay) * size.h * wy) / (wx * wx + wy * wy);
    const s = Math.min(hi, Math.max(lo, want));
    return rect(ax + s * ex, ay + s * ey);
  }
  const edges: Edge[] = [
    // The far corner stays at least `min` from the anchor on its own side.
    { ax: -dx, ay: 0, b: -dx * ax - min },
    { ax: 0, ay: -dy, b: -dy * ay - min },
  ];
  for (const [mx, my, cx, cy] of [[1, 1, 0, 0], [0, 1, ax, 0], [1, 0, 0, ay], [0, 0, ax, ay]]) {
    const more = cornerEdges(all, mx, my, cx, cy);
    if (!more) return null;
    edges.push(...more);
  }
  const q = nearest(to[0], to[1], edges, size);
  return q && rect(q[0], q[1]);
}
