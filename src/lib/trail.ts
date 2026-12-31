import { parentDir } from "./folders";

/** The folders gone through inside an opened one, as a browser keeps its pages: `past` ends with the one before
 * the folder on screen, `future` starts with the one after it. */
export type Trail = { past: string[]; future: string[] };

/** The photo at the top and how far down it, or the pixel offset when
 * there are only folder cards there or that photo has since disappeared. */
export type GridSpot = { id?: string; part: number; top: number };

const MAX_STEPS = 100;
export const NO_TRAIL: Trail = { past: [], future: [] };

/** Leaves `here` for another folder; what lay ahead is gone. */
export function leave(trail: Trail, here: string): Trail {
  return { past: [...trail.past, here].slice(-MAX_STEPS), future: [] };
}

/** Preview the same destination as step() without allocating a new trail on every toolbar render. */
export function destination(trail: Trail, here: string, by: -1 | 1, has: (dir: string) => boolean): string | undefined {
  const list = by < 0 ? trail.past : trail.future;
  for (let i = 0; i < list.length; i++) {
    const dir = list[by < 0 ? list.length - 1 - i : i];
    if (dir !== here && has(dir)) return dir;
  }
  return by < 0 ? parentDir(here) ?? undefined : undefined;
}

/** At the beginning of history, going up is still a back step. Keep the way forward to the child and
 * any folders ahead of it. Selecting a parent explicitly (including Cmd-Up) starts a new path via leave(). */
export function step(trail: Trail, here: string, by: -1 | 1, has: (dir: string) => boolean): { dir: string; trail: Trail } | null {
  const dir = destination(trail, here, by, has);
  if (dir === undefined) return null;
  if (by < 0) {
    const past = trail.past.slice(0, Math.max(0, trail.past.lastIndexOf(dir)));
    return { dir, trail: { past, future: [here, ...trail.future].slice(0, MAX_STEPS) } };
  }
  const future = trail.future.slice(trail.future.indexOf(dir) + 1);
  return { dir, trail: { past: [...trail.past, here].slice(-MAX_STEPS), future } };
}
