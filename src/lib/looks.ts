import { open } from "@tauri-apps/plugin-dialog";
import { api, NO_LOOK, type LookInfo, type PresetKey } from "./api";
import { stringsFor, type Dict } from "./i18n";
import { useStore, type LookMeta, type LookSort } from "./store";
import type { MenuItem, MenuSearch } from "../ui/controls";

const NO_META: LookMeta = {};
/** A picker with more looks than this, or with groups, puts them one level down. */
const FLAT_MAX = 10;
const DIRECT_PINS = 3;
const DIRECT_GROUPS = 3;
export const SEARCH_GROUPS_AT = 8;
/** Looks listed as used lately. */
const RECENT_MAX = 12;

/** Where looks are gathered: everything, a smart collection, a type, a source, or one of the user's groups. */
export type Collection = "all" | "starred" | "recent" | "np3" | "lut" | "preset" | "photo" | "file" | "ungrouped" | `group:${string}`;

export const metaOf = (meta: Record<string, LookMeta>, id: string): LookMeta => meta[id] ?? NO_META;

/** The name a look goes by: a preset by its name in the language shown, any other by its own. */
export function lookName(look: LookInfo, t: Dict): string {
  return look.preset ? t.presetNames[look.preset] : look.name;
}

/** Where a look came from. */
export function sourceOf(look: LookInfo, meta: LookMeta): "preset" | "photo" | "file" {
  return look.preset ? "preset" : meta.source === "photo" ? "photo" : "file";
}

const byName = (t: Dict) => {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return (a: LookInfo, b: LookInfo) => collator.compare(lookName(a, t), lookName(b, t));
};

/** Pinned looks first, then in the order chosen. */
export function sortLooks(library: LookInfo[], meta: Record<string, LookMeta>, sort: LookSort, t: Dict): LookInfo[] {
  const name = byName(t);
  const order: Record<LookSort, (a: LookInfo, b: LookInfo) => number> = {
    name,
    added: (a, b) => b.added - a.added || name(a, b),
    used: (a, b) => (metaOf(meta, b.id).used ?? 0) - (metaOf(meta, a.id).used ?? 0) || name(a, b),
    kind: (a, b) => Number(a.kind !== "np3") - Number(b.kind !== "np3") || Number(!a.preset) - Number(!b.preset) || name(a, b),
  };
  return [...library].sort((a, b) => Number(!!metaOf(meta, b.id).pinned) - Number(!!metaOf(meta, a.id).pinned) || order[sort](a, b));
}

export function inCollection(look: LookInfo, meta: LookMeta, c: Collection, groups: string[]): boolean {
  switch (c) {
    case "all":
      return true;
    case "starred":
      return !!meta.starred;
    case "recent":
      return !!meta.used;
    case "np3":
      return look.kind === "np3";
    case "lut":
      return look.kind !== "np3";
    case "preset":
    case "photo":
    case "file":
      return sourceOf(look, meta) === c;
    case "ungrouped":
      return !meta.group || !groups.includes(meta.group);
    default:
      return meta.group === c.slice(6);
  }
}

/** The looks of a collection in the order they are shown; the recent ones are by when they were used. */
export function collectionLooks(library: LookInfo[], meta: Record<string, LookMeta>, c: Collection, groups: string[], sort: LookSort, t: Dict): LookInfo[] {
  const looks = library.filter((l) => inCollection(l, metaOf(meta, l.id), c, groups));
  if (c === "recent") return looks.sort((a, b) => (metaOf(meta, b.id).used ?? 0) - (metaOf(meta, a.id).used ?? 0)).slice(0, RECENT_MAX);
  return sortLooks(looks, meta, sort, t);
}

export function collectionName(c: Collection, t: Dict): string {
  if (c.startsWith("group:")) return c.slice(6);
  return t.lookCollections[c as Exclude<Collection, `group:${string}`>];
}

/** The looks the "next look" keys step through: the starred ones, or all of them when none is starred. */
export function cycleLooks(library: LookInfo[], meta: Record<string, LookMeta>, sort: LookSort, t: Dict): string[] {
  const starred = library.filter((l) => metaOf(meta, l.id).starred);
  return sortLooks(starred.length ? starred : library, meta, sort, t).map((l) => l.id);
}

/** Changes what is kept about looks. */
export function patchLooks(ids: string[], patch: (meta: LookMeta) => LookMeta) {
  const st = useStore.getState();
  const lookMeta = { ...st.settings.lookMeta };
  for (const id of ids) {
    const next = Object.fromEntries(Object.entries(patch(lookMeta[id] ?? NO_META)).filter(([, v]) => v !== undefined && v !== "" && v !== false));
    if (Object.keys(next).length) lookMeta[id] = next;
    else delete lookMeta[id];
  }
  st.setSettings({ lookMeta });
}

