import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// Load the real shortcut code once per keyboard platform. Keep the query on
// its dependencies so the two imports don't share the APPLE constant.
const lib = new URL("../src/lib/", import.meta.url).href;
registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.startsWith(lib) && name.startsWith("./")) {
      name += ".ts" + new URL(context.parentURL).search;
    }
    return next(name, context);
  },
});
async function platform(name) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  try {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: name } });
    const profiles = await import(lib + "keyProfiles.ts?" + name);
    const shortcuts = await import(lib + "shortcuts.ts?" + name);
    return { ...profiles, ...shortcuts };
  } finally {
    Object.defineProperty(globalThis, "navigator", original);
  }
}
const mac = await platform("MacIntel");
const win = await platform("Win32");
const {
  DEFAULT_KEYS, KEY_STYLES, OLD_DEFAULT_KEYS, MAX_PROFILE_FILE, MAX_PROFILE_NAME, loadKeySettings, switchKeyProfile,
  editKeyProfile, saveKeyProfile, renameKeyProfile, deleteKeyProfile, exportKeyProfile, importKeyProfile,
} = mac;
const reload = (s) => loadKeySettings(JSON.parse(JSON.stringify(s)));

test("v2 and v9 migrate only old defaults, keeping chosen keys and explicit unassignments", () => {
  const v2 = loadKeySettings({ keysVersion: 2, keys: { ...OLD_DEFAULT_KEYS, original: "O" } });
  assert.deepEqual(v2.keys, DEFAULT_KEYS);
  const v9 = loadKeySettings({ keysVersion: 9, keys: { ...OLD_DEFAULT_KEYS, pick: "K", wall: "G", reject: "" } });
  assert.equal(v9.keys.pick, "K");
  assert.equal(v9.keys.wall, "G");
  assert.equal(v9.keys.guides, "");
  assert.equal(v9.keys.reject, "");
  assert.equal(v9.keys.af, "Q");
  assert.equal(v9.keys.original, "V");
  assert.deepEqual(reload(v9), v9);
});

test("new defaults never displace an old shortcut, even in an inactive map or the alternate slot", () => {
  const { copyOriginal, ...before } = DEFAULT_KEYS;
  assert.equal(copyOriginal, "Mod+Alt+C");
  const s = loadKeySettings({ keysVersion: 10, keys: before, customKeys: { ...before, reveal: copyOriginal, copy: "" } });
  assert.equal(s.keyProfile, "sift");
  assert.equal(s.keys.copyOriginal, copyOriginal);
  const custom = switchKeyProfile(reload(s), "custom");
  assert.equal(custom.keys.copyOriginal, "");
  assert.equal(custom.keys.reveal, copyOriginal);
  assert.equal(custom.keys.copy, "");
  const old = loadKeySettings({ keysVersion: 10, keys: before, alternateKeys: { reveal: copyOriginal } });
  assert.equal(old.keys.copyOriginal, "");
  assert.equal(old.alternateKeys.reveal, copyOriginal);
  const plus = loadKeySettings({ keysVersion: 10, keys: { ...before, prev: "+", next: "Alt++" } });
  assert.equal(plus.keys.prev, "Plus");
  assert.equal(plus.keys.next, "Alt+Plus");
});

test("restoring Sift and switching presets leave the last unnamed edit available after a restart", () => {
  const original = loadKeySettings({});
  const draft = editKeyProfile(original, { ...original.keys, pick: "K" }, { prev: "SideBack", next: "SideForward" });
  assert.equal(draft.keyProfile, "custom");
  for (const [id, preset] of Object.entries(KEY_STYLES)) {
    const chosen = reload(switchKeyProfile(draft, id));
    assert.equal(chosen.keyProfile, id);
    assert.deepEqual(chosen.keys, preset);
    assert.deepEqual(chosen.alternateKeys, {});
    assert.deepEqual(switchKeyProfile(chosen, "custom"), draft);
  }
  assert.deepEqual(original, loadKeySettings({}));
  assert.deepEqual(deleteKeyProfile(draft), draft);
  assert.deepEqual(switchKeyProfile(draft, "__proto__"), draft);
});

