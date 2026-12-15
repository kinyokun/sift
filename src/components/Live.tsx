import { listen } from "@tauri-apps/api/event";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { imageUrl, type Item, type Progress } from "../lib/api";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { quarter, turnedSize } from "../lib/turn";
import { Segmented, tipProps } from "../ui/controls";
import { Icon } from "../ui/Icon";

/** Rendition the preview plays; the same one the grid shows at its largest, so it is often cached. */
const PLAY_EDGE = 1024;
/** Rendition of the slivers in the timeline; matches grid/filmstrip 512px cache. */
const SLIVER_EDGE = 512;
/** Cap timeline sliver thumbnails so 100-frame bursts never fire 100 simultaneous image loads. */
const MAX_SLIVERS = 24;
/** Bounded parallel frame decoding in LivePreview to keep the decoder responsive. */
const PREVIEW_CONCURRENCY = 6;
/** A Live Photo needs at least this many frames. */
export const MIN_LIVE_FRAMES = 3;

export type LiveDraft = { start: number; end: number; cover: number };

type Area = { top: number; bottom: number };

type FrameCacheEntry = {
  url: string;
  img: HTMLImageElement;
  done: boolean;
  ok: boolean;
};

/** Plays the frames of a draft Live Photo over the photo, at the pace the movie will have, turned by `turn` quarter turns as the movie will be. */
export function LivePreview({
  frames,
  step,
  turn,
  playing,
  area,
  onReady,
  onPause,
}: {
  frames: Item[];
  step: number;
  turn: number;
  playing: boolean;
  area: Area;
  onReady: (loaded: number) => void;
  onPause?: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const cache = useRef(new Map<string, FrameCacheEntry>());
  const [painted, setPainted] = useState(false);
  const key = frames.map((f) => `${f.id}@${f.mtime}`).join("\n");

  // Decode frames with bounded concurrency & deduplication so dragging handles never spawns duplicate loads.
  useEffect(() => {
    let alive = true;
    const needed = frames.map((f) => ({ id: f.id, url: imageUrl("thumb", f.id, f.mtime, PLAY_EDGE) }));
    const countDone = () => {
      let n = 0;
      for (const item of needed) {
        const entry = cache.current.get(item.id);
        if (entry && entry.url === item.url && entry.done) n++;
      }
      return n;
    };
    const report = () => {
      if (alive) onReady(countDone());
    };

    const queue = needed.filter((item) => {
      const existing = cache.current.get(item.id);
      return !(existing && existing.url === item.url);
    });
    let cursor = 0;
    const pump = () => {
      while (alive && cursor < queue.length) {
        let inflight = 0;
        for (const item of needed) {
          const e = cache.current.get(item.id);
          if (e && e.url === item.url && !e.done) inflight++;
        }
        if (inflight >= PREVIEW_CONCURRENCY) return;
        const item = queue[cursor++];
        if (cache.current.get(item.id)?.url === item.url) continue;
        const img = new Image();
        img.decoding = "async";
        const entry: FrameCacheEntry = { url: item.url, img, done: false, ok: false };
        cache.current.set(item.id, entry);
        img.onload = () => {
          entry.done = true;
          entry.ok = img.naturalWidth > 0;
          report();
          pump();
        };
        img.onerror = () => {
          entry.done = true;
          entry.ok = false;
          report();
          pump();
        };
        img.src = item.url;
      }
    };
    report();
    pump();
    return () => {
      alive = false;
    };
  }, [key]);

  useEffect(() => {
    if (!playing) {
      setPainted(false);
      return;
    }
    const el = canvas.current;
    if (!el) return;
    const ratio = window.devicePixelRatio || 1;
    const began = performance.now();
    let raf = 0;
    let shown = -1;
    let hasPainted = false;

    const findReadyImage = (at: number): HTMLImageElement | null => {
      const direct = cache.current.get(frames[at].id);
      if (direct?.ok && direct.img.naturalWidth) return direct.img;
      // Fall back to nearest already-decoded frame so playback never stalls on a black screen.
      for (let d = 1; d < frames.length; d++) {
        const prev = frames[(at - d + frames.length) % frames.length];
        const e = cache.current.get(prev.id);
        if (e?.ok && e.img.naturalWidth) return e.img;
      }
      return null;
    };

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (!frames.length) return;
      const at = Math.floor(Math.max(0, now - began) / 1000 / step) % frames.length;
      const img = findReadyImage(at);
      const [w, h] = [el.clientWidth, el.clientHeight];
      const [tw, th] = [Math.round(w * ratio), Math.round(h * ratio)];
      if (!tw || !th || !img) return;
      if (at === shown && el.width === tw && el.height === th) return;
      shown = at;
      if (el.width !== tw || el.height !== th) {
        el.width = tw;
        el.height = th;
      }
      const ctx = el.getContext("2d");
      if (!ctx) return;
      const q = quarter(turn);
      const fits = turnedSize({ w: img.naturalWidth, h: img.naturalHeight }, q);
      const scale = Math.min(el.width / fits.w, el.height / fits.h);
      const [dw, dh] = [img.naturalWidth * scale, img.naturalHeight * scale];
      ctx.fillStyle = "#070709";
      ctx.fillRect(0, 0, el.width, el.height);
      ctx.imageSmoothingQuality = "high";
      ctx.setTransform(1, 0, 0, 1, el.width / 2, el.height / 2);
      ctx.rotate((q * Math.PI) / 2);
      ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (!hasPainted) {
        hasPainted = true;
        setPainted(true);
      }
    };

    // Paint frame 0 synchronously if already decoded to avoid even a single frame of blank canvas.
    draw(began);
    return () => cancelAnimationFrame(raf);
  }, [playing, key, step, turn, area.top, area.bottom]);

  if (!playing) return null;
  return (
    <div
      className={`live-stage ${painted ? "ready" : ""}`}
      style={{ pointerEvents: painted ? "auto" : "none" }}
      onClick={() => onPause?.()}
    >
      <canvas ref={canvas} className="live-layer" style={{ top: area.top, height: `calc(100% - ${area.top + area.bottom}px)` }} />
    </div>
  );
}

