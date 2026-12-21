/** A comparison is local to this browser profile, never part of a shared .sift.json.
 * Store the ordered paths once and encode the decisions as L/R, avoiding a recursive
 * JSON structure (and the call-stack limit on a long burst). */
export type Round = { best: number; next: number; previous: Round | null };
export type Review = { ids: string[]; round: Round };
export const firstRound: Round = { best: 0, next: 1, previous: null };

export function chooseRound(round: Round, second: boolean): Round {
  return { best: second ? round.next : round.best, next: round.next + 1, previous: round };
}

const key = (folder: string) => "sift.review.1:" + folder;

export function saveReview(folder: string, ids: string[], round: Round): boolean {
  const choices = [];
  for (let cursor = round; cursor.previous; cursor = cursor.previous)
    choices.push(cursor.best === cursor.next - 1 ? "R" : "L");
  try {
    localStorage.setItem(key(folder), JSON.stringify({ ids, choices: choices.reverse().join("") }));
    return true;
  } catch {
    return false;
  }
}

export function readReview(folder: string): Review | null {
  try {
    const { ids, choices } = JSON.parse(localStorage.getItem(key(folder)) || "{}");
    if (!Array.isArray(ids) || ids.length < 2 || ids.some((id) => typeof id !== "string" || !id)
      || new Set(ids).size !== ids.length || typeof choices !== "string" || choices.length >= ids.length || /[^LR]/.test(choices)) return null;
    let round = firstRound;
    for (const choice of choices) round = chooseRound(round, choice === "R");
    return { ids, round };
  } catch {
    return null;
  }
}

export function forgetReview(folder: string): boolean {
  try {
    localStorage.removeItem(key(folder));
    return true;
  } catch {
    return false;
  }
}

/** No missing photo may be silently replaced by another index. Decisions still
 * apply if only unvisited candidates went away. Otherwise offer a fresh round. */
export function remainingReview(review: Review, existing: ReadonlyMap<string, unknown>) {
  const ids = review.ids.filter((id) => existing.has(id));
  const missing = review.ids.length - ids.length;
  const restart = !!missing && review.ids.slice(0, review.round.next).some((id) => !existing.has(id));
  return { ids, missing, restart, round: restart ? firstRound : review.round };
}