test("an older saved custom map and a different active edit both survive migration without duplicating backups", () => {
  const old = { ...DEFAULT_KEYS, pick: "K" };
  const s = loadKeySettings({ keysVersion: 10, keys: { ...DEFAULT_KEYS, pick: "J" }, customKeys: old });
  assert.equal(s.keys.pick, "J");
  assert.deepEqual(s.keyProfiles.map((p) => p.keys), [old]);
  assert.deepEqual(reload(reload(s)), s);
  const reset = switchKeyProfile(s, "sift");
  const draft = editKeyProfile(reset, old, {});
  assert.equal(draft.keyProfiles.length, 2);
  assert.equal(draft.keyProfiles[1].keys.pick, "J");
  const another = editKeyProfile(switchKeyProfile(draft, "sift"), { ...old, pick: "M" }, {});
  assert.equal(another.keyProfiles.length, 2);
});

test("edits and renames follow the active named map, including when identical to a preset", () => {
  const first = saveKeyProfile(loadKeySettings({}), "  Straße  ");
  assert.equal(first.keyProfiles[0].name, "Straße");
  assert.deepEqual(reload(first), first);
  const second = saveKeyProfile(first, "副本");
  const edited = editKeyProfile(second, { ...second.keys, copy: "" }, { copyOriginal: "Alt+SideForward" });
  const renamed = renameKeyProfile(edited, "选片");
  assert.deepEqual(renamed.keyProfiles.map((p) => p.name), ["Straße", "选片"]);
  assert.deepEqual(reload(renamed), renamed);
  const restored = switchKeyProfile(renamed, first.keyProfile);
  assert.deepEqual(restored.keys, DEFAULT_KEYS);
  assert.deepEqual(restored.alternateKeys, {});
  assert.deepEqual(switchKeyProfile(restored, second.keyProfile), renamed);
  const removed = deleteKeyProfile(restored);
  assert.equal(removed.keyProfile, "sift");
  assert.deepEqual(removed.keyProfiles, [renamed.keyProfiles[1]]);
  assert.deepEqual(second.keyProfiles.map((p) => p.name), ["Straße", "副本"]);
  assert.deepEqual(second.keys, DEFAULT_KEYS);
});

test("invalid, duplicate and visually equivalent names cannot replace existing profiles", () => {
  const s = saveKeyProfile(loadKeySettings({}), "Café");
  for (const name of ["", "  ", "Bad\nName", "\u202eabc", "X".repeat(MAX_PROFILE_NAME + 1)]) {
    assert.throws(() => saveKeyProfile(s, name), /name/);
  }
  assert.throws(() => saveKeyProfile(s, "cafe\u0301"), /duplicate/);
  assert.throws(() => renameKeyProfile(saveKeyProfile(s, "Work"), " CAFÉ "), /duplicate/);
  assert.equal(renameKeyProfile(s, "CAFÉ").keyProfiles[0].name, "CAFÉ");
});

test("only the selected bindings travel in JSON, across macOS and Windows and back", () => {
  assert.equal(mac.APPLE, true);
  assert.equal(win.APPLE, false);
  const edited = editKeyProfile(loadKeySettings({}), { ...DEFAULT_KEYS, copy: "", reveal: "Mod+Ctrl+J" },
    { pick: "SideBack", next: "Ctrl+Shift+M", eye: "Plus" });
  const settings = { ...edited, recents: ["/private/photos"], editor: "/private/editor" };
  const text = exportKeyProfile(settings, "自定义");
  assert.equal(text.includes("/private"), false);
  assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ["alternateKeys", "format", "keys", "name", "version"]);
  const windows = win.importKeyProfile(win.loadKeySettings({}), text);
  assert.equal(windows.keys.copy, "");
  assert.equal(windows.keys.copyOriginal, "Mod+Alt+C");
  assert.equal(windows.keys.reveal, "Mod+Meta+J");
  assert.equal(windows.alternateKeys.next, "Meta+Shift+M");
  const back = importKeyProfile(settings, win.exportKeyProfile(windows, "自定义"));
  assert.equal("recents" in back, false);
  assert.deepEqual(back.keys, edited.keys);
  assert.deepEqual(back.alternateKeys, edited.alternateKeys);
  const imported = importKeyProfile(back, text);
  assert.deepEqual(imported.keyProfiles.map((p) => p.name), ["自定义", "自定义 (2)"]);
  assert.deepEqual(reload(imported), imported);
});

