import { api, isRawPath, type ClipboardShot, type Item } from "./api";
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
  return useStore.getState().info?.mobile ? navigator.clipboard.writeText(text) : write(() => api.copyText(text));
}

export function copyExport(receipt: string) {
  return write(() => api.exportClipboard(receipt));
}

function shotOf(st: ReturnType<typeof useStore.getState>, item: Item): ClipboardShot {
  const look = lookOf(st.looks, item);
  const ev = exposureOf(st.exposures, item);
  const curve = curveOf(st.curves, item);
  const path = look || ev || curve ? (item.paths.find(isRawPath) ?? item.id) : item.id;
  return { path, turn: turnOf(st.turns, item), look, ev, curve, crop: cropOf(st.crops, item) };
}

/** Snapshot the visible selection, confirmed edits and opt-ins before joining
 * the write queue. Never fall back to originals on a rendering failure. */
export async function copyPicture(item: Item, selected: Item[] = [item]) {
  const st = useStore.getState();
  if (st.info?.mobile) return;
  const { copyAsFiles, copyIncludeOriginals, copyPair, copyLive, copyXmp } = st.settings;
  const timer = window.setTimeout(() => st.notify("copyingImage"), 300);
  try {
    if (copyAsFiles || copyIncludeOriginals) {
      if (!selected.length) return st.notify("selectFirst");
      if (selected.length > 100) return st.notify("copyFailed:copyTooMany");
      const shots = selected.map((photo) => shotOf(st, photo));
      const originals = copyIncludeOriginals === true ? {
        items: selected.map(({ id, paths, live }) => ({ id, paths, live })),
        pair: copyPair, live: copyLive, xmp: copyXmp,
      } : null;
      await write(async () => {
        const count = await api.copyRenderedFiles(shots, originals);
        st.notify(`renderedFilesCopied:${count}`);
      });
    } else {
      const { path, turn, look, ev, curve, crop } = shotOf(st, item);
      await write(() => api.copyImage(path, turn, look, ev, curve, crop));
      st.notify("copied");
    }
  } catch (why) {
    st.notify(`copyFailed:${why}`);
  } finally {
    window.clearTimeout(timer);
  }
}

/** Match a normal drag out: the primary file of each visible shot. */
export async function copyOriginals(paths: string[]) {
  const st = useStore.getState();
  if (!paths.length || st.info?.mobile) return;
  if (st.info?.platform !== "windows") return st.notify("originalUnavailable");
  try {
    await write(() => api.copyFiles(paths));
    st.notify(`filesCopied:${paths.length}`);
  } catch (why) {
    st.notify(`copyFilesFailed:${why}`);
  }
}
