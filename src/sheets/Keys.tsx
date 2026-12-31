import { useState } from "react";
import { useT } from "../lib/i18n";
import { ACTIONS, APPLE, keyCaps, type Action } from "../lib/shortcuts";
import { useStore, wheelModeOf } from "../lib/store";
import { Icon } from "../ui/Icon";
import { useDialogFocus } from "../ui/useDialogFocus";

export type Group = "nav" | "mark" | "inspect" | "look" | "compare" | "app";

/** The actions by what they are for: the colours of the keyboard map, the sections of the list in Settings. */
export const GROUPS: Record<Group, Action[]> = {
  nav: ["prev", "next", "stackPrev", "stackNext", "slideshow"],
  mark: ["pick", "defer", "reject", "unflag", "delete", "rate0", "rate1", "rate2", "rate3", "rate4", "rate5", "tags", "tag1", "tag2", "tag3", "tag4", "tag5", "tag6", "tag7", "tag8", "tag9"],
  inspect: ["eye", "zoom", "zoomIn", "zoomOut", "af", "clipping", "level", "guides", "guidesPrev", "flip", "crop", "rotateLeft", "rotateRight", "info", "immersive", "fullscreen"],
  look: ["copyEdits", "pasteEdits", "original", "lookPrev", "lookNext", "wall"],
  compare: ["compare", "panes", "side", "link"],
  app: ["openFile", "copy", "copyOriginal", "reveal", "editor", "refresh", "help"],
};
const groupOf = (a: Action) => (Object.keys(GROUPS) as Group[]).find((g) => GROUPS[g].includes(a)) ?? "app";

/** A key on the drawn keyboard: the key it stands for (as in a binding), what is printed on it, and its width
 * in quarters of a letter key. Keys without `key` are drawn only to give the keyboard its shape. */
type Cap = { key?: string; glyph?: string; w?: number; modifier?: boolean };

const letters = (s: string): Cap[] => [...s].map((key) => ({ key }));
const ROWS: Cap[][] = [
  [...letters("`1234567890-="), { key: "Backspace", glyph: "⌫", w: 8 }],
  [{ key: "Tab", glyph: "Tab", w: 6 }, ...letters("QWERTYUIOP[]"), { key: "\\", w: 6 }],
  [{ glyph: "⇪", w: 7 }, ...letters("ASDFGHJKL;'"), { key: "Enter", glyph: "↩", w: 9 }],
  [{ glyph: "⇧", w: 9, modifier: true }, ...letters("ZXCVBNM,./"), { glyph: "⇧", w: 11, modifier: true }],
  APPLE
    ? [{ glyph: "⌃", w: 5 }, { glyph: "⌥", w: 5, modifier: true }, { glyph: "⌘", w: 5, modifier: true }, { key: "Space", glyph: "Space", w: 23 }, { glyph: "⌘", w: 5, modifier: true }, { glyph: "⌥", w: 5, modifier: true }]
    : [{ glyph: "Ctrl", w: 5, modifier: true }, { glyph: "Win", w: 5 }, { glyph: "Alt", w: 5, modifier: true }, { key: "Space", glyph: "Space", w: 23 }, { glyph: "Alt", w: 5, modifier: true }, { glyph: "Ctrl", w: 5, modifier: true }],
];
/** The arrow keys, drawn at the end of the last row: they step when nothing else is put on them. */
const ARROWS: { key: string; glyph: string; fallback: Action }[] = [
  { key: "ArrowLeft", glyph: "←", fallback: "prev" },
  { key: "ArrowUp", glyph: "↑", fallback: "stackPrev" },
  { key: "ArrowDown", glyph: "↓", fallback: "stackNext" },
  { key: "ArrowRight", glyph: "→", fallback: "next" },
];
const DRAWN = new Set([...ROWS.flat().flatMap((c) => (c.key ? [c.key] : [])), ...ARROWS.map((a) => a.key)]);
const MODIFIER_ORDER = ["", "Shift", "Alt", "Mod", "Ctrl", "Meta"];

type Line = { prefix: string; action: Action };

/** What the modifiers of a binding look like in front of an action's name: ⇧, ⌥⌘, Ctrl+. */
function prefixOf(mods: string[]): string {
  const caps = keyCaps(mods.join("+"));
  return APPLE ? caps.join("") : caps.map((c) => (/\w$/.test(c) ? `${c}+` : c)).join("");
}

