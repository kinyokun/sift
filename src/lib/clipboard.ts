import { api, isRawPath, type Item } from "./api";
import { cropOf, curveOf, exposureOf, lookOf, turnOf, useStore } from "./store";

// Finish native writes in request order. A slow RAW render must not
// overwrite a newer file list or a file name copied from the inspector.
let lastWrite = Promise.resolve();

function write(task: () => Promise<void>) {
  const next = lastWrite.then(task, task);
  lastWrite = next;
  return next;
}

export function copyText(text: string) {
  return useStore.getState().info?.platform === "windows" ? write(() => api.copyText(text)) : navigator.clipboard.writeText(text);
}

/** Same confirmed edits for the grid, context menu and viewer. Never attach
 * the original file to an image copy: it can contain metadata or uncut pixels. */
export async function copyPicture(item: Item) {
  const st = useStore.getState();
  if (st.info?.mobile) return;
  const look = lookOf(st.looks, item);
  const ev = exposureOf(st.exposures, item);
  const curve = curveOf(st.curves, item);
  const source = look || ev || curve ? (item.paths.find(isRawPath) ?? item.id) : item.id;
  const timer = window.setTimeout(() => st.notify("copyingImage"), 300);
  try {
    await write(() => api.copyImage(source, turnOf(st.turns, item), look, ev, curve, cropOf(st.crops, item)));
    st.notify("copied");
  } catch (why) {
    st.notify(`copyFailed:${why}`);
  } finally {
    window.clearTimeout(timer);
  }
}

/** Match a normal drag out: the primary file of each visible shot. */
export async function copyOriginals(paths: string[]) {
  const st = useStore.getState();
  if (!paths.length || st.info?.platform !== "windows") return;
  try {
    await write(() => api.copyFiles(paths));
    st.notify(`filesCopied:${paths.length}`);
  } catch (why) {
    st.notify(`copyFilesFailed:${why}`);
  }
}
