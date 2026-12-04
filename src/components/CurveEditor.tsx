import { useMemo, useRef, useState } from "react";
import { MAX_POINTS, curveTable, type Point } from "../lib/curve";

const SIZE = 255;
/** Room around the square, so the points at its edges are whole. */
const PAD = 6;
/** How near (in levels) a press has to be to a point to take it. */
const GRAB = 12;
/** A point between the ends dragged this far out of the square goes. */
const DROP = 24;

/** The square a tone curve is drawn in: a press on the curve adds a point there, a point is dragged to move
 * it, and a double click or dragging it out of the square takes it off. \`onChange\` gets every step of a drag
 * (\`done\` false) and the curve as it was let go (\`done\` true). */
export function CurveEditor({ points, label, onChange }: { points: Point[]; label: string; onChange: (points: Point[], done: boolean) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ index: number; points: Point[]; dropped: boolean; dx: number; dy: number } | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const table = useMemo(() => curveTable(points), [points]);
  const path = useMemo(() => Array.from(table, (y, x) => `${x ? "L" : "M"}${x} ${(SIZE - y).toFixed(2)}`).join(""), [table]);

  const at = (e: React.PointerEvent | React.MouseEvent): Point => {
    const r = svg.current!.getBoundingClientRect();
    const span = SIZE + 2 * PAD;
    return [((e.clientX - r.left) / r.width) * span - PAD, SIZE + PAD - ((e.clientY - r.top) / r.height) * span];
  };
  const nearest = (p: Point) => {
    let best = -1;
    let dist = GRAB;
    points.forEach((q, i) => {
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d <= dist) [best, dist] = [i, d];
    });
    return best;
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const p = at(e);
    let index = nearest(p);
    let next = points;
    if (index < 0) {
      const x = Math.round(Math.min(SIZE, Math.max(0, p[0])));
      if (points.length >= MAX_POINTS || points.some((q) => q[0] === x)) return;
      // A new point starts on the curve, where it was pressed.
      next = [...points, [x, Math.round(table[x])] as Point].sort((a, b) => a[0] - b[0]);
      index = next.findIndex((q) => q[0] === x);
      onChange(next, false);
    }
    svg.current!.setPointerCapture(e.pointerId);
    drag.current = { index, points: next, dropped: false, dx: next[index][0] - p[0], dy: next[index][1] - p[1] };
    setActive(index);
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    const [px, py] = at(e);
    const [x, y] = [px + d.dx, py + d.dy];
    const i = d.index;
    const inner = i > 0 && i < d.points.length - 1;
    const lo = i > 0 ? d.points[i - 1][0] + 1 : 0;
    const hi = i < d.points.length - 1 ? d.points[i + 1][0] - 1 : SIZE;
    d.dropped = inner && (y < -DROP || y > SIZE + DROP || x < lo - DROP || x > hi + DROP);
    const moved: Point = [Math.round(Math.min(hi, Math.max(lo, x))), Math.round(Math.min(SIZE, Math.max(0, y)))];
    const next = d.points.map((q, j) => (j === i ? moved : q));
    d.points = next;
    onChange(d.dropped ? next.filter((_, j) => j !== i) : next, false);
  };

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    drag.current = null;
    setActive(null);
    onChange(d.dropped ? d.points.filter((_, j) => j !== d.index) : d.points, true);
  };

  const onDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    e.stopPropagation();
    const i = nearest(at(e));
    if (i > 0 && i < points.length - 1) onChange(points.filter((_, j) => j !== i), true);
  };

  const quarters = [SIZE / 4, SIZE / 2, (SIZE * 3) / 4];
  return (
    <svg
      ref={svg}
      className="curve-editor"
      viewBox={`${-PAD} ${-PAD} ${SIZE + 2 * PAD} ${SIZE + 2 * PAD}`}
      role="img"
      aria-label={label}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
    >
      <rect className="curve-bed" x={0} y={0} width={SIZE} height={SIZE} />
      {quarters.map((q) => (
        <path key={q} className="curve-grid" d={`M${q} 0V${SIZE}M0 ${q}H${SIZE}`} />
      ))}
      <path className="curve-diagonal" d={`M0 ${SIZE}L${SIZE} 0`} />
      <path className="curve-line" d={path} />
      {points.map(([x, y], i) => (
        <circle key={i} className={`curve-point ${active === i ? "active" : ""}`} cx={x} cy={SIZE - y} r={active === i ? 6 : 4.5} />
      ))}
    </svg>
  );
}
