import { confirm } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { lazy, Suspense, useEffect, useState } from "react";
import { Icon } from "./ui/Icon";
import { ActionHud } from "./components/ActionHud";
import { CommandPalette } from "./components/CommandPalette";
import { ResumeReview } from "./components/ResumeReview";
import { Library } from "./components/Library";
import { Viewer } from "./components/Viewer";
import { Welcome, openFile } from "./components/Welcome";
import { WindowTitlebar } from "./components/WindowTitlebar";
import { api } from "./lib/api";
import { listen } from "@tauri-apps/api/event";
import { reasonOf } from "./lib/errors";
import { stringsFor, useLocale, useT } from "./lib/i18n";
import { APPLE, actionFor, comboOf, heldTooLong, isComposing, isTyping, sideKey } from "./lib/shortcuts";
import { folderName, framesOf, visibleEntries, useStore } from "./lib/store";
import { PasteEdits } from "./sheets/PasteEdits";
import { DeleteSheet } from "./sheets/Delete";
import { UnlockSheet } from "./sheets/Unlock";
import { KeysOverlay } from "./sheets/Keys";
import { ApplePhotosSheet } from "./sheets/Photos";
import { HelpSheet, PrivacySheet, SettingsSheet } from "./sheets/Settings";
import { ChangelogSheet, UpdateSheet } from "./sheets/Update";
import { Tips } from "./ui/Tip";

// Load the look manager and delivery controls only when opened.
const LooksSheet = lazy(() => import("./sheets/Looks").then((m) => ({ default: m.LooksSheet })));
const ExportSheet = lazy(() => import("./sheets/Export").then((m) => ({ default: m.ExportSheet })));
const FindRawSheet = lazy(() => import("./sheets/Export").then((m) => ({ default: m.FindRawSheet })));
const RenameSheet = lazy(() => import("./sheets/Export").then((m) => ({ default: m.RenameSheet })));
const TransferSheet = lazy(() => import("./sheets/Export").then((m) => ({ default: m.TransferSheet })));

