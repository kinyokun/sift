/** Every action a key can be assigned to in Settings. */
export const ACTIONS = [
  "prev",
  "next",
  "stackPrev",
  "stackNext",
  "pick",
  "reject",
  "unflag",
  "delete",
  "rate0",
  "rate1",
  "rate2",
  "rate3",
  "rate4",
  "rate5",
  "tags",
  "tag1",
  "tag2",
  "tag3",
  "tag4",
  "tag5",
  "tag6",
  "tag7",
  "tag8",
  "tag9",
  "eye",
  "zoom",
  "af",
  "original",
  "lookPrev",
  "lookNext",
  "wall",
  "clipping",
  "level",
  "guidesPrev",
  "guides",
  "flip",
  "crop",
  "rotateLeft",
  "rotateRight",
  "editor",
  "defer",
  "copyEdits",
  "pasteEdits",
  "compare",
  "panes",
  "side",
  "link",
  "info",
  "immersive",
  "refresh",
  "help",
  "zoomIn",
  "zoomOut",
  "slideshow",
  "copy",
  "copyOriginal",
  "reveal",
  "openFile",
  "fullscreen",
] as const;
export type Action = (typeof ACTIONS)[number];
export const RATE_ACTIONS: Action[] = ["rate0", "rate1", "rate2", "rate3", "rate4", "rate5"];
/** The first tags of a folder, in the order they were made, each have a key of their own. */
export const TAG_ACTIONS: Action[] = ["tag1", "tag2", "tag3", "tag4", "tag5", "tag6", "tag7", "tag8", "tag9"];

export const APPLE = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

// What moves a file to the trash in Finder and in Explorer.
const DELETE = APPLE ? "Mod+Backspace" : "Delete";

/** A binding is modifiers plus one key, such as `Alt+D`, `ArrowLeft` or `Space`.
 * `Mod` is Command on Apple devices and Ctrl elsewhere. An empty string means unassigned.
 *
 * Laid out for the left hand on the keyboard and the right on the mouse: A and D turn the
 * pages and W and S go through a burst (the arrow keys do too), the keys around them do what
 * is done to every photo, and a modifier gives a key's less frequent variant. Delete stays
 * where the system has it, out of reach of a slip. */
export const DEFAULT_KEYS: Record<Action, string> = {
  prev: "A",
  next: "D",
  stackPrev: "W",
  stackNext: "S",
  // F for flag; pressing it again, or X again, takes the flag off.
  pick: "F",
  reject: "X",
  unflag: "Shift+F",
  delete: DELETE,
  rate0: "0",
  rate1: "1",
  rate2: "2",
  rate3: "3",
  rate4: "4",
  rate5: "5",
  tags: "T",
  // The digits alone are the ratings.
  tag1: "Shift+1",
  tag2: "Shift+2",
  tag3: "Shift+3",
  tag4: "Shift+4",
  tag5: "Shift+5",
  tag6: "Shift+6",
  tag7: "Shift+7",
  tag8: "Shift+8",
  tag9: "Shift+9",
  eye: "E",
  zoom: "Z",
  af: "Q",
  original: "V",
  lookPrev: "Mod+A",
  lookNext: "Mod+D",
  wall: "Shift+V",
  clipping: "B",
  level: "L",
  guidesPrev: "Shift+G",
  guides: "G",
  flip: "Alt+G",
  crop: "R",
  rotateLeft: "Alt+A",
  rotateRight: "Alt+D",
  editor: "Mod+E",
  defer: "H",
  copyEdits: "Mod+Shift+C",
  pasteEdits: "Mod+Shift+V",
  compare: "C",
  panes: "Shift+C",
  side: "Shift+Tab",
  link: "Alt+C",
  // Tab hides the panels in Lightroom and Photoshop too.
  info: "Tab",
  immersive: "Space",
  refresh: "Mod+R",
  help: "`",
  // The keys a browser zooms with, without Shift: + is Shift+= on most keyboards (and works too).
  zoomIn: "=",
  zoomOut: "-",
  slideshow: "P",
  copy: "Mod+C",
  copyOriginal: "Mod+Alt+C",
  reveal: "",
  openFile: "Mod+O",
  // macOS has Control-Command-F in the View menu.
  fullscreen: APPLE ? "" : "F11",
};