const sameName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

/** Makes a group, or finds the one of that name; returns its name, or null for an empty one. */
export function addGroup(name: string): string | null {
  const clean = name.trim().slice(0, 40);
  if (!clean) return null;
  const st = useStore.getState();
  const known = st.settings.lookGroups.find((g) => sameName(g, clean));
  if (known) return known;
  st.setSettings({ lookGroups: [...st.settings.lookGroups, clean] });
  return clean;
}

/** Renames a group and moves its looks along; false when another group has the name. */
export function renameGroup(from: string, to: string): boolean {
  const clean = to.trim().slice(0, 40);
  const st = useStore.getState();
  const { lookGroups, lookMeta } = st.settings;
  if (!clean || lookGroups.some((g) => g !== from && sameName(g, clean))) return false;
  const moved = Object.fromEntries(Object.entries(lookMeta).map(([id, m]) => [id, m.group === from ? { ...m, group: clean } : m]));
  st.setSettings({ lookGroups: lookGroups.map((g) => (g === from ? clean : g)), lookMeta: moved });
  return true;
}

/** Takes a group away; its looks stay, outside any group. */
export function removeGroup(name: string) {
  const st = useStore.getState();
  const { lookGroups, lookMeta } = st.settings;
  const kept = Object.fromEntries(Object.entries(lookMeta).map(([id, m]) => [id, m.group === name ? { ...m, group: undefined } : m]));
  st.setSettings({ lookGroups: lookGroups.filter((g) => g !== name), lookMeta: kept });
}

/** Asks for look files and adds them to the library, saying how many came in. */
export async function importLooks(): Promise<void> {
  const st = useStore.getState();
  const picked = await open({ multiple: true, filters: [{ name: stringsFor(st.settings.lang).looks, extensions: ["cube", "CUBE", "3dl", "3DL", "vlt", "VLT", "png", "PNG", "np3", "NP3"] }] });
  const sources = Array.isArray(picked) ? picked : picked ? [picked] : [];
  if (!sources.length) return;
  try {
    const before = st.library.length;
    const next = await api.importLooks(sources);
    st.setLibrary(next);
    st.notify(`lookImported:${Math.max(next.length - before, sources.length)}`);
  } catch (e) {
    // Earlier files in a batch may already have replaced a look of the same name.
    await api.listLooks().then(st.setLibrary).catch(() => {});
    st.notify(`error:${e}`);
  }
}

/** Adds the camera's own Picture Controls to the library. */
export async function addPresets(keys: PresetKey[]): Promise<void> {
  const st = useStore.getState();
  try {
    const known = new Set(st.library.map((l) => l.id));
    const next = await api.addPresetLooks(keys);
    st.setLibrary(next);
    st.notify(`presetsAdded:${next.filter((l) => !known.has(l.id)).length}`);
  } catch (e) {
    st.notify(`error:${e}`);
  }
}

/** Takes looks out of the library and forgets what was kept about them. */
export async function removeLooks(ids: string[]): Promise<void> {
  const st = useStore.getState();
  try {
    st.setLibrary(await api.removeLooks(ids));
    patchLooks(ids, () => NO_META);
  } catch (e) {
    st.notify(`error:${e}`);
  }
}

/** Saves the Picture Controls photos were shot with to the library (files given one per photo, the RAW where
 * there is one); the same recipe is kept once. Says what came in. */
export async function saveCameraLooks(files: string[]): Promise<void> {
  const st = useStore.getState();
  const known = new Set(st.library.map((l) => l.id));
  const ids = new Set<string>();
  let failed = "";
  for (const file of files) {
    try {
      ids.add(await api.saveCameraLook(file));
    } catch (e) {
      failed ||= String(e);
    }
  }
  if (!ids.size) return st.notify(files.length === 1 && failed ? `error:${failed}` : "noCameraLook");
  const library = await api.listLooks().catch(() => st.library);
  st.setLibrary(library);
  const added = [...ids].filter((id) => !known.has(id));
  patchLooks(added, (m) => ({ ...m, source: "photo" }));
  if (files.length === 1) {
    const look = library.find((l) => ids.has(l.id));
    return st.notify(`lookSaved:${look?.name ?? [...ids][0]}`);
  }
  st.notify(`cameraLooksSaved:${added.length}:${ids.size}`);
}

/** The look menu of the viewer and grid. Keep a short library flat and
 * preserve direct access to pinned looks and search in a larger one. */