/** Notices are raised with short codes so the store stays free of UI text. */
function useNotice(notice: { text: string } | null): string | null {
  const t = useT();
  const bin = t.trashName(useStore((s) => s.info?.platform === "macos"));
  if (!notice) return null;
  const [code, detail] = notice.text.split(/:(.*)/s);
  const why = (reason?: string) => (reason ? ` · ${reasonOf(reason, t)}` : "");
  const known: Record<string, string> = {
    error: `${t.notDone}${why(detail)}`,
    quitHeld: t.quitHeld,
    recipeMissing: t.recipeMissing,
    recipeNone: t.recipeNone,
    recipeTargetChanged: t.recipeTargetChanged,
    recipeLookGone: t.recipeLookGone,
    recipeDone: t.recipeDone(Number(detail)),
    copiedRecipe: t.copiedRecipe(detail ?? ""),
    passEmpty: t.passEmpty,
    passDone: t.passDone,
    sentAside: t.sentAside(Number(detail)),
    resultsPending: t.resultsPending,
    sessionFailed: t.sessionFailed,
    readOnly: t.readOnly,
    xmpFailed: t.xmpFailed,
    localPending: t.localPending,
    ratingsPublished: t.ratingsPublished,
    publishPartial: (([ok, failed]) => t.publishPartial(Number(ok), Number(failed)))((detail ?? "").split(",")),
    ratingBusy: t.ratingBusy,
    stackSelection: t.stackSelection,
    ratingPartial: (([ok, failed]) => t.ratingPartial(Number(ok), Number(failed)))((detail ?? "").split(",")),
    cacheError: t.cacheError,
    undone: t.undone,
    redone: t.redone,
    noUndo: t.noUndo,
    noRedo: t.noRedo,
    sidecar: t.sidecarNote,
    sidecarLocked: t.sidecarLockedNote,
    ratingFailed: `${t.ratingFailed}${why(detail)}`,
    noFace: t.noFace,
    sharpestNone: t.sharpestNone,
    noFaceNoAf: t.noFaceNoAf,
    noFocusData: t.noFocusData,
    noLevelData: t.noLevelData,
    originalNeedsRaw: t.originalNeedsRaw,
    resumed: t.resumed,
    lookImported: t.lookImported(Number(detail) || 0),
    lookSaved: t.lookSaved(detail ?? ""),
    lookApplied: t.lookApplied(Number(detail) || 0),
    presetsAdded: t.presetsAdded(Number(detail) || 0),
    noCameraLook: t.noCameraLook,
    cameraLooksSaved: (([added, found]) => t.cameraLooksSaved(Number(added) || 0, Number(found) || 0))((detail ?? "").split(":")),
    selectFirst: t.selectFirst,
    tagOn: t.tagOn(detail ?? ""),
    tagOff: t.tagOff(detail ?? ""),
    tagTaken: t.tagTaken,
    livePhotoSaved: t.livePhotoSaved(detail ?? ""),
    livePhotoSavedElsewhere: t.livePhotoSavedElsewhere(detail ?? ""),
    livePhotoFailed: `${t.livePhotoFailed}${why(detail)}`,
    savingToPhotos: t.savingToPhotos,
    savedToPhotos: (([n, live]) => t.savedToPhotos(Number(n) || 0, Number(live) || 0))((detail ?? "").split(",")),
    photosDenied: t.photosDenied,
    photosFailed: `${t.photosFailed}${why(detail)}`,
    shortcutClash: t.shortcutClash(t.actions[detail as keyof typeof t.actions] ?? detail ?? ""),
    refreshed: (([added, removed]) => t.refreshed(Number(added) || 0, Number(removed) || 0))((detail ?? "").split(",")),
    refreshedSame: t.refreshedSame,
    photoGone: t.photoGone,
    deleted: (([n, forGood, kept]) =>
      `${forGood === "1" ? t.deletedForGood(Number(n) || 0) : t.deleted(Number(n) || 0, bin)}${Number(kept) ? ` · ${t.lockedKept(Number(kept))}` : ""}`)((detail ?? "").split(",")),
    lockedKept: t.lockedKept(Number(detail) || 0),
    unlocked: t.unlocked(Number(detail) || 0),
    unlockFailed: (([n, reason]) => `${t.unlockFailed(Number(n) || 0)}${why(reason)}`)((detail ?? "").split(/,(.*)/s)),
    deleteFailed: (([n, reason]) => `${t.deleteFailed(Number(n) || 0)}${why(reason)}`)((detail ?? "").split(/,(.*)/s)),
    notImage: t.notImage(detail ?? ""),
    notFound: t.notFound(detail ?? ""),
    photosLibrary: t.photosLibraryNotice,
    copyingImage: t.copyingImage,
    copied: t.imageCopied,
    filesCopied: t.filesCopied(Number(detail)),
    renderedFilesCopied: t.keyEditor.copied(Number(detail)),
    copyFilesFailed: `${t.copyFilesFailed}${why(detail)}`,
    copyTextFailed: t.copyTextFailed,
    copiedValue: t.valueCopied,
    copyFailed: detail === "copyTooMany" || detail === "copyTooLarge" ? t.keyEditor.limit : `${t.copyFailed}${why(detail)}`,
    slideshow: t.slideshowStarted,
    orderHint: t.orderHint,
    clocksPick: t.clocksPick,
    clocksUndated: t.clocksUndated,
    clocksAligned: (([by, camera]) => t.clocksAligned(camera ?? "", by))((detail ?? "").split(/,(.*)/s)),
    renamed: t.renamed(Number(detail) || 0),
    renameUndone: t.renameUndone(Number(detail) || 0),
    renameFailed: `${t.renameFailed}${why(detail)}`,
  };
  return known[code] ?? notice.text;
}

