import { useEffect, useLayoutEffect, useRef, useState } from "react";

const MAX_LOADED_CACHE = 8000;
const RETRY_DELAYS_MS = [120, 300, 700, 1400, 2500];
const MAX_RETRIES = RETRY_DELAYS_MS.length;

/** Tracks thumbnail URLs decoded in this session so cached thumbnails render instantly even during fast flings. */
const loadedThumbs = new Set<string>();

export function isThumbLoaded(src: string): boolean {
  return loadedThumbs.has(src);
}

export function markThumbLoaded(src: string) {
  if (loadedThumbs.has(src)) return;
  if (loadedThumbs.size >= MAX_LOADED_CACHE) {
    let drop = 1000;
    for (const k of loadedThumbs) {
      loadedThumbs.delete(k);
      if (--drop <= 0) break;
    }
  }
  loadedThumbs.add(src);
}

function urlForAttempt(src: string, attempt: number): string {
  if (attempt <= 0) return src;
  return `${src}${src.includes("?") ? "&" : "?"}r=${attempt}`;
}

type Props = {
  src: string;
  /** True while user is flinging past at very high velocity; uncached images wait until scroll slows/stops. */
  deferred?: boolean;
  /** Incremented whenever the scroll container settles so any shed/aborted image immediately self-heals. */
  settleSeq?: number;
  className?: string;
  style?: React.CSSProperties;
  onLoad?: (e: React.SyntheticEvent<HTMLImageElement>) => void;
  onErrorFinal?: () => void;
};

/**
 * Resilient thumbnail `<img>` designed for high-speed scrolling over local and NAS SMB folders:
 * - Renders immediately without flicker when already decoded in this session.
 * - Automatically retries `503` shed responses or transient SMB/WebKit cancellations with cache-busting `&r=N`.
 * - Self-heals silently broken images (`complete && naturalWidth === 0`) as soon as scrolling settles.
 */
export function ThumbImg({ src, deferred = false, settleSeq = 0, className, style, onLoad, onErrorFinal }: Props) {
  const imgRef = useRef<HTMLImageElement>(null);
  const timerRef = useRef<number>(0);
  const retriesLeftRef = useRef(MAX_RETRIES);
  const [nonce, setNonce] = useState(0);
  const [ready, setReady] = useState(() => loadedThumbs.has(src));

  useEffect(() => {
    window.clearTimeout(timerRef.current);
    retriesLeftRef.current = MAX_RETRIES;
    setNonce(0);
    setReady(loadedThumbs.has(src));
  }, [src]);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const shouldLoad = !deferred || ready || loadedThumbs.has(src);
  const activeSrc = shouldLoad ? urlForAttempt(src, nonce) : undefined;

  useLayoutEffect(() => {
    const el = imgRef.current;
    if (el && shouldLoad && el.complete && el.naturalWidth > 0) {
      markThumbLoaded(src);
      if (!ready) setReady(true);
    }
  }, [src, activeSrc, shouldLoad, ready]);

  // Whenever scrolling settles, recover any mounted image that was aborted or returned 503,
  // replenishing its retry budget and issuing a strictly fresh `&r=` cache-busting query.
  useEffect(() => {
    if (!settleSeq || !shouldLoad) return;
    const el = imgRef.current;
    if (!el) return;
    if (el.complete && el.naturalWidth === 0) {
      window.clearTimeout(timerRef.current);
      retriesLeftRef.current = MAX_RETRIES;
      setNonce((n) => n + 1);
    }
  }, [settleSeq, shouldLoad]);

  if (!shouldLoad) {
    return <span className={`thumb-placeholder ${className ?? ""}`} style={style} aria-hidden="true" />;
  }

  return (
    <img
      ref={imgRef}
      className={`thumb-img ${ready ? "ready" : ""} ${className ?? ""}`}
      style={style}
      src={activeSrc}
      alt=""
      decoding="async"
      draggable={false}
      onLoad={(e) => {
        window.clearTimeout(timerRef.current);
        markThumbLoaded(src);
        setReady(true);
        onLoad?.(e);
      }}
      onError={() => {
        window.clearTimeout(timerRef.current);
        if (retriesLeftRef.current > 0) {
          const used = MAX_RETRIES - retriesLeftRef.current;
          retriesLeftRef.current -= 1;
          const delay = RETRY_DELAYS_MS[used] ?? 1500;
          timerRef.current = window.setTimeout(() => {
            setNonce((n) => n + 1);
          }, delay);
        } else {
          onErrorFinal?.();
        }
      }}
    />
  );
}
