import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { imageUrl, type Item } from "../lib/api";
import { useT } from "../lib/i18n";
import { flagOf, turnOf, useStore } from "../lib/store";
import { tipProps } from "../ui/controls";

const THUMB_EDGE = 256;
const ITEM_W = 54;
const GAP = 5;
const PITCH = ITEM_W + GAP;
const OVERSCAN = 6;

type Props = {
  items: Item[];
  current: string;
  /** Photo id -> numbers of the compare panes showing it. */
  marks?: Record<string, number[]>;
  onChoose: (index: number) => void;
};

/** Horizontal thumbnail ribbon of the folder in the viewer, virtualized for large folders. */
export function Filmstrip({ items, current, marks, onChoose }: Props) {
  const t = useT();
  const flags = useStore((s) => s.flags);
  const ratings = useStore((s) => s.ratings);
  const turns = useStore((s) => s.turns);
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ left: 0, width: 900 });
  const activeIndex = items.findIndex((it) => it.id === current);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setView((v) => (v.width === el.clientWidth && v.left === el.scrollLeft ? v : { left: el.scrollLeft, width: el.clientWidth }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [items.length]);

  // Keep the active frame smoothly centered when navigating.
  useEffect(() => {
    const el = scroller.current;
    if (!el || activeIndex < 0) return;
    const center = activeIndex * PITCH + ITEM_W / 2 - el.clientWidth / 2;
    const target = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, center));
    if (Math.abs(el.scrollLeft - target) > el.clientWidth * 0.35) {
      el.scrollTo({ left: target, behavior: "smooth" });
    } else if (activeIndex * PITCH < el.scrollLeft + 12 || (activeIndex + 1) * PITCH > el.scrollLeft + el.clientWidth - 12) {
      el.scrollTo({ left: target, behavior: "smooth" });
    }
  }, [activeIndex, items.length]);

  const totalW = Math.max(0, items.length * PITCH - GAP);
  const first = Math.max(0, Math.floor(view.left / PITCH) - OVERSCAN);
  const last = Math.min(items.length, Math.ceil((view.left + view.width) / PITCH) + OVERSCAN);
  const visible = items.slice(first, last);
  const fadeLeft = view.left > 4;
  const fadeRight = totalW - view.width - view.left > 4;

  return (
    <div className="filmstrip glass" role="listbox" aria-label={t.filmstrip}>
      <div
        className={`filmstrip-scroller ${fadeLeft ? "fade-left" : ""} ${fadeRight ? "fade-right" : ""}`}
        ref={scroller}
        onScroll={(e) => setView({ left: e.currentTarget.scrollLeft, width: e.currentTarget.clientWidth })}
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            e.currentTarget.scrollLeft += e.deltaY;
            e.preventDefault();
          }
        }}
      >
        <div className="filmstrip-track" style={{ width: totalW }}>
          {visible.map((f, k) => {
            const idx = first + k;
            const flag = flagOf(flags, f);
            const turn = turnOf(turns, f);
            const rating = ratings[f.id] || 0;
            const active = f.id === current;
            return (
              <button
                key={f.id}
                role="option"
                aria-selected={active}
                aria-label={f.name}
                {...tipProps(f.name)}
                className={`filmstrip-item ${active ? "on" : ""} ${flag === -1 ? "rejected" : ""} ${turn ? "turned" : ""} ${turn % 2 ? "quarter" : ""}`}
                style={{ left: idx * PITCH, ...(turn ? ({ "--turn": `${turn * 90}deg` } as React.CSSProperties) : undefined) }}
                onClick={() => onChoose(idx)}
              >
                <img src={imageUrl("thumb", f.id, f.mtime, THUMB_EDGE)} alt="" loading="lazy" decoding="async" draggable={false} />
                {flag === 1 && <i className="pick" />}
                {flag === -1 && <i className="reject" />}
                {rating > 0 && <i className="stars">{rating}</i>}
                {marks?.[f.id] && <i className="slot-mark">{marks[f.id].join(" ")}</i>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
