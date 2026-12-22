import type { Dict } from "./i18n";

/** Notices that something did not work. They stay until read, where the others pass by. */
const FAILURES = new Set([
  "error", "ratingFailed", "ratingPartial", "publishPartial", "xmpFailed", "sessionFailed", "resultsPending", "cacheError", "localPending",
  "deleteFailed", "unlockFailed", "renameFailed", "copyFailed", "copyFilesFailed", "copyTextFailed", "livePhotoFailed", "photosDenied",
  "photosFailed", "notFound", "quitHeld",
]);

export const isFailure = (notice: string) => FAILURES.has(notice.split(":", 1)[0]);

// By words, not numbers: the same number is a different error on Windows. A system set to another
// language words these its own way, which is then shown as it is.
const KNOWN: [RegExp, keyof Dict["reasons"]][] = [
  [/permission denied|operation not permitted|access is denied/i, "denied"],
  [/no space left|not enough space|disk quota exceeded/i, "full"],
  [/read-only file system|write.protected/i, "readOnly"],
  [/being used by another process|resource busy|text file busy/i, "busy"],
  [/no such file|cannot find the (file|path)/i, "gone"],
  [/timed out|host is (down|unreachable)|no route to host|not connected|network (is unreachable|name|path)|stale nfs|input\/output error|device not configured|semaphore timeout/i, "offline"],
];

/** Why something failed, in the app's language when it is one of the usual reasons. */
export function reasonOf(error: string, t: Dict): string {
  const known = KNOWN.find(([words]) => words.test(error));
  return known ? t.reasons[known[1]] : error.replace(/^Error: /, "");
}
