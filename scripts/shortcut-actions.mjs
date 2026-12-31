// Exercise the actual grid/viewer listeners. Intercept the native boundary so
// no test can replace the host's clipboard, even with an original photo.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const src = process.argv[2];
assert.ok(src && /\.jpe?g$/i.test(src), "Provide a JPEG for the temporary folder");
const dev = process.env.DEV ?? "http://localhost:1420";
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const folder = mkdtempSync(join(tmpdir(), "sift-shortcuts-"));
const errors = [];

async function open(platform) {
  const p = await browser.newPage({ viewport: { width: 1320, height: 860 }, locale: "de-DE" });
  p.setDefaultTimeout(8000);
  p.on("pageerror", (e) => errors.push(e.message));
  await p.route(/\/invoke\/(last|load|save)_session$/, (r) =>
    r.fulfill({ body: "null", contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" } }));
  await p.addInitScript((platform) => {
    Object.defineProperty(navigator, "platform", { value: platform });
    Object.defineProperty(navigator, "clipboard", { value: undefined });
    document.addEventListener("copy", (e) => e.preventDefault());
    localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, localOnly: true, folderResults: false, stacks: false }));
  }, { macos: "MacIntel", windows: "Win32", linux: "Linux x86_64" }[platform]);
  await p.goto(`${dev}/?bridge=${bridge}&pick=${encodeURIComponent(folder)}&platform=${platform}`);
  await p.locator(".welcome button.primary").click();
  await p.locator(".cell img").first().waitFor();
  await p.waitForFunction(() => document.querySelectorAll(".cell").length === 3);
  await p.evaluate(async () => {
    const { useStore } = await import("/src/lib/store.ts");
    window.state = useStore.getState;
    window.copies = [];
    const native = window.__TAURI_INTERNALS__;
    const invoke = native.invoke.bind(native);
    native.invoke = async (cmd, args) => {
      if (!cmd.startsWith("copy_")) return invoke(cmd, args);
      copies.push({ cmd, args });
      if (cmd === "copy_files") {
        if (window.missing) throw "File unavailable";
        return args.paths.length;
      }
      return cmd === "copy_rendered_files" ? args.shots.length + (args.originals?.items.length ?? 0) : null;
    };
  });
  await p.waitForFunction(() => !state().loading);
  await p.locator(".cell").first().click();
  return p;
}

const drain = (p) => p.evaluate(() => copies.splice(0));
const qwertz = (p, key, code, modifiers) => p.evaluate(([key, code, modifiers]) => {
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key, code, ...modifiers, bubbles: true, cancelable: true }));
  return Object.values(state().turns);
}, [key, code, modifiers]);

async function copy(p, cmd, action) {
  if (typeof action === "string") await p.keyboard.press(action);
  else await action();
  const calls = await drain(p);
  assert.deepEqual(calls.map((c) => c.cmd), [cmd]);
  return calls[0].args;
}

/** Original files on their own, by the key and from the grid's menu: companions only once they are chosen. */
async function companionsAreOptIn(p, mod, ids) {
  assert.equal((await copy(p, "copy_files", mod + "+Alt+c")).originals, null);
  for (const option of ["Pair", "Live", "Xmp"]) {
    await p.evaluate((option) => state().setSettings({ ["copy" + option]: true }), option);
    const { paths, originals } = await copy(p, "copy_files", mod + "+Alt+c");
    assert.deepEqual(paths, ids);
    assert.deepEqual(originals.items.map((s) => [s.id, s.paths]), ids.map((id) => [id, [id]]));
    assert.deepEqual([originals.pair, originals.live, originals.xmp], ["Pair", "Live", "Xmp"].map((o) => o === option));
    await p.evaluate((option) => state().setSettings({ ["copy" + option]: false }), option);
  }
  const fromMenu = await copy(p, "copy_files", async () => {
    await p.locator(".cell").first().click({ button: "right" });
    await p.getByRole("menuitem", { name: "Dateiaktionen" }).click();
    await p.getByRole("menuitem", { name: ids.length > 1 ? `${ids.length} Originaldateien kopieren` : "Originaldatei kopieren" }).click();
  });
  assert.deepEqual(fromMenu, { paths: ids, originals: null });
  await p.evaluate(() => { window.missing = true; });
  await copy(p, "copy_files", mod + "+Alt+c");
  await p.getByText("Die Originaldateien konnten nicht kopiert werden").first().waitFor();
  await p.evaluate(() => { window.missing = false; });
}

