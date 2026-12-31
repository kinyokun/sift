import { useEffect, useMemo, useRef, useState } from "react";
import { NO_LOOK, imageUrl, isRawPath } from "../lib/api";
import { useT } from "../lib/i18n";
import { lookName } from "../lib/looks";
import { findPhotos, previewSearchHit } from "../lib/libraryTools";
import { keyCaps } from "../lib/shortcuts";
import { settingsTabs } from "../lib/settingsTabs";
import { framesOf, lookOf, useStore, visibleEntries, type ThemeMode } from "../lib/store";
import { Icon } from "../ui/Icon";
import { useDialogFocus } from "../ui/useDialogFocus";
import { TagDot } from "./Tags";
import { chooseFolder, openFile } from "./Welcome";

type CmdItem = {
  id: string;
  group: string;
  label: string;
  sub?: string;
  icon?: string;
  tagColor?: number;
  thumb?: string;
  keys?: string;
  active?: boolean;
  keywords?: string;
  keepOpen?: boolean;
  run: () => void;
};

/** Spotlight-style Command Palette (⌘K) for instant navigation, filtering, looks, and actions. */
export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen);
  const setOpen = useStore((s) => s.setPaletteOpen);
  const t = useT();
  const folder = useStore((s) => s.folder);
  const viewer = useStore((s) => s.viewer);
  const items = useStore((s) => s.items);
  const itemById = useStore((s) => s.itemById);
  const selection = useStore((s) => s.selection);
  const cursor = useStore((s) => s.cursor);
  const tags = useStore((s) => s.tags);
  const library = useStore((s) => s.library);
  const looks = useStore((s) => s.looks);
  const filter = useStore((s) => s.filter);
  const starFilter = useStore((s) => s.starFilter);
  const hdrOnly = useStore((s) => s.hdrOnly);
  const typeFilter = useStore((s) => s.typeFilter);
  const tagFilter = useStore((s) => s.tagFilter);
  const cameraFilter = useStore((s) => s.cameraFilter);
  const lensFilter = useStore((s) => s.lensFilter);
  const cameras = useStore((s) => s.cameras);
  const lenses = useStore((s) => s.lenses);
  const settings = useStore((s) => s.settings);
  const info = useStore((s) => s.info);

  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [page, setPage] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dialog = useDialogFocus<HTMLDivElement>(() => setOpen(false), open);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setPage(0);
    setIndex(0);
  }, [open]);

  const commands = useMemo<CmdItem[]>(() => {
    if (!open) return [];
    const st = useStore.getState();
    const mobile = !!info?.mobile;
    const keys = settings.keys;
    const list: CmdItem[] = [];

    // 1. Core App & File Actions
    if (!mobile) {
      list.push({
        id: "open-folder",
        group: t.commandGroupActions,
        label: t.openFolder,
        icon: "folder",
        keywords: "open folder directory 打开文件夹 目录",
        run: async () => {
          const dir = await chooseFolder().catch(() => null);
          if (dir) await st.openFolder(dir);
        },
      });
      list.push({
        id: "open-file",
        group: t.commandGroupActions,
        label: t.openFile,
        icon: "photo",
        keys: keys.openFile,
        keywords: "open file photo image 打开照片",
        run: () => void openFile(t.photoFiles),
      });
    }
    if (info?.apple_photos) {
      list.push({
        id: "apple-photos",
        group: t.commandGroupActions,
        label: t.applePhotosOpen,
        icon: "allPhotos",
        keywords: "apple photos library icloud album 苹果照片 相册",
        run: () => st.setSheet("photos"),
      });
    }
    if (folder) {
      list.push(
        {
          id: "undo-edit",
          group: t.commandGroupActions,
          label: t.undoEdit,
          keys: "Mod+Z",
          keywords: "undo 撤销",
          run: st.undoEdit,
        },
        {
          id: "redo-edit",
          group: t.commandGroupActions,
          label: t.redoEdit,
          keys: "Mod+Shift+Z",
          keywords: "redo 重做",
          run: st.redoEdit,
        },
        {
          id: "export",
          group: t.commandGroupActions,
          label: t.export,
          icon: "export",
          keywords: "export save frame watermark 导出 边框 水印",
          run: () => st.setSheet("export"),
        },
        {
          id: "refresh",
          group: t.commandGroupActions,
          label: t.refresh,
          icon: "refresh",
          keys: keys.refresh,
          keywords: "refresh reload scan 刷新",
          run: () => void st.refresh(true),
        },
        {
          id: "transfer",
          group: t.commandGroupActions,
          label: t.transferTitle,
          icon: "transfer",
          keywords: "transfer lan qr phone share 局域网 传输 扫码",
          run: () => st.setSheet("transfer"),
        },
      );
      if (!mobile) {
        list.push(
          {
            id: "rename",
            group: t.commandGroupActions,
            label: t.renameTitle,
            icon: "rename",
            keywords: "rename batch 重命名",
            run: () => st.setSheet("rename"),
          },
          {
            id: "find-raw",
            group: t.commandGroupActions,
            label: t.findRaw,
            icon: "raw",
            keywords: "find raw match 找回",
            run: () => st.setSheet("findraw"),
          },
        );
      }
    }
    list.push(
      {
        id: "settings",
        group: t.commandGroupActions,
        label: t.settings,
        icon: "gear",
        keys: "Mod+,",
        keywords: "settings preferences 设置 偏好",
        run: () => st.openSettings("general"),
      },
      {
        id: "look-library",
        group: t.commandGroupActions,
        label: t.lookLibrary,
        icon: "sliders",
        keywords: "look library manage groups star pin 滤镜库 管理 分组 星标 置顶",
        run: () => st.setSheet("looks"),
      },
      {
        id: "keys",
        group: t.commandGroupActions,
        label: t.keysTitle,
        icon: "keyboard",
        keys: keys.help,
        keywords: "shortcuts keyboard map hotkeys 快捷键",
        run: () => st.setSheet("keys"),
      },
      {
        id: "help",
        group: t.commandGroupActions,
        label: t.help,
        icon: "help",
        keywords: "help guide onboarding 帮助",
        run: () => st.setSheet("help"),
      },
    );

    // 2. View & Appearance
    if (folder && !mobile) {
      if (!viewer) {
        list.push(
          {
            id: "toggle-sidebar",
            group: t.commandGroupView,
            label: settings.sidebar ? t.sidebarHide : t.sidebarShow,
            icon: "sidebar",
            keys: "Mod+\\",
            active: settings.sidebar,
            keywords: "sidebar panel 边栏",
            run: () => st.setSettings({ sidebar: !settings.sidebar }),
          },
          {
            id: "toggle-lib-inspector",
            group: t.commandGroupView,
            label: settings.libInspector ? t.libInspectorHide : t.libInspectorShow,
            icon: "inspector",
            keys: keys.info || settings.alternateKeys.info,
            active: settings.libInspector,
            keywords: "inspector info exif histogram 检查器 信息栏 直方图",
            run: () => st.setSettings({ libInspector: !settings.libInspector }),
          },
          {
            id: "grid-fit",
            group: t.commandGroupView,
            label: `${t.gridStyle}: ${t.gridFit}`,
            icon: "gridFit",
            active: settings.gridAspect === "fit",
            keywords: "grid fit aspect original 原比例 网格",
            run: () => st.setSettings({ gridAspect: "fit" }),
          },
          {
            id: "grid-square",
            group: t.commandGroupView,
            label: `${t.gridStyle}: ${t.gridSquare}`,
            icon: "gridSquare",
            active: settings.gridAspect === "square",
            keywords: "grid square apple photos fill crop 方格 铺满 照片墙",
            run: () => st.setSettings({ gridAspect: "square" }),
          },
          {
            id: "toggle-filenames",
            group: t.commandGroupView,
            label: t.fileNames,
            icon: "rename",
            active: settings.fileNames,
            keywords: "file names captions 文件名",
            run: () => st.setSettings({ fileNames: !settings.fileNames }),
          },
          {
            id: "toggle-stacks",
            group: t.commandGroupView,
            label: t.stackPhotos,
            icon: "stack",
            active: settings.stacks,
            keywords: "stack unstack fold collapse expand bursts 连拍 聚合 展开连拍 取消折叠 逐张显示",
            run: () => st.setSettings({ stacks: !settings.stacks }),
          },
          {
            id: "toggle-timelapse",
            group: t.commandGroupView,
            label: t.stackTimelapse,
            icon: "timelapse",
            active: settings.stackTimelapse,
            keywords: "stack unstack fold collapse expand time lapse timelapse interval Zeitraffer 延时摄影 间隔拍摄 缩时摄影 展开",
            run: () => st.setSettings({ stackTimelapse: !settings.stackTimelapse }),
          },
          {
            id: "toggle-series",
            group: t.commandGroupView,
            label: t.stackSeries,
            icon: "shift",
            active: settings.stackSeries,
            keywords: "stack unstack fold collapse expand brackets pixel shift 包围曝光 像素偏移 聚合 展开",
            run: () => st.setSettings({ stackSeries: !settings.stackSeries }),
          },
        );
      } else {
        list.push(
          {
            id: "viewer-info",
            group: t.commandGroupViewer,
            label: t.actions.info,
            icon: "inspector",
            keys: keys.info,
            active: settings.infoPinned,
            keywords: "inspector info exif 检查器 信息栏",
            run: () => st.setSettings({ infoPinned: !settings.infoPinned }),
          },
          {
            id: "viewer-filmstrip",
            group: t.commandGroupViewer,
            label: settings.filmstrip ? t.filmstripHide : t.filmstripShow,
            icon: "filmstrip",
            active: settings.filmstrip,
            keywords: "filmstrip ribbon 胶片条",
            run: () => st.setSettings({ filmstrip: !settings.filmstrip }),
          },
          {
            id: "viewer-af",
            group: t.commandGroupViewer,
            label: t.focusPoints,
            icon: "focus",
            keys: keys.af,
            active: settings.focusPoints,
            keywords: "focus af points 对焦点",
            run: () => st.setSettings({ focusPoints: !settings.focusPoints }),
          },
          {
            id: "viewer-clipping",
            group: t.commandGroupViewer,
            label: t.clipping,
            icon: "clip",
            keys: keys.clipping,
            active: settings.clipping,
            keywords: "clipping highlight shadow warning 过曝 欠曝",
            run: () => st.setSettings({ clipping: !settings.clipping }),
          },
          {
            id: "viewer-level",
            group: t.commandGroupViewer,
            label: t.level,
            icon: "level",
            keys: keys.level,
            active: settings.level,
            keywords: "level horizon 水平仪",
            run: () => st.setSettings({ level: !settings.level }),
          },
          {
            id: "viewer-back",
            group: t.commandGroupViewer,
            label: `${t.back} (${t.allPhotos})`,
            icon: "back",
            keys: "Escape",
            keywords: "close viewer grid back 返回 网格",
            run: () => st.closeViewer(),
          },
        );
      }
    }

    const themeOptions: [ThemeMode, string, string][] = [
      ["auto", t.themeAuto, "desktop"],
      ["light", t.themeLight, "sun"],
      ["dark", t.themeDark, "moon"],
    ];
    for (const [mode, label, icon] of themeOptions) {
      list.push({
        id: `theme-${mode}`,
        group: t.commandGroupView,
        label: `${t.appearance}: ${label}`,
        icon,
        active: settings.theme === mode,
        keywords: `theme appearance color mode ${mode} 外观 主题 深色 浅色 自动`,
        run: () => st.setSettings({ theme: mode }),
      });
    }

    // Keep the initial list short. Search can jump straight to the pane for a preference.
    for (const tab of settingsTabs(t, mobile)) {
      list.push({
        id: `settings-${tab.value}`,
        group: t.settings,
        label: tab.label,
        icon: tab.icon,
        keywords: tab.keywords,
        run: () => st.openSettings(tab.value),
      });
    }

    // 3. Library Filters (when folder is open)
    if (folder) {
      list.push(
        {
          id: "filter-all",
          group: t.commandGroupFilters,
          label: `${t.sidebarFilters}: ${t.allPhotos}`,
          icon: "allPhotos",
          active: filter === "all" && starFilter.length === 0 && !hdrOnly && typeFilter === "all" && !tagFilter.length && !cameraFilter && !lensFilter,
          keywords: "filter all reset 全部 重置 筛选",
          run: () => {
            if (viewer) st.closeViewer();
            st.clearFilters();
          },
        },
        {
          id: "filter-picked",
          group: t.commandGroupFilters,
          label: `${t.sidebarFilters}: ${t.filterPicked}`,
          icon: "check",
          active: filter === "picked",
          keywords: "filter picked picks flag 已选 筛选",
          run: () => {
            if (viewer) st.closeViewer();
            st.setFilter("picked");
          },
        },
        {
          id: "filter-unflagged",
          group: t.commandGroupFilters,
          label: `${t.sidebarFilters}: ${t.filterUnflagged}`,
          icon: "flagOff",
          active: filter === "unflagged",
          keywords: "filter unflagged unmarked 未标记",
          run: () => {
            if (viewer) st.closeViewer();
            st.setFilter("unflagged");
          },
        },
        {
          id: "filter-rejected",
          group: t.commandGroupFilters,
          label: `${t.sidebarFilters}: ${t.filterRejected}`,
          icon: "x",
          active: filter === "rejected",
          keywords: "filter rejected rejects 排除",
          run: () => {
            if (viewer) st.closeViewer();
            st.setFilter("rejected");
          },
        },
        {
          id: "filter-unrated",
          group: t.commandGroupFilters,
          label: `${t.stars}: ${t.unrated}`,
          icon: "star",
          active: starFilter.includes(0),
          keywords: "stars unrated 0 star 未打星",
          run: () => {
            if (viewer) st.closeViewer();
            st.toggleStarFilter(0);
          },
        },
      );
      for (const n of [1, 2, 3, 4, 5]) {
        list.push({
          id: `filter-star-${n}`,
          group: t.commandGroupFilters,
          label: `${t.stars}: ${t.starsExact(n)}`,
          icon: "star",
          active: starFilter.includes(n),
          keywords: `star rating ${n} 星`,
          run: () => {
            if (viewer) st.closeViewer();
            st.toggleStarFilter(n);
          },
        });
      }
      list.push(
        {
          id: "filter-raw",
          group: t.commandGroupFilters,
          label: `${t.filterType}: RAW`,
          icon: "raw",
          active: typeFilter === "raw",
          keywords: "raw filter type 类型",
          run: () => {
            if (viewer) st.closeViewer();
            st.setTypeFilter(typeFilter === "raw" ? "all" : "raw");
          },
        },
        {
          id: "filter-hdr",
          group: t.commandGroupFilters,
          label: t.hdrOnly,
          icon: "sparkles",
          active: hdrOnly,
          keywords: "hdr gainmap pq hlg",
          run: () => {
            if (viewer) st.closeViewer();
            st.setHdrOnly(!hdrOnly);
          },
        },
      );

      for (const tag of tags) {
        const active = tagFilter.includes(tag.id);
        list.push({
          id: `filter-tag-${tag.id}`,
          group: t.commandGroupFilters,
          label: `${t.tags}: ${tag.name}`,
          tagColor: tag.color,
          active,
          keywords: `tag label 标签 ${tag.name}`,
          run: () => {
            if (viewer) st.closeViewer();
            st.setTagFilter(active ? tagFilter.filter((x) => x !== tag.id) : [...tagFilter, tag.id]);
          },
        });
      }

      const uniqueCams = [...new Set(Object.values(cameras))];
      for (const cam of uniqueCams) {
        list.push({
          id: `filter-cam-${cam}`,
          group: t.commandGroupFilters,
          label: `${t.filterCamera}: ${cam}`,
          icon: "camera",
          active: cameraFilter === cam,
          keywords: `camera body 机身 ${cam}`,
          run: () => {
            if (viewer) st.closeViewer();
            st.setCameraFilter(cameraFilter === cam ? null : cam);
          },
        });
      }
      const uniqueLenses = [...new Set(Object.values(lenses))];
      for (const lens of uniqueLenses) {
        list.push({
          id: `filter-lens-${lens}`,
          group: t.commandGroupFilters,
          label: `${t.filterLens}: ${lens}`,
          icon: "aperture",
          active: lensFilter === lens,
          keywords: `lens 镜头 ${lens}`,
          run: () => {
            if (viewer) st.closeViewer();
            st.setLensFilter(lensFilter === lens ? null : lens);
          },
        });
      }

      // 4. Looks for current photo or selection
      const currentViewerItem = viewer ? itemById.get(viewer.ids[viewer.index]) : undefined;
      const gridTargets = selection.length ? selection : cursor ? [cursor] : [];
      const targetIds = currentViewerItem
        ? [currentViewerItem.id]
        : framesOf(visibleEntries(st), gridTargets).map((m) => m.id);
      if (targetIds.length > 0) {
        const currentLook = currentViewerItem ? lookOf(looks, currentViewerItem) : null;
        const applyLook = (lookId: string | null) => {
          const valid = lookId === NO_LOOK ? targetIds.filter((id) => itemById.get(id)?.paths.some(isRawPath)) : targetIds;
          if (!valid.length) return st.notify("originalNeedsRaw");
          st.setLook(valid, lookId);
          st.flashHud({ icon: "look", label: lookId === null ? t.lookAsShot : lookId === NO_LOOK ? t.original : ((l) => (l ? lookName(l, t) : lookId))(library.find((l) => l.id === lookId)), tone: "tint" });
        };
        list.push(
          {
            id: "look-as-shot",
            group: t.commandGroupLooks,
            label: `${t.looks}: ${t.lookAsShot}`,
            icon: "look",
            active: !!currentViewerItem && !currentLook,
            keywords: "look as shot camera default 相机直出 滤镜",
            run: () => applyLook(null),
          },
          {
            id: "look-original",
            group: t.commandGroupLooks,
            label: `${t.looks}: ${t.original}`,
            icon: "look",
            keys: keys.original,
            active: currentLook === NO_LOOK,
            keywords: "look original no look raw 原片 无滤镜",
            run: () => applyLook(NO_LOOK),
          },
        );
        for (const l of library) {
          const name = lookName(l, t);
          list.push({
            id: `look-${l.id}`,
            group: t.commandGroupLooks,
            label: `${t.looks}: ${name}`,
            icon: "look",
            active: currentLook === l.id,
            keywords: `look lut np3 filter 滤镜 ${name} ${l.name} ${settings.lookMeta[l.id]?.note ?? ""} ${settings.lookMeta[l.id]?.group ?? ""}`,
            run: () => applyLook(l.id),
          });
        }
      }
    }

    return list;
  }, [open, folder, viewer, info, settings, filter, starFilter, hdrOnly, typeFilter, tagFilter, cameraFilter, lensFilter, cameras, lenses, tags, library, looks, selection, cursor, itemById, t]);

  const results = useMemo<CmdItem[]>(() => {
    if (!open) return [];
    const q = query.trim().toLowerCase();
    const matched = !q
      ? commands.filter((command) => command.group !== t.settings).slice(0, 18)
      : commands.filter((c) => {
          const hay = `${c.label} ${c.sub ?? ""} ${c.keywords ?? ""} ${c.group}`.toLowerCase();
          return q.split(/\s+/).every((part) => hay.includes(part));
        });

    // The first six hits share the palette with commands. More results
    // are paged so a very broad query never loads a whole folder of images.
    if (q && folder && items.length) {
      const { matches, more } = findPhotos(items, q, page ? 6 + (page - 1) * 18 : 0, page ? 18 : 6);
      const photoHits: CmdItem[] = matches.map(({ item, name }) => ({
        id: `photo-${item.id}`,
        group: t.commandGroupPhotos,
        label: name,
        sub: [item.dir, name !== item.name ? item.name : ""].filter(Boolean).join(" · ") || undefined,
        thumb: imageUrl("thumb", item.id, item.mtime, 512),
        run: () => previewSearchHit(item.id),
      }));
      const turnPage = (next: number): CmdItem => ({
        id: `page-${next}`,
        label: next < page ? t.libraryTools.prevHits : page ? t.libraryTools.nextHits : t.libraryTools.moreHits,
        group: t.commandGroupPhotos,
        icon: next < page ? "back" : "forward",
        keepOpen: true,
        run: () => {
          setPage(next);
          setIndex(0);
          if (listRef.current) listRef.current.scrollTop = 0;
          inputRef.current?.focus();
        },
      });
      if (more) photoHits.push(turnPage(page + 1));
      if (page) return [...photoHits, turnPage(page - 1)];
      return [...photoHits, ...matched].slice(0, 24);
    }
    return matched.slice(0, 24);
  }, [open, query, commands, folder, items, t, page]);

  useEffect(() => {
    setIndex((i) => Math.min(Math.max(0, i), Math.max(0, results.length - 1)));
  }, [results.length]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>(".cmd-item.selected");
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [index, results]);

  if (!open) return null;

  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setIndex((i) => (results.length ? (i + step + results.length) % results.length : 0));
      inputRef.current?.focus({ preventScroll: true });
    } else if (e.key === "Enter" && e.target === inputRef.current && results[index]) {
      // After Tab, Enter activates the focused button itself (including Clear).
      e.preventDefault();
      e.stopPropagation();
      const chosen = results[index];
      if (!chosen.keepOpen) setOpen(false);
      chosen.run();
    }
  };

  // Group results preserving order
  const sections: { group: string; entries: { item: CmdItem; idx: number }[] }[] = [];
  results.forEach((item, idx) => {
    const last = sections[sections.length - 1];
    if (last && last.group === item.group) last.entries.push({ item, idx });
    else sections.push({ group: item.group, entries: [{ item, idx }] });
  });

  return (
    <div className="cmd-backdrop" onPointerDown={(e) => {
      if (e.target !== e.currentTarget) return;
      e.preventDefault();
      setOpen(false);
    }}>
      <div ref={dialog} tabIndex={-1} onKeyDown={onKey} className="cmd-palette solid" role="dialog" aria-modal="true" aria-label={t.commandPalette}>
        <div className="cmd-input-row">
          <Icon name="search" size={18} className="cmd-search-icon" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            placeholder={t.commandPlaceholder}
            aria-label={t.commandPlaceholder}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
              setIndex(0);
            }}
          />
          {query && (
            <button className="lib-search-clear" aria-label={t.clearSearch} onClick={() => (setQuery(""), setPage(0), setIndex(0), inputRef.current?.focus())}>
              <Icon name="x" size={12} />
            </button>
          )}
          <kbd className="cmd-esc">Esc</kbd>
        </div>

        <div className="cmd-list" ref={listRef} role="listbox">
          {sections.length === 0 ? (
            <div className="cmd-empty">{t.commandEmpty}</div>
          ) : (
            sections.map((sec) => (
              <div className="cmd-section" key={sec.group}>
                <header>{sec.group}</header>
                {sec.entries.map(({ item, idx }) => (
                  <button
                    key={item.id}
                    role="option"
                    aria-selected={idx === index}
                    className={`cmd-item ${idx === index ? "selected" : ""} ${item.active ? "active" : ""}`}
                    onFocus={() => setIndex(idx)}
                    onPointerMove={() => index !== idx && setIndex(idx)}
                    onClick={() => {
                      if (!item.keepOpen) setOpen(false);
                      item.run();
                    }}
                  >
                    {item.thumb ? (
                      <span className="cmd-thumb">
                        <img src={item.thumb} alt="" decoding="async" />
                      </span>
                    ) : item.tagColor != null ? (
                      <span className="cmd-icon">
                        <TagDot color={item.tagColor} />
                      </span>
                    ) : item.icon ? (
                      <span className="cmd-icon">
                        <Icon name={item.icon} size={15} />
                      </span>
                    ) : null}
                    <span className="cmd-text">
                      <strong>{item.label}</strong>
                      {item.sub && <small>{item.sub}</small>}
                    </span>
                    {item.active && (
                      <span className="cmd-check">
                        <Icon name="check" size={14} />
                      </span>
                    )}
                    {item.keys && (
                      <span className="cmd-keys">
                        {keyCaps(item.keys).map((cap, k) => (
                          <kbd key={k}>{cap}</kbd>
                        ))}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            ))
          )}
        </div>

        <footer className="cmd-footer">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> {t.commandFooterNav}
          </span>
          <span>
            <kbd>↩</kbd> {t.commandFooterRun}
          </span>
          <span>
            <kbd>Esc</kbd> {t.commandFooterClose}
          </span>
        </footer>
      </div>
    </div>
  );
}
