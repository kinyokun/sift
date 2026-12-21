import { fileName, isRawPath, type Item } from "./api";
import type { Settings } from "./store";

export type Editors = Pick<Settings, "editor" | "editors" | "editorRaw" | "editorByExtension">;

export function editorList(s: Pick<Editors, "editor" | "editors">): string[] {
  // Before multiple editors were supported only the default was saved.
  const apps = [s.editor, ...(Array.isArray(s.editors) ? s.editors : [])];
  return [...new Set(apps.filter((app): app is string => typeof app === "string" && !!app))];
}

/** Accept pasted lists like “.NEF, *.arw、DNG”. Never treat a path or a wildcard as a rule. */
export function parseExtensions(text: string): string[] | null {
  const parts = text.normalize("NFKC").toLowerCase().split(/[\s,;、]+/).filter(Boolean);
  const extensions = parts.map((part) => part.replace(/^\*?\./, ""));
  return extensions.every((ext) => /^[a-z0-9][a-z0-9_+-]*$/.test(ext)) ? [...new Set(extensions)] : null;
}

/** Saved rules only refer to apps already chosen by the user. Removing an
 * editor forgets its rules, even if that editor is added again later. */
export function normalizeEditors(s: Editors) {
  const editors = editorList(s);
  const editorByExtension: Record<string, string> = {};
  for (const [key, app] of Object.entries(s.editorByExtension ?? {})) {
    if (!editors.includes(app)) continue;
    const parsed = parseExtensions(key);
    if (parsed?.length === 1) editorByExtension[parsed[0]] = app;
  }
  return { editor: editors[0] ?? null, editors, editorByExtension };
}

/** Choose one file per shot, independently of the preview selected in the grid. */
export function editorFile(item: Item, raw: boolean): string {
  if (item.paths.length < 2) return item.id;
  if (raw) return item.paths.find(isRawPath) ?? item.id;
  return item.paths.find((p) => /\.jpe?g$/i.test(p)) ?? item.paths.find((p) => !isRawPath(p)) ?? item.id;
}

export function editorForFile(path: string, s: Editors): string | null {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  const app = dot > 0 && s.editorByExtension?.[name.slice(dot + 1).toLowerCase()];
  return typeof app === "string" && s.editors.includes(app) ? app : s.editor;
}

/** One native hand-off per app. An explicit menu choice wins for the entire selection. */
export function editorBatches(items: Item[], s: Editors, chosen?: string): Map<string, string[]> {
  const batches = new Map<string, string[]>();
  for (const item of items) {
    const path = editorFile(item, s.editorRaw);
    const app = chosen ?? editorForFile(path, s);
    if (!app) continue;
    const batch = batches.get(app);
    if (batch) batch.push(path);
    else batches.set(app, [path]);
  }
  return batches;
}
