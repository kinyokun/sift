import { useEffect, useMemo, useRef, useState } from "react";
import { imageUrl } from "../lib/api";
import { ancestry, type FolderNode } from "../lib/folders";
import { useT } from "../lib/i18n";
import { isComposing } from "../lib/shortcuts";
import { useStore } from "../lib/store";
import { IconButton, tipProps, type MenuItem } from "../ui/controls";
import { Icon } from "../ui/Icon";

/** Thumbnails of folder covers, the size the grid asks for, so the folder's first photo is in the cache when it is opened. */
const COVER_EDGE = 512;

/** The folders of the opened one as a tree in the sidebar: the folder shown and those above it are kept open. */
function FolderTree(props: { root: FolderNode; current: string; onOpen: (dir: string) => void }) {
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
            aria-level={depth + 1}
            aria-selected={on}
            aria-expanded={node.children.length ? expanded : undefined}
            {...tipProps(t.folderTip(node.own, node.total))}
            onClick={() => props.onOpen(node.dir)}
            onDoubleClick={() => node.children.length && toggle(node.dir)}
          >
            <Icon name="folder" size={16} fill={on} />
            <span>{node.name}</span>
            <b>{node.total}</b>
          </button>
        </div>
        {expanded && node.children.map((child) => branch(child, depth + 1))}
      </div>
    );
  };
  return (
    <div className="sb-tree" role="tree" aria-label={t.sidebarFolders} ref={box}>
      {branch(props.root, 0)}
    </div>
  );
}

function matches(byDir: Map<string, FolderNode>, query: string) {
  const q = query.trim().toLowerCase();
  const found: FolderNode[] = [];
  if (q) for (const n of byDir.values()) {
    if (n.dir && n.name.toLowerCase().includes(q)) found.push(n);
    if (found.length === 50) break;
  }
  return found;
}

/** Search the existing listing, including collapsed branches. A folder query
 * never changes the filter on the photos inside the destination. */
