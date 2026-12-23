import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, imageUrl, type Item, type Sharpness, type StackKind } from "../lib/api";
import { useT } from "../lib/i18n";
import { APPLE } from "../lib/shortcuts";
import { flagOf, turnOf, useStore } from "../lib/store";
import { IconButton, tipProps } from "../ui/controls";
import { Icon } from "../ui/Icon";
import { ThumbImg } from "../ui/ThumbImg";

/** Same rendition as the grid and filmstrip, so the thumbnails are already cached. */
const THUMB_EDGE = 512;
const ITEM_W = 66;
const GAP = 4;
const PITCH = ITEM_W + GAP;
const OVERSCAN = 10;
const FLING_VELOCITY_PX_MS = 2.6;
const SETTLE_MS = 90;

type Props = {
  kind: StackKind;
  frames: Item[];
  current: string;
  /** Photo id -> numbers of the compare panes showing it. */
  marks?: Record<string, number[]>;
  onChoose: (id: string) => void;
  /** Frames picked to be edited together; empty when only the one on screen is. */
  picked?: string[];
  /** Present when frames can be picked: ⌘/Ctrl-click adds or removes one, Shift-click takes the run from the one on screen. */
  onPick?: (ids: string[]) => void;
  /** Present when the frames can be written out as a Live Photo. */
  onLivePhoto?: () => void;
};

/** Comparisons made, by the frames compared: leaving a burst and coming back does not repeat one. */
const compared = new Map<string, Sharpness>();
const COMPARED_KEPT = 50;

/** Finds the sharpest frame when asked to; `result` stays with the frames it is about. */
function useSharpest(frames: Item[], onChoose: (id: string) => void, selection: string) {
  const key = frames.map((f) => `${f.id}:${f.mtime}`).join("\n");
  const [busy, setBusy] = useState<string | null>(null);
  const live = useRef(key);
  const latest = useRef(onChoose);
  const edits = useRef(0);
  useLayoutEffect(() => {
    live.current = key;
    latest.current = onChoose;
  });
  // Keep the score, but do not undo a manual choice made while it was
  // calculated, even if the user moved away and back to the same frame.
  useLayoutEffect(() => { edits.current++; }, [key, selection]);
  useEffect(() => () => {
    live.current = "";
  }, []);
  useEffect(() => {
    if (busy !== null && busy !== key) setBusy(null);
    return () => {
      if (busy === key) void api.cancelSharpness();
    };
  }, [key, busy]);
  const result = compared.get(key);
  const find = async () => {
    const known = compared.get(key);
    if (known) return onChoose(frames[known.best].id);
    if (busy === key) return;
    const atStart = edits.current;
    setBusy(key);
    const found = await api.compareSharpness(frames.map((f) => f.id)).catch(() => null);
    if (live.current !== key) return;
    if (found) {
      if (compared.size >= COMPARED_KEPT) compared.delete(compared.keys().next().value!);
      compared.set(key, found);
      if (edits.current === atStart) latest.current(frames[found.best].id);
    } else useStore.getState().notify("sharpestNone");
    setBusy(null);
  };
  return { result, busy: busy === key, find };
}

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