test("imports reject malformed profiles and all collisions atomically", () => {
  const s = saveKeyProfile(loadKeySettings({}), "Work");
  const before = structuredClone(s);
  const text = exportKeyProfile(s, "Work");
  const data = JSON.parse(text);
  const { pick, ...incomplete } = data.keys;
  for (const invalid of ["", "{", "null", "[]", " ".repeat(MAX_PROFILE_FILE) + text]) {
    assert.throws(() => importKeyProfile(s, invalid));
  }
  for (const patch of [
    { format: "other" }, { version: 2 }, { name: " " }, { name: null }, { theme: "dark" },
    { keys: incomplete }, { keys: { ...data.keys, extra: "K" } }, { keys: { ...data.keys, pick: 12 } },
    { keys: { ...data.keys, pick: "Mod+Mod+K" } }, { keys: { ...data.keys, reject: pick } },
    { keys: { ...data.keys, pick: "Mod+W" } }, { alternateKeys: { next: "Mod+K" } },
    { alternateKeys: [] }, { alternateKeys: null }, { alternateKeys: { pick } }, { alternateKeys: { reject: pick } },
    { alternateKeys: { pick: "SideBack", reject: "SideBack" } }, { alternateKeys: { pick: "Ctrl+J", next: "Meta+J" } },
    { alternateKeys: { ["__proto__"]: "K" } }, { alternateKeys: { constructor: "K" } },
  ]) {
    assert.throws(() => importKeyProfile(s, JSON.stringify({ ...data, ...patch })), JSON.stringify(patch));
  }
  assert.deepEqual(s, before);
});

test("corrupt local entries cannot disable the remaining profiles", () => {
  const s = saveKeyProfile(loadKeySettings({}), "Work");
  const bad = { ...s.keyProfiles[0], id: "profile-2", name: null };
  assert.deepEqual(reload({ ...s, keyProfiles: [null, bad, ...s.keyProfiles, ...s.keyProfiles] }), s);
  const keys = { pick: "K", reject: "K", reveal: 13 };
  const recovered = loadKeySettings({ keysVersion: 10, keys, alternateKeys: { pick: "K", next: "SideForward" } });
  assert.equal(recovered.keys.pick, "K");
  assert.equal(recovered.keys.reject, DEFAULT_KEYS.reject);
  assert.deepEqual(recovered.alternateKeys, { next: "SideForward" });
});

test("match printed Latin letters, skip IME and AltGr, keep physical fallback for Option symbols", () => {
  const key = { code: "KeyY", key: "z", metaKey: true };
  assert.equal(mac.comboOf(key), "Mod+Z");
  assert.equal(mac.comboOf({ ...key, code: "KeyZ", key: "Y" }), "Mod+Y");
  assert.equal(mac.comboOf({ ...key, isComposing: true }), null);
  assert.equal(mac.comboOf({ ...key, key: "ç", code: "KeyC", altKey: true }), "Mod+Alt+C");
  const event = { code: "KeyC", key: "c", ctrlKey: true, altKey: true };
  assert.equal(win.actionFor(win.DEFAULT_KEYS, event), "copyOriginal");
  assert.equal(win.actionFor(win.DEFAULT_KEYS, { ...event, getModifierState: (m) => m === "AltGraph" }), null);
});