export function lookPicker(opts: {
  t: Dict;
  library: LookInfo[];
  meta: Record<string, LookMeta>;
  groups: string[];
  sort: LookSort;
  /** The look of the photo, ticked; \`undefined\` ticks nothing (several photos). */
  current?: string | null;
  /** Offer the original (no look); with \`false\` it is left out. */
  original: boolean;
  pick: (look: string | null) => void;
  /** The viewer's wall, available without scrolling through the library. */
  compare?: MenuItem;
  /** Entries after the looks: saving the photo's own, import, the library. */
  extra: MenuItem[];
}): { items: MenuItem[]; search?: MenuSearch } {
  const { t, library, meta, groups, sort, current, pick } = opts;
  const item = (l: LookInfo): MenuItem => ({
    label: lookName(l, t),
    checked: current === l.id,
    icon: metaOf(meta, l.id).starred ? "star" : undefined,
    onSelect: () => pick(l.id),
  });
  const sorted = sortLooks(library, meta, sort, t);
  const head: MenuItem[] = [
    { label: t.lookAsShot, checked: current === null, onSelect: () => pick(null) },
    ...(opts.original ? [{ label: t.original, checked: current === NO_LOOK, onSelect: () => pick(NO_LOOK) }] : []),
    ...(opts.compare ? [opts.compare] : []),
  ];
  const tail: MenuItem[] = opts.extra.length ? ["divider", ...opts.extra] : [];
  // Partition a single sorted list instead of scanning and sorting it once per group.
  const byGroup = new Map(groups.map((name) => [name, [] as LookInfo[]]));
  const ungrouped: LookInfo[] = [];
  for (const look of sorted) {
    const group = metaOf(meta, look.id).group;
    const bucket = group ? byGroup.get(group) : undefined;
    (bucket ?? ungrouped).push(look);
  }
  const usedGroups = [...byGroup].filter(([, looks]) => looks.length);
  if (library.length <= FLAT_MAX && !usedGroups.length) {
    return { items: [...head, ...(sorted.length ? ["divider" as const] : []), ...sorted.map(item), ...tail] };
  }
  const search = (looks: LookInfo[]): MenuSearch => ({
    placeholder: t.filterLooks,
    find: (query) => {
      const q = query.trim().toLocaleLowerCase();
      const found = looks.filter((l) => {
        const m = metaOf(meta, l.id);
        return [lookName(l, t), m.note, m.group].some((value) => value?.toLocaleLowerCase().includes(q));
      });
      return found.length ? found.map(item) : [{ label: t.noMatchingLooks, disabled: true, onSelect: () => {} }];
    },
  });
  const level = (label: string, icon: string, looks: LookInfo[]) => ({
    label, icon, hint: String(looks.length), checked: looks.some((l) => l.id === current), items: looks.map(item),
    search: looks.length > FLAT_MAX ? search(looks) : undefined,
  });
  const pinned = sorted.filter((l) => metaOf(meta, l.id).pinned);
  const starred = sorted.filter((l) => metaOf(meta, l.id).starred);
  const recent = collectionLooks(library, meta, "recent", groups, sort, t);
  const items: MenuItem[] = [...head, "divider"];
  if (pinned.length) {
    items.push({ section: t.lookPinned });
    if (pinned.length > DIRECT_PINS + 1) {
      items.push(...pinned.slice(0, DIRECT_PINS).map(item), level(t.otherPinnedLooks, "pin", pinned.slice(DIRECT_PINS)));
    } else items.push(...pinned.map(item));
    items.push("divider");
  }
  if (starred.length) items.push(level(t.lookCollections.starred, "star", starred));
  if (recent.length) items.push(level(t.lookCollections.recent, "undo", recent));
  if (usedGroups.length) {
    const folders = usedGroups.map(([name, looks]) => level(name, "folder", looks));
    // Keep a user-created group called "Starred" distinct from the built-in collection.
    const reserved = new Set([t.lookCollections.starred, t.lookCollections.recent, t.lookCollections.all, t.lookCollections.ungrouped, t.otherPinnedLooks]);
    if (folders.length > DIRECT_GROUPS || folders.some((folder) => reserved.has(folder.label))) {
      items.push({
        label: t.lookGroups, icon: "folder", hint: String(folders.length), checked: folders.some((f) => f.checked), items: folders,
        search: folders.length < SEARCH_GROUPS_AT ? undefined : {
          placeholder: t.findLookGroup,
          find: (query) => {
            const q = query.trim().toLocaleLowerCase();
            const found = folders.filter((f) => f.label.toLocaleLowerCase().includes(q));
            return found.length ? found : [{ label: t.menuGroups.empty, disabled: true, onSelect: () => {} }];
          },
        },
      });
    } else items.push(...folders);
    if (ungrouped.length) items.push(level(t.lookCollections.ungrouped, "look", ungrouped));
  }
  items.push(level(t.lookCollections.all, "look", sorted), ...tail);
  return { items, search: search(sorted) };
}
