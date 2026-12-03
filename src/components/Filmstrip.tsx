import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { imageUrl, type Item } from "../lib/api";
import { useT } from "../lib/i18n";
import { flagOf, turnOf, useStore } from "../lib/store";
import { tipProps } from "../ui/controls";

/** Same rendition as the library grid and stack strip, so thumbnails hit the warm RAM/disk cache. */
const THUMB_EDGE = 512;
const ITEM_W = 54;
const GAP = 5;
const PITCH = ITEM_W + GAP;
const OVERSCAN = 18;

type Props = {
  items: Item[];
  current: string;
  /** Photo id -> numbers of the compare panes showing it. */
  marks?: Record<string, number[]>;
  onChoose: (index: number) => void;
};

type ViewState = { bucket: number; width: number; fadeLeft: boolean; fadeRight: boolean };

function calcView(left: number, width: number, totalW: number): ViewState {
  return {
    bucket: Math.max(0, Math.floor(left / PITCH)),
    width,
    fadeLeft: left > 4,
    fadeRight: totalW - width - left > 4,
  };
}

function sameView(a: ViewState, b: ViewState): boolean {
  return a.bucket === b.bucket && a.width === b.width && a.fadeLeft === b.fadeLeft && a.fadeRight === b.fadeRight;
}

/** Horizontal thumbnail ribbon of the folder in the viewer, virtualized for large folders. */
export function Filmstrip({ items, current, marks, onChoose }: Props) {
  const t = useT();
  const flags = useStore((s) => s.flags);
  const ratings = useStore((s) => s.ratings);
  const turns = useStore((s) => s.turns);
  const scroller = useRef<HTMLDivElement>(null);
  const positioned = useRef(false);
  const scrollRaf = useRef(0);
  const activeIndex = items.findIndex((it) => it.id === current);
  const totalW = Math.max(0, items.length * PITCH - GAP);

  const [view, setView] = useState<ViewState>(() => {
    const startBucket = activeIndex > 0 ? Math.max(0, activeIndex - 8) : 0;
    return { bucket: startBucket, width: 900, fadeLeft: startBucket > 0, fadeRight: totalW > 900 };
  });

  useEffect(() => () => cancelAnimationFrame(scrollRaf.current), []);

  // Measure and snap straight to the active frame on mount so opening photo #50 never sweeps across #0..49.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const sync = () => {
      const next = calcView(el.scrollLeft, el.clientWidth, totalW);
      setView((v) => (sameView(v, next) ? v : next));
    };
    if (!positioned.current && activeIndex >= 0 && el.clientWidth > 0) {
      positioned.current = true;
      const center = activeIndex * PITCH + ITEM_W / 2 - el.clientWidth / 2;
      el.scrollLeft = Math.max(0, Math.min(Math.max(0, totalW - el.clientWidth), center));
    }
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [items.length, totalW]);

  // Keep the active frame smoothly centered when navigating after initial mount.
  useEffect(() => {
    const el = scroller.current;
    if (!el || activeIndex < 0) return;
    const center = activeIndex * PITCH + ITEM_W / 2 - el.clientWidth / 2;
    const target = Math.max(0, Math.min(Math.max(0, el.scrollWidth - el.clientWidth), center));
    const dist = Math.abs(el.scrollLeft - target);
    if (!positioned.current || dist > el.clientWidth * 2.5) {
      positioned.current = true;
      el.scrollLeft = target;
      const next = calcView(el.scrollLeft, el.clientWidth, totalW);
      setView((v) => (sameView(v, next) ? v : next));
    } else if (dist > el.clientWidth * 0.35 || activeIndex * PITCH < el.scrollLeft + 12 || (activeIndex + 1) * PITCH > el.scrollLeft + el.clientWidth - 12) {
      el.scrollTo({ left: target, behavior: "smooth" });
    }
  }, [activeIndex, items.length, totalW]);

  const first = Math.max(0, view.bucket - OVERSCAN);
  const last = Math.min(items.length, view.bucket + Math.ceil(view.width / PITCH) + OVERSCAN + 1);
  const visible = items.slice(first, last);

  const onScroll = () => {
    if (scrollRaf.current) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0;
      const el = scroller.current;
      if (!el) return;
      const next = calcView(el.scrollLeft, el.clientWidth, totalW);
      setView((v) => (sameView(v, next) ? v : next));
    });
  };

  return (
    <div className="filmstrip glass" role="listbox" aria-label={t.filmstrip}>
      <div
        className={`filmstrip-scroller ${view.fadeLeft ? "fade-left" : ""} ${view.fadeRight ? "fade-right" : ""}`}
        ref={scroller}
        onScroll={onScroll}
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
                <img src={imageUrl("thumb", f.id, f.mtime, THUMB_EDGE)} alt="" decoding="async" draggable={false} />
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
