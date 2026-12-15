import { useEffect, useState } from "react";
import { api, type Histogram as Data } from "../lib/api";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { tipProps } from "../ui/controls";

const WIDTH = 256;
const HEIGHT = 100;
/** Share of pixels that must be clipped before the corner marker lights up. */
const CLIP_WARNING = 0.005;

/** A filled curve for one channel; `peak` is the count drawn at full height. */
function area(bins: number[], peak: number): string {
  const y = (n: number) => (HEIGHT - Math.min(1, n / peak) * HEIGHT).toFixed(1);
  return `M0,${HEIGHT} ${bins.map((n, i) => `L${i},${y(n)}`).join(" ")} L${WIDTH - 1},${HEIGHT} Z`;
}

/** Evens out the comb that 8-bit processing (a lookup table, a tone curve)
 * leaves behind: neighbouring levels end up alternately empty and doubled. */
function smooth(bins: number[]): number[] {
  return bins.map((n, i) => (i === 0 || i === bins.length - 1 ? n : (bins[i - 1] + 2 * n + bins[i + 1]) / 4));
}

/** The count drawn at full height. A spike must not flatten everything else:
 * clipped pixels pile up in one bin, at the ends or wherever a look with
 * lifted blacks or lowered whites moves them, so the scale follows the bulk
 * of the bins and a spike simply runs off the top. */
function peakOf(channels: number[][]): number {
  const counts = channels.flatMap((bins) => bins.slice(1, -1)).sort((a, b) => a - b);
  const bulk = counts[Math.floor(counts.length * 0.97)] ?? 0;
  return Math.max(1, Math.min(counts[counts.length - 1] ?? 1, bulk * 1.5));
}

type Props = {
  /** File, look, size and optional EV and curve as in the viewer's image request; `null` while that image is still rendering. */
  request: { path: string; look: string | null; edge: number; ev?: number; curve?: string | null } | null;
  /** A rectangle of the upright photo. */
  crop: [number, number, number, number] | null;
  /** Optional handler when clicking shadow/highlight clip badges (e.g. toggle clipping overlay). */
  clippingOn?: boolean;
  onToggleClipping?: () => void;
};

export function Histogram({ request, crop, clippingOn, onToggleClipping }: Props) {
  const t = useT();
  const [data, setData] = useState<Data | null>(null);
  const ev = request?.ev ? Math.round(request.ev * 10) / 10 : 0;
  const curve = request?.curve ?? null;
  const revision = useStore((s) => request?.look ? s.library.find((l) => l.id === request.look)?.revision : undefined);
  const key = request ? `${request.path}|${request.look}|${revision}|${request.edge}|${ev}|${curve}|${crop?.join(",")}` : "";

  useEffect(() => {
    if (!request) return;
    let stale = false;
    // Flipping through photos should not queue a histogram for each one.
    const timer = setTimeout(() => {
      api
        .histogram(request.path, request.look, request.edge, crop, ev, curve)
        .then((h) => !stale && setData(h))
        .catch(() => !stale && setData(null));
    }, 120);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [key]);

  if (!data) {
    return (
      <figure className="histogram loading" aria-label={t.histogram}>
        <div className="hist-guides" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
      </figure>
    );
  }
  const channels = [data.r, data.g, data.b, data.luma].map(smooth);
  const [r, g, b, luma] = channels;
  const peak = peakOf(channels);
  const lowOn = data.shadows > CLIP_WARNING;
  const highOn = data.highlights > CLIP_WARNING;
  const lowTip = `${t.clippedShadows} ${(data.shadows * 100).toFixed(1)}%${onToggleClipping ? ` · ${t.clickToToggleClipping}` : ""}`;
  const highTip = `${t.clippedHighlights} ${(data.highlights * 100).toFixed(1)}%${onToggleClipping ? ` · ${t.clickToToggleClipping}` : ""}`;

  return (
    <figure className={`histogram ${clippingOn ? "clipping-active" : ""}`} aria-label={t.histogram}>
      <div className="hist-guides" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <svg viewBox={`0 0 ${WIDTH - 1} ${HEIGHT}`} preserveAspectRatio="none">
        <path className="r" d={area(r, peak)} />
        <path className="g" d={area(g, peak)} />
        <path className="b" d={area(b, peak)} />
        <path className="l" d={area(luma, peak)} />
      </svg>
      {onToggleClipping ? (
        <>
          <button
            className={`clip low ${lowOn ? "on" : ""} ${clippingOn ? "armed" : ""}`}
            aria-label={lowTip}
            aria-pressed={clippingOn}
            {...tipProps(lowTip)}
            onClick={onToggleClipping}
          />
          <button
            className={`clip high ${highOn ? "on" : ""} ${clippingOn ? "armed" : ""}`}
            aria-label={highTip}
            aria-pressed={clippingOn}
            {...tipProps(highTip)}
            onClick={onToggleClipping}
          />
        </>
      ) : (
        <>
          <i className={`clip low ${lowOn ? "on" : ""}`} {...tipProps(lowTip)} />
          <i className={`clip high ${highOn ? "on" : ""}`} {...tipProps(highTip)} />
        </>
      )}
    </figure>
  );
}
