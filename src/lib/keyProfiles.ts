import {
  ACTIONS, APPLE, KEY_STYLES, OLD_DEFAULT_KEYS, isValidBinding, keyStyleOf, reservedBinding, resolveKeys, type Action,
} from "./shortcuts";

type Keys = Record<Action, string>;
type Bindings = { keys: Keys; alternateKeys: Partial<Keys> };
export type KeyProfile = Bindings & { id: string; name: string };
export type KeySettings = Bindings & {
  keysVersion: number;
  keyProfile: string;
  keyProfiles: KeyProfile[];
  /** Last unnamed edit. Switching back to a preset must keep both slots. */
  customKeys?: Keys;
  customAlternateKeys?: Partial<Keys>;
};

const KEYS_VERSION = 11;
const FORMAT = "sift.shortcuts";
export const MAX_PROFILE_NAME = 64;
export const MAX_PROFILE_FILE = 64 * 1024;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function profileName(value: unknown): string {
  const name = typeof value === "string" ? value.trim().normalize() : "";
  if (!name || name.length > MAX_PROFILE_NAME || /[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(name)) throw new Error("name");
  return name;
}

function uniqueName(profiles: KeyProfile[], name: string, allowSuffix = false): string {
  const used = new Set(["sift", "lightroom", "photo mechanic", ...profiles.map((p) => p.name.toLowerCase())]);
  if (!used.has(name.toLowerCase())) return name;
  if (!allowSuffix) throw new Error("duplicate");
  for (let i = 2; ; i++) {
    const suffix = ` (${i})`;
    const base = name.slice(0, MAX_PROFILE_NAME - suffix.length).replace(/[\ud800-\udbff]$/, "").trimEnd();
    const next = base + suffix;
    if (!used.has(next.toLowerCase())) return next;
  }
}

// A Settings object can contain much more than shortcuts. A delayed import
// must never put a stale copy of those other preferences back in the store.
function keySettings({ keys, alternateKeys, keysVersion, keyProfile, keyProfiles, customKeys, customAlternateKeys }: KeySettings): KeySettings {
  return { keys, alternateKeys, keysVersion, keyProfile, keyProfiles, customKeys, customAlternateKeys };
}

export function switchKeyProfile(settings: KeySettings, id: string): KeySettings {
  const s = keySettings(settings);
  if (Object.hasOwn(KEY_STYLES, id)) {
    return { ...s, keyProfile: id, keys: { ...KEY_STYLES[id as keyof typeof KEY_STYLES] }, alternateKeys: {} };
  }
  if (id === "custom" && s.customKeys) {
    return { ...s, keyProfile: id, keys: s.customKeys, alternateKeys: s.customAlternateKeys ?? {} };
  }
  const profile = s.keyProfiles.find((p) => p.id === id);
  if (!profile) return s;
  return { ...s, keyProfile: id, keys: profile.keys, alternateKeys: profile.alternateKeys };
}

function addProfile(s: KeySettings, name: string, { keys, alternateKeys }: Bindings): KeySettings {
  const ids = new Set(s.keyProfiles.map((p) => p.id));
  let n = 1;
  while (ids.has(`profile-${n}`)) n++;
  const profile = { id: `profile-${n}`, name, keys, alternateKeys };
  return { ...keySettings(s), keyProfile: profile.id, keys, alternateKeys, keyProfiles: [...s.keyProfiles, profile] };
}

export function saveKeyProfile(s: KeySettings, name: string): KeySettings {
  return addProfile(s, uniqueName(s.keyProfiles, profileName(name)), s);
}

export function renameKeyProfile(s: KeySettings, name: string): KeySettings {
  const rest = s.keyProfiles.filter((p) => p.id !== s.keyProfile);
  const next = uniqueName(rest, profileName(name));
  return { ...keySettings(s), keyProfiles: s.keyProfiles.map((p) => p.id === s.keyProfile ? { ...p, name: next } : p) };
}

export function deleteKeyProfile(s: KeySettings): KeySettings {
  const rest = s.keyProfiles.filter((p) => p.id !== s.keyProfile);
  if (rest.length === s.keyProfiles.length) return keySettings(s);
  return switchKeyProfile({ ...s, keyProfiles: rest }, "sift");
}

// Local settings are recovered one binding at a time. Files, in contrast,
// must describe one complete, unambiguous map before any change is applied.
function readBindings(primary: unknown, alternate: unknown, version: number, strict = false): Bindings {
  // Through v9 the defaults were for the right hand. Only migrate bindings
  // still at those defaults. v10 already has the left-handed defaults.
  const old = version < 10 ? OLD_DEFAULT_KEYS : null;
  const used = new Set<string>();
  function read(value: unknown, main: boolean) {
    const map: Partial<Keys> = {};
    const saved = record(value) ? value : {};
    if (strict && (!record(value) || Object.keys(saved).some((a) => !ACTIONS.includes(a as Action)))) {
      throw new Error("invalid");
    }
    for (const a of ACTIONS) {
      let raw = saved[a];
      if (raw === undefined && !main) continue;
      if (version < 11 && typeof raw === "string" && (raw === "+" || raw.endsWith("++"))) {
        raw = raw.slice(0, -1) + "Plus";
      }
      // Mod is already portable. The other system modifier is Control on
      // Apple keyboards and Meta elsewhere. Map it before testing collisions.
      const key = typeof raw === "string" ? raw.replace(/^(Mod\+)?(?:Ctrl|Meta)\+/, APPLE ? "$1Ctrl+" : "$1Meta+") : raw;
      if (typeof key !== "string" || !isValidBinding(key) || reservedBinding(key) || used.has(key)) {
        if (strict) throw new Error("invalid");
        continue;
      }
      if (main && old && key === (version === 2 && a === "original" ? "O" : old[a])) continue;
      if (key || main) map[a] = key;
      if (key) used.add(key);
    }
    return map;
  }
  const saved = read(primary, true);
  const alternateKeys = read(alternate, false);
  const keys = resolveKeys(saved);
  // Adding an action must not steal a user's alternate shortcut either.
  for (const a of ACTIONS) if (saved[a] === undefined && used.has(keys[a])) keys[a] = "";
  return { keys, alternateKeys };
}

// Older versions could leave a different custom map behind while another
// was in use. Keep the previous one once, unless a named copy already exists.
function keepDraft(s: KeySettings, next: Bindings) {
  const { customKeys: keys, customAlternateKeys: alternateKeys = {} } = s;
  if (!keys || (!Object.keys(alternateKeys).length && keyStyleOf(keys) !== "custom")) return;
  const same = (b: Bindings) => ACTIONS.every((a) => b.keys[a] === keys[a] && b.alternateKeys[a] === alternateKeys[a]);
  if (same(next) || s.keyProfiles.some(same)) return;
  const name = uniqueName(s.keyProfiles, "Sift", true);
  s.keyProfiles = addProfile(s, name, { keys, alternateKeys }).keyProfiles;
}

export function editKeyProfile(settings: KeySettings, primary: Keys, alternate: Partial<Keys>): KeySettings {
  const s = keySettings(settings);
  const bindings = readBindings(primary, alternate, KEYS_VERSION, true);
  if (s.keyProfiles.some((p) => p.id === s.keyProfile)) {
    const keyProfiles = s.keyProfiles.map((p) => p.id === s.keyProfile ? { ...p, ...bindings } : p);
    return { ...s, ...bindings, keyProfiles };
  }
  if (s.keyProfile !== "custom") keepDraft(s, bindings);
  return { ...s, ...bindings, keyProfile: "custom", customKeys: bindings.keys, customAlternateKeys: bindings.alternateKeys };
}

export function loadKeySettings(saved: unknown): KeySettings {
  const raw = record(saved) ? saved : {};
  const version = typeof raw.keysVersion === "number" && raw.keysVersion >= 2 ? raw.keysVersion : 0;
  const active = readBindings(version ? raw.keys : {}, version ? raw.alternateKeys : {}, version);
  const custom = record(raw.customKeys) ? readBindings(raw.customKeys, raw.customAlternateKeys, version || 10) : null;
  const keyProfiles: KeyProfile[] = [];
  if (Array.isArray(raw.keyProfiles)) {
    const ids = new Set<string>();
    const names = new Set<string>();
    for (const p of raw.keyProfiles) {
      if (!record(p) || !record(p.keys) || typeof p.id !== "string" || !/^profile-\d+$/.test(p.id) || ids.has(p.id)) continue;
      let name: string;
      try { name = profileName(p.name); } catch { continue; }
      if (names.has(name.toLowerCase())) continue;
      names.add(name.toLowerCase());
      ids.add(p.id);
      keyProfiles.push({ id: p.id, name, ...readBindings(p.keys, p.alternateKeys, version) });
    }
  }
  const style = Object.keys(active.alternateKeys).length ? "custom" : keyStyleOf(active.keys);
  const s: KeySettings = {
    ...active, keyProfiles, keysVersion: KEYS_VERSION, keyProfile: style,
    customKeys: custom?.keys, customAlternateKeys: custom?.alternateKeys,
  };
  if (typeof raw.keyProfile === "string" && keyProfiles.some((p) => p.id === raw.keyProfile)) {
    return switchKeyProfile(s, raw.keyProfile);
  }
  if (style === "custom" || raw.keyProfile === "custom") {
    if (!record(raw.keys) && custom) return switchKeyProfile(s, "custom");
    keepDraft(s, active);
    return { ...s, keyProfile: "custom", customKeys: active.keys, customAlternateKeys: active.alternateKeys };
  }
  return s;
}

/** Share just the selected map, using Mod as stored, never its platform-specific label. */
export function exportKeyProfile(s: KeySettings, name: string): string {
  const { keys, alternateKeys } = readBindings(s.keys, s.alternateKeys, KEYS_VERSION, true);
  return JSON.stringify({ format: FORMAT, version: 1, name: profileName(name), keys, alternateKeys }, null, 2);
}

export function importKeyProfile(s: KeySettings, text: string): KeySettings {
  if (text.length > MAX_PROFILE_FILE || new TextEncoder().encode(text).length > MAX_PROFILE_FILE) throw new Error("invalid");
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new Error("invalid"); }
  if (!record(data) || data.format !== FORMAT || data.version !== 1 || Object.keys(data).length !== 5) {
    throw new Error("invalid");
  }
  const bindings = readBindings(data.keys, data.alternateKeys, KEYS_VERSION, true);
  return addProfile(s, uniqueName(s.keyProfiles, profileName(data.name), true), bindings);
}
