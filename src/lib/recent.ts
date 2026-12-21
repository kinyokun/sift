import { imageUrl, type Item } from "./api";

const KEY = "sift.recentSummaries";
type Recent = { count: number; viewed: number; time: number; cover?: string; stamp?: string };
export function recentSummaries(): Record<string, Recent> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {}; }
  catch { return {}; }
}
function store(all: Record<string, Recent>) {
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* The full session is independent of the welcome screen. */ }
}
export function retainSummaries(paths: string[]) {
  const all = recentSummaries();
  store(Object.fromEntries(paths.filter((p) => Object.hasOwn(all, p)).map((p) => [p, all[p]])));
}
const loading = new Set<string>();
/** Only keep a tiny, offline cover from the already-open folder. Never re-scan a
 * recent path at launch: the share may not be mounted or may have moved. */
export function rememberSummary(folder: string, count: number, viewed: number, item?: Item) {
  if (typeof document === "undefined") return;
  const all = recentSummaries();
  const stamp = item ? item.id + "|" + item.mtime : "";
  const prior = all[folder];
  const cover = prior?.stamp === stamp ? prior.cover : undefined;
  all[folder] = { count, viewed, time: Date.now(), stamp, cover };
  store(all);
  if (!item || cover || loading.has(folder) || typeof Image === "undefined") return;
  loading.add(folder);
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onerror = () => loading.delete(folder);
  img.onload = () => {
    loading.delete(folder);
    const data = recentSummaries();
    if (data[folder]?.stamp !== stamp) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 112;
      const edge = Math.min(img.naturalWidth, img.naturalHeight);
      canvas.getContext("2d")!.drawImage(img, (img.naturalWidth - edge) / 2, (img.naturalHeight - edge) / 2, edge, edge, 0, 0, 112, 112);
      data[folder].cover = canvas.toDataURL("image/jpeg", 0.78);
      store(data);
      window.dispatchEvent(new Event("sift-recent-cover"));
    } catch { /* Keep the folder icon if the thumbnail is unavailable. */ }
  };
  img.src = imageUrl("thumb", item.id, item.mtime, 256);
}