try {
  for (const name of ["keep-a", "keep-b", "other"]) copyFileSync(src, join(folder, name + ".jpg"));
  const p = await open("windows");
  const cells = p.locator(".cell");
  const [a, b, hidden] = await cells.evaluateAll((cells) => cells.map((el) => el.dataset.id));
  assert.equal((await copy(p, "copy_image", "Control+c")).path, a);
  // Both presets move the inspector off Tab. Any bound slot can toggle
  // it once, even when the operating system repeats a held key.
  const inspector = () => p.evaluate(() => state().settings.libInspector);
  const initial = await inspector();
  for (const id of ["lightroom", "mechanic"]) {
    await p.evaluate(async (id) => {
      const { switchKeyProfile } = await import("/src/lib/keyProfiles.ts");
      state().setSettings(switchKeyProfile(state().settings, id));
    }, id);
    await p.keyboard.down("i");
    await p.keyboard.down("i");
    await p.keyboard.up("i");
    assert.equal(await inspector(), !initial);
    await p.keyboard.press("i");
    assert.equal(await inspector(), initial);
  }
  await p.evaluate(async () => {
    const { switchKeyProfile } = await import("/src/lib/keyProfiles.ts");
    state().setSettings({ ...switchKeyProfile(state().settings, "sift"), alternateKeys: { info: "F8" } });
  });
  await p.keyboard.press("F8");
  assert.equal(await inspector(), !initial);
  await p.evaluate(() => state().setSettings({ alternateKeys: { info: "SideForward" } }));
  await cells.first().evaluate((cell) => cell.dispatchEvent(new MouseEvent("mousedown", { button: 4, bubbles: true, cancelable: true })));
  assert.equal(await inspector(), initial);
  await p.evaluate(() => state().setSettings({ alternateKeys: {} }));

  // A reassigned key must not also tab out of the grid or click a focused
  // toolbar button. Restore the original bindings and marks for the next checks.
  await p.evaluate(async () => {
    const { editKeyProfile } = await import("/src/lib/keyProfiles.ts");
    const { settings } = state();
    state().setSettings(editKeyProfile(settings, { ...settings.keys, info: "", immersive: "" },
      { pick: "Tab", reject: "Enter", unflag: "Space" }));
    const button = document.querySelector(".toolbar .icon-button");
    button.focus();
    let activations = 0;
    const countClick = () => { activations++; };
    button.addEventListener("click", countClick);
    window.gridResult = () => [state().flags["keep-a.jpg"] ?? 0, document.activeElement === button, activations];
    window.restoreGrid = () => {
      const { keys, alternateKeys, keyProfile, customKeys, customAlternateKeys } = settings;
      state().setSettings({ keys, alternateKeys, keyProfile, customKeys, customAlternateKeys });
      button.removeEventListener("click", countClick);
      button.blur();
    };
  });
  for (const [key, flag] of [["Tab", 1], ["Enter", -1], ["Space", 0]]) {
    await p.keyboard.press(key);
    assert.deepEqual(await p.evaluate(() => gridResult()), [flag, true, 0], key);
  }
  await p.evaluate(() => { restoreGrid(); delete window.gridResult; delete window.restoreGrid; });
  await qwertz(p, "ArrowRight", "ArrowRight", { keyCode: 229 });
  assert.equal(await p.evaluate(() => state().cursor), a, "an IME key must not advance the grid");

  // On QWERTZ the printed Z is the physical KeyY and vice versa.
  await p.evaluate(() => state().turn(state().selection, 1));
  assert.deepEqual(await qwertz(p, "z", "KeyY", { ctrlKey: true }), []);
  assert.deepEqual(await qwertz(p, "y", "KeyZ", { ctrlKey: true }), [1]);

  await cells.nth(1).click({ modifiers: ["Shift"] });
  const current = await copy(p, "copy_image", "Control+c");
  assert.equal(current.path, b);
  assert.equal(current.originals, undefined);
  assert.deepEqual((await copy(p, "copy_files", "Control+Alt+c")).paths, [a, b]);
  await companionsAreOptIn(p, "Control", [a, b]);

  await p.evaluate(() => state().setSettings({ copyAsFiles: true, copyXmp: true }));
  const batch = await copy(p, "copy_rendered_files", "Control+c");
  assert.deepEqual(batch.shots.map((s) => s.path), [a, b]);
  assert.equal(batch.originals, null);
  await p.evaluate(() => state().setSettings({ copyAsFiles: false, copyXmp: false }));

  await cells.nth(2).click({ modifiers: ["Shift"] });
  await p.evaluate(() => {
    state().setQuery("keep-");
    state().setSettings({ copyIncludeOriginals: true });
  });
  await p.waitForFunction(() => document.querySelectorAll(".cell.selected").length === 2);
  assert.deepEqual(await p.evaluate(() => state().hiddenSelection), [hidden]);
  for (const option of ["", "Pair", "Live", "Xmp"]) {
    await p.evaluate((option) => state().setSettings({
      copyPair: option === "Pair", copyLive: option === "Live", copyXmp: option === "Xmp",
    }), option);
    const { shots, originals } = await copy(p, "copy_rendered_files", "Control+c");
    assert.deepEqual(shots.map((s) => [s.path, s.turn]), [[a, 1], [b, 0]]);
    assert.deepEqual(originals.items.map((s) => [s.id, s.paths]), [[a, [a]], [b, [b]]]);
    assert.deepEqual([originals.pair, originals.live, originals.xmp], ["Pair", "Live", "Xmp"].map((o) => o === option));
  }

  // Deselecting B leaves the cursor there. Only A may be handed out as a file,
  // while normal pixel copy still belongs to the image under the cursor.
  await p.evaluate(([a, b]) => state().select([a], b), [a, b]);
  const mixed = await copy(p, "copy_rendered_files", "Control+c");
  assert.deepEqual(mixed.shots.map((s) => s.path), [a]);
  assert.deepEqual(mixed.originals.items.map((s) => s.id), [a]);
  assert.deepEqual((await copy(p, "copy_files", "Control+Alt+c")).paths, [a]);
  // Disabling attachment must take effect even with the last companion option still on.
  await p.evaluate(() => state().setSettings({ copyIncludeOriginals: false, alternateKeys: { copy: "SideBack", pick: "Mod+Shift+F" } }));
  assert.deepEqual(await copy(p, "copy_image", "Control+c"), current);
  await p.keyboard.press("Control+Shift+f");
  assert.deepEqual(await p.evaluate(() => state().flags), { "keep-a.jpg": 1 }, "Modified F must not be intercepted by search");
  const sideButton = () => cells.nth(1).evaluate((el) => {
    for (const type of ["mousedown", "mouseup", "auxclick"]) {
      el.dispatchEvent(new MouseEvent(type, { button: 3, bubbles: true, cancelable: true }));
    }
  });
  assert.deepEqual(await copy(p, "copy_image", sideButton), current);
  await p.evaluate(() => state().openSettings("general"));
  await p.locator(".sheet").waitFor();
  await sideButton();
  assert.deepEqual(await drain(p), [], "A modal owns input until it closes");
  await p.keyboard.press("Escape");
  await p.locator(".sheet").waitFor({ state: "detached" });
  await p.evaluate(() => state().setSettings({ alternateKeys: { copy: "F8" } }));
  await sideButton();
  assert.deepEqual(await drain(p), []);
  await cells.nth(1).dblclick();
  await p.locator(".viewer").waitFor();
  await qwertz(p, "Escape", "Escape", { keyCode: 229 });
  assert.ok(await p.evaluate(() => state().viewer), "an IME key must not close the viewer");
  assert.deepEqual(await copy(p, "copy_image", "F8"), current);
  assert.deepEqual((await copy(p, "copy_files", "Control+Alt+c")).paths, [b]);
  await p.close();

  for (const [platform, mod] of [["macos", "Meta"], ["linux", "Control"]]) {
    const page = await open(platform);
    if (platform === "macos") {
      await page.evaluate(() => state().turn(state().selection, 1));
      assert.deepEqual(await qwertz(page, "z", "KeyY", { metaKey: true }), []);
      assert.deepEqual(await qwertz(page, "Z", "KeyY", { metaKey: true, shiftKey: true }), [1]);
    }
    await companionsAreOptIn(page, mod, [a]);
    if (platform === "macos") {
      // Option turns the letter into a symbol.
      await qwertz(page, "ç", "KeyC", { metaKey: true, altKey: true });
      assert.deepEqual((await drain(page)).map((c) => c.cmd), ["copy_files"]);
    }
    await page.locator(".cell").nth(1).click({ modifiers: ["Shift"] });
    assert.equal((await copy(page, "copy_image", mod + "+c")).path, b, "More than one photo selected still copies the picture");
    assert.deepEqual((await copy(page, "copy_files", mod + "+Alt+c")).paths, [a, b]);
    await page.locator(".cell").first().dblclick();
    await page.locator(".viewer").waitFor();
    assert.deepEqual((await copy(page, "copy_files", mod + "+Alt+c")).paths, [a]);
    assert.deepEqual(await copy(page, "copy_files", async () => {
      await page.locator(".viewer").getByRole("button", { name: "Mehr", exact: true }).click();
      await page.getByRole("menuitem", { name: "Originaldatei kopieren" }).click();
    }), { paths: [a], originals: null });
    await page.keyboard.press("Escape");
    await page.locator(".viewer").waitFor({ state: "detached" });
    await page.locator(".cell").first().click();
    assert.equal((await copy(page, "copy_image", mod + "+c")).path, a);
    // A slow render must not replace a later text copy, even on non-Windows desktops.
    const order = await page.evaluate(async () => {
      const { api } = await import("/src/lib/api.ts");
      const { copyPicture, copyText } = await import("/src/lib/clipboard.ts");
      const log = [];
      let finish;
      const gate = new Promise((resolve) => { finish = resolve; });
      api.copyRenderedFiles = async () => { await gate; log.push("files"); return 2; };
      api.copyText = async () => { log.push("text"); };
      state().setSettings({ copyIncludeOriginals: true });
      const pending = [copyPicture(state().items[0]), copyText("newer")];
      await Promise.resolve();
      finish();
      await Promise.all(pending);
      return log;
    });
    assert.deepEqual(order, ["files", "text"]);
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log("Grid and viewer copy shortcuts and menus, companion opt-ins, side buttons and QWERTZ history passed.");
} finally {
  await browser.close();
  rmSync(folder, { recursive: true, force: true });
}
