import { Fragment, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { useT } from "../lib/i18n";
import {
  MAX_PROFILE_NAME, deleteKeyProfile, editKeyProfile, exportKeyProfile, importKeyProfile,
  renameKeyProfile, saveKeyProfile, switchKeyProfile, type KeySettings,
} from "../lib/keyProfiles";
import { ACTIONS, comboOf, isValidBinding, keyCaps, reservedBinding, sideKey, type Action } from "../lib/shortcuts";
import { useStore } from "../lib/store";
import { Row, Toggle, tipProps } from "../ui/controls";
import { Icon } from "../ui/Icon";
import { GROUPS, type Group } from "./Keys";

export function Binding({ value }: { value: string }) {
  const t = useT();
  if (!value) return <span className="dim">{t.unassigned}</span>;
  return <>{keyCaps(value).map((cap, i) => <kbd key={i}>{cap}</kbd>)}</>;
}

function Profiles({ settings }: { settings: KeySettings }) {
  const t = useT();
  const m = t.keyEditor;
  const set = useStore((s) => s.setSettings);
  const [edit, setEdit] = useState<"saveAs" | "rename" | "delete" | null>(null);
  const [name, setName] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const id = settings.keyProfile;
  const selected = settings.keyProfiles.find((p) => p.id === id);
  const builtins = { sift: "Sift", lightroom: t.lrKeys, mechanic: t.pmKeys, custom: t.ownKeys };
  const title = selected?.name ?? builtins[id as keyof typeof builtins];

  function error(e: unknown) {
    const code = e instanceof Error ? e.message : String(e);
    setNotice(code === "name" ? m.badName : code === "duplicate" ? m.duplicate :
      code === "exists" ? m.exists : code === "io" ? m.io : m.invalid);
  }

  function choose(profile: string) {
    setNotice("");
    setEdit(null);
    set(switchKeyProfile(settings, profile));
  }

  async function transfer(direction: "import" | "export") {
    setNotice("");
    setBusy(true);
    try {
      if (direction === "import") {
        const text = await api.importKeyProfile();
        if (text !== null) set(importKeyProfile(useStore.getState().settings, text));
      } else if (await api.exportKeyProfile(exportKeyProfile(settings, title))) setNotice(m.saved);
    } catch (e) { error(e); }
    finally { setBusy(false); }
  }

  return (
    <div className="group key-profiles">
      <Row label={t.keyStyle} hint={id === "lightroom" ? t.lrKeysHint : id === "mechanic" ? t.pmKeysHint : t.ownKeysHint}>
        <select aria-label={t.keyStyle} value={id} onChange={(e) => choose(e.target.value)}>
          {Object.entries(builtins).map(([key, label]) => key === "custom" && !settings.customKeys ? null :
            <option key={key} value={key}>{label}</option>)}
          {settings.keyProfiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Row>
      {edit ? (
        <form className="row key-profile-edit" data-own-escape="" onKeyDown={(e) => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing) {
            e.stopPropagation();
            setEdit(null);
            setNotice("");
          }
        }} onSubmit={(e) => {
          e.preventDefault();
          try {
            set(edit === "delete" ? deleteKeyProfile(settings) :
              edit === "rename" ? renameKeyProfile(settings, name) : saveKeyProfile(settings, name));
            setEdit(null);
            setNotice("");
          } catch (why) { error(why); }
        }}>
          {edit === "delete" ? <span>{m.remove}</span> :
            <input className="text" aria-label={m.name} placeholder={m.name} value={name} maxLength={MAX_PROFILE_NAME}
              autoFocus onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} />}
          <button autoFocus={edit === "delete"} type="button" className="link" onClick={() => { setEdit(null); setNotice(""); }}>{t.cancel}</button>
          <button type="submit" className="button">{edit === "delete" ? t.delete : m.apply}</button>
        </form>
      ) : (
        <div className="row key-tools">
          <button className="link" data-op="saveAs" onClick={() => { setName(""); setNotice(""); setEdit("saveAs"); }}>{m.saveAs}</button>
          {selected && <>
            <button className="link" data-op="rename" onClick={() => { setName(selected.name); setNotice(""); setEdit("rename"); }}>{m.rename}</button>
            <button className="link" data-op="delete" onClick={() => { setNotice(""); setEdit("delete"); }}>{t.delete}</button>
          </>}
          <button className="link" data-op="import" disabled={busy} onClick={() => void transfer("import")}>{m.upload}</button>
          <button className="link" data-op="export" disabled={busy} onClick={() => void transfer("export")}>{m.download}</button>
        </div>
      )}
      {notice && <div className="row" role="status">{notice}</div>}
      <div className="row key-tools">
        <button className="link" onClick={() => useStore.getState().setSheet("keys")}>{t.shortcutList}</button>
        <button className="link" data-op="reset" onClick={() => choose("sift")}>{t.resetShortcuts}</button>
      </div>
    </div>
  );
}

