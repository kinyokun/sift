import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";

/**
 * Custom frameless titlebar for Windows, matching macOS's unified Liquid Glass
 * overlay window chrome while preserving native Windows 11 caption ergonomics
 * (46x32px flush top-right controls, Aero Snap drag region, double-click maximize).
 */
export function WindowTitlebar() {
  const t = useT();
  const info = useStore((s) => s.info);
  const folder = useStore((s) => s.folder);
  const viewer = useStore((s) => s.viewer);
  const sheet = useStore((s) => s.sheet);
  const paletteOpen = useStore((s) => s.paletteOpen);

  const enabled = info?.platform === "windows" && !info?.mobile;
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [focused, setFocused] = useState(() => (typeof document !== "undefined" ? document.hasFocus() : true));

  useEffect(() => {
    if (!enabled) {
      delete document.documentElement.dataset.winChrome;
      return;
    }
    const win = getCurrentWindow();
    let alive = true;
    const sync = () => {
      win
        .isMaximized()
        .then((v) => alive && setMaximized(!!v))
        .catch(() => {});
      win
        .isFullscreen()
        .then((v) => alive && setFullscreen(!!v))
        .catch(() => {});
    };
    sync();
    const unlisten = win.onResized(sync).catch(() => null);
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      alive = false;
      void unlisten.then((f) => f?.());
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      delete document.documentElement.dataset.winChrome;
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    document.documentElement.dataset.winChrome = fullscreen ? "0" : "1";
    window.dispatchEvent(new Event("resize"));
  }, [enabled, fullscreen]);

  if (!enabled || fullscreen) return null;

  const darkSurface = !!viewer || !!sheet || paletteOpen;
  const showBrand = !!folder && !sheet && !paletteOpen;
  const win = getCurrentWindow();

  return (
    <div
      className={`win-titlebar ${darkSurface ? "dark" : ""} ${!focused ? "unfocused" : ""}`}
      data-tauri-drag-region
    >
      <div className="win-titlebar-brand" aria-hidden="true">
        {showBrand && (
          <>
            <svg className="win-brand-mark" width="13" height="13" viewBox="236 236 560 560">
              <path
                d="M560 292C544 289 528 288 510 288C430 288 372 330 372 398C372 468 432 492 512 514C596 538 660 566 660 638C660 708 596 744 512 744C450 744 400 722 372 688"
                fill="none"
                stroke="currentColor"
                strokeWidth="92"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle className="win-brand-dot" cx="642" cy="352" r="54" />
            </svg>
            <span>Sift</span>
          </>
        )}
      </div>

      <div className="win-controls" role="group" aria-label="Window controls">
        <button
          type="button"
          className="win-ctl"
          tabIndex={-1}
          aria-label={t.winMinimize}
          title={t.winMinimize}
          onClick={() => void win.minimize().catch(() => {})}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <line x1="1" y1="5.5" x2="9" y2="5.5" stroke="currentColor" strokeWidth="1" shapeRendering="crispEdges" />
          </svg>
        </button>

        <button
          type="button"
          className="win-ctl"
          tabIndex={-1}
          aria-label={maximized ? t.winRestore : t.winMaximize}
          title={maximized ? t.winRestore : t.winMaximize}
          onClick={() => void win.toggleMaximize().catch(() => {})}
        >
          {maximized ? (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path
                d="M2.5 3.5h4.5a.5.5 0 0 1 .5.5v4.5a.5.5 0 0 1-.5.5H2.5a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5zM3.5 3.5V2a.5.5 0 0 1 .5-.5h4a.5.5 0 0 1 .5.5v4a.5.5 0 0 1-.5.5H7.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1"
              />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <rect x="1.5" y="1.5" width="7" height="7" rx="0.8" fill="none" stroke="currentColor" strokeWidth="1" />
            </svg>
          )}
        </button>

        <button
          type="button"
          className="win-ctl close"
          tabIndex={-1}
          aria-label={t.close}
          title={t.close}
          onClick={() => void win.close().catch(() => {})}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}
