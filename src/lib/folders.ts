import type { Item } from "./api";

/** A folder of the one that is opened, as the folder tree shows it. `dir` is its path from the opened
 * folder ("" for that folder itself); `own` counts the photos in it, `total` those in it and below. */
export type FolderNode = { dir: string; name: string; own: number; total: number; children: FolderNode[]; cover: Item | null };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The folder `dir` is in; null for the opened folder itself. */
export function parentDir(dir: string): string | null {
  if (!dir) return null;
  const i = dir.lastIndexOf("/");
  return i < 0 ? "" : dir.slice(0, i);
}

/** `dir` and every folder above it, the opened folder first. */
export function ancestry(dir: string): string[] {
  const out: string[] = [];
  for (let d: string | null = dir; d !== null; d = parentDir(d)) out.unshift(d);
  return out;
}

/** The folders that hold `items`, with the folders between them and the opened folder (`rootName`),
 * children in natural name order. A folder's cover is the first of its photos, or of those below it. */
export function folderTree(items: Item[], rootName: string): { root: FolderNode; byDir: Map<string, FolderNode> } {
  const byDir = new Map<string, FolderNode>();
  const node = (dir: string): FolderNode => {
    let n = byDir.get(dir);
    if (n) return n;
    n = { dir, name: dir ? dir.slice(dir.lastIndexOf("/") + 1) : rootName, own: 0, total: 0, children: [], cover: null };
    byDir.set(dir, n);
    const up = parentDir(dir);
    if (up !== null) node(up).children.push(n);
    return n;
  };
  node("");
  for (const it of items) {
    const n = node(it.dir);
    n.own++;
    if (!n.cover) n.cover = it;
    for (let d = parentDir(it.dir); d !== null; d = parentDir(d)) {
      const up = byDir.get(d)!;
      up.total++;
      if (!up.cover) up.cover = it;
    }
    n.total++;
  }
  for (const n of byDir.values()) n.children.sort((a, b) => collator.compare(a.name, b.name));
  return { root: byDir.get("")!, byDir };
}

/** Whether the tree of `items` has the folder `dir`: photos are in it or below it. */
export function hasFolder(items: Item[], dir: string): boolean {
  if (!dir) return true;
  const below = `${dir}/`;
  return items.some((it) => it.dir === dir || it.dir.startsWith(below));
}

/** The nearest folder at or above `dir` that the tree of `items` still has. */
export function nearestFolder(items: Item[], dir: string): string {
  for (let d: string | null = dir; d !== null; d = parentDir(d)) if (hasFolder(items, d)) return d;
  return "";
}
