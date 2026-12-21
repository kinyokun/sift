import { useEffect, useRef, useState, type RefObject } from "react";
import { api, type EyeTarget, type FaceTarget, type Item, type Meta } from "../lib/api";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { IconButton, tipProps } from "../ui/controls";
import { Icon } from "../ui/Icon";
import { screenUrlOf, type PaneHandle } from "./Pane";

type Focus = Pick<FaceTarget, "x" | "y">;
type Detection = { id: string; target: EyeTarget | null; fallback?: Focus };

/** Match by position only. When composition changes significantly, use the
 * camera's choice instead of jumping to a distant face. */
function nearest(faces: FaceTarget[], anchor: Focus | undefined) {
  let best = 0;
  let distance = 0.2;
  if (anchor) faces.forEach((f, i) => {
    const d = Math.hypot(f.x - anchor.x, f.y - anchor.y);
    if (d < distance) {
      distance = d;
      best = i;
    }
  });
  return best;
}

/** Eye zoom follows the photo in each pane. Only retain landmarks for the
 * visible panes. A new frame does not restart detection on the pinned photo. */
export function useFaceReview(
  enabled: boolean,
  items: (Item | undefined)[],
  panes: RefObject<PaneHandle | null>[],
  active: number,
  linked: boolean,
) {
  const [results, setResults] = useState<(Detection | null)[]>([]);
  const [anchors, setAnchors] = useState<(Focus | undefined)[]>([]);
  const [wall, setWall] = useState(false);
  const requests = useRef(new Map<number, { id: string }>());
  const key = items.map((it) => it?.id).join("\n");
  useEffect(() => {
    if (!enabled) {
      if (!requests.current.size) return;
      requests.current.clear();
      setResults([]);
      setAnchors([]);
      setWall(false);
      return;
    }
    for (const slot of requests.current.keys()) if (!items[slot]) requests.current.delete(slot);
    items.forEach(async (item, slot) => {
      if (!item || requests.current.get(slot)?.id === item.id) return;
      const request = { id: item.id };
      requests.current.set(slot, request);
      const meta = await useStore.getState().loadMeta(item.id);
      if (!meta || requests.current.get(slot) !== request) return;
      const af = meta.af?.boxes ?? [];
      const target = await api.locateEyes(item.id, af).catch(() => null);
      if (requests.current.get(slot) !== request) return;
      const box = af.find((b) => b.focused) ?? af[0];
      const fallback = box && { x: box.x + box.w / 2, y: box.y + box.h / 2 };
      if (!target && slot === active) useStore.getState().notify(fallback ? "noFace" : "noFaceNoAf");
      setResults((prev) => {
        const next = prev.slice(0, items.length);
        next[slot] = { id: item.id, target, fallback };
        return next;
      });
    });
  }, [enabled, key]);
  useEffect(() => () => requests.current.clear(), []);

  const visible = items.map((item, i) => enabled && item?.id === results[i]?.id ? results[i] : null);
  const faces = visible[active]?.target?.faces ?? [];
  const leader = visible[0]?.target;
  const focus = anchors[active] ?? (linked && leader?.kind === "face" ? leader : undefined);
  const index = nearest(faces, focus);
  const inGrid = enabled && wall && faces.length > 1;
  useEffect(() => {
    if (!faces.length) setWall(false);
  }, [faces.length]);

  const centred = useRef<string[]>([]);
  useEffect(() => {
    if (!enabled) {
      centred.current = [];
      return;
    }
    const frame = requestAnimationFrame(() => {
      centred.current.length = items.length;
      visible.forEach((result, i) => {
        if (!result) return;
        const target = result.target;
        const group = target?.faces || [];
        const match = anchors[i] ?? (linked && leader?.kind === "face" ? leader : undefined);
        const point = group.length && (target?.kind === "face" || anchors[i])
          ? group[nearest(group, match)] : target || result.fallback;
        const stamp = [result.id, point?.x, point?.y].join("\n");
        if (centred.current[i] === stamp) return;
        centred.current[i] = stamp;
        if (point) panes[i].current?.zoomTo(point.x, point.y);
        else panes[i].current?.fit(false);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [enabled, key, results, anchors, linked]);

  const pick = (at: number) => {
    const point = faces[at];
    if (!point) return;
    setAnchors((prev) => items.map((_, i) => i === active || linked ? { x: point.x, y: point.y } : prev[i]));
    setWall(false);
  };
  const step = (by: number) => pick((index + by + faces.length) % faces.length);
  return { faces, index, inGrid, setWall, pick, step };
}

type FaceReview = ReturnType<typeof useFaceReview>;

export function FaceControls({ review }: { review: FaceReview }) {
  const t = useT();
  return (
    <div className="dock-capsule glass face-controls">
      <IconButton icon="back" label={t.prevFace} size={16} onClick={() => review.step(-1)} keys={["["]} />
      <button className="face-position" aria-label={t.faceWall} aria-expanded={review.inGrid} {...tipProps(t.faceWall)} onClick={() => review.setWall(true)}>
        <Icon name="wall" size={15} />
        <span className="tabular" aria-live="polite">{t.facePosition(review.index + 1, review.faces.length)}</span>
      </button>
      <IconButton icon="forward" label={t.nextFace} size={16} onClick={() => review.step(1)} keys={["]"]} />
    </div>
  );
}

export function FaceWall({ review, item, meta, turn }: { review: FaceReview; item: Item; meta: Meta; turn: number }) {
  const t = useT();
  const src = screenUrlOf(item, useStore((s) => s.settings.showHdr));
  const ratio = (meta.preview_width || 1) / (meta.preview_height || 1);
  const aspect = meta.orientation >= 5 ? 1 / ratio : ratio;
  const current = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    current.current?.focus();
    return () => el?.close();
  }, []);
  return (
    <dialog ref={dialog} className="faces-sheet solid" aria-label={t.faceWall}
      onCancel={() => review.setWall(false)}
      onClick={(e) => e.target === e.currentTarget && review.setWall(false)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const cards = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(".faces-grid button"));
        const i = cards.indexOf(document.activeElement as HTMLButtonElement);
        cards[(Math.max(0, i) + (e.key === "ArrowRight" ? 1 : -1) + cards.length) % cards.length]?.focus();
      }}>
      <section>
        <header>
          <div>
            <strong>{t.faceWall}</strong>
            <span>{t.faceByPosition}</span>
          </div>
          <IconButton icon="x" label={t.back} onClick={() => review.setWall(false)} keys={["Escape"]} />
        </header>
        <div className="faces-grid">
          {review.faces.map((face, i) => {
            const width = Math.max(0.01, face.face[2], face.face[3] / aspect) * 1.25;
            return (
              <button key={i} ref={review.index === i ? current : undefined} aria-pressed={review.index === i}
                aria-label={t.facePosition(i + 1, review.faces.length)} onClick={() => review.pick(i)}>
                <span style={{ transform: `rotate(${turn * 90}deg)` }}>
                  <img src={src} draggable={false} alt="" decoding="async" style={{
                    width: `${100 / width}%`,
                    transform: `translate(${-100 * face.x}%, ${-100 * face.y}%)`,
                  }} />
                </span>
                <b>{i + 1}</b>
              </button>
            );
          })}
        </div>
      </section>
    </dialog>
  );
}
