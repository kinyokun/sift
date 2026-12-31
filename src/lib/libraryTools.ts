import { create } from "zustand";
import { fileName, type Item } from "./api";
import { framesOf, useStore, visibleEntries } from "./store";

type State = ReturnType<typeof useStore.getState>;
type Filters = Pick<State, "filter" | "starFilter" | "hdrOnly" | "typeFilter" | "cameraFilter" | "lensFilter" | "focalFilter" | "tagFilter" | "query">;
export const libraryFilters = ({ filter, starFilter, hdrOnly, typeFilter, cameraFilter, lensFilter, focalFilter, tagFilter, query }: Filters): Filters =>
  ({ filter, starFilter, hdrOnly, typeFilter, cameraFilter, lensFilter, focalFilter, tagFilter, query });

export type Preset = { name: string; filters: Omit<Filters, "tagFilter">; tagNames: string[] };
export function snapshot(name: string, s: State): Preset {
  const { tagFilter, ...filters } = libraryFilters(s);
  const tagNames = tagFilter.map((id) => s.tags.find((tag) => tag.id === id)?.name).filter((n): n is string => !!n);
  return { name, filters, tagNames };
}

/** IDs only mean something in one folder. A missing tag must not silently widen the result. */
export function presetFilters(preset: Preset, tags: State["tags"]): Filters | null {
  const tagFilter: string[] = [];
  for (const name of preset.tagNames) {
    const tag = tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
    if (!tag) return null;
    tagFilter.push(tag.id);
  }
  return libraryFilters({ ...preset.filters, tagFilter });
}

export const TOOLS = ["size", "aspect", "presets", "sort", "looks", "tags", "inspector", "export", "refresh", "undo", "redo", "names"] as const;
export type Tool = typeof TOOLS[number];
export const CAPTIONS = ["focal", "aperture", "shutter", "iso", "camera", "lens", "date", "time"] as const;
export type Caption = typeof CAPTIONS[number];
type Preferences = { order: Tool[]; hidden: Tool[]; captions: Caption[]; presets: Preset[]; tipsHidden: boolean };
export const DEFAULT_TOOLS: Pick<Preferences, "order" | "hidden"> = { order: [...TOOLS], hidden: ["refresh", "undo", "redo", "names"] };
const STORAGE = "sift.libraryTools.v1";
function load(): Preferences {
  const defaults = { ...DEFAULT_TOOLS, captions: [], presets: [], tipsHidden: false };
  try {
    const prefs = JSON.parse(localStorage.getItem(STORAGE) ?? "{}") as Partial<Preferences>;
    const order = [...new Set((prefs.order ?? []).filter((k) => TOOLS.includes(k)))];
    return {
      order: [...order, ...TOOLS.filter((k) => !order.includes(k))],
      hidden: (prefs.hidden ?? defaults.hidden).filter((k) => TOOLS.includes(k)),
      captions: (prefs.captions ?? []).filter((k) => CAPTIONS.includes(k)),
      presets: (prefs.presets ?? []).filter((p) => typeof p?.name === "string" && Array.isArray(p.filters?.starFilter) && typeof p.filters?.query === "string"
        && Array.isArray(p.tagNames) && p.tagNames.every((tag) => typeof tag === "string")),
      tipsHidden: prefs.tipsHidden === true,
    };
  } catch {
    return defaults;
  }
}

/** Library UI preferences live on this device, separate from photo edits. */
export const useLibraryTools = create<Preferences>(() => load());
export function configure(patch: Partial<Preferences>) {
  useLibraryTools.setState(patch);
  try {
    localStorage.setItem(STORAGE, JSON.stringify(useLibraryTools.getState()));
  } catch {
    useStore.getState().notify("sessionFailed");
  }
}

/** Return only rows for this page plus a lookahead. Do not build the sorted
 * grid or allocate thumbnail URLs for every match on every key stroke. */
export function findPhotos(items: Item[], query: string, offset: number, count: number) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  const matches: { item: Item; name: string }[] = [];
  let skipped = 0;
  for (const item of items) {
    const dir = item.dir.toLowerCase();
    const match = (name: string) => {
      const lower = name.toLowerCase();
      return terms.every((term) => lower.includes(term) || dir.includes(term));
    };
    const name = match(item.name) ? item.name : item.paired ? item.paths.map(fileName).find(match) : undefined;
    if (!name || skipped++ < offset) continue;
    if (matches.length === count) return { matches, more: true };
    matches.push({ item, name });
  }
  return { matches, more: false };
}

let returning = false;
/** A command-palette jump is temporary. Returning from the viewer puts the
 * user back in the original grid while keeping edits made in the viewer. */
export function previewSearchHit(id: string) {
  const s = useStore.getState();
  const item = s.itemById.get(id);
  if (!item) return;
  const cells = visibleEntries(s);
  if (!returning) {
    const { folder, cursor, subfolder, expanded } = s;
    const filters = libraryFilters(s);
    const selected = new Set([...framesOf(cells, s.selection).map((m) => m.id), ...s.hiddenSelection]);
    const grid = document.querySelector<HTMLElement>(".library .grid-scroller");
    const top = grid?.scrollTop ?? 0;
    returning = true;
    const unsubscribe = useStore.subscribe((next, previous) => {
      if (next.folder === folder && !next.loading && (next.viewer || !previous.viewer)) return;
      unsubscribe();
      returning = false;
      if (next.folder !== folder || next.loading) return;
      const restored = { ...filters, subfolder, expanded, tagFilter: filters.tagFilter.filter((key) => next.tags.some((tag) => tag.id === key)) };
      const opened = new Set(expanded);
      const selection: string[] = [];
      let focus: string | null = null;
      for (const cell of visibleEntries({ ...next, ...restored })) {
        if (cell.id === cursor) focus = cell.id;
        if (!selected.size) continue;
        const picked = cell.members.filter((m) => selected.delete(m.id));
        if (!picked.length) continue;
        if (cell.stack && picked.length !== cell.members.length) {
          opened.add(cell.stack.key);
          selection.push(...picked.map((m) => m.id));
        } else selection.push(cell.id);
      }
      const hiddenSelection = next.settings.keepSelectionOnFilter ? [...selected].filter((key) => next.itemById.has(key)) : [];
      // Treat a cross-folder preview like Back. A late toolbar or cover
      // measurement would otherwise put the grid at the top again.
      useStore.setState({
        ...restored, cursor: focus, expanded: [...opened], selection, hiddenSelection,
        returned: next.subfolder !== subfolder ? next.tree : next.returned,
      });
      // Let folder navigation and the cursor scroll run before restoring the exact position.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const now = useStore.getState();
        if (grid?.isConnected && !now.viewer && now.folder === folder && now.subfolder === subfolder) grid.scrollTop = top;
      }));
    });
  }
  if (!cells.some((cell) => cell.members.some((m) => m.id === id))) {
    if (s.tree && item.dir !== s.subfolder) s.setSubfolder(item.dir, true);
    s.clearFilters();
  }
  s.openViewer(id);
}