function CopyPreferences() {
  const t = useT().keyEditor;
  const s = useStore((s) => s.settings);
  const set = useStore((s) => s.setSettings);
  return (
    <div className="group copy-prefs">
      <Row label={t.include} hint={t.privacy}>
        <Toggle label={t.include} checked={s.copyIncludeOriginals} onChange={(copyIncludeOriginals) => set({ copyIncludeOriginals })} />
      </Row>
      {!s.copyIncludeOriginals && <Row label={t.jpeg} hint={t.jpegHint}>
        <Toggle label={t.jpeg} checked={s.copyAsFiles} onChange={(copyAsFiles) => set({ copyAsFiles })} />
      </Row>}
      {s.copyIncludeOriginals && <>
        <Row label={t.pair}><Toggle label={t.pair} checked={s.copyPair} onChange={(copyPair) => set({ copyPair })} /></Row>
        <Row label={t.live}><Toggle label={t.live} checked={s.copyLive} onChange={(copyLive) => set({ copyLive })} /></Row>
        <Row label={t.xmp}><Toggle label={t.xmp} checked={s.copyXmp} onChange={(copyXmp) => set({ copyXmp })} /></Row>
      </>}
    </div>
  );
}

const slots = ["keys", "alternateKeys"] as const;
type Slot = { map: typeof slots[number]; action: Action };
type Conflict = { target: Slot; other: Slot; combo: string };

function assign(target: Slot, combo: string, other?: Slot) {
  const { settings, setSettings } = useStore.getState();
  const maps = { keys: { ...settings.keys }, alternateKeys: { ...settings.alternateKeys } };
  if (other) maps[other.map][other.action] = maps[target.map][target.action] ?? "";
  maps[target.map][target.action] = combo;
  setSettings(editKeyProfile(settings, maps.keys, maps.alternateKeys));
}