function Notices() {
  const t = useT();
  const toast = useStore((s) => s.toast);
  const alert = useStore((s) => s.alert);
  const said = useNotice(toast);
  const warned = useNotice(alert);
  const { holdAlert, dismissAlert } = useStore.getState();
  return (
    <div className="toasts">
      {alert && (
        <div className="toast alert solid" role="alert" key={`a${alert.id}`} onPointerEnter={() => holdAlert(true)} onPointerLeave={() => holdAlert(false)}>
          <Icon name="clip" size={15} />
          <span>{warned}</span>
          <button className="icon-button" aria-label={t.close} onClick={dismissAlert}>
            <Icon name="x" size={14} />
          </button>
        </div>
      )}
      {toast && (
        <div className="toast solid" role="status" key={toast.id}>
          {said}
        </div>
      )}
    </div>
  );
}

export function App() {
  const t = useT();
  const folder = useStore((s) => s.folder);
  const viewer = useStore((s) => s.viewer);
  const sheet = useStore((s) => s.sheet);
  const setSheet = useStore((s) => s.setSheet);
  const locale = useLocale();
  const theme = useStore((s) => s.settings.theme);
  const [draggingOver, setDraggingOver] = useState(false);

  // Keep native window border / DWM frame tint aligned with Light / Dark / Auto setting.
  useEffect(() => {
    getCurrentWindow()
      .setTheme(theme === "auto" ? null : theme)
      .catch(() => {});
  }, [theme]);

  // Keep expensive RAW buffers warm for a quick round trip to the grid.
  // Reopening the viewer or an export cancels the pending release.
  const editing = !!viewer || !!sheet;
  useEffect(() => {
    if (editing) return;
    let active = true;
    const release = async () => {
      const done = await api.releaseRenderMemory().catch(() => true);
      if (active && !done) timer = window.setTimeout(release, 30_000);
    };
    let timer = window.setTimeout(release, 30_000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [editing, folder]);

  // Tauri awaits this callback before destroying the window. Keep the normal
  // close path for mobile and for a second close if a network volume hangs.
  // Quitting on macOS does not close the window; it asks in its own way (`quit.rs`).
  useEffect(() => {
    let closing = false;
    let slow = false;
    let deciding = false;
    const held = () => {
      if (!deciding) useStore.getState().notify("quitHeld");
    };
    const mayQuit = async () => {
      const st = useStore.getState();
      try {
        await st.flushEdits();
        return true;
      } catch {
        deciding = true;
        st.notify("sessionFailed");
        const words = stringsFor(st.settings.lang);
        try {
          return await confirm(words.quitUnsaved, {
            title: "Sift", kind: "warning", okLabel: words.quitDiscard, cancelLabel: words.quitStay,
          });
        } catch {
          return false;
        } finally {
          deciding = false;
        }
      }
    };
    const off = [
      getCurrentWindow().onCloseRequested(async (event) => {
        if (useStore.getState().info?.mobile) return;
        if (deciding || (closing && !slow)) return event.preventDefault();
        if (closing) return;
        closing = true;
        const timer = window.setTimeout(() => { slow = true; held(); }, 3000);
        if (!(await mayQuit())) {
          event.preventDefault();
          closing = false;
        }
        window.clearTimeout(timer);
        slow = false;
      }),
      listen("quit-requested", async () => {
        await api.quitProgress(false);
        const allowed = !deciding && await mayQuit();
        await api.quitProgress(true, !allowed);
      }),
      listen("quit-held", held),
    ].map((listening) => listening.catch(() => null));
    return () => off.forEach((o) => void o.then((f) => f?.()));
  }, []);

  // The menu bar on macOS is made outside the window.
  useEffect(() => {
    document.documentElement.lang = locale.html;
    api.setMenuLanguage(locale.messages.nativeMenu).catch(() => {});
  }, [locale]);

  useEffect(() => {
    useStore.getState().init();
    // A dropped folder opens directly; a dropped photo opens in the viewer, among the rest of its folder.
    const off = getCurrentWebview()
      .onDragDropEvent((e) => {
        if (e.payload.type === "enter" || e.payload.type === "over") {
          setDraggingOver(true);
          return;
        }
        setDraggingOver(false);
        if (e.payload.type !== "drop" || !e.payload.paths.length) return;
        useStore.getState().openPaths(e.payload.paths);
      })
      .catch(() => null);
    return () => void off.then((f) => f?.());
  }, []);

  // What the window is called in the taskbar, the Dock's menu and Mission Control: the photo, else the folder.
  const title = useStore((s) => {
    const id = s.viewer?.ids[s.viewer.index];
    const name = id ? id.split(/[\\/]/).pop() : s.folder ? folderName(s.folder) : null;
    return name ? `${name} — Sift` : "Sift";
  });
  useEffect(() => {
    getCurrentWindow().setTitle(title).catch(() => {});
  }, [title]);

  // The help key brings up the keyboard map on every screen and closes it again; so does refreshing, wherever a folder is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useStore.getState();
      if (isComposing(e)) return;
      const combo = comboOf(e);
      // Spotlight-style Command Palette: Cmd+K / Ctrl+K on desktop
      if ((combo === "Mod+K" || combo === "Ctrl+K") && !st.info?.mobile) {
        if (!st.sheet) {
          e.preventDefault();
          st.setPaletteOpen(!st.paletteOpen);
          return;
        }
      }
      if (st.paletteOpen || isTyping(e)) return;
      const undo = combo === "Mod+Z" || combo === "Ctrl+Z";
      const redo = combo === "Mod+Shift+Z" || combo === "Ctrl+Shift+Z" || combo === (APPLE ? "Ctrl+Y" : "Mod+Y");
      if ((undo || redo) && !st.sheet && st.folder && !st.loading && !e.defaultPrevented && !document.querySelector(".viewer.reviewing")) {
        e.preventDefault();
        if (redo) st.redoEdit();
        else st.undoEdit();
        return;
      }
      const { tabs } = st.settings;
      // Ctrl on every system, as in browsers. On macOS the page hears a key before the menu does, so ⌘W closes
      // the window, as the menu says, whenever it is let through here.
      if (e.code === "Tab" && e.ctrlKey && !e.metaKey && !e.altKey && !st.sheet && tabs.some((tab) => tab.path !== st.folder)) {
        e.preventDefault();
        st.stepTab(e.shiftKey ? -1 : 1);
        return;
      }
      if (combo === "Mod+W" && !st.sheet && st.folder && tabs.length > 1) {
        e.preventDefault();
        if (!e.repeat) st.closeTab(st.folder);
        return;
      }
      // Standard macOS / desktop Settings shortcut: Cmd+, / Ctrl+,
      if ((combo === "Mod+," || combo === "Ctrl+,") && !st.info?.mobile) {
        e.preventDefault();
        if (e.repeat || (st.sheet && st.sheet !== "settings")) return;
        if (st.sheet === "settings") st.setSheet(null);
        else st.openSettings("general");
        return;
      }
      const action = actionFor(st.settings.keys, e, st.settings.alternateKeys);
      // Only for what is handled here: a held Tab, say, still has to move through a sheet.
      if (action && ["copyEdits", "pasteEdits", "defer", "refresh", "openFile", "fullscreen", "help"].includes(action) && heldTooLong(action, e)) return e.preventDefault();
      if (!st.sheet && !st.viewer && st.folder && (action === "copyEdits" || action === "pasteEdits" || (action === "defer" && st.settings.twoPass))) {
        e.preventDefault();
        const items = framesOf(visibleEntries(st), st.selection.length ? st.selection : st.cursor ? [st.cursor] : []);
        if (!items.length) return st.notify("selectFirst");
        if (action === "copyEdits") return st.copyEdits(items.find((it) => it.id === st.cursor)?.id ?? items[0].id);
        if (action === "pasteEdits") return st.pasteEdits(items.map((it) => it.id));
        return st.defer(items.map((it) => it.id));
      }
      if (action === "refresh" && !st.sheet) {
        // Also keeps the webview from reloading the whole page on Ctrl+R.
        e.preventDefault();
        if (st.folder) st.refresh(true);
        return;
      }
      if (action === "openFile" && !st.sheet && !st.info?.mobile) {
        e.preventDefault();
        void openFile(stringsFor(st.settings.lang).photoFiles);
        return;
      }
      if (action === "fullscreen" && !st.info?.mobile && !st.sheet) {
        e.preventDefault();
        const win = getCurrentWindow();
        void win
          .isFullscreen()
          .then((full) => win.setFullscreen(!full))
          .catch(() => {});
        return;
      }
      if (action !== "help") return;
      if (st.sheet && st.sheet !== "keys" && st.sheet !== "help") return;
      e.preventDefault();
      st.setSheet(st.sheet === "keys" ? null : "keys");
    };
    const mouse = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      const st = useStore.getState();
      if (st.info?.mobile) return;
      // An outside pointerdown could dismiss a menu or backdrop before the
      // matching mousedown. Keep it open, without suppressing that mouse event.
      if (e.type === "pointerdown") {
        e.stopImmediatePropagation();
        return;
      }
      if (e.defaultPrevented) return;
      // Consume the webview's own history gesture including the release. A
      // shortcut recorder on this same window still gets the mousedown.
      e.preventDefault();
      e.stopPropagation();
      if (e.type !== "mousedown" || st.sheet || st.paletteOpen || document.querySelector('[role="dialog"], [role="menu"]')) return;
      const active = document.activeElement;
      if (active?.matches("input, textarea, select") || (active instanceof HTMLElement && active.isContentEditable)) return;
      const key = sideKey(e);
      if (key && actionFor(st.settings.keys, key, st.settings.alternateKeys)) {
        // Let the focused control handle the key before global handlers.
        (active ?? document.body).dispatchEvent(key);
      } else if (st.folder && st.tree && !st.viewer && !st.loading) {
        st.stepFolder(e.button === 3 ? -1 : 1, false);
      }
    };
    const buttons = ["pointerdown", "mousedown", "mouseup", "auxclick"] as const;
    window.addEventListener("keydown", onKey);
    for (const type of buttons) window.addEventListener(type, mouse, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      for (const type of buttons) window.removeEventListener(type, mouse, true);
    };
  }, []);

  const close = () => setSheet(null);
  return (
    <>
      {!folder ? <Welcome /> : <Library />}
      {folder && viewer && <Viewer />}
      {folder && <ResumeReview />}
      <Suspense fallback={null}>
        {sheet === "looks" && <LooksSheet onClose={close} />}
        {(sheet === "export" || sheet === "exportSelection" || sheet === "exportWinner") && folder && <ExportSheet key={sheet} onClose={close} />}
        {sheet === "pasteEdits" && folder && <PasteEdits onClose={close} />}
        {sheet === "findraw" && <FindRawSheet onClose={close} />}
        {sheet === "rename" && folder && <RenameSheet onClose={close} />}
        {sheet === "transfer" && folder && <TransferSheet onClose={close} />}
      </Suspense>
      {sheet === "settings" && <SettingsSheet onClose={close} />}
      {sheet === "help" && <HelpSheet onClose={close} />}
      {sheet === "privacy" && <PrivacySheet onClose={close} />}
      {sheet === "keys" && <KeysOverlay onClose={close} />}
      {sheet === "update" && <UpdateSheet onClose={close} />}
      {sheet === "changelog" && <ChangelogSheet onClose={() => useStore.getState().openSettings("about")} />}
      {sheet === "delete" && <DeleteSheet />}
      {sheet === "unlock" && <UnlockSheet />}
      {sheet === "photos" && <ApplePhotosSheet onClose={close} />}
      {draggingOver && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-box solid">
            <Icon name="folder" size={32} />
            <strong>{t.dropToOpen}</strong>
          </div>
        </div>
      )}
      <CommandPalette />
      <ActionHud />
      <Notices />
      <WindowTitlebar />
      <Tips />
    </>
  );
}
