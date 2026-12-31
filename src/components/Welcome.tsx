import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { PHOTO_EXTENSIONS, api, imageUrl, type Album } from "../lib/api";
import { recentSummaries } from "../lib/recent";
import { useLocale, useT } from "../lib/i18n";
import { APPLE, isComposing, isTyping } from "../lib/shortcuts";
import { folderName, useStore, type ThemeMode } from "../lib/store";
import { tipProps } from "../ui/controls";
import { Icon } from "../ui/Icon";
import { FolderTabs } from "./FolderTabs";

export async function chooseFolder(): Promise<string | null> {
  const picked = await open({ directory: true, multiple: false });
  return typeof picked === "string" ? picked : null;
}

/** Asks for a photo to look at; `name` labels the kinds of file offered. */
export async function chooseFile(name: string): Promise<string | null> {
  // File managers on Linux tell .JPG from .jpg.
  const extensions = [...PHOTO_EXTENSIONS, ...PHOTO_EXTENSIONS.map((e) => e.toUpperCase())];
  const picked = await open({ multiple: false, directory: false, filters: [{ name, extensions }] });
  return typeof picked === "string" ? picked : null;
}

/** Opens a photo picked in the file dialog, in the viewer among the rest of its folder. */
export async function openFile(name: string) {
  const st = useStore.getState();
  try {
    const file = await chooseFile(name);
    if (file) await st.openPath(file);
  } catch (e) {
    st.notify(`error:${e}`);
  }
}

/** Mobile: pick files in the system picker and copy them into a new album. */
export async function importPhotos(): Promise<string | null> {
  const picked = await open({ multiple: true, directory: false });
  const sources = Array.isArray(picked) ? picked : picked ? [picked] : [];
  if (!sources.length) return null;
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", ".");
  return api.importFiles(sources, stamp);
}

function Mark() {
  return (
    <div className="mark-badge" aria-hidden="true">
      <svg className="mark" viewBox="236 236 560 560">
        <path
          d="M560 292C544 289 528 288 510 288C430 288 372 330 372 398C372 468 432 492 512 514C596 538 660 566 660 638C660 708 596 744 512 744C450 744 400 722 372 688"
          fill="none"
          stroke="currentColor"
          strokeWidth="84"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle className="mark-focus" cx="642" cy="352" r="46" />
      </svg>
    </div>
  );
}

/** Subtle multi-petal icon reminiscent of macOS Photos. */
function PhotosFlower() {
  const petals = [
    ["#ff9500", 0],
    ["#ffcc00", 45],
    ["#34c759", 90],
    ["#30b0c7", 135],
    ["#007aff", 180],
    ["#5856d6", 225],
    ["#af52de", 270],
    ["#ff2d55", 315],
  ] as const;
  return (
    <svg className="photos-flower" width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
      {petals.map(([fill, deg]) => (
        <rect
          key={deg}
          x="10.2"
          y="2.2"
          width="3.6"
          height="7.6"
          rx="1.8"
          fill={fill}
          opacity="0.88"
          transform={`rotate(${deg} 12 12)`}
        />
      ))}
    </svg>
  );
}

/** Shortens a parent path for the recent list, keeping the informative tail. */
function parentPath(full: string): string {
  const parent = full.replace(/[\\/][^\\/]+$/, "");
  if (parent === full) return "";
  const path = parent.replace(/^\/Users\/[^/]+/, "~");
  // Keep the last two directories visible. Hover still shows the full path.
  return path.length <= 38 ? path : path.replace(/^.*[\\/][^\\/]+([\\/][^\\/]+[\\/][^\\/]+)$/, "…$1");
}

const THEME_CYCLE: ThemeMode[] = ["auto", "light", "dark"];

