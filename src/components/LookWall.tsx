import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { NO_LOOK, imageUrl, isRawPath, type Item, type LookInfo } from "../lib/api";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { useWheelSize } from "../lib/wheelSize";
import { IconButton, tipProps } from "../ui/controls";
import { Icon } from "../ui/Icon";

/** Long edge of a tile's rendition. */
const TILE_EDGE = 640;
/** Concurrency for Nikon SDK renders (two helper processes). */
const NIKON_AT_ONCE = 2;
/** Width of a tile, which the slider and Ctrl + wheel change. */
const TILE_MIN = 160;
/** Tiles wider than this many device pixels are rendered at twice the size. */
const TILE_SHARP = 800;
/** The grid's gap and side padding (see `.look-wall-grid`). */
const GAP = 14;
const SIDES = 44;

type Props = {
  item: Item;
  /** The file looks are rendered from (see `lookSource`). */
  source: { path: string };
  looks: LookInfo[];
  /** Look of the photo now: a library look, `NO_LOOK`, or null for as shot. */
  current: string | null;
  /** Quarter turns clockwise the photo was given. */
  turn: number;
  onChoose: (look: string | null) => void;
  onClose: () => void;
};

/** One photo in every look of the library, side by side; a click picks one. */
export function LookWall({ item, source, looks, current, turn, onChoose, onClose }: Props) {
  const t = useT();
  const tileSize = useStore((s) => s.settings.wallTile);
  const nikonSdk = useStore((s) => !!s.info?.nikon_sdk);
  const atOnce = nikonSdk && /\.(nef|nrw)$/i.test(source.path) ? NIKON_AT_ONCE : Math.min(8, Math.max(4, navigator.hardwareConcurrency || 4));
  const setTile = (wallTile: number) => useStore.getState().setSettings({ wallTile });
  const grid = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [query, setQuery] = useState("");
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The largest tiles are two to a row; zooming on from there picks the one under the pointer.
  const tileMax = Math.max(TILE_MIN, Math.floor((width - SIDES - GAP) / 2));
  const shown = Math.min(tileSize, tileMax);
  const edge = shown * devicePixelRatio > TILE_SHARP ? TILE_EDGE * 2 : TILE_EDGE;
  useWheelSize(grid, {
    get: () => useStore.getState().settings.wallTile,
    set: setTile,
    min: TILE_MIN,
    max: tileMax,
    past: (at) => {
      const hit = document.elementFromPoint(at.clientX, at.clientY)?.closest<HTMLElement>(".look-tile");
      if (hit) hit.click();
    },
  });
  const allTiles = useMemo(
    () => [
      // Looks make ordinary pictures, so the photo as shot is one here too.
      { id: null as string | null, name: t.lookAsShot, url: imageUrl("screen", item.id, item.mtime, 1024, undefined, true) },
      ...(item.paths.some(isRawPath) ? [{ id: NO_LOOK as string | null, name: t.original, url: imageUrl("look", source.path, item.mtime, edge, NO_LOOK) }] : []),
      ...looks.map((l) => ({ id: l.id as string | null, name: l.name, url: imageUrl("look", source.path, item.mtime, edge, l.id) })),
    ],
    [item.id, item.mtime, item.paths, source.path, edge, looks, t.lookAsShot, t.original],
  );
  const q = query.trim().toLowerCase();
  const tiles = useMemo(() => (q ? allTiles.filter((tile) => tile.name.toLowerCase().includes(q)) : allTiles), [allTiles, q]);

  // Tiles are asked for in order, a few at a time; `settled` counts those that arrived or failed.
  const [settled, setSettled] = useState<Record<string, true>>({});
  useEffect(() => setSettled({}), [item.id]);
  const done = tiles.filter((tile) => settled[tile.url]).length;
  const settle = (url: string) => setSettled((s) => (s[url] ? s : { ...s, [url]: true }));

  return (
    <div className="look-wall" onClick={onClose}>
      <header className="look-wall-header glass" onClick={(e) => e.stopPropagation()} data-tauri-drag-region>
        <div className="look-wall-title" data-tauri-drag-region>
          <strong data-tauri-drag-region>{t.lookWallTitle}</strong>
          <span className="look-wall-count">{tiles.length}</span>
        </div>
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
        <IconButton icon="x" label={t.close} onClick={onClose} keys={["Escape"]} />
      </header>
      <div className="look-wall-grid" ref={grid} style={{ "--tile": `${shown}px` } as CSSProperties}>
        {tiles.map((tile, i) => {
          const active = tile.id === current;
          return (
            <button
              key={tile.id ?? "as-shot"}
              className={`look-tile ${active ? "on" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                onChoose(tile.id);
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
              </span>
              <span className="look-tile-name">{tile.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