/** The frames of the stack the photo on screen belongs to, virtualized so even 200-frame bursts stay bounded and smooth. */
export function StackStrip({ kind, frames, current, marks, onChoose, picked = [], onPick, onLivePhoto }: Props) {
  const t = useT();
  const flags = useStore((s) => s.flags);
  const ratings = useStore((s) => s.ratings);
  const turns = useStore((s) => s.turns);
  const list = useRef<HTMLDivElement>(null);
  const positioned = useRef(false);
  const scrollRaf = useRef(0);
  const settleTimer = useRef(0);
  const lastScroll = useRef({ left: 0, at: 0 });
  const sharpest = useSharpest(frames, onChoose, JSON.stringify([current, picked, !!onPick]));
  const at = frames.findIndex((f) => f.id === current);
  const totalW = Math.max(0, frames.length * PITCH - GAP);

  const [view, setView] = useState<ViewState>(() => {
    const startBucket = at > 0 ? Math.max(0, at - 6) : 0;
    return { bucket: startBucket, width: 700, fadeLeft: startBucket > 0, fadeRight: totalW > 700 };
  });
  const [flinging, setFlinging] = useState(false);
  const [settleSeq, setSettleSeq] = useState(0);

  useEffect(
    () => () => {
      cancelAnimationFrame(scrollRaf.current);
      window.clearTimeout(settleTimer.current);
    },
    [],
  );

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const sync = () => {
      const next = calcView(el.scrollLeft, el.clientWidth, totalW);
      setView((v) => (sameView(v, next) ? v : next));
    };
    if (!positioned.current && at >= 0 && el.clientWidth > 0) {
      positioned.current = true;
      const center = at * PITCH + ITEM_W / 2 - el.clientWidth / 2;
      el.scrollLeft = Math.max(0, Math.min(Math.max(0, totalW - el.clientWidth), center));
    }
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [frames.length, totalW]);

  useEffect(() => {
    const el = list.current;
    if (!el || at < 0) return;
    const center = at * PITCH + ITEM_W / 2 - el.clientWidth / 2;
    const target = Math.max(0, Math.min(Math.max(0, el.scrollWidth - el.clientWidth), center));
    const dist = Math.abs(el.scrollLeft - target);
    if (!positioned.current || dist > el.clientWidth * 2.5) {
      positioned.current = true;
      el.scrollLeft = target;
      const next = calcView(el.scrollLeft, el.clientWidth, totalW);
      setView((v) => (sameView(v, next) ? v : next));
    } else if (dist > el.clientWidth * 0.35 || at * PITCH < el.scrollLeft + 12 || (at + 1) * PITCH > el.scrollLeft + el.clientWidth - 12) {
      el.scrollTo({ left: target, behavior: "smooth" });
    }
  }, [at, frames.length, totalW]);

  const onScroll = () => {
    const el = list.current;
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
      const cur = list.current;
      if (!cur) return;
      const next = calcView(cur.scrollLeft, cur.clientWidth, totalW);
      setView((v) => (sameView(v, next) ? v : next));
    });
  };

  const first = Math.max(0, view.bucket - OVERSCAN);
  const last = Math.min(frames.length, view.bucket + Math.ceil(view.width / PITCH) + OVERSCAN + 1);
  const visible = frames.slice(first, last);
  const label = kind === "pixelshift" ? t.pixelShift : kind === "bracket" ? t.bracket : t.burst;
  const chosen = new Set(picked);
  const click = (e: React.MouseEvent, id: string, idx: number) => {
    if (onPick && (APPLE ? e.metaKey : e.ctrlKey)) {
      const from = picked.length ? picked : [current];
      return onPick(from.includes(id) ? from.filter((p) => p !== id) : [...from, id]);
    }
    if (onPick && e.shiftKey && at >= 0) {
      const [lo, hi] = [Math.min(at, idx), Math.max(at, idx)];
      return onPick(frames.slice(lo, hi + 1).map((f) => f.id));
    }
    onChoose(id);
  };

  return (
    <div className="stack-strip glass" role="group" aria-label={label}>
      <span className="stack-strip-label">
        <Icon name={kind === "pixelshift" ? "shift" : "stack"} size={14} />
        {label}
        <b>
          {at + 1}/{frames.length}
        </b>
      </span>
      <div
        className={`stack-strip-frames ${view.fadeLeft ? "fade-left" : ""} ${view.fadeRight ? "fade-right" : ""}`}
        ref={list}
        onScroll={onScroll}
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            e.currentTarget.scrollLeft += e.deltaY;
            e.preventDefault();
          }
        }}
      >
        <div className="stack-strip-track" style={{ width: totalW }}>
          {visible.map((f, k) => {
            const idx = first + k;
            const flag = flagOf(flags, f);
            const turn = turnOf(turns, f);
            const score = sharpest.result?.scores[idx];
            const name = score != null ? `${f.name} · ${t.sharpnessOf(Math.round(score * 100))}` : f.name;
            return (
              <button
                key={f.id}
                className={`${f.id === current ? "on" : ""} ${chosen.has(f.id) ? "picked" : ""} ${flag === -1 ? "rejected" : ""} ${turn ? "turned" : ""} ${turn % 2 ? "quarter" : ""}`}
                style={{ left: idx * PITCH, ...(turn ? ({ "--turn": `${turn * 90}deg` } as React.CSSProperties) : undefined) }}
                {...tipProps(name)}
                aria-label={name}
                aria-current={f.id === current}
                aria-pressed={onPick ? chosen.has(f.id) : undefined}
                onClick={(e) => click(e, f.id, idx)}
              >
                <ThumbImg src={imageUrl("thumb", f.id, f.mtime, THUMB_EDGE)} deferred={flinging} settleSeq={settleSeq} />
                {/\.nefx$/i.test(f.id) && <i className="merged">{t.merged}</i>}
                {flag === 1 && <i className="pick" />}
                {flag === -1 && <i className="reject" />}
                {(ratings[f.id] || 0) > 0 && <i className="stars">{ratings[f.id]}</i>}
                {sharpest.result?.best === idx && (
                  <i className="best">
                    <Icon name="focus" size={11} />
                  </i>
                )}
                {marks?.[f.id] && <i className="slot-mark">{marks[f.id].join(" ")}</i>}
              </button>
            );
          })}
        </div>
      </div>
      {kind === "burst" && (
        <button
          className="button stack-strip-action"
          aria-busy={sharpest.busy}
          {...tipProps(sharpest.result ? t.sharpestBy[sharpest.result.by] : t.sharpestHint)}
          onClick={sharpest.find}
        >
          <Icon name="focus" size={15} />
          <span>{sharpest.busy ? t.sharpestBusy : t.sharpest}</span>
        </button>
      )}
      {onPick &&
        (picked.length > 1 ? (
          <span className="stack-strip-picked">
            {t.selectedCount(picked.length)}
            <IconButton icon="x" size={14} label={t.deselect} onClick={() => onPick([])} />
          </span>
        ) : (
          <button className="button stack-strip-action" {...tipProps(t.burstPickHint(APPLE ? "⌘" : "Ctrl"))} onClick={() => onPick(frames.map((f) => f.id))}>
            {t.selectAll}
          </button>
        ))}
      {onLivePhoto && (
        <button className="button stack-strip-action" {...tipProps(t.livePhotoHint)} onClick={onLivePhoto}>
          <Icon name="live" size={15} />
          {t.livePhoto}
        </button>
      )}
    </div>
  );
}
