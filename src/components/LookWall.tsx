import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { NO_LOOK, imageUrl, type Item, type LookInfo } from "../lib/api";
import { useT } from "../lib/i18n";
import { collectionLooks, collectionName, metaOf, type Collection } from "../lib/looks";
import { useStore } from "../lib/store";
import { useWheelSize } from "../lib/wheelSize";
import { IconButton, tipProps } from "../ui/controls";
import { Icon } from "../ui/Icon";

/** Long edge of a tile's rendition. */
const TILE_EDGE = 640;
/** Long edge of a look looked at on its own or beside others. */
const CLOSE_EDGE = 2560;
/** Concurrency for Nikon SDK renders (two helper processes). */
const NIKON_AT_ONCE = 2;
/** Width of a tile, which the slider and Ctrl + wheel change. */
const TILE_MIN = 160;
/** Tiles wider than this many device pixels are rendered at twice the size. */
const TILE_SHARP = 800;
/** The grid's side padding (see `.look-wall-grid`). */
const SIDES = 44;
/** Looks compared side by side at most. */
const MAX_COMPARED = 4;
/** How far a look looked at closely can be zoomed, in times the size that fits. */
const MAX_ZOOM = 8;

type Props = {
  item: Item;
  /** The file looks are rendered from (see `lookSource`). */
  source: { path: string };
  looks: LookInfo[];
  /** Look of the photo now: a library look, `NO_LOOK`, or null for as shot. */
  current: string | null;
  /** The photo has a RAW file, so it can be shown without any look. */
  raw: boolean;
  /** Quarter turns clockwise the photo was given. */
  turn: number;
  /** The photo's saved exposure (RAW files only) and tone curve, which every look is shown with, as in the viewer. */
  ev: number;
  curve: string | null;
  onChoose: (look: string | null) => void;
  onClose: () => void;
};

type Tile = { id: string | null; name: string; url: string; close: string };
/** A closer look at one tile (←/→ go through them) or at several side by side. */
type Close = { ids: (string | null)[] };
/** Zoom of the close view, shared by its panes: times the size that fits, and the point of the picture in the
 * middle of each pane as shares of it. */
type View = { scale: number; x: number; y: number };
const FIT: View = { scale: 1, x: 0.5, y: 0.5 };

/** One photo in every look of the library, side by side; a click picks one, a closer look shows one large or
 * up to four beside each other, zoomed together. */
