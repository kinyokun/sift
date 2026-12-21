import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { imageUrl, type Item } from "../lib/api";
import type { Round } from "../lib/reviewProgress";
import { useT } from "../lib/i18n";
import { flagOf, turnOf, useStore } from "../lib/store";
import { IconButton, tipProps } from "../ui/controls";
import { Icon } from "../ui/Icon";

/** Photos the viewer can put side by side. */
export const MAX_PANES = 4;
/** Height kept free at the top of each pane in compare for its bar. */
export const SLOT_BAR = 38;

/** Columns and rows for `n` panes: a row of them, a column on a tall screen, 2 × 2 for four. */
export function paneGrid(n: number, width: number, height: number): { cols: number; rows: number } {
  const cols = n === 4 ? 2 : height > width * 1.05 ? 1 : n;
  return { cols, rows: Math.ceil(n / cols) };
}

/** The first pane still writes its position in the folder, even when the picker, strip and
 * page keys are scoped to a selection. A rescan that loses a candidate ends that scope. */
export function useCompareScope() {
  const folder = useStore((s) => s.viewer)!;
  const [chosen, setChosen] = useState(folder.compare);
  const map = useMemo(() => {
    if (!chosen || chosen.length !== folder.compare?.length || chosen.some((id, i) => id !== folder.compare?.[i])) return null;
    const positions = new Map(chosen.map((id, i) => [id, i]));
    const indices: number[] = [];
    folder.ids.forEach((id, i) => {
      const at = positions.get(id);
      if (at !== undefined) indices[at] = i;
    });
    return indices.length === chosen.length ? { positions, indices } : null;
  }, [chosen, folder.ids, folder.compare]);
  const at = map?.positions.get(folder.ids[folder.index]);
  const scoped = at !== undefined;
  if (chosen && !scoped) setChosen(undefined);
  const viewer = scoped && chosen ? { ids: chosen, index: at } : folder;
  const setIndex = useCallback((index: number) => {
    useStore.getState().setViewerIndex(map ? map.indices[index] : index);
  }, [map]);
  const readIndex = useCallback(() => {
    const now = useStore.getState().viewer;
    if (!now) return -1;
    return map ? map.positions.get(now.ids[now.index]) ?? -1 : now.index;
  }, [map]);
  return { viewer, scoped, setIndex, readIndex, release: () => setChosen(undefined) };
}

type ReviewProps = {
  round: Round;
  count: number;
  vertical: boolean;
  mobile: boolean;
  ready: boolean;
  choose: (right: boolean) => void;
  undo: () => void;
  confirm: () => void;
  cancel: () => void;
};

export function ReviewBar({ round, count, vertical, mobile, ready, choose, undo, confirm, cancel }: ReviewProps) {
  const t = useT();
  const final = round.next === count;
  const confirmButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (final && ready && !mobile) confirmButton.current?.focus({ preventScroll: true });
  }, [final, ready, mobile]);
  return (
    <div className="dock-capsule glass review-bar" role="group" aria-label={t.compareReview(count)}>
      <IconButton icon="x" label={t.reviewPause} keys={["Escape"]} onClick={cancel} />
      {final ? (
        <button ref={confirmButton} className="button primary review-confirm" disabled={!ready} {...tipProps(t.compareFinish, ["Enter"])} onClick={confirm}>
          <Icon name="check" size={15} />{t.compareConfirm}{!mobile && <kbd>↵</kbd>}
        </button>
      ) : (
        <>
          <button className="button review-first" disabled={!ready} onClick={() => choose(false)}>
            {!mobile && <kbd>{vertical ? "↑" : "←"}</kbd>}{t.compareKeepFirst(vertical)}
          </button>
          <span className="review-progress tabular" aria-live="polite">
            {t.compareRound(round.next, count - 1)}
            <progress value={round.next - 1} max={count - 1} aria-label={t.compareReview(count)} />
          </span>
          <button className="button review-second" disabled={!ready} onClick={() => choose(true)}>
            {t.compareKeepSecond(vertical)}{!mobile && <kbd>{vertical ? "↓" : "→"}</kbd>}
          </button>
        </>
      )}
      <IconButton icon="undo" label={t.compareUndo} disabled={!round.previous} onClick={undo} keys={["Mod+Z"]} />
    </div>
  );
}

