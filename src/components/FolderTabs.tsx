import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useEffect, useRef, useState } from "react";
import { useT } from "../lib/i18n";
import { folderName, useStore } from "../lib/store";
import { ContextMenu, Menu, tipProps, type MenuItem } from "../ui/controls";
import { Icon } from "../ui/Icon";
import { chooseFolder } from "./Welcome";

const parentName = (path: string) => folderName(path.replace(/[\\/]+$/, "").replace(/[\\/][^\\/]*$/, ""));

/** The folders kept open beside each other. A folder on its own needs no tab; the welcome screen shows every one left open. */
export function FolderTabs() {
  const t = useT();
  const tabs = useStore((s) => s.settings.tabs);
  const recents = useStore((s) => s.settings.recents);
  const folder = useStore((s) => s.folder);
  const platform = useStore((s) => s.info?.platform);
  const { openFolder, closeTab, closeOtherTabs, notify } = useStore.getState();
  const row = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  const shown = tabs.some((tab) => tab.path !== folder);

  useEffect(() => {
    row.current?.querySelector(".folder-tab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [folder, tabs, shown]);

  if (!shown) return null;
  const go = (path: string) => {
    if (path !== folder) void openFolder(path);
  };
  const add = async () => {
    try {
      const dir = await chooseFolder();
      if (dir) await openFolder(dir);
    } catch (why) {
      notify(`error:${why}`);
    }
  };
  const names = tabs.map((tab) => folderName(tab.path));
  const others = recents.filter((path) => !tabs.some((tab) => tab.path === path));
  const addItems: MenuItem[] = [
    { label: t.openFolder, icon: "folder", onSelect: () => void add() },
    ...(others.length ? ["divider" as const, { section: t.recent }] : []),
    ...others.map((path) => ({ label: folderName(path), hint: parentName(path), onSelect: () => go(path) })),
  ];
  return (
    <nav className="folder-tabs" aria-label={t.tabs} data-tauri-drag-region>
      <div
        className="folder-tab-row"
        ref={row}
        data-tauri-drag-region
        onWheel={(e) => {
          if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {tabs.map(({ path }, i) => (
          <div
            key={path}
            className={`folder-tab ${path === folder ? "on" : ""}`}
            onAuxClick={(e) => {
              if (e.button === 1) closeTab(path);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, path });
            }}
          >
            <button className="folder-tab-name" aria-current={path === folder ? "page" : undefined} {...tipProps(path)} onClick={() => go(path)}>
              <Icon name="folder" size={13} />
              <span>{names[i]}</span>
              {names.filter((name) => name === names[i]).length > 1 && <small>{parentName(path)}</small>}
            </button>
            <button className="folder-tab-close" aria-label={`${t.tabClose}: ${names[i]}`} {...tipProps(t.tabClose, path === folder ? ["Mod+W"] : undefined)} onClick={() => closeTab(path)}>
              <Icon name="x" size={11} />
            </button>
          </div>
        ))}
      </div>
      {folder && <Menu label={t.tabNew} items={addItems} button={<Icon name="plus" size={15} />} />}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={folderName(menu.path)}
          onClose={() => setMenu(null)}
          items={[
            { label: t.tabClose, icon: "x", onSelect: () => closeTab(menu.path) },
            { label: t.tabCloseOthers, disabled: tabs.length < 2, onSelect: () => closeOtherTabs(menu.path) },
            "divider",
            { label: t.revealIn(platform), icon: "folder", onSelect: () => void revealItemInDir(menu.path).catch((why) => notify(`error:${why}`)) },
          ]}
        />
      )}
    </nav>
  );
}
