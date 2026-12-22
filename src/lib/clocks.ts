/** Capture times are the camera's own clock, as text (`2026-05-01 10:20:30`, perhaps with a fraction). They
 * carry no time zone, so they are counted as if in UTC: only the time between two of them matters. */
const SHAPE = /^(\d{4})\D(\d\d)\D(\d\d)\D(\d\d)\D(\d\d)\D(\d\d)(.*)$/;

function seconds(date: string): number | null {
  const m = SHAPE.exec(date);
  if (!m) return null;
  const at = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000;
  return Number.isFinite(at) ? at + (parseFloat(m[7]) || 0) : null;
}

/** `date` moved by `by` seconds, in a form that sorts with the others. */
export function shifted(date: string, by: number): string {
  const at = by ? seconds(date) : null;
  if (at == null) return date;
  const text = new Date(Math.round((at + by) * 1000)).toISOString();
  return text.slice(0, 23).replace("T", " ").replace(".000", "");
}

/** Seconds from `b` to `a`. */
export function between(a: string, b: string): number | null {
  const [x, y] = [seconds(a), seconds(b)];
  return x == null || y == null ? null : Math.round((x - y) * 1000) / 1000;
}

/** A correction to be read: `+1:02:03`, `−0:07`. */
export function clockText(by: number): string {
  const all = Math.round(Math.abs(by));
  const [h, m, s] = [Math.floor(all / 3600), Math.floor(all / 60) % 60, all % 60].map((n) => String(n).padStart(2, "0"));
  return `${by < 0 ? "−" : "+"}${h === "00" ? "" : `${Number(h)}:`}${h === "00" ? Number(m) : m}:${s}`;
}
