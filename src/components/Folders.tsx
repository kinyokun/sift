import { useEffect, useRef, useState } from "react";
import { imageUrl } from "../lib/api";
import { ancestry, type FolderNode } from "../lib/folders";
import { useT } from "../lib/i18n";
import { tipProps, type MenuItem } from "../ui/controls";
import { Icon } from "../ui/Icon";

/** Thumbnails of folder covers, the size the grid asks for, so the folder's first photo is in the cache when it is opened. */
const COVER_EDGE = 512;

/** The folders of the opened one as a tree in the sidebar: the folder shown and those above it are kept open. */
export function FolderTree(props: { root: FolderNode; current: string; onOpen: (dir: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState<Set<string>>(() => new Set(ancestry(props.current)));
  useEffect(() => {
    setOpen((was) => {
      const path = ancestry(props.current);
      if (path.every((d) => was.has(d))) return was;
      return new Set([...was, ...path]);
    });
  }, [props.current]);
  const toggle = (dir: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(dir)) next.add(dir);
      return next;
    });
  // The row of the folder shown is brought into view once the folders above it are open.
  const box = useRef<HTMLDivElement>(null);
  const brought = useRef<string | null>(null);
  useEffect(() => {
    if (brought.current === props.current) return;
    const row = box.current?.querySelector(".sb-item.on");
    if (!row) return;
    brought.current = props.current;
    row.scrollIntoView({ block: "nearest" });
  }, [props.current, open]);
  const branch = (node: FolderNode, depth: number): React.ReactNode => {
    const expanded = open.has(node.dir);
    const on = node.dir === props.current;
    return (
      <div key={node.dir} className="sb-branch" role="none">
        <div className="sb-tree-row" style={{ "--depth": depth } as React.CSSProperties}>
          {node.children.length > 0 ? (
            <button className="sb-twist" aria-label={expanded ? t.folderCollapse : t.folderExpand} aria-expanded={expanded} onClick={() => toggle(node.dir)}>
              <Icon name={expanded ? "chevronDown" : "chevronRight"} size={11} />
            </button>
          ) : (
            <i className="sb-twist" aria-hidden="true" />
          )}
          <button
            className={`sb-item ${on ? "on" : ""}`}
            role="treeitem"
            aria-selected={on}
            aria-expanded={node.children.length ? expanded : undefined}
            {...tipProps(t.folderTip(node.own, node.total))}
            onClick={() => props.onOpen(node.dir)}
            onDoubleClick={() => node.children.length && toggle(node.dir)}
          >
            <Icon name="folder" size={15} />
            <span>{node.name}</span>
            <b>{node.total}</b>
          </button>
        </div>
        {expanded && node.children.map((child) => branch(child, depth + 1))}
      </div>
    );
  };
  return (
    <div className="sb-tree" role="tree" ref={box}>
      {branch(props.root, 0)}
    </div>
  );
}

/** The way from the opened folder down to the one shown, as a menu: every name in full, however deep it goes. */
export function folderPath(current: string, rootName: string, onOpen: (dir: string) => void): MenuItem[] {
  return ancestry(current).map((dir, depth) => ({
    label: dir ? dir.slice(dir.lastIndexOf("/") + 1) : rootName,
    icon: "folder",
    depth,
    checked: dir === current,
    onSelect: () => onOpen(dir),
  }));
}

/** The folders inside the one shown, above its photos: each with its first photo, opened by a click. */
export function FolderCards(props: { folders: FolderNode[]; onOpen: (dir: string) => void }) {
  const t = useT();
  return (
    <div className="folder-cards">
      {props.folders.map((node) => (
        <button key={node.dir} className="folder-card" {...tipProps(t.folderTip(node.own, node.total))} onClick={() => props.onOpen(node.dir)}>
          <span className="folder-card-cover">
            {node.cover ? <img src={imageUrl("thumb", node.cover.id, node.cover.mtime, COVER_EDGE)} alt="" loading="lazy" decoding="async" draggable={false} /> : null}
            <Icon name="folder" size={node.cover ? 14 : 22} />
          </span>
          <span className="folder-card-text">
            <strong>{node.name}</strong>
            <span>{t.folderCard(node.total, node.children.length)}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

/** The folder tree as menus, for when the sidebar is hidden: a folder with folders inside opens a level of them. */
export function folderMenu(root: FolderNode, current: string, onOpen: (dir: string) => void, thisFolder: string): MenuItem[] {
  const here = (node: FolderNode): MenuItem => ({ label: node.name, icon: "folder", hint: `${thisFolder} · ${node.own}`, checked: current === node.dir, onSelect: () => onOpen(node.dir) });
  const entry = (node: FolderNode): MenuItem =>
    node.children.length
      ? {
          label: node.name,
          icon: "folder",
          hint: String(node.total),
          checked: current === node.dir || current.startsWith(`${node.dir}/`),
          items: [here(node), "divider", ...node.children.map(entry)],
        }
      : { label: node.name, icon: "folder", hint: String(node.total), checked: current === node.dir, onSelect: () => onOpen(node.dir) };
  return [here(root), "divider", ...root.children.map(entry)];
}

/** Every folder of the tree whose name has `query` in it, by its whole path. */
export function findFolders(byDir: Map<string, FolderNode>, query: string, current: string, onOpen: (dir: string) => void): MenuItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return [...byDir.values()]
    .filter((n) => n.dir && n.name.toLowerCase().includes(q))
    .slice(0, 50)
    .map((n) => ({ label: n.dir, icon: "folder", hint: String(n.total), checked: current === n.dir, onSelect: () => onOpen(n.dir) }));
}
