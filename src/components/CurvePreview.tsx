import { useEffect, useRef, useState } from "react";
import { applyCurve, isLinear, parseCurve } from "../lib/curve";

/** Long edge of the copy a curve is previewed on. */
const PREVIEW_EDGE = 2048;

/** The picture at `base` (one without a curve) with `curve` put on it here, as the app renders it: quick
 * enough to follow a point being dragged. Laid over the picture in a pane, until the render arrives. */
export function CurvePreview({ base, curve }: { base: string; curve: string | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [source, setSource] = useState<{ url: string; pixels: ImageData } | null>(null);
  const work = useRef<ImageData | null>(null);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    let stale = false;
    const img = new Image();
    // Pixels of a picture from another origin can only be read when it is fetched with CORS.
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.src = base;
    img
      .decode()
      .then(() => {
        if (stale) return;
        const k = Math.min(1, PREVIEW_EDGE / Math.max(img.naturalWidth, img.naturalHeight, 1));
        const [w, h] = [Math.max(1, Math.round(img.naturalWidth * k)), Math.max(1, Math.round(img.naturalHeight * k))];
        const c = document.createElement("canvas");
        [c.width, c.height] = [w, h];
        const ctx = c.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, w, h);
        setSource({ url: base, pixels: ctx.getImageData(0, 0, w, h) });
      })
      // Not loaded, or not readable: the render alone shows the curve.
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [base]);

  useEffect(() => {
    const el = canvas.current;
    if (!el || !source || source.url !== base) return;
    const frame = requestAnimationFrame(() => {
      const { width: w, height: h, data } = source.pixels;
      if (!work.current || work.current.width !== w || work.current.height !== h) work.current = new ImageData(w, h);
      const out = work.current;
      out.data.set(data);
      const points = parseCurve(curve);
      if (points && !isLinear(points)) applyCurve(out.data, points);
      if (el.width !== w || el.height !== h) [el.width, el.height] = [w, h];
      el.getContext("2d")?.putImageData(out, 0, 0);
      setDrawn(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [source, base, curve]);

  return <canvas ref={canvas} className={`tier full ${drawn && source?.url === base ? "ready" : ""}`} />;
}