export function ShortcutSettings() {
  const t = useT();
  const m = t.keyEditor;
  const s = useStore((s) => s.settings);
  const windows = useStore((s) => s.info?.platform === "windows");
  const [query, search] = useState("");
  const opener = useRef<HTMLButtonElement | null>(null);
  const [capture, record] = useState<Slot | null>(null);
  const [clash, ask] = useState<Conflict | null>(null);
  const [invalid, warn] = useState(false);
  const q = query.trim().toLowerCase();

  useEffect(() => {
    if (!capture) return;
    const cancel = () => record(null);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return cancel();
      if (e.repeat) return;
      const combo = comboOf(e);
      if (!combo) return;
      if (!isValidBinding(combo) || reservedBinding(combo)) return warn(true);
      cancel();
      if (s[capture.map][capture.action] === combo) return;
      for (const map of slots) {
        const action = ACTIONS.find((a) => s[map][a] === combo);
        if (action) return ask({ target: capture, other: { map, action }, combo });
      }
      assign(capture, combo);
    };
    const mouse = (e: MouseEvent) => {
      const key = sideKey(e);
      if (!key) return;
      e.preventDefault();
      e.stopPropagation();
      onKey(key);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", mouse, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", mouse, true);
      window.removeEventListener("blur", cancel);
    };
  }, [capture, s]);

  // Switching presets or searching must never carry a pending swap with it.
  useEffect(() => { ask(null); record(null); }, [s.keyProfile, q]);

  function closeConflict() {
    ask(null);
    opener.current?.focus({ preventScroll: true });
  }

  function binding(action: Action, map: Slot["map"]) {
    const value = s[map][action] || "";
    const active = capture?.action === action && capture.map === map;
    const label = t.actions[action] + " · " + (map === "keys" ? m.primary : m.secondary);
    return (
      <div key={map} className="key-slot">
        <button data-bind={map + "." + action} data-shortcut-capture={active ? "" : undefined}
          className="key-bind" aria-label={label + " " + (active ? t.pressKey : keyCaps(value).join(" ") || t.unassigned)}
          onClick={(e) => {
            opener.current = e.currentTarget;
            e.currentTarget.focus();
            ask(null);
            warn(false);
            record(active ? null : { action, map });
          }} onBlur={() => { if (active) record(null); }}>
          {active ? <span className="capturing">{t.pressKey}</span> : value ? <Binding value={value} /> : <span className="dim">＋</span>}
        </button>
        {value && !active && <button className="key-clear" aria-label={m.clear + " · " + label} {...tipProps(m.clear)}
          onClick={() => { ask(null); assign({ action, map }, ""); }}><Icon name="x" size={11} /></button>}
      </div>
    );
  }

  return (
    <div className="form shortcut-settings">
      <div className="keys-search-bar">
        <Icon name="search" size={14} />
        <input type="text" value={query} placeholder={t.searchShortcuts} aria-label={t.searchShortcuts}
          spellCheck={false} data-own-escape={query ? "" : undefined} onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) { e.preventDefault(); e.stopPropagation(); search(""); }
          }} />
        {query && <button className="lib-search-clear" aria-label={t.clearSearch} onClick={() => search("")}><Icon name="x" size={12} /></button>}
      </div>
      {!q && <><Profiles settings={s} /><CopyPreferences /><p className="note">{m.how}</p></>}
      {(Object.keys(GROUPS) as Group[]).map((g) => {
        const actions = GROUPS[g].filter((a) => (a !== "defer" || s.twoPass) &&
          (!q || t.actions[a].toLowerCase().includes(q) || slots.some((map) => {
            const b = s[map][a] || "";
            return [b, keyCaps(b).join("+"), keyCaps(b).join("")].some((v) => v.toLowerCase().includes(q));
          })));
        if (!actions.length) return null;
        return (
          <Fragment key={g}>
            <h4 className="key-columns"><span>{t.keyGroups[g]}</span><span>{m.primary}</span><span>{m.secondary}</span></h4>
            <div className="group keys">
              {actions.map((a) => <div className="row shortcut-row" key={a}>
                <div className="key-columns">
                  <span className="row-label">{t.actions[a]}</span>
                  {slots.map((map) => binding(a, map))}
                </div>
                {a === "copyOriginal" && !windows && <small>{m.unavailable}</small>}
                {capture?.action === a && invalid && <small role="alert">{m.reserved}</small>}
                {clash?.target.action === a && (
                  <div className="key-conflict" data-own-escape="" onKeyDown={(e) => {
                    if (e.key === "Escape") { e.preventDefault(); closeConflict(); }
                  }}>
                    <span role="alert">{m.conflict(t.actions[clash.other.action])}</span>
                    <button className="link" autoFocus onClick={closeConflict}>{t.cancel}</button>
                    <button className="button" onClick={() => { assign(clash.target, clash.combo, clash.other); closeConflict(); }}>
                      {s[clash.target.map][a] ? m.swap : m.replace}
                    </button>
                  </div>
                )}
              </div>)}
            </div>
          </Fragment>
        );
      })}
      {q && <p className="note center keys-empty">{t.noMatchingShortcuts}</p>}
    </div>
  );
}