export function LookWall({ item, source, looks, current, raw, turn, ev, curve, onChoose, onClose }: Props) {
  const t = useT();
  const tileSize = useStore((s) => s.settings.wallTile);
  const meta = useStore((s) => s.settings.lookMeta);
  const groups = useStore((s) => s.settings.lookGroups);
  const sort = useStore((s) => s.settings.lookSort);
  const nikonSdk = useStore((s) => !!s.info?.nikon_sdk);
  const atOnce = nikonSdk && /\.(nef|nrw)$/i.test(source.path) ? NIKON_AT_ONCE : Math.min(8, Math.max(4, navigator.hardwareConcurrency || 4));
  const setTile = (wallTile: number) => useStore.getState().setSettings({ wallTile });
  const grid = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [query, setQuery] = useState("");
  const [shelf, setShelf] = useState<Collection>("all");
  const [marked, setMarked] = useState<(string | null)[]>([]);
  const [close, setClose] = useState<Close | null>(null);
  const [view, setView] = useState<View>(FIT);
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The largest tiles are one to a row; zooming on from there looks at the one under the pointer.
  const tileMax = Math.max(TILE_MIN, Math.floor(width - SIDES));
  const shown = Math.min(tileSize, tileMax);
  const edge = shown * devicePixelRatio > TILE_SHARP ? TILE_EDGE * 2 : TILE_EDGE;

  const shelves = useMemo(() => {
    const has = (c: Collection) => looks.some((l) => c === "starred" ? metaOf(meta, l.id).starred : metaOf(meta, l.id).group === c.slice(6));
    return (["starred", ...groups.map((g) => `group:${g}` as Collection)] as Collection[]).filter(has);
  }, [looks, meta, groups]);
  const here: Collection = shelf === "all" || shelves.includes(shelf) ? shelf : "all";
  const toned = ev !== 0 || !!curve;
  const allTiles = useMemo<Tile[]>(() => {
    const look = (id: string | undefined, size: number, revision?: string) => imageUrl("look", source.path, item.mtime, size, id, false, ev, curve, revision);
    return [
      // Looks make ordinary pictures, so the photo as shot is one here too.
      toned
        ? { id: null, name: t.lookAsShot, url: look(undefined, edge), close: look(undefined, CLOSE_EDGE) }
        : { id: null, name: t.lookAsShot, url: imageUrl("screen", item.id, item.mtime, 1024, undefined, true), close: imageUrl("screen", item.id, item.mtime, CLOSE_EDGE, undefined, true) },
      ...(raw ? [{ id: NO_LOOK, name: t.original, url: look(NO_LOOK, edge), close: look(NO_LOOK, CLOSE_EDGE) }] : []),
      ...collectionLooks(looks, meta, here, groups, sort, t).map((l) => ({
        id: l.id,
        name: l.preset ? t.presetNames[l.preset] : l.name,
        url: look(l.id, edge, l.revision),
        close: look(l.id, CLOSE_EDGE, l.revision),
      })),
    ];
  }, [item.id, item.mtime, raw, source.path, edge, ev, curve, toned, looks, meta, here, groups, sort, t]);
  const q = query.trim().toLowerCase();
  const tiles = useMemo(() => (q ? allTiles.filter((tile) => tile.name.toLowerCase().includes(q)) : allTiles), [allTiles, q]);
  const tileOf = (id: string | null) => allTiles.find((tile) => tile.id === id);

  const lookCloser = (ids: (string | null)[]) => {
    setView(FIT);
    setClose({ ids });
  };
  useWheelSize(grid, {
    get: () => useStore.getState().settings.wallTile,
    set: setTile,
    min: TILE_MIN,
    max: tileMax,
    on: !close,
    past: (at) => {
      const hit = document.elementFromPoint(at.clientX, at.clientY)?.closest<HTMLElement>(".look-tile");
      const tile = hit && tiles[Number(hit.dataset.index)];
      if (tile) lookCloser([tile.id]);
    },
  });
  const mark = (id: string | null) =>
    setMarked((m) => (m.includes(id) ? m.filter((x) => x !== id) : m.length < MAX_COMPARED ? [...m, id] : m));

  // Tiles are asked for in order, a few at a time; `settled` counts those that arrived or failed.
  const [settled, setSettled] = useState<Record<string, true>>({});
  useEffect(() => setSettled({}), [item.id]);
  const done = tiles.filter((tile) => settled[tile.url]).length;
  const settle = (url: string) => setSettled((s) => (s[url] ? s : { ...s, [url]: true }));

  // The keys of the close view; on the wall Space looks closer at the tile under the pointer.
  const hovered = useRef<string | null | undefined>(undefined);
  const latest = useRef({ close, tiles, view, marked });
  latest.current = { close, tiles, view, marked };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useStore.getState().sheet || (e.target as HTMLElement | null)?.tagName === "INPUT") return;
      const { close, tiles, view } = latest.current;
      const take = () => (e.preventDefault(), e.stopPropagation());
      if (!close) {
        if (e.key === " " && hovered.current !== undefined) {
          take();
          lookCloser([hovered.current]);
        }
        return;
      }
      if (e.key === "Escape") return take(), setClose(null);
      if (e.key === "Enter") {
        take();
        return onChoose(close.ids.length === 1 ? close.ids[0] : (hovered.current ?? close.ids[0]));
      }
      if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && close.ids.length === 1) {
        take();
        const at = tiles.findIndex((tile) => tile.id === close.ids[0]);
        const next = tiles[(at + (e.key === "ArrowRight" ? 1 : -1) + tiles.length) % tiles.length];
        if (next) setClose({ ids: [next.id] });
        return;
      }
      if (e.key === "+" || e.key === "=") return take(), setView({ ...view, scale: Math.min(MAX_ZOOM, view.scale * 1.5) });
      if (e.key === "-") return take(), setView(view.scale / 1.5 <= 1.01 ? FIT : { ...view, scale: view.scale / 1.5 });
      if (e.key === "0") return take(), setView(FIT);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onChoose]);

  const closeTiles = close ? close.ids.map(tileOf).filter((x): x is Tile => !!x) : [];
  const position = close && close.ids.length === 1 ? tiles.findIndex((tile) => tile.id === close.ids[0]) : -1;
  return (
    <div className="look-wall" onClick={close ? undefined : onClose}>
      <header className="look-wall-header glass" onClick={(e) => e.stopPropagation()} data-tauri-drag-region>
        {close ? (
          <>
            <IconButton icon="back" label={t.lookWallBack} onClick={() => setClose(null)} keys={["Escape"]} />
            <div className="look-wall-title" data-tauri-drag-region>
              <strong data-tauri-drag-region>{closeTiles.length === 1 ? closeTiles[0].name : t.lookCompareTitle(closeTiles.length)}</strong>
              {position >= 0 && <span className="look-wall-count">{`${position + 1} / ${tiles.length}`}</span>}
            </div>
            <span className="spacer" data-tauri-drag-region />
            {closeTiles.length === 1 && (
              <>
                <IconButton icon="back" className="look-step prev" label={t.lookPrevious} onClick={() => setClose({ ids: [tiles[(position - 1 + tiles.length) % tiles.length].id] })} keys={["ArrowLeft"]} />
                <IconButton icon="forward" label={t.lookNext} onClick={() => setClose({ ids: [tiles[(position + 1) % tiles.length].id] })} keys={["ArrowRight"]} />
                <button className="button primary" {...tipProps(t.lookApplyThis, ["Enter"])} onClick={() => onChoose(closeTiles[0].id)}>
                  {closeTiles[0].id === current ? t.lookChosen : t.lookApplyThis}
                </button>
              </>
            )}
            {view.scale > 1 && <IconButton icon="gridFit" label={t.zoomFit} onClick={() => setView(FIT)} keys={["0"]} />}
          </>
        ) : (
          <>
            <div className="look-wall-title" data-tauri-drag-region>
              <strong data-tauri-drag-region>{t.lookWallTitle}</strong>
              <span className="look-wall-count">{tiles.length}</span>
            </div>
            {shelves.length > 0 && (
              <div className="chips look-wall-shelves" role="group" aria-label={t.lookGroups}>
                {(["all", ...shelves] as Collection[]).map((c) => (
                  <button key={c} className={here === c ? "on" : ""} aria-pressed={here === c} onClick={() => setShelf(c)}>
                    {c === "starred" && <Icon name="star" size={11} fill />}
                    {collectionName(c, t)}
                  </button>
                ))}
              </div>
            )}
            {allTiles.length > 6 && (
              <label className="look-wall-search">
                <Icon name="search" size={14} />
                <input
                  type="text"
                  value={query}
                  placeholder={t.filterLooks}
                  aria-label={t.filterLooks}
                  spellCheck={false}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (query) setQuery("");
                      else onClose();
                    }
                  }}
                />
                {query && (
                  <button className="lib-search-clear" aria-label={t.clearSearch} onClick={() => setQuery("")}>
                    <Icon name="x" size={12} />
                  </button>
                )}
              </label>
            )}
            <span className="spacer" data-tauri-drag-region />
            {marked.length > 0 && (
              <div className="look-wall-marked">
                <span>{t.lookMarked(marked.length)}</span>
                <button className="button primary" disabled={marked.length < 2} onClick={() => lookCloser(marked)} {...tipProps(t.lookCompareHint)}>
                  {t.compare}
                </button>
                <button className="button" onClick={() => setMarked([])}>
                  {t.lookMarkClear}
                </button>
              </div>
            )}
            <input
              className="slider size-slider wall-size"
              type="range"
              min={TILE_MIN}
              max={tileMax}
              step={2}
              value={shown}
              {...tipProps(`${t.size} · ${t.pinchOrCtrl}`)}
              aria-label={t.size}
              onChange={(e) => setTile(Number(e.target.value))}
            />
          </>
        )}
        <IconButton icon="x" label={t.close} onClick={onClose} keys={close ? undefined : ["Escape"]} />
      </header>
      {close ? (
        <div className={`look-close n${closeTiles.length}`} onClick={(e) => e.stopPropagation()}>
          {closeTiles.map((tile) => (
            <ClosePane
              key={tile.id ?? "as-shot"}
              tile={tile}
              turn={turn}
              view={view}
              setView={setView}
              chosen={tile.id === current}
              labelled={closeTiles.length > 1}
              onHover={(on) => (hovered.current = on ? tile.id : undefined)}
              onChoose={() => onChoose(tile.id)}
              t={t}
            />
          ))}
        </div>
      ) : (
        <div className="look-wall-grid" ref={grid} style={{ "--tile": `${shown}px` } as CSSProperties}>
          {tiles.map((tile, i) => {
            const active = tile.id === current;
            const isMarked = marked.includes(tile.id);
            return (
              <button
                key={tile.id ?? "as-shot"}
                data-index={i}
                className={`look-tile ${active ? "on" : ""} ${isMarked ? "marked" : ""}`}
                onPointerEnter={() => (hovered.current = tile.id)}
                onPointerLeave={() => (hovered.current = undefined)}
                onClick={(e) => {
                  e.stopPropagation();
                  if (e.metaKey || e.ctrlKey) mark(tile.id);
                  else onChoose(tile.id);
                }}
              >
                <span
                  className={`look-tile-image ${turn ? `turned ${turn % 2 ? "quarter" : ""}` : ""} ${settled[tile.url] ? "" : "loading"}`}
                  style={turn ? ({ "--turn": `${turn * 90}deg` } as CSSProperties) : undefined}
                >
                  {i < done + atOnce && <img src={tile.url} alt="" draggable={false} decoding="async" onLoad={() => settle(tile.url)} onError={() => settle(tile.url)} />}
                  {active && (
                    <span className="look-tile-check" aria-hidden="true">
                      <Icon name="check" size={12} />
                    </span>
                  )}
                  {isMarked && <span className="look-tile-mark">{marked.indexOf(tile.id) + 1}</span>}
                </span>
                <span className="look-tile-foot">
                  <span className="look-tile-name">{tile.name}</span>
                  <span
                    className="look-tile-zoom"
                    role="button"
                    aria-label={t.lookCloser}
                    {...tipProps(t.lookCloser, ["Space"])}
                    onClick={(e) => {
                      e.stopPropagation();
                      lookCloser([tile.id]);
                    }}
                  >
                    <Icon name="search" size={13} />
                  </span>
                  <span
                    className={`look-tile-zoom ${isMarked ? "on" : ""}`}
                    role="button"
                    aria-label={t.lookMarkCompare}
                    {...tipProps(t.lookMarkCompare)}
                    onClick={(e) => {
                      e.stopPropagation();
                      mark(tile.id);
                    }}
                  >
                    <Icon name="compare" size={13} />
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** One look in the close view: fitted, zoomed and moved with the others. The tile's picture stands in until the
 * larger one has come. */
function ClosePane(props: {
  tile: Tile;
  turn: number;
  view: View;
  setView: (view: View | ((v: View) => View)) => void;
  chosen: boolean;
  labelled: boolean;
  onHover: (on: boolean) => void;
  onChoose: () => void;
  t: ReturnType<typeof useT>;
}) {
  const { tile, turn, view, setView, t } = props;
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [sharp, setSharp] = useState(false);
  useEffect(() => setSharp(false), [tile.close]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const quarter = turn % 2 === 1;
  // The picture as turned, at the size that fits the pane, then zoomed.
  const pw = natural ? (quarter ? natural.h : natural.w) : 3;
  const ph = natural ? (quarter ? natural.w : natural.h) : 2;
  const fit = size.w && size.h ? Math.min(size.w / pw, size.h / ph) : 0;
  const w = pw * fit * view.scale;
  const h = ph * fit * view.scale;
  // A picture larger than the pane cannot be moved past its edges; a smaller one stays in the middle.
  const hold = (c: number, span: number, room: number) => (span <= room ? 0.5 : Math.min(1 - room / 2 / span, Math.max(room / 2 / span, c)));
  const x = hold(view.x, w, size.w);
  const y = hold(view.y, h, size.h);
  const latest = useRef({ w, h, size, view });
  latest.current = { w, h, size, view };

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const { w, h, size, view } = latest.current;
      if (!w || !h) return;
      const r = el.getBoundingClientRect();
      const mx = e.clientX - r.left - size.w / 2;
      const my = e.clientY - r.top - size.h / 2;
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1);
      const scale = Math.min(MAX_ZOOM, Math.max(1, view.scale * Math.exp(-Math.max(-60, Math.min(60, delta)) * (e.ctrlKey ? 0.01 : 0.004))));
      if (scale === 1) return setView(FIT);
      // The point under the pointer stays under it.
      const px = hold(view.x, w, size.w) + mx / w;
      const py = hold(view.y, h, size.h) + my / h;
      const k = scale / view.scale;
      setView({ scale, x: px - mx / (w * k), y: py - my / (h * k) });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [setView]);

  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0 || view.scale <= 1) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, vx: x, vy: y };
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || !w || !h) return;
    setView((v) => ({ ...v, x: d.vx - (e.clientX - d.x) / w, y: d.vy - (e.clientY - d.y) / h }));
  };
  const onDoubleClick = (e: ReactMouseEvent) => {
    if (view.scale > 1) return setView(FIT);
    const r = box.current!.getBoundingClientRect();
    const scale = 3;
    setView({ scale, x: 0.5 + (e.clientX - r.left - size.w / 2) / w, y: 0.5 + (e.clientY - r.top - size.h / 2) / h });
  };
  // The image element is drawn unturned and turned about its centre, so its box swaps sides on a quarter turn.
  const iw = quarter ? h : w;
  const ih = quarter ? w : h;
  const style: CSSProperties = {
    width: iw,
    height: ih,
    left: size.w / 2 - x * w + w / 2 - iw / 2,
    top: size.h / 2 - y * h + h / 2 - ih / 2,
    transform: turn ? `rotate(${turn * 90}deg)` : undefined,
  };
  return (
    <div
      ref={box}
      className={`look-close-pane ${view.scale > 1 ? "zoomed" : ""} ${drag.current ? "dragging" : ""}`}
      onPointerEnter={() => props.onHover(true)}
      onPointerLeave={() => props.onHover(false)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={onDoubleClick}
    >
      {fit > 0 && (
        <>
          <img className="look-close-low" src={tile.url} alt="" draggable={false} style={style} onLoad={(e) => !natural && setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
          <img
            className={`look-close-high ${sharp ? "" : "waiting"}`}
            src={tile.close}
            alt=""
            draggable={false}
            style={style}
            onLoad={(e) => {
              setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
              setSharp(true);
            }}
          />
        </>
      )}
      {!fit && <img className="look-close-probe" src={tile.url} alt="" onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />}
      {!sharp && <span className="look-close-loading">{t.lookRendering}</span>}
      {props.labelled && (
        <div className="look-close-label glass" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
          <span>{tile.name}</span>
          <button className={`button ${props.chosen ? "" : "primary"}`} onClick={props.onChoose} {...tipProps(t.lookApplyThis, ["Enter"])}>
            {props.chosen ? t.lookChosen : t.lookApplyThis}
          </button>
        </div>
      )}
    </div>
  );
}