type EditorProps = {
  frames: Item[];
  draft: LiveDraft;
  /** Seconds each frame is shown for. */
  step: number;
  /** Quarter turns the movie is given. */
  turn: number;
  playing: boolean;
  /** Frames of the range decoded so far. */
  ready: number;
  saving: boolean;
  /** Whether the still is saved as HEIC and not as JPEG. */
  heif: boolean;
  onHeif: (heif: boolean) => void;
  /** Whether the frames are developed from their RAW files; `undefined` when none has one. */
  raw?: boolean;
  onRaw: (raw: boolean) => void;
  onChange: (draft: LiveDraft) => void;
  /** A frame to look at while an end of the range is dragged; `null` when the drag ends. */
  onPeek: (index: number | null) => void;
  onPlay: () => void;
  onCancel: () => void;
  onSave: () => void;
};

/** Timeline of a burst for making a Live Photo: drag the ends to choose the frames, click one to make it the still. */
export function LiveEditor({ frames, draft, step, turn, playing, ready, saving, heif, onHeif, raw, onRaw, onChange, onPeek, onPlay, onCancel, onSave }: EditorProps) {
  const t = useT();
  // Developing every frame from its RAW file takes a while, so saving counts the frames.
  const [made, setMade] = useState<Progress | null>(null);
  useEffect(() => {
    if (!saving) return setMade(null);
    const off = listen<Progress>("task-progress", (e) => setMade(e.payload));
    return () => void off.then((f) => f());
  }, [saving]);
  const track = useRef<HTMLDivElement>(null);
  const last = frames.length - 1;
  const count = draft.end - draft.start + 1;
  // Allow playing as soon as the opening frames are ready instead of waiting for all 60+ frames.
  const loading = ready < Math.min(count, MIN_LIVE_FRAMES);

  // Sample evenly when a burst has many frames so the timeline strip stays lightweight and instant.
  const slivers = useMemo(() => {
    if (frames.length <= MAX_SLIVERS) return frames.map((item, idx) => ({ item, idx }));
    return Array.from({ length: MAX_SLIVERS }, (_, k) => {
      const idx = Math.min(frames.length - 1, Math.round((k * (frames.length - 1)) / (MAX_SLIVERS - 1)));
      return { item: frames[idx], idx };
    });
  }, [frames]);

  const indexAt = (clientX: number) => {
    const box = track.current!.getBoundingClientRect();
    return Math.max(0, Math.min(last, Math.floor(((clientX - box.left) / box.width) * frames.length)));
  };

  const drag = (end: "start" | "end") => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    let now = draft;
    const move = (ev: PointerEvent) => {
      const i = indexAt(ev.clientX);
      const next = end === "start" ? { ...now, start: Math.min(i, now.end - MIN_LIVE_FRAMES + 1) } : { ...now, end: Math.max(i, now.start + MIN_LIVE_FRAMES - 1) };
      next.cover = Math.max(next.start, Math.min(next.end, next.cover));
      if (next.start === now.start && next.end === now.end) return;
      now = next;
      onChange(next);
      onPeek(end === "start" ? next.start : next.end);
    };
    const done = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", done);
      target.removeEventListener("pointercancel", done);
      onPeek(null);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", done);
    target.addEventListener("pointercancel", done);
  };

  const pick = (e: React.MouseEvent) => {
    const i = indexAt(e.clientX);
    if (i >= draft.start && i <= draft.end) onChange({ ...draft, cover: i });
  };

  const pct = (n: number) => `${(n / frames.length) * 100}%`;
  const q = quarter(turn);

  return (
    <div className="live-editor glass" role="group" aria-label={t.livePhoto}>
      <button className="live-play" disabled={loading} {...tipProps(playing ? t.livePause : t.livePlay)} aria-label={playing ? t.livePause : t.livePlay} onClick={onPlay}>
        {loading ? <span className="spinner" /> : <Icon name={playing ? "pause" : "play"} size={16} fill />}
      </button>
      <div className="live-track" ref={track} onClick={pick} {...tipProps(t.liveTrackHint)}>
        <div className="live-slivers">
          {slivers.map(({ item: f, idx }) => (
            <i
              key={`${f.id}-${idx}`}
              className={`${idx < draft.start || idx > draft.end ? "out" : ""} ${q ? "turned" : ""} ${q % 2 ? "quarter" : ""}`}
              style={q ? ({ "--turn": `${q * 90}deg` } as React.CSSProperties) : undefined}
            >
              <img src={imageUrl("thumb", f.id, f.mtime, SLIVER_EDGE)} alt="" decoding="async" draggable={false} />
            </i>
          ))}
        </div>
        <div className="live-range" style={{ left: pct(draft.start), width: pct(count) }}>
          <span className="live-handle start" role="slider" aria-label={t.liveStart} aria-valuemin={1} aria-valuemax={frames.length} aria-valuenow={draft.start + 1} onPointerDown={drag("start")} onClick={(e) => e.stopPropagation()} />
          <span className="live-handle end" role="slider" aria-label={t.liveEnd} aria-valuemin={1} aria-valuemax={frames.length} aria-valuenow={draft.end + 1} onPointerDown={drag("end")} onClick={(e) => e.stopPropagation()} />
        </div>
        <div className="live-cover" style={{ left: pct(draft.cover + 0.5) }}>
          <b>{t.liveCover}</b>
        </div>
      </div>
      <span className="live-length">{t.liveLength(count, (count * step).toFixed(1))}</span>
      {raw !== undefined && (
        <div className="live-format" {...tipProps(t.liveSourceHint)}>
          <Segmented
            value={raw ? "raw" : "shown"}
            options={[
              { value: "shown", label: t.liveFromPreview },
              { value: "raw", label: "RAW" },
            ]}
            onChange={(v) => onRaw(v === "raw")}
          />
        </div>
      )}
      <div className="live-format" {...tipProps(t.liveFormatHint)}>
        <Segmented
          value={heif ? "heif" : "jpg"}
          options={[
            { value: "jpg", label: "JPG" },
            { value: "heif", label: "HEIF" },
          ]}
          onChange={(v) => onHeif(v === "heif")}
        />
      </div>
      <button className="button" onClick={onCancel} disabled={saving}>
        {t.cancel}
      </button>
      <button className="button primary" onClick={onSave} disabled={saving}>
        {saving && <span className="spinner" />}
        {saving && made?.total ? `${Math.min(made.done + 1, made.total)}/${made.total}` : t.liveSave}
      </button>
    </div>
  );
}

