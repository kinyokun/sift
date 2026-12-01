import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type AppleAlbum } from "../lib/api";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { Segmented, Sheet } from "../ui/controls";
import { Icon } from "../ui/Icon";

type Phase = "loading" | "ready" | "denied" | "error";

const LIMITS = [50, 200, 500, 0] as const;

/** Native macOS Apple Photos album browser backed by PhotoKit. */
export function ApplePhotosSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [phase, setPhase] = useState<Phase>("loading");
  const [errorMsg, setErrorMsg] = useState("");
  const [albums, setAlbums] = useState<AppleAlbum[]>([]);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState<number>(200);
  const [busy, setBusy] = useState<{ title: string; done: number; total: number } | null>(null);

  const load = useCallback(async () => {
    setPhase("loading");
    setErrorMsg("");
    try {
      const list = await api.applePhotosAlbums();
      setAlbums(list);
      setPhase("ready");
    } catch (e) {
      const msg = String(e);
      if (msg.includes("denied")) {
        setPhase("denied");
      } else {
        setErrorMsg(msg);
        setPhase("error");
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!busy) return;
    const off = listen<{ done: number; total: number; name: string }>("task-progress", (e) => {
      setBusy((cur) => (cur ? { ...cur, done: e.payload.done, total: e.payload.total } : cur));
    });
    return () => void off.then((f) => f());
  }, [!!busy]);

  const titleOf = useCallback((a: AppleAlbum) => (a.kind === "all" || !a.title ? t.allPhotos : a.title), [t.allPhotos]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return albums;
    return albums.filter((a) => titleOf(a).toLowerCase().includes(q));
  }, [albums, query, titleOf]);

  const smartAlbums = useMemo(() => filtered.filter((a) => a.kind !== "album"), [filtered]);
  const userAlbums = useMemo(() => filtered.filter((a) => a.kind === "album"), [filtered]);

  const openAlbum = async (album: AppleAlbum) => {
    const title = titleOf(album);
    const total = limit > 0 ? Math.min(limit, album.count) : album.count;
    setBusy({ title, done: 0, total });
    try {
      const dir = await api.applePhotosOpen(album.id, title, limit);
      setBusy(null);
      onClose();
      await useStore.getState().openFolder(dir);
    } catch (e) {
      const msg = String(e);
      setBusy(null);
      if (msg.includes("cancelled")) return;
      if (msg.includes("denied")) {
        setPhase("denied");
        return;
      }
      useStore.getState().notify(msg);
    }
  };

  const cancelExport = () => {
    api.cancelTask().catch(() => {});
  };

  const openPrivacy = () => {
    openUrl("x-apple.systempreferences:com.apple.preference.security?Privacy_Photos").catch(() => {});
  };

  const limitOptions = LIMITS.map((n) => ({
    value: String(n),
    label: n === 0 ? t.applePhotosAll : t.applePhotosLatest(n),
  }));

  return (
    <Sheet
      title={t.applePhotos}
      onClose={busy ? undefined : onClose}
      footer={
        busy ? (
          <button className="button" onClick={cancelExport}>
            {t.cancel}
          </button>
        ) : phase === "denied" ? (
          <>
            <button className="button" onClick={load}>
              {t.applePhotosRetry}
            </button>
            <button className="primary" onClick={openPrivacy}>
              {t.applePhotosOpenSettings}
            </button>
          </>
        ) : (
          <button className="button" onClick={onClose}>
            {t.close}
          </button>
        )
      }
    >
      {busy ? (
        <div className="ap-progress">
          <strong>{busy.title}</strong>
          <p className="note">{t.applePhotosLoading(busy.done, busy.total)}</p>
          <div className="ap-bar">
            <i style={{ width: `${busy.total ? Math.min(100, Math.round((busy.done / busy.total) * 100)) : 0}%` }} />
          </div>
          <p className="note">{t.applePhotosHint}</p>
        </div>
      ) : phase === "loading" ? (
        <div className="ap-state">
          <span className="spinner" />
          <p className="note">{t.applePhotosRequesting}</p>
        </div>
      ) : phase === "denied" ? (
        <div className="ap-state">
          <div className="ap-state-icon">
            <Icon name="photo" size={26} />
          </div>
          <strong>{t.applePhotosDeniedTitle}</strong>
          <p className="note">{t.applePhotosDeniedBody}</p>
        </div>
      ) : phase === "error" ? (
        <div className="ap-state">
          <strong>{t.applePhotosError}</strong>
          <p className="note">{errorMsg}</p>
        </div>
      ) : albums.length === 0 ? (
        <div className="ap-state">
          <p className="note">{t.applePhotosEmpty}</p>
        </div>
      ) : (
        <div className="ap-body">
          <div className="ap-controls">
            <div className="ap-limit-row">
              <span className="note">{t.applePhotosLimitLabel}</span>
              <Segmented value={String(limit)} options={limitOptions} onChange={(v) => setLimit(Number(v))} />
            </div>
            {albums.length > 6 && (
              <label className="ap-search">
                <Icon name="search" size={14} />
                <input
                  type="text"
                  value={query}
                  placeholder={t.applePhotosSearch}
                  spellCheck={false}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {query && (
                  <button className="lib-search-clear" aria-label={t.clearSearch} onClick={() => setQuery("")}>
                    <Icon name="x" size={12} />
                  </button>
                )}
              </label>
            )}
          </div>

          {smartAlbums.length > 0 && (
            <section className="ap-section">
              <header>{t.applePhotosSmart}</header>
              <div className="ap-list">
                {smartAlbums.map((a) => (
                  <button key={a.id} className="ap-row" onClick={() => void openAlbum(a)}>
                    <span className="ap-icon">
                      <Icon name={a.kind === "all" ? "allPhotos" : "photo"} size={16} />
                    </span>
                    <span className="ap-name">{titleOf(a)}</span>
                    <span className="ap-count">{a.count}</span>
                    <Icon name="chevronRight" size={14} className="ap-arrow" />
                  </button>
                ))}
              </div>
            </section>
          )}

          {userAlbums.length > 0 && (
            <section className="ap-section">
              <header>{t.applePhotosMine}</header>
              <div className="ap-list">
                {userAlbums.map((a) => (
                  <button key={a.id} className="ap-row" onClick={() => void openAlbum(a)}>
                    <span className="ap-icon">
                      <Icon name="folder" size={16} />
                    </span>
                    <span className="ap-name">{titleOf(a)}</span>
                    <span className="ap-count">{a.count}</span>
                    <Icon name="chevronRight" size={14} className="ap-arrow" />
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </Sheet>
  );
}
