import { useState } from "react";
import { NO_LOOK } from "../lib/api";
import { useT } from "../lib/i18n";
import { useStore, type RecipeField } from "../lib/store";
import { Row, Sheet, Toggle } from "../ui/controls";

export function PasteEdits({ onClose }: { onClose: () => void }) {
  const t = useT();
  const source = useStore((s) => s.recipe);
  const ids = useStore((s) => s.recipeTargets);
  const byId = useStore((s) => s.itemById);
  const looks = useStore((s) => s.library);
  const [fields, setFields] = useState<RecipeField[]>(["looks", "exposures", "curves"]);
  if (!source) return null;
  const rows: [RecipeField, string, string][] = [
    ["looks", t.recipeLook, source.looks === NO_LOOK ? t.recipePlain : source.looks ? looks.find((l) => l.id === source.looks)?.name ?? source.looks : t.recipeClear],
    ["exposures", t.recipeEv, source.exposures ? `${source.exposures > 0 ? "+" : ""}${source.exposures} EV` : t.recipeClear],
    ["curves", t.recipeTone, source.curves ? t.recipeSet : t.recipeClear],
    ["crops", t.recipeCrop, source.crops ? t.recipeSet : t.recipeClear],
    ["turns", t.recipeTurn, source.turns ? `${source.turns * 90}°` : t.recipeClear],
  ];
  return <Sheet title={t.recipeSync} onClose={onClose} footer={<>
    <button onClick={onClose}>{t.cancel}</button>
    <button className="primary" disabled={!fields.length || !ids.length} onClick={() => useStore.getState().applyRecipe(fields)}>
      {t.recipeAll} · {ids.length}
    </button>
  </>}>
    <div className="form">
      <div className="group">
        <Row label={t.recipeSource} hint={source.name}/>
        <Row label={t.recipeTargets} hint={ids.slice(0, 3).map((id) => byId.get(id)?.name).join(" · ") + (ids.length > 3 ? " …" : "")}>
          <span className="dim">{t.photos(ids.length)}</span>
        </Row>
      </div>
      <p className="note">{t.recipeIntro}</p>
      <div className="group">
        {rows.map(([field, name, value]) => <Row key={field} label={name} hint={value}>
          <Toggle label={name} checked={fields.includes(field)} onChange={(on) => setFields((prev) => on ? [...prev, field] : prev.filter((v) => v !== field))} />
        </Row>)}
      </div>
      <p className="note">{t.recipeHint}</p>
    </div>
  </Sheet>;
}
