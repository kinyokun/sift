import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { PHOTO_EXTENSIONS, api, imageUrl, type Album } from "../lib/api";
import { useT } from "../lib/i18n";
import { folderName, useStore } from "../lib/store";
import { tipProps } from "../ui/controls";
import { Icon } from "../ui/Icon";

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
    st.notify(String(e));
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

/** Shortens a parent path for the recent list, keeping the informative tail. */
function parentPath(full: string): string {
  const parent = full.replace(/[\\/][^\\/]+$/, "");
  return parent === full ? "" : parent.replace(/^\/Users\/[^/]+/, "~");
}

export function Welcome() {
  const t = useT();
  const info = useStore((s) => s.info);
  const recents = useStore((s) => s.settings.recents);
  const openFolder = useStore((s) => s.openFolder);
  const removeRecent = useStore((s) => s.removeRecent);
  const clearRecents = useStore((s) => s.clearRecents);
  const setSheet = useStore((s) => s.setSheet);
  const notify = useStore((s) => s.notify);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [busy, setBusy] = useState(false);
  const mobile = !!info?.mobile;
  const applePhotos = !!info?.apple_photos;
  const hasRecents = !mobile && recents.length > 0;

  useEffect(() => {
    if (mobile) api.listAlbums().then(setAlbums).catch(() => {});
  }, [mobile]);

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
      notify(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className={`welcome ${hasRecents ? "two-col" : ""}`} data-tauri-drag-region>
      <div className="welcome-shell" data-tauri-drag-region>
        <section className="welcome-card" data-tauri-drag-region>
          <Mark />
          <h1>Sift</h1>
          <p className="tagline">{t.appTagline}</p>
          <div className="welcome-actions">
            <button className="primary large" onClick={primary} disabled={busy}>
              <Icon name={mobile ? "plus" : "folder"} size={17} />
              {mobile ? t.importPhotos : t.openFolder}
            </button>
            {!mobile && (
              <button className="button large" onClick={() => openFile(t.photoFiles)}>
                <Icon name="photo" size={17} />
                {t.openFile}
              </button>
            )}
            {applePhotos && (
              <button className="button large" onClick={() => setSheet("photos")}>
                <Icon name="allPhotos" size={17} />
                {t.applePhotosOpen}
              </button>
            )}
          </div>
          {!mobile && <div className="welcome-drop-hint">{t.dropHint}</div>}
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
              {recents.map((r) => (
                <div key={r} className="recent-item">
                  <button className="recent-open" onClick={() => openFolder(r)}>
                    <span className="recent-icon">
                      <Icon name="folder" size={17} />
                    </span>
                    <span className="recent-meta">
                      <strong>{folderName(r)}</strong>
                      <small>{parentPath(r) || r}</small>
                    </span>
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
              ))}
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

      <nav className="welcome-links">
        <button className="welcome-pill" onClick={() => setSheet("settings")}>
          <Icon name="gear" size={14} />
          {t.settings}
        </button>
        {!mobile && (
          <button className="welcome-pill" onClick={() => setSheet("keys")}>
            <Icon name="keyboard" size={14} />
            {t.keysTitle}
          </button>
        )}
        <button className="welcome-pill" onClick={() => setSheet("help")}>
          <Icon name="help" size={14} />
          {t.help}
        </button>
      </nav>
    </main>
  );
}
