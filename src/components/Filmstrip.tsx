import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, imageUrl, type Item } from "../lib/api";
import { useT } from "../lib/i18n";
import { flagOf, turnOf, useStore } from "../lib/store";
import { tipProps } from "../ui/controls";
import { ThumbImg } from "../ui/ThumbImg";

/** Same rendition as the library grid and stack strip, so thumbnails hit the warm RAM/disk cache. */
const THUMB_EDGE = 512;
const ITEM_W = 54;
const GAP = 5;
const PITCH = ITEM_W + GAP;
const OVERSCAN = 10;
/** Only defer uncached thumbnail requests during ultra-fast flinging (> 2600 px/s ≈ 44 frames/s). */
const FLING_VELOCITY_PX_MS = 2.6;
const SETTLE_MS = 90;
const WARM_DELAY_MS = 180;
const WARM_RADIUS = 50;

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
  const settleTimer = useRef(0);
  const warmTimer = useRef(0);
  const lastScroll = useRef({ left: 0, at: 0 });
  const activeIndex = items.findIndex((it) => it.id === current);
  const totalW = Math.max(0, items.length * PITCH - GAP);

  const [view, setView] = useState<ViewState>(() => {
    const startBucket = activeIndex > 0 ? Math.max(0, activeIndex - 8) : 0;
    return { bucket: startBucket, width: 900, fadeLeft: startBucket > 0, fadeRight: totalW > 900 };
  });
  const [flinging, setFlinging] = useState(false);
  const [settleSeq, setSettleSeq] = useState(0);

  useEffect(
    () => () => {
      cancelAnimationFrame(scrollRaf.current);
      window.clearTimeout(settleTimer.current);
      window.clearTimeout(warmTimer.current);
      void api.warmThumbs([], THUMB_EDGE).catch(() => {});
    },
    [],
  );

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

  // Warm a window radiating outward from the current filmstrip viewport once scrolling settles.
  useEffect(() => {
    if (flinging || !items.length) return;
    window.clearTimeout(warmTimer.current);
    warmTimer.current = window.setTimeout(() => {
      const mid = Math.min(items.length - 1, Math.max(0, view.bucket + Math.floor(view.width / PITCH / 2)));
      const paths: string[] = [];
      for (let d = 0; d <= WARM_RADIUS; d++) {
        if (mid + d < items.length) paths.push(items[mid + d].id);
        if (d > 0 && mid - d >= 0) paths.push(items[mid - d].id);
      }
      if (paths.length) void api.warmThumbs(paths, THUMB_EDGE).catch(() => {});
    }, WARM_DELAY_MS);
    return () => window.clearTimeout(warmTimer.current);
  }, [flinging, view.bucket, view.width, items]);

  const onScroll = () => {
    const el = scroller.current;
    if (el) {
      const now = performance.now();
      const dt = now - lastScroll.current.at;
      const dx = Math.abs(el.scrollLeft - lastScroll.current.left);
      lastScroll.current = { left: el.scrollLeft, at: now };
      if (dt > 0 && dt < 200) {
        const v = dx / dt;
        if (v > FLING_VELOCITY_PX_MS) setFlinging(true);
        else if (v < 0.8) setFlinging(false);
      }
      window.clearTimeout(settleTimer.current);
      settleTimer.current = window.setTimeout(() => {
        setFlinging(false);
        setSettleSeq((n) => n + 1);
      }, SETTLE_MS);
    }
    if (scrollRaf.current) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0;
      const cur = scroller.current;
      if (!cur) return;
      const next = calcView(cur.scrollLeft, cur.clientWidth, totalW);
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
                <ThumbImg src={imageUrl("thumb", f.id, f.mtime, THUMB_EDGE)} deferred={flinging} settleSeq={settleSeq} />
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
