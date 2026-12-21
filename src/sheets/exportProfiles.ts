import { isRawPath, type ExportDraft, type ExportKind, type ExportMode, type FrameOptions, type Item, type Output, type Tag } from "../lib/api";
import { tagsOf } from "../lib/store";
import { exportText } from "../lib/exportText";
import { markReady, savedMarks, toWatermark, type MarkPreset } from "./Watermark";

export type Labels = (typeof exportText)[keyof typeof exportText];
export type Style = {
  mode: ExportMode;
  size: number;
  quality: number;
  strip: boolean;
  portrait: boolean;
  marks: MarkPreset[];
  markId: string;
  marked: boolean;
  kind: ExportKind;
  byTag: boolean;
  renaming: boolean;
  plainTemplate: string;
  tagTemplate: string;
  start: number;
  options: FrameOptions;
};
export type Preset = { id: string; name: string; style: Style };
export type Book = { current: ExportMode; drafts: Record<ExportMode, Style>; custom: Preset[] };
export type Job = {
  style: Style; name: string; output: Output; draft: ExportDraft;
  items: Item[]; warning?: string;
  groups: { id: string; name: string; color: number | null; shots: number[] }[];
};
export const untagged = "";
export const bookKey = "sift.exportProfiles.v1";

function fresh(mode: ExportMode): Style {
  return {
    mode, size: mode === "share" ? 2048 : 0, quality: mode === "share" ? 87 : 93, strip: mode === "share", portrait: false,
    marks: savedMarks({}).marks, markId: "", marked: false, kind: "all",
    byTag: false, renaming: false, plainTemplate: "{date}_{seq}", tagTemplate: "{tag}_{seq}", start: 1,
    options: { style: "bar", dark: false, camera: true, lens: true, params: true, date: true, caption: "" },
  };
}
export function defaults(): Record<ExportMode, Style> {
  return { jpeg: fresh("jpeg"), share: fresh("share"), copy: fresh("copy"), frame: fresh("frame") };
}
function read(key: string) {
  try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
}
function normal(mode: ExportMode, fields: Partial<Style>): Style {
  const base = fresh(mode);
  return { ...base, ...fields, mode, ...savedMarks(fields), options: { ...base.options, ...fields.options } };
}
export function loadBook(mobile: boolean): Book {
  const drafts = defaults();
  const stored = read(bookKey) as Book | null;
  if (stored?.drafts && stored.current in drafts && Array.isArray(stored.custom)) {
    for (const mode of Object.keys(drafts) as ExportMode[]) drafts[mode] = normal(mode, stored.drafts[mode] ?? {});
    const custom = stored.custom.filter((p) => p?.name && p.style?.mode in drafts).map((p) => ({ ...p, style: normal(p.style.mode, p.style) }));
    return { drafts, custom, current: stored.current };
  }
  const old = read("sift.exportOutput") ?? {};
  for (const mode of Object.keys(drafts) as ExportMode[]) {
    const migrated = {
      ...old, ...savedMarks(old),
      plainTemplate: localStorage.getItem("sift.exportRename") || "{date}_{seq}",
      tagTemplate: localStorage.getItem("sift.exportRenameTag") || "{tag}_{seq}",
    };
    if (mode === "share") Object.assign(migrated, { size: 2048, quality: 87, strip: true, marked: false });
    drafts[mode] = normal(mode, migrated);
  }
  return { current: mobile ? "frame" : "copy", drafts, custom: [] };
}

/** Presets never carry a source, selection, destination or folder-specific tag IDs. */
export function profiles(book: Book, text: Labels): Preset[] {
  const styles = defaults();
  return (Object.keys(styles) as ExportMode[]).map<Preset>((mode) => ({
    id: mode, name: text.presets[mode],
    style: { ...styles[mode], marks: book.drafts[mode].marks, markId: book.drafts[mode].markId },
  })).concat({
    id: "portrait", name: text.portrait, style: {
      ...styles.share, marks: book.drafts.share.marks, markId: book.drafts.share.markId, size: 2160, portrait: true,
    },
  }, book.custom);
}

export function cleanName(s: string) {
  const name = s.replace(/[\u0000-\u001f/\\:*?"<>|]/g, "").trim().replace(/^[. ]+|[. ]+$/g, "").slice(0, 60);
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? "_" + name : name;
}

/** All preset destinations are distinct even on a case-insensitive volume. */
function subfolder(name: string, taken: Set<string>) {
  const base = cleanName(name.replace(/(\d):(\d)/g, "$1×$2")) || "_";
  let next = base;
  for (let n = 2; taken.has(next.normalize().toLowerCase()); ++n) next = base + "_" + n;
  taken.add(next.normalize().toLowerCase());
  return next;
}

export function plan(
  presets: Preset[], items: Item[], tags: Tag[], tagged: Record<string, string[]>,
  left: string[], untaggedName: string, pictures: Record<string, string | null>, text: Labels,
): Job[] {
  const taken = new Set<string>();
  return presets.map(({ style, name }) => {
    const { mode } = style;
    const raw = mode === "copy";
    const kind = raw ? style.kind : "all";
    const kept = raw && kind !== "all" ? items.filter((it) => it.paths.some((p) => (kind === "raw") === isRawPath(p))) : items;
    const shots = kept.map((it) => {
      if (mode === "frame") return [it.id];
      if (raw && kind !== "raw" && it.live && !it.paths.includes(it.live)) return [...it.paths, it.live];
      return it.paths;
    });
    const byTag = style.byTag && tags.length > 0;
    const groups: Job["groups"] = [];
    if (byTag) {
      const byId = new Map(tags.map((t) => [t.id, { ...t, shots: [] as number[] }]));
      const other = { id: untagged, name: untaggedName, color: null, shots: [] as number[] };
      kept.forEach((item, i) => {
        const ids = tagsOf(tagged, item).filter((id) => byId.has(id));
        if (!ids.length) other.shots.push(i);
        else for (const id of ids) byId.get(id)!.shots.push(i);
      });
      groups.push(...[...byId.values(), other].filter((g) => g.shots.length));
    }
    const folders = groups.filter((g) => !left.includes(g.id)).map((g) => ({ tag: g.name, shots: g.shots }));
    const included = new Set(folders.flatMap((f) => f.shots));
    const actual = byTag ? kept.filter((_, i) => included.has(i)) : kept;
    const template = (byTag ? style.tagTemplate : style.plainTemplate).trim();
    const rename = style.renaming && template ? { template, start: style.start } : null;
    const mark = style.marks.find((m) => m.id === style.markId) ?? style.marks[0];
    const wanted = style.marked && !raw;
    const valid = wanted && markReady(mark, pictures);
    const warning = !wanted || valid ? undefined : mark.kind === "text" ? text.emptyMark
      : mark.picture && pictures[mark.picture] === undefined ? text.loadingMark : text.missingMark;
    const subdir = presets.length > 1 ? subfolder(name, taken) : "";
    const output: Output = {
      size: raw ? 0 : style.size, quality: style.quality, strip: mode === "share" || (!raw && style.strip),
      share_jpeg: mode === "share", render_jpeg: mode === "jpeg", portrait_3_4: mode === "share" && style.portrait, originals: raw, subdir,
      watermark: valid ? toWatermark(mark) : null,
    };
    return {
      name: subdir || name, style, items: actual, warning, groups, output,
      draft: { mode, kind, shots: actual.length ? shots : [], rename, folders, subdir },
    };
  });
}