export function Welcome() {
  const t = useT();
  const info = useStore((s) => s.info);
  const recents = useStore((s) => s.settings.recents);
  const theme = useStore((s) => s.settings.theme);
  const openFolder = useStore((s) => s.openFolder);
  const removeRecent = useStore((s) => s.removeRecent);
  const clearRecents = useStore((s) => s.clearRecents);
  const setSheet = useStore((s) => s.setSheet);
  const setSettings = useStore((s) => s.setSettings);
  const setPaletteOpen = useStore((s) => s.setPaletteOpen);
  const notify = useStore((s) => s.notify);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [busy, setBusy] = useState(false);
  const mobile = !!info?.mobile;
  const applePhotos = !!info?.apple_photos;
  const hasRecents = !mobile && recents.length > 0;
  const [summaries, setSummaries] = useState(recentSummaries);
  const locale = useLocale().format;
  useEffect(() => {
    const update = () => setSummaries(recentSummaries());
    update();
    window.addEventListener("sift-recent-cover", update);
    return () => window.removeEventListener("sift-recent-cover", update);
  }, [recents]);

  useEffect(() => {
    if (mobile) api.listAlbums().then(setAlbums).catch(() => {});
  }, [mobile]);

  // Quick-launch recent folders with Cmd+1..6 on desktop Welcome screen.
  useEffect(() => {
    if (mobile || !recents.length) return;
    const onKey = (e: KeyboardEvent) => {
      const st = useStore.getState();
      if (st.sheet || st.paletteOpen || isComposing(e) || isTyping(e)) return;
      const mod = APPLE ? e.metaKey : e.ctrlKey;
      if (!mod || e.shiftKey || e.altKey) return;
      const m = /^Digit([1-6])$/.exec(e.code);
      if (!m) return;
      const idx = Number(m[1]) - 1;
      if (recents[idx]) {
        e.preventDefault();
        void openFolder(recents[idx]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobile, recents, openFolder]);

  const primary = async () => {
    try {
      if (!mobile) {
        const dir = await chooseFolder();
        if (dir) await openFolder(dir);
        return;
      }
      setBusy(true);
      const album = await importPhotos();
      if (album) await openFolder(album);
    } catch (e) {
      notify(`error:${e}`);
    } finally {
      setBusy(false);
    }
  };

  const cycleTheme = () => {
    const next = THEME_CYCLE[(THEME_CYCLE.indexOf(theme) + 1) % THEME_CYCLE.length];
    setSettings({ theme: next });
  };
  const themeIcon = theme === "light" ? "sun" : theme === "dark" ? "moon" : "desktop";
  const themeLabel = theme === "light" ? t.themeLight : theme === "dark" ? t.themeDark : t.themeAuto;

  return (
    <main className={`welcome ${hasRecents ? "two-col" : ""}`} data-tauri-drag-region>
      {!mobile && <FolderTabs />}
      <div className="welcome-shell" data-tauri-drag-region>
        <section className="welcome-card" data-tauri-drag-region>
          <Mark />
          <div className="welcome-brand" data-tauri-drag-region>
            <h1>Sift</h1>
            {info?.version && <span className="welcome-ver">v{info.version}</span>}
          </div>
          <p className="tagline">{t.appTagline}</p>

          <div className="welcome-actions">
            <button className="primary large" onClick={primary} disabled={busy}>
              <Icon name={mobile ? "plus" : "folder"} size={17} />
              <span>{mobile ? t.importPhotos : t.openFolder}</span>
            </button>
            {!mobile && (
              <div className="welcome-sub-actions">
                <button className="button large" onClick={() => openFile(t.photoFiles)}>
                  <Icon name="photo" size={16} />
                  <span>{t.openFile}</span>
                </button>
                {applePhotos && (
                  <button className="button large apple-photos-btn" onClick={() => setSheet("photos")}>
                    <PhotosFlower />
                    <span>{t.applePhotos}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {!mobile && (
            <div className="welcome-drop-hint">
              <Icon name="sparkles" size={13} />
              <span>{t.dropHint}</span>
            </div>
          )}
        </section>

        {hasRecents && (
          <section className="recents" data-tauri-drag-region>
            <div className="recents-head" data-tauri-drag-region>
              <h3 data-tauri-drag-region>{t.recent}</h3>
              <button className="link" onClick={clearRecents}>
                {t.clearRecents}
              </button>
            </div>
            <div className="recent-list">
              {recents.map((r, i) => {
                const detail = summaries[r];
                return (
                <div key={r} className="recent-item">
                  <button className="recent-open" {...tipProps(r)} onClick={() => openFolder(r)}>
                    <span className="recent-icon">
                      {detail?.cover ? <img alt="" src={detail.cover} /> : <Icon name="folder" size={17} />}
                    </span>
                    <span className="recent-meta">
                      <strong>{folderName(r)}</strong>
                      <small>{parentPath(r) || r}</small>
                      {detail && <small className="recent-progress">
                        <span>{t.recentProgress(detail.viewed, detail.count)}</span>
                        <time>{new Date(detail.time).toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</time>
                      </small>}
                      {detail && <progress max={Math.max(1, detail.count)} value={detail.viewed} aria-label={t.recentProgress(detail.viewed, detail.count)} />}
                    </span>
                    {i < 6 && <kbd className="recent-kbd">{APPLE ? `⌘${i + 1}` : `^${i + 1}`}</kbd>}
                    <Icon name="chevronRight" size={14} className="recent-arrow" />
                  </button>
                  <button
                    className="recent-remove"
                    aria-label={t.removeRecent}
                    {...tipProps(t.removeRecent)}
                    onClick={() => removeRecent(r)}
                  >
                    <Icon name="x" size={12} />
                  </button>
                </div>
              );})}
            </div>
          </section>
        )}
      </div>

      {mobile && albums.length > 0 && (
        <section className="albums">
          <h3>{t.albums}</h3>
          <div className="album-grid">
            {albums.map((a) => (
              <button key={a.path} className="album" onClick={() => openFolder(a.path)}>
                {a.cover && <img src={imageUrl("thumb", a.cover, 0, 512)} alt="" />}
                <span>{a.name || t.allPhotos}</span>
                <small>{t.photos(a.count)}</small>
              </button>
            ))}
          </div>
        </section>
      )}
      {mobile && albums.length === 0 && <p className="hint center">{t.emptyLibraryHint}</p>}

      <nav className="welcome-links glass">
        {!mobile && (
          <button className="welcome-pill" onClick={() => setPaletteOpen(true)} {...tipProps(t.commandPalette, ["Mod+K"])}>
            <Icon name="command" size={13} />
            <span>{t.commandPalette}</span>
          </button>
        )}
        {!mobile && (
          <button className="welcome-pill" onClick={cycleTheme} {...tipProps(`${t.appearance}: ${themeLabel}`)}>
            <Icon name={themeIcon} size={13} />
            <span>{themeLabel}</span>
          </button>
        )}
        <button className="welcome-pill" onClick={() => setSheet("settings")} {...tipProps(t.settings, mobile ? undefined : ["Mod+,"])}>
          <Icon name="gear" size={13} />
          <span>{t.settings}</span>
        </button>
        {!mobile && (
          <button className="welcome-pill" onClick={() => setSheet("keys")}>
            <Icon name="keyboard" size={13} />
            <span>{t.keysTitle}</span>
          </button>
        )}
        <button className="welcome-pill" onClick={() => setSheet("privacy")}>
          <Icon name="lock" size={13} />
          <span>{t.privacy}</span>
        </button>
        <button className="welcome-pill" onClick={() => setSheet("help")}>
          <Icon name="help" size={13} />
          <span>{t.help}</span>
        </button>
      </nav>
    </main>
  );
}