export function FolderSidebar({ root, byDir, current, onOpen, folded, onFold }: {
  root: FolderNode; byDir: Map<string, FolderNode>; current: string; onOpen: (dir: string) => void;
  folded: boolean; onFold: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const toggle = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const results = useMemo(() => matches(byDir, query ?? ""), [byDir, query]);
  const active = Math.min(index, results.length - 1);
  const searching = !!query?.trim();
  const close = () => { setQuery(null); toggle.current?.focus({ preventScroll: true }); };
  const go = (dir: string) => { close(); onOpen(dir); };
  useEffect(() => { setQuery(null); }, [current]);
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, results]);
  return (
    <section className="sb-section sb-folders">
      <header>
        <button className="sb-fold" aria-expanded={!folded} onClick={() => { setQuery(null); onFold(); }}>
          <Icon name={folded ? "chevronRight" : "chevronDown"} size={12} />{t.sidebarFolders}
        </button>
        <button ref={toggle} className="icon-button folder-search-toggle" aria-label={t.folderFind}
          aria-pressed={query !== null} {...tipProps(t.folderFind)} onClick={() => {
            if (folded) onFold();
            setQuery(query === null ? "" : null);
          }}>
          <Icon name={query === null ? "search" : "x"} size={15} />
        </button>
      </header>
      {!folded && query !== null && (
        <div className="lib-search folder-search">
          <Icon name="search" size={14} />
          <input autoFocus role="combobox" aria-expanded={searching} aria-controls={searching ? "folder-results" : undefined} aria-autocomplete="list"
            aria-activedescendant={active < 0 ? undefined : `folder-result-${active}`}
            aria-label={t.folderFind} placeholder={t.folderFind} spellCheck={false} value={query}
            onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
            onKeyDown={(e) => {
              if (isComposing(e.nativeEvent)) return;
              if (e.key === "Escape") close();
              else if (active >= 0 && e.key === "Enter") go(results[active].dir);
              else if (active >= 0 && e.key === "ArrowDown") setIndex((active + 1) % results.length);
              else if (active >= 0 && e.key === "ArrowUp") setIndex((active + results.length - 1) % results.length);
              else return;
              e.preventDefault();
              e.stopPropagation();
            }} />
        </div>
      )}
      {!folded && (
        <div className="sb-folders-body" hidden={searching}>
          <FolderTree root={root} current={current} onOpen={onOpen} />
        </div>
      )}
      {searching && <>
        <div ref={list} id="folder-results" role="listbox" className="sb-folders-body" aria-label={t.folderFind}>
          {results.map((n, i) => (
            <button key={n.dir} tabIndex={-1} role="option" id={`folder-result-${i}`} aria-selected={i === active}
              className={`sb-item folder-result ${i === active ? "on" : ""}`} onClick={() => go(n.dir)} {...tipProps(n.dir)}>
              <Icon name="folder" size={16} /><span>{n.name}<small>{n.dir.slice(0, -n.name.length - 1) || root.name}</small></span>
              <b>{n.total}</b>
            </button>
          ))}
        </div>
        {!results.length && <span role="status" className="sb-sublabel">{t.menuGroups.empty}</span>}
      </>}
    </section>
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

/** Folder-only pages always show their contents, even when the user has
 * put the covers away to work on photos in another folder. */
export function FolderCards({ folders, onOpen, canFold }: {
  folders: FolderNode[]; onOpen: (dir: string) => void; canFold: boolean;
}) {
  const t = useT();
  const layout = useStore((s) => s.settings.folderLayout) ?? (folders.length > 8 ? "list" : "covers");
  const hidden = useStore((s) => canFold && !!s.settings.folderCardsHidden);
  const set = useStore.getState().setSettings;
  const heading = <>{t.sidebarFolders}<i>{folders.length}</i></>;
  return (
    <>
      <div className="folder-heading">
        <h5>{canFold ? (
          <button aria-expanded={!hidden} onClick={() => set({ folderCardsHidden: !hidden })}>
            {heading}<Icon name={hidden ? "chevronRight" : "chevronDown"} size={14} />
          </button>
        ) : heading}</h5>
        {!hidden && <div className="folder-layout" role="group" aria-label={t.sidebarFolders}>
          <IconButton icon="gridSquare" size={15} label={t.folderCovers} active={layout === "covers"} onClick={() => set({ folderLayout: "covers" })} />
          <IconButton icon="rows" size={16} label={t.folderList} active={layout === "list"} onClick={() => set({ folderLayout: "list" })} />
        </div>}
      </div>
      {!hidden && <div className={`folder-cards ${layout}`}>
        {folders.map((node) => (
          <button key={node.dir} className="folder-card" {...tipProps(`${node.name} · ${t.folderTip(node.own, node.total)}`)} onClick={() => onOpen(node.dir)}>
            <span className="folder-card-cover" aria-hidden="true">
              {(layout === "list" ? node.covers.slice(0, 1) : node.covers).map((photo) => (
                <img key={photo.id + "|" + photo.mtime} src={imageUrl("thumb", photo.id, photo.mtime, COVER_EDGE)} alt=""
                  loading="lazy" decoding="async" draggable={false} onError={(e) => { e.currentTarget.hidden = true; }} />
              ))}
              <Icon name="folder" size={24} />
            </span>
            <span className="folder-card-detail">
              <Icon name="folder" size={17} fill />
              <span className="folder-card-text">
                <strong>{node.name}</strong>
                <span>{t.folderCard(node.total, node.children.length)}</span>
              </span>
              <Icon name="chevronRight" size={14} />
            </span>
          </button>
        ))}
      </div>}
    </>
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
  return matches(byDir, query)
    .map((n) => ({ label: n.dir, icon: "folder", hint: String(n.total), checked: current === n.dir, onSelect: () => onOpen(n.dir) }));
}