/** The mark on a Live Photo in the viewer; pressing it fetches and plays the movie over the still. */
export function LiveMovie({ item, area, turn = 0, onPlay }: { item: Item; area: Area; turn?: number; onPlay?: () => void }) {
  const t = useT();
  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pendingPlay, setPendingPlay] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const onPlayRef = useRef(onPlay);
  onPlayRef.current = onPlay;
  const req = useRef<{ movie: string; mtime: number; ac: AbortController; url: string | null; playWhenReady: boolean } | null>(null);

  // Never eagerly fetch the `.mov` while flipping through photos: only load when the user hovers or clicks LIVE.
  useEffect(() => {
    setPlaying(false);
    setPendingPlay(false);
    setVideoReady(false);
    setLoading(false);
    setFailed(false);
    setSrc(null);
    return () => {
      const cur = req.current;
      if (cur) {
        cur.ac.abort();
        if (cur.url) URL.revokeObjectURL(cur.url);
        req.current = null;
      }
    };
  }, [item.live, item.mtime]);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || !src) return;
    const measure = () => setStageSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [src, playing]);

  const startPlayback = () => {
    const v = videoRef.current;
    if (!v) return;
    onPlayRef.current?.();
    v.currentTime = 0;
    v.muted = false;
    const markPlaying = () => {
      if (videoRef.current && !videoRef.current.paused) setVideoReady(true);
    };
    const p = v.play();
    if (p) {
      p.then(markPlaying).catch(() => {
        // Fall back to muted playback if the webview blocks audio autoplay.
        if (!videoRef.current) return;
        videoRef.current.muted = true;
        videoRef.current.play().then(markPlaying).catch(() => {
          setPlaying(false);
          setVideoReady(false);
          setFailed(true);
          useStore.getState().notify(t.liveCannotPlay);
        });
      });
    }
  };

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !src) return;
    if (playing) {
      startPlayback();
    } else {
      v.pause();
      setVideoReady(false);
    }
  }, [playing, src]);

  // Space / Escape while playing stops playback cleanly.
  useEffect(() => {
    if (!playing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === " " || e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setPlaying(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [playing]);

  const ensureLoaded = (playWhenReady: boolean) => {
    const movie = item.live;
    if (!movie) return;
    if (req.current && req.current.movie === movie && req.current.mtime === item.mtime) {
      if (playWhenReady) {
        if (req.current.url) setPlaying(true);
        else req.current.playWhenReady = true;
      }
      return;
    }
    const ac = new AbortController();
    const state = { movie, mtime: item.mtime, ac, url: null as string | null, playWhenReady };
    req.current = state;
    setLoading(true);
    setFailed(false);
    fetch(imageUrl("live", movie, item.mtime), { signal: ac.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const mime = r.headers.get("content-type")?.split(";")[0]?.trim() || "video/quicktime";
        const data = await r.arrayBuffer();
        return { data, mime };
      })
      .then(({ data, mime }) => {
        if (req.current !== state || ac.signal.aborted) return;
        // Use the container MIME when the webview supports it (e.g. video/quicktime on macOS WKWebView),
        // falling back to video/mp4 on Chromium/WebView2 which plays ISO-BMFF .MOV blobs under video/mp4.
        const probe = document.createElement("video");
        const type = mime.startsWith("video/") && probe.canPlayType(mime) ? mime : "video/mp4";
        const url = URL.createObjectURL(new Blob([data], { type }));
        state.url = url;
        setSrc(url);
        setLoading(false);
        setPendingPlay(false);
        if (state.playWhenReady) setPlaying(true);
      })
      .catch(() => {
        if (req.current !== state || ac.signal.aborted) return;
        req.current = null;
        setLoading(false);
        setPendingPlay(false);
        if (state.playWhenReady) {
          setFailed(true);
          useStore.getState().notify(t.liveCannotPlay);
        }
      });
  };

  if (!item.live) return null;

  const q = quarter(turn);
  const availW = stageSize.w;
  const availH = Math.max(1, stageSize.h - area.top - area.bottom);
  const rotatedStyle: React.CSSProperties =
    q && availW > 0
      ? {
          top: area.top + availH / 2,
          left: availW / 2,
          right: "auto",
          width: q % 2 ? availH : availW,
          height: q % 2 ? availW : availH,
          transform: `translate(-50%, -50%) rotate(${q * 90}deg)`,
        }
      : { top: area.top, height: `calc(100% - ${area.top + area.bottom}px)` };

  return (
    <>
      {src && (
        <div
          ref={stageRef}
          className={`live-stage ${playing && videoReady ? "ready" : ""}`}
          style={{ pointerEvents: playing ? "auto" : "none" }}
          onClick={() => playing && setPlaying(false)}
        >
          <video
            ref={videoRef}
            className="live-layer"
            style={rotatedStyle}
            src={src}
            preload="auto"
            playsInline
            onPlaying={() => setVideoReady(true)}
            onLoadedData={() => playing && setVideoReady(true)}
            onEnded={() => setPlaying(false)}
            onError={() => {
              setPlaying(false);
              setVideoReady(false);
              setFailed(true);
              useStore.getState().notify(t.liveCannotPlay);
            }}
          />
        </div>
      )}
      <button
        className={`live-mark glass ${playing ? "on" : ""}`}
        style={{ top: area.top + 10 }}
        disabled={failed}
        {...tipProps(failed ? t.liveCannotPlay : playing ? t.livePause : t.livePlay)}
        onPointerEnter={() => !failed && ensureLoaded(false)}
        onClick={() => {
          if (playing) setPlaying(false);
          else {
            onPlayRef.current?.();
            if (src) setPlaying(true);
            else if (!loading) {
              setPendingPlay(true);
              ensureLoaded(true);
            } else if (req.current) {
              setPendingPlay(true);
              req.current.playWhenReady = true;
            }
          }
        }}
      >
        {loading && pendingPlay ? <span className="spinner" /> : <Icon name="live" size={14} />}
        {t.liveBadge}
      </button>
    </>
  );
}