type BarProps = {
  review?: boolean;
  pinned?: boolean;
  reference?: number;
  onPin?: () => void;
  /** 1-based number of the pane, as marked in the burst strip and the picker. */
  number: number;
  item: Item;
  index: number;
  total: number;
  active: boolean;
  picking: boolean;
  top: number;
  align?: "left" | "right";
  onActivate: () => void;
  onStep: (delta: 1 | -1) => void;
  onPick: () => void;
};

/** One pane's own controls in compare: which photo it shows, and stepping it alone. */
export function SlotBar({ review, pinned, reference, onPin, number, item, index, total, active, picking, top, align, onActivate, onStep, onPick }: BarProps) {
  const t = useT();
  const flag = useStore((s) => flagOf(s.flags, item));
  const stars = useStore((s) => s.ratings[item.id] || 0);
  return (
    <div className={`slot-bar glass ${active ? "active" : ""} ${align ? `align-${align}` : ""}`} style={{ top: top + 6 }} onPointerDown={onActivate}>
      {review ? (
        <>
          <b className="review-role">{number === 1 ? t.compareBest : t.compareCandidate}</b>
          <span className="slot-name"><span>{item.name}</span></span>
        </>
      ) : (
        <>
          <b className="slot-number">{number}</b>
          {onPin && (
            <button className="slot-pin" aria-label={pinned ? t.unpinReference : t.pinReference} aria-pressed={!!pinned}
              {...tipProps(pinned ? t.unpinReference : t.pinReference)} onClick={onPin}>
              <Icon name="pin" size={15} />
            </button>
          )}
          <button className="slot-name" disabled={pinned} data-picker-toggle {...tipProps(t.compareChoose)} aria-label={t.compareChoose} aria-expanded={picking} onClick={onPick}>
            <span>{item.name}</span>
            <small>{index + 1}/{total}</small>
            <Icon name="wall" size={13} />
          </button>
        </>
      )}
      {flag === 1 && <i className="slot-flag pick" />}
      {flag === -1 && <i className="slot-flag reject" />}
      {stars > 0 && <i className="slot-stars">★{stars}</i>}
      {!review && !pinned && (
        <>
          <button className="slot-step" aria-label={t.actions.prev} disabled={index === 0 || (index === 1 && reference === 0)} onClick={() => onStep(-1)}>
            <Icon name="back" size={15} />
          </button>
          <button className="slot-step" aria-label={t.actions.next} disabled={index >= total - 1 || (index === total - 2 && reference === total - 1)} onClick={() => onStep(1)}>
            <Icon name="forward" size={15} />
          </button>
        </>
      )}
    </div>
  );
}

type PickerProps = {
  items: Item[];
  current: string;
  /** Photo id -> numbers of the panes showing it. */
  marks: Record<string, number[]>;
  top: number;
  bottom: number;
  align?: "left" | "right";
  onChoose: (id: string) => void;
  onClose: () => void;
};

/** Every photo in the viewer as thumbnails, to put any of them in one pane. */
export function ComparePicker({ items, current, marks, top, bottom, align, onChoose, onClose }: PickerProps) {
  const t = useT();
  const flags = useStore((s) => s.flags);
  const turns = useStore((s) => s.turns);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    root.current?.querySelector<HTMLElement>(".on")?.scrollIntoView({ block: "center" });
  }, []);

  useEffect(() => {
    const away = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (root.current?.contains(target) || target?.closest?.("[data-picker-toggle]")) return;
      onClose();
    };
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [onClose]);

  return (
    <div className={`compare-picker solid ${align ? `align-${align}` : ""}`} ref={root} style={{ top: top + SLOT_BAR + 4, bottom: bottom + 8 }} role="listbox" aria-label={t.compareChoose}>
      {items.map((it) => {
        const turn = turnOf(turns, it);
        return (
          <button
            key={it.id}
            role="option"
            aria-selected={it.id === current}
            className={`${it.id === current ? "on" : ""} ${flagOf(flags, it) === -1 ? "rejected" : ""} ${turn ? "turned" : ""} ${turn % 2 ? "quarter" : ""}`}
            style={turn ? ({ "--turn": `${turn * 90}deg` } as React.CSSProperties) : undefined}
            {...tipProps(it.name)}
            aria-label={it.name}
            onClick={() => onChoose(it.id)}
          >
            <img src={imageUrl("thumb", it.id, it.mtime, 512)} alt="" loading="lazy" decoding="async" draggable={false} />
            {marks[it.id] && <i>{marks[it.id].join(" ")}</i>}
          </button>
        );
      })}
    </div>
  );
}