/** Every binding, filed under its key, the key alone first. */
function linesByKey(bindings: [Action, string][]): Map<string, (Line & { rank: number })[]> {
  const out = new Map<string, (Line & { rank: number })[]>();
  for (const [action, binding] of bindings) {
    if (!binding) continue;
    const parts = binding.split("+");
    const key = parts.pop()!;
    const rank = parts.length ? Math.max(...parts.map((m) => MODIFIER_ORDER.indexOf(m))) + parts.length * 10 : 0;
    const list = out.get(key) ?? [];
    list.push({ prefix: prefixOf(parts), action, rank });
    list.sort((a, b) => a.rank - b.rank);
    out.set(key, list);
  }
  return out;
}

/** The shortcuts drawn on a keyboard, to be taken in at a glance and without scrolling. */
export function KeysOverlay({ onClose }: { onClose: () => void }) {
  const t = useT();
  const bound = useStore((s) => s.settings.keys);
  const twoPass = useStore((s) => s.settings.twoPass);
  const alternate = useStore((s) => s.settings.alternateKeys);
  const bindings = ACTIONS.filter((a) => a !== "defer" || twoPass)
    .flatMap((a) => [bound[a], alternate[a]].flatMap((b): [Action, string][] => b ? [[a, b]] : []));
  const wheel = useStore((s) => wheelModeOf(s.settings, s.info?.platform));
  const doubleClick = useStore((s) => s.settings.doubleClick);
  const [focusGroup, setFocusGroup] = useState<Group | null>(null);
  const [hoveredKey, setHoveredKey] = useState<{ label: string; items: { combo: string; desc: string; group: Group }[] } | null>(null);
  const lines = linesByKey(bindings);

  const dialog = useDialogFocus<HTMLDivElement>(onClose);

  const capOf = (cap: Cap, i: number) => {
    const on = (cap.key && lines.get(cap.key)) || [];
    const main = on.find((l) => !l.prefix);
    const activeGroup = focusGroup && on.length > 0 && !on.some((l) => groupOf(l.action) === focusGroup);
    const muted = focusGroup != null && (!on.length || activeGroup);
    const highlightGroup = focusGroup && on.some((l) => groupOf(l.action) === focusGroup) ? focusGroup : main ? groupOf(main.action) : null;
    const hoverPayload = on.length
      ? {
          label: cap.glyph ?? keyCaps(cap.key ?? "")[0] ?? "",
          items: on.map((l) => ({
            combo: `${l.prefix}${keyCaps(cap.key ?? "").join("")}`,
            desc: t.actions[l.action],
            group: groupOf(l.action),
          })),
        }
      : null;
    return (
      <div
        key={i}
        className={`cap ${highlightGroup ? `g-${highlightGroup}` : ""} ${cap.key ? "" : "shape"} ${cap.modifier ? "modifier" : ""} ${muted ? "muted" : ""}`}
        style={{ gridColumn: `span ${cap.w ?? 4}` }}
        title={on.map((l) => `${l.prefix}${keyCaps(cap.key ?? "").join("")}  ${t.actions[l.action]}`).join("\n") || undefined}
        onPointerEnter={() => setHoveredKey(hoverPayload)}
        onPointerLeave={() => setHoveredKey(null)}
      >
        <b>{cap.glyph ?? keyCaps(cap.key ?? "")[0]}</b>
        {on.map((l) => (
          <span key={l.action + l.prefix} className={`g-${groupOf(l.action)} ${l.prefix ? "chord" : "plain"} ${focusGroup && groupOf(l.action) !== focusGroup ? "dim-line" : ""}`}>
            {l.prefix && <i>{l.prefix}</i>}
            {t.keyShort[l.action]}
          </span>
        ))}
      </div>
    );
  };

  const arrows = ARROWS.map((a) => {
    const on = lines.get(a.key) ?? [];
    const shown = on.length ? on : [{ prefix: "", action: a.fallback }];
    const grp = groupOf(shown.find((l) => !l.prefix)?.action ?? a.fallback);
    const muted = focusGroup != null && !shown.some((l) => groupOf(l.action) === focusGroup);
    return (
      <div key={a.key} className={`cap arrow ${a.key} g-${grp} ${muted ? "muted" : ""}`}>
        <b>{a.glyph}</b>
        {shown.map((l) => (
          <span key={l.action + l.prefix} className={`g-${groupOf(l.action)} ${l.prefix ? "chord" : "plain"}`}>
            {l.prefix && <i>{l.prefix}</i>}
            {t.keyShort[l.action]}
          </span>
        ))}
      </div>
    );
  });

  const others = bindings.filter(([, binding]) => !DRAWN.has(binding.split("+").pop()!));
  const fixed: [string[], string][] = [
    [["↩"], t.keysEnter],
    [["Esc"], t.fixedKeys.esc],
    [["Space"], t.fixedKeys.space],
    [["Home", "End"], t.fixedKeys.ends],
    [[...keyCaps("Mod"), "0"], t.fixedKeys.fit],
    [[...keyCaps("Mod"), "↑"], t.fixedKeys.parentFolder],
    [[...keyCaps("Ctrl"), "Tab"], t.fixedKeys.nextTab],
    [[...keyCaps("Mod"), "W"], t.fixedKeys.closeTab],
  ];
  const mouse: [string, string][] = [
    [t.mouseRight, t.fixedKeys.rightHold],
    [t.pinchOrCtrl, t.fixedKeys.pinch],
    [t.mouseWheel, t.wheelModes[wheel]],
    [t.mouseDouble, t.doubleClicks[doubleClick]],
  ];

  return (
    <div ref={dialog} tabIndex={-1} className="keys-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label={t.keysTitle}>
      <div className="keys-drag-bar" data-tauri-drag-region onClick={(e) => e.stopPropagation()} />
      <div className="keys-stage" onClick={(e) => e.stopPropagation()}>
        <header className="keys-head">
          <div className="keys-title-row">
            <div className="keys-title-wrap">
              <h2>{t.keysTitle}</h2>
              <span className="keys-hint">{t.keysHint}</span>
            </div>
            <div className="keys-head-actions">
              <button
                className="keys-customize"
                onClick={() => useStore.getState().openSettings("keys")}
              >
                <Icon name="gear" size={13} />
                <span>{t.keysCustomize}</span>
              </button>
              <button className="sheet-close keys-close" aria-label={t.close} onClick={onClose}>
                <Icon name="x" size={14} />
              </button>
            </div>
          </div>
          <div className="keys-legend">
            <button className={`keys-pill ${focusGroup === null ? "on" : ""}`} onClick={() => setFocusGroup(null)}>
              {t.keysAll}
            </button>
            {(Object.keys(GROUPS) as Group[]).map((g) => (
              <button
                key={g}
                className={`keys-pill g-${g} ${focusGroup === g ? "on" : ""}`}
                onClick={() => setFocusGroup((cur) => (cur === g ? null : g))}
              >
                <i />
                {t.keyGroups[g]}
              </button>
            ))}
            <span className="chord-note">
              <kbd>{keyCaps("Shift")[0]}</kbd>
              <kbd>{keyCaps("Alt")[0]}</kbd>
              <kbd>{keyCaps("Mod")[0]}</kbd>
              {t.keysChord}
            </span>
          </div>
        </header>

        <div className="keyboard-deck">
          <div className="keyboard">
            {ROWS.map((row, r) => (
              <div className="key-row" key={r}>
                {row.map(capOf)}
                {r === ROWS.length - 1 && <div className="arrows">{arrows}</div>}
              </div>
            ))}
          </div>
          <div className="keys-inspect-bar" aria-live="polite">
            {hoveredKey ? (
              hoveredKey.items.map((it) => (
                <span key={`${it.combo}-${it.desc}`} className={`keys-inspect-chip g-${it.group}`}>
                  <kbd>{it.combo}</kbd>
                  <span>{it.desc}</span>
                </span>
              ))
            ) : (
              <span className="keys-inspect-empty">{t.keysHoverPrompt}</span>
            )}
          </div>
        </div>

        <footer className="keys-cards">
          <section className="keys-card">
            <h3>{t.keysFixed}</h3>
            {fixed.map(([caps, label]) => (
              <div key={label}>
                <span>
                  {caps.map((c) => (
                    <kbd key={c}>{c}</kbd>
                  ))}
                </span>
                <em>{label}</em>
              </div>
            ))}
          </section>
          <section className="keys-card">
            <h3>{t.keysMouse}</h3>
            {mouse.map(([what, does]) => (
              <div key={what}>
                <span>{what}</span>
                <em>{does}</em>
              </div>
            ))}
          </section>
          {others.length > 0 && (
            <section className="keys-card">
              <h3>{t.keysOther}</h3>
              {others.map(([a, binding]) => (
                <div key={binding}>
                  <span>
                    {keyCaps(binding).map((c, i) => (
                      <kbd key={i}>{c}</kbd>
                    ))}
                  </span>
                  <em>{t.actions[a]}</em>
                </div>
              ))}
            </section>
          )}
        </footer>
      </div>
    </div>
  );
}
