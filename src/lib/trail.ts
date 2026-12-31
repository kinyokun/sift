/** The folders gone through inside an opened one, as a browser keeps its pages: `past` ends with the one before
 * the folder on screen, `future` starts with the one after it. */
export type Trail = { past: string[]; future: string[] };

const MAX_STEPS = 100;
export const NO_TRAIL: Trail = { past: [], future: [] };

/** Leaves `here` for another folder; what lay ahead is gone. */
export function leave(trail: Trail, here: string): Trail {
  return { past: [...trail.past, here].slice(-MAX_STEPS), future: [] };
}

/** One step back (-1) or on (1) from `here`, past the folders that `has` no longer knows; null when there is none. */
export function step(trail: Trail, here: string, by: -1 | 1, has: (dir: string) => boolean): { dir: string; trail: Trail } | null {
  const list = by < 0 ? [...trail.past].reverse() : trail.future;
  const at = list.findIndex((dir) => dir !== here && has(dir));
  if (at < 0) return null;
  const rest = list.slice(at + 1);
  return {
    dir: list[at],
    trail: by < 0 ? { past: rest.reverse(), future: [here, ...trail.future] } : { past: [...trail.past, here], future: rest },
  };
}