/** The defaults up to `KEYS_VERSION` 9, so a saved binding still at its old default can be moved to the new one. */
export const OLD_DEFAULT_KEYS: Record<Action, string> = {
  ...DEFAULT_KEYS,
  stackPrev: "ArrowUp",
  stackNext: "ArrowDown",
  pick: "P",
  unflag: "U",
  af: "F",
  original: "N",
  wall: "W",
  clipping: "H",
  guidesPrev: "Alt+A",
  guides: "Alt+D",
  flip: "Alt+R",
  rotateLeft: "Mod+[",
  rotateRight: "Mod+]",
  side: "Tab",
  link: "L",
  info: "I",
};

/** No action bound, for where there is no keyboard. */
export const NO_KEYS = Object.fromEntries(ACTIONS.map((a) => [a, ""])) as Record<Action, string>;

const MODIFIER_KEYS = ["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Fn"];

/** Only canonical combinations that can be produced by comboOf. The main
 * modifier is portable; Ctrl on a Mac and Win elsewhere are extra keys. */
export function isValidBinding(binding: string): boolean {
  if (binding === "") return true;
  const parts = binding.split("+");
  const key = parts.pop()!;
  const order = ["Mod", APPLE ? "Ctrl" : "Meta", "Alt", "Shift"];
  if (parts.some((m, i) => !order.includes(m) || (i > 0 && order.indexOf(m) <= order.indexOf(parts[i - 1])))) return false;
  return (/^[^\p{C}\p{Z}+a-z]$/u.test(key) && key === key.toUpperCase()) ||
    /^(?:SideBack|SideForward|Plus|Arrow(?:Up|Down|Left|Right)|Enter|Space|Tab|Delete|Backspace|Home|End|PageUp|PageDown|Insert|Pause|ScrollLock|F(?:[1-9]|1\d|2[0-4]))$/.test(key);
}

/** Fixed window / history commands are handled before configurable shortcuts. */
export function reservedBinding(binding: string): boolean {
  return ["Mod+K", "Mod+W", "Mod+,", "Mod+Z", "Mod+Shift+Z",
    ...(APPLE ? ["Ctrl+Z", "Ctrl+Shift+Z", "Ctrl+Y", "Ctrl+Tab", "Ctrl+Shift+Tab", "Ctrl+K", "Ctrl+,"] :
      ["Mod+Y", "Mod+Tab", "Mod+Shift+Tab"])].includes(binding);
}

/** Saved bindings win; a default that would collide with one of them is left
 * unassigned instead, so no key ever triggers two actions. */
export function resolveKeys(saved: Partial<Record<Action, string>>): Record<Action, string> {
  const keys = {} as Record<Action, string>;
  const used = new Set<string>();
  for (const a of ACTIONS) {
    const k = saved[a];
    if (k !== undefined && (k === "" || !used.has(k))) {
      keys[a] = k;
      if (k) used.add(k);
    }
  }
  for (const a of ACTIONS) {
    if (keys[a] !== undefined) continue;
    keys[a] = used.has(DEFAULT_KEYS[a]) ? "" : DEFAULT_KEYS[a];
    if (keys[a]) used.add(keys[a]);
  }
  return keys;
}

/** The key a keyboard event stands for, independent of layout shifts. */
export function keyOf(e: KeyboardEvent): string {
  // QWERTZ / AZERTY send a different Latin letter than the physical key.
  // Option symbols and non-Latin input sources still use the physical key.
  if (e.code.startsWith("Key")) return /^[a-z]$/i.test(e.key) ? e.key.toUpperCase() : e.code.slice(3);
  if (e.code.startsWith("Digit")) return e.code.slice(5);
  if (e.code.startsWith("Numpad") && /\d$/.test(e.code)) return e.code.slice(-1);
  if (e.key === " ") return "Space";
  if (e.key === "+") return "Plus";
  // The key left of 1 gives ` or ~ depending on Shift and layout.
  if (e.code === "Backquote") return "`";
  return e.key.length === 1 ? e.key.toUpperCase() : e.key;
}

/** The last key handled by an input method can arrive after compositionend. */
export function isComposing(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === 229;
}

