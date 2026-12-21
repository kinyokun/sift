import { useState } from "react";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { cleanName, type Labels, type Preset, type Style } from "./exportProfiles";

export function ExportPresets({ text, all, additional, active, extra, choose, toggle, save, remove, style }: {
  text: Labels; all: Preset[]; additional: Preset[]; active: string; extra: string[]; style: Style;
  choose: (p: Preset) => void; toggle: (id: string) => void; save: (p: Preset) => void; remove: (id: string) => void;
}) {
  const t = useT();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [confirm, setConfirm] = useState(false);
  const selected = all.find((p) => p.id === active);
  const option = (p: Preset) => <option key={p.id} value={p.id}>{p.name}</option>;
  const custom = selected?.id.startsWith("user-");
  const normalized = cleanName(name);
  const duplicate = all.some((p) => p.name.normalize().toLowerCase() === normalized.normalize().toLowerCase());
  const commit = () => {
    if (!normalized || duplicate) return;
    save({ id: "user-" + Math.random().toString(36).slice(2), name: normalized, style });
    setNaming(false);
    setName("");
    useStore.getState().notify(text.saved);
  };
  return (
    <div className="export-presets">
      <div className="export-profile-row">
        <select aria-label={text.preset} value={active} onChange={(e) => {
          const p = all.find((p) => p.id === e.target.value);
          if (p) choose(p);
          setConfirm(false);
          setNaming(false);
        }}>
          {!selected && <option value="" disabled>{text.modified}</option>}
          <optgroup label={text.builtIn}>{all.filter((p) => !p.id.startsWith("user-")).map(option)}</optgroup>
          {all.some((p) => p.id.startsWith("user-")) && <optgroup label={text.custom}>{all.filter((p) => p.id.startsWith("user-")).map(option)}</optgroup>}
        </select>
        <button className="button" onClick={() => setNaming(!naming)}>{naming ? t.cancel : text.save}</button>
      </div>
      {naming && <>
        <div className="export-profile-row">
          <input autoFocus className="text" value={name} maxLength={60} aria-label={text.presetName} placeholder={text.placeholder}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); commit(); } }} />
          <button className="primary" disabled={!normalized || duplicate} onClick={commit}>{text.save}</button>
        </div>
        {!!name && (duplicate || normalized !== name) && <small>{duplicate ? text.duplicate : normalized || text.invalid}</small>}
      </>}
      {selected && custom && !naming && <div className="export-profile-row">
        <button className="link" onClick={() => { save({ ...selected, style }); useStore.getState().notify(text.saved); }}>{text.update}</button>
        <button className="link" onClick={() => {
          if (!confirm) return setConfirm(true);
          remove(selected.id);
          setConfirm(false);
        }}>{confirm ? text.removeAsk : text.remove}</button>
        {confirm && <button className="link" onClick={() => setConfirm(false)}>{t.cancel}</button>}
      </div>}
      <details className="export-also" open={extra.length > 0 || undefined}>
        <summary>{text.also}{extra.length ? ` (+${extra.length})` : ""}</summary>
        <p>{text.separate}</p>
        <div className="chips">
          {additional.map((p) => (
            <button key={p.id} className={extra.includes(p.id) ? "on" : ""} aria-pressed={extra.includes(p.id)} onClick={() => toggle(p.id)}>
              {extra.includes(p.id) && "✓ "}{p.name}
            </button>
          ))}
        </div>
      </details>
    </div>
  );
}
