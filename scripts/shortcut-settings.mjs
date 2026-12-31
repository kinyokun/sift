// Record shortcuts in the real settings sheet, including a collision across
// slots. Only the native JSON file dialogs are replaced by an in-memory file.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const dev = process.env.DEV ?? "http://localhost:1420";
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1210, height: 790 }, locale: "de-DE" });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/\/invoke\/(last|load|save)_session$/, (r) =>
    r.fulfill({ body: "null", contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" } }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "Win32" });
    if (!localStorage.getItem("sift.settings")) {
      localStorage.setItem("sift.settings", JSON.stringify({ lang: "de", onboarded: true }));
    }
  });
  const profiles = page.locator(".key-profiles select");
  const operation = (op) => page.locator(`.key-profiles button[data-op="${op}"]`).click();
  const edit = page.locator(".key-profile-edit");
  const open = async () => {
    await page.goto(`${dev}/?bridge=${bridge}&platform=windows`);
    await page.locator(".welcome-pill").first().waitFor();
    await page.evaluate(async () => {
      const { useStore } = await import("/src/lib/store.ts");
      window.readSettings = () => useStore.getState().settings;
      const native = window.__TAURI_INTERNALS__;
      const invoke = native.invoke.bind(native);
      native.invoke = async (cmd, args) => {
        if (cmd === "export_key_profile") {
          window.fileText = args.text;
          return true;
        }
        if (cmd === "import_key_profile") return window.fileText;
        return invoke(cmd, args);
      };
      useStore.getState().openSettings("keys");
    });
    await profiles.waitFor();
  };
  const bindings = () => page.evaluate(() => {
    const { keys, alternateKeys } = readSettings();
    return { keys, alternateKeys };
  });
  const names = () => page.evaluate(() => readSettings().keyProfiles.map((p) => p.name));
  const record = async (slot, key) => {
    const button = page.locator(`[data-bind="${slot}"]`);
    await button.click();
    await page.locator("[data-shortcut-capture]").waitFor();
    if (typeof key === "string") await page.keyboard.press(key);
    else await button.evaluate((el, button) => {
      const init = { button, bubbles: true, cancelable: true };
      el.dispatchEvent(new PointerEvent("pointerdown", { ...init, pointerType: "mouse" }));
      for (const type of ["mousedown", "mouseup", "auxclick"]) el.dispatchEvent(new MouseEvent(type, init));
    }, key);
    await page.locator("[data-shortcut-capture]").waitFor({ state: "detached" });
  };
  const changeProfile = async (operationName, name) => {
    await operation(operationName);
    if (name) await edit.locator("input").fill(name);
    await edit.locator(".button").click();
    await edit.waitFor({ state: "detached" });
  };

  await open();
  const defaults = await bindings();
  assert.equal(defaults.keys.copyOriginal, "Mod+Alt+C");
  await page.locator('[data-bind="keys.pick"]').click();
  await page.locator("[data-shortcut-capture]").waitFor();
  await page.keyboard.press("Control+k");
  await page.locator('.shortcut-row [role="alert"]').waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual(await bindings(), defaults, "A reserved key must not displace a valid one");
  await record("keys.pick", "k");
  await record("alternateKeys.pick", "Control+Alt+Shift+u");
  await record("alternateKeys.copy", 3);
  assert.equal(await profiles.inputValue(), "custom");
  const before = await bindings();
  assert.equal(before.keys.pick, "K");
  assert.equal(before.alternateKeys.pick, "Mod+Alt+Shift+U");
  assert.equal(before.alternateKeys.copy, "SideBack");
  const conflict = page.locator(".key-conflict");
  await record("keys.reject", "Control+Alt+Shift+u");
  await conflict.locator(".link").click();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.bind), "keys.reject");
  assert.deepEqual(await bindings(), before);
  await record("keys.reject", "Control+Alt+Shift+u");
  await conflict.locator(".button").click();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.bind), "keys.reject");
  const custom = await bindings();
  assert.equal(custom.keys.reject, before.alternateKeys.pick);
  assert.equal(custom.alternateKeys.pick, before.keys.reject);

  // Reset while the unnamed map is active, then restart and return to it.
  await operation("reset");
  assert.deepEqual(await bindings(), defaults);
  await open();
  await profiles.selectOption("custom");
  assert.deepEqual(await bindings(), custom);
  await changeProfile("saveAs", "Birds");
  const id = await profiles.inputValue();
  assert.deepEqual(await names(), ["Birds"]);
  await changeProfile("rename", "Vögel");
  await record("alternateKeys.copyOriginal", 4);
  const named = await bindings();
  assert.equal(named.alternateKeys.copyOriginal, "SideForward");
  await operation("reset");
  await profiles.selectOption("custom");
  assert.deepEqual(await bindings(), custom, "Editing a named profile changed the unnamed one");
  await profiles.selectOption(id);
  assert.deepEqual(await bindings(), named);

  const prefs = page.locator(".copy-prefs button[role=switch]");
  const copyOptions = () => page.evaluate(() => {
    const s = readSettings();
    return [s.copyIncludeOriginals, s.copyPair, s.copyLive, s.copyXmp];
  });
  assert.deepEqual(await copyOptions(), [false, false, false, false]);
  // The companions count for original files on their own too, so they can be chosen without the first switch.
  assert.equal(await prefs.count(), 5);
  await prefs.first().click();
  assert.deepEqual(await copyOptions(), [true, false, false, false]);
  await prefs.nth(1).click();
  assert.deepEqual(await copyOptions(), [true, true, false, false]);
  await open();
  assert.deepEqual(await copyOptions(), [true, true, false, false]);
  assert.equal(await profiles.inputValue(), id);
  assert.deepEqual(await names(), ["Vögel"]);

  await operation("export");
  const file = await page.evaluate(() => JSON.parse(window.fileText));
  assert.deepEqual(file, { format: "sift.shortcuts", version: 1, name: "Vögel", ...named });
  await prefs.first().click();
  await changeProfile("delete");
  assert.deepEqual(await names(), []);
  await page.evaluate(() => { window.fileText = JSON.stringify({ ...JSON.parse(window.fileText), copyIncludeOriginals: true }); });
  await operation("import");
  await page.locator('.key-profiles [role="status"]').waitFor();
  assert.deepEqual(await names(), [], "A file containing unrelated settings must be rejected");
  await page.evaluate((file) => { window.fileText = JSON.stringify(file); }, file);
  await operation("import");
  await page.waitForFunction(() => readSettings().keyProfiles.length === 1);
  assert.deepEqual(await names(), ["Vögel"]);
  assert.deepEqual(await bindings(), named);
  assert.equal((await copyOptions())[0], false, "Import must not re-enable copying originals");
  assert.deepEqual(errors, []);
  console.log("Shortcut editing, conflict handling, profile reset, restart, JSON and copy preferences passed.");
} finally {
  await browser.close();
}