/** The binding string for a keyboard event, or null for a lone modifier. */
export function comboOf(e: KeyboardEvent): string | null {
  if (isComposing(e) || MODIFIER_KEYS.includes(e.key)) return null;
  // On Windows, typing AltGr can look like Ctrl+Alt. It must not disclose
  // a file when the user is trying to enter a character.
  if (!APPLE && e.ctrlKey && e.altKey && e.getModifierState?.("AltGraph")) return null;
  const mods = [
    (APPLE ? e.metaKey : e.ctrlKey) && "Mod",
    (APPLE ? e.ctrlKey : e.metaKey) && (APPLE ? "Ctrl" : "Meta"),
    e.altKey && "Alt",
    // ~ is Shift+` on most layouts; treat both as the same key.
    e.shiftKey && e.code !== "Backquote" && "Shift",
  ].filter(Boolean);
  return [...mods, keyOf(e)].join("+");
}

export function actionFor(keys: Record<Action, string>, e: KeyboardEvent, alternate?: Partial<Record<Action, string>>): Action | null {
  const combo = comboOf(e);
  return (combo && ACTIONS.find((a) => keys[a] === combo || alternate?.[a] === combo)) || null;
}

/** Reuse the keyboard handlers, including their sheet, selection and review guards. */
export function sideKey(e: MouseEvent): KeyboardEvent | null {
  const key = e.button === 3 ? "SideBack" : e.button === 4 ? "SideForward" : null;
  return key && new KeyboardEvent("keydown", {
    key, code: key, cancelable: true, bubbles: true,
    altKey: e.altKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, metaKey: e.metaKey,
  });
}

/** Actions that go on for as long as their key is held down. */
const HOLDABLE = new Set<Action>(["prev", "next", "stackPrev", "stackNext", "lookPrev", "lookNext", "zoomIn", "zoomOut"]);

/** Whether an event is the system repeating a held key for an action that is meant once a press. A mark that
 * goes on to the next photo, or a deletion, would otherwise take photo after photo nobody has looked at. */
export function heldTooLong(action: Action | null, e: KeyboardEvent): boolean {
  return e.repeat && action !== null && !HOLDABLE.has(action);
}

/** The star rating an action sets, or null when it is not a rating action. */
export function ratingOf(action: Action | null): number | null {
  const i = action ? RATE_ACTIONS.indexOf(action) : -1;
  return i >= 0 ? i : null;
}

/** Which of the folder's tags an action toggles (from 0), or null when it is not a tag action. */
export function tagOf(action: Action | null): number | null {
  const i = action ? TAG_ACTIONS.indexOf(action) : -1;
  return i >= 0 ? i : null;
}

const SYMBOLS: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Shift: "⇧",
  Mod: APPLE ? "⌘" : "Ctrl",
  Alt: APPLE ? "⌥" : "Alt",
  Ctrl: APPLE ? "⌃" : "Ctrl",
  Meta: "Win",
  Plus: "+",
  SideBack: "M4",
  SideForward: "M5",
  Enter: "↩",
  Backspace: "⌫",
  Delete: "⌦",
  Escape: "Esc",
  "`": "~",
};

/** Human-readable parts of a binding, one per key cap. */
export function keyCaps(binding: string): string[] {
  return binding ? binding.split("+").map((part) => SYMBOLS[part] ?? part) : [];
}

/** True while the user is typing into a form control. */
export function isTyping(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

/** Familiar bindings for the actions we share. Relocate conflicting Sift
 * defaults so every existing action remains available for customization. */
export const KEY_STYLES = {
  sift: DEFAULT_KEYS,
  lightroom: {
    ...DEFAULT_KEYS, pick: "P", unflag: "U", info: "I", clipping: "J", slideshow: "Shift+P",
    immersive: "F", prev: "ArrowLeft", next: "ArrowRight",
  },
  mechanic: {
    ...DEFAULT_KEYS, pick: "T", tags: "Shift+T", unflag: "U",
    prev: "ArrowLeft", next: "ArrowRight", info: "I",
  },
};
export type KeyStyle = keyof typeof KEY_STYLES | "custom";
export function keyStyleOf(keys: Record<Action, string>): KeyStyle {
  return (Object.keys(KEY_STYLES) as (keyof typeof KEY_STYLES)[])
    .find((style) => ACTIONS.every((a) => keys[a] === KEY_STYLES[style][a])) ?? "custom";
}
