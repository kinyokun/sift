import { shotKey, type CropBox, type Item } from "./api";

/** Record only touched files, never a full folder snapshot. A remote edit to a different
 * picture must survive undo. Paired files may originally have different values. */
export type EditMaps = {
  later: Record<string, number>;
  localRatings: Record<string, number>;
  flags: Record<string, number>;
  tagged: Record<string, string[]>;
  turns: Record<string, number>;
  crops: Record<string, CropBox>;
  looks: Record<string, string>;
  exposures: Record<string, number>;
  curves: Record<string, string>;
};
type Field = keyof EditMaps;
type Delta = { field: Field; key: string; before: unknown; after: unknown };
export type RatingEdit = { id: string; before: number; after: number; pendingKeys?: string[] };
export type Edit = { ratings: RatingEdit[]; changes: Delta[]; ids: string[] };

export function changesFor(
  state: EditMaps & { itemById: Map<string, Item> },
  patch: Partial<EditMaps>, ids: string[],
): Edit {
  const changes: Delta[] = [];
  const fields = Object.keys(patch) as Field[];
  const touched: string[] = [];
  for (const id of new Set(ids)) {
    const item = state.itemById.get(id);
    if (!item) continue;
    const from = changes.length;
    for (const path of item.paths) {
      const key = shotKey(item.dir, path);
      for (const field of fields) {
        const before = state[field][key];
        const after = patch[field]![key];
        if (before !== after) changes.push({ field, key, before, after });
      }
    }
    if (changes.length > from) touched.push(id);
  }
  return { changes, ids: touched, ratings: [] };
}

export function restoreEdit(state: EditMaps, changes: Delta[], redo: boolean): Partial<EditMaps> {
  const patch: Partial<EditMaps> = {};
  for (const { field, key, before, after } of changes) {
    if (!patch[field]) Object.assign(patch, { [field]: { ...state[field] } });
    const map = patch[field] as Record<string, unknown>;
    const value = redo ? after : before;
    if (value === undefined) delete map[key];
    else map[key] = value;
  }
  return patch;
}

export function withLocalRatings(items: Item[], ratings: Record<string, number>, local: Record<string, number>) {
  if (!Object.keys(local).length) return ratings;
  const result = { ...ratings };
  for (const item of items) {
    for (const path of item.paths) {
      const value = local[shotKey(item.dir, path)];
      if (Number.isInteger(value) && value >= 0 && value <= 5) {
        result[item.id] = value;
        break;
      }
    }
  }
  return result;
}
