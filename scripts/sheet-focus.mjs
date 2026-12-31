// Dialogs with and without tabs, a second dialog, shortcut recording, and the
// time when a sheet has no enabled button. A sample JPEG adds a portal check.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const dev = process.env.DEV ?? "http://localhost:1420";
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const photos = process.argv[2] && mkdtempSync(join(tmpdir(), "sift-focus-"));
try {
  const p = await browser.newPage({ viewport: { width: 1210, height: 790 } });
  p.setDefaultTimeout(7000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.route(/\/invoke\/(last|load|save)_session$/, (r) =>
    r.fulfill({ body: "null", contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" } }));
  await p.addInitScript(() => localStorage.setItem("sift.settings", JSON.stringify({ lang: "en", onboarded: true })));
  await p.goto(dev + "/?bridge=" + bridge + "&platform=macos");
  await p.locator(".welcome-pill").first().waitFor();
  await p.evaluate(async () => { window.store = (await import("/src/lib/store.ts")).useStore; });
  const key = (key) => p.keyboard.press(key);
  const focused = (selector) => p.locator(selector).and(p.locator(":focus")).waitFor();
  const settings = '.welcome-pill[data-tip="Settings"]';
  const activeTab = '.settings-nav [aria-selected="true"]';
  await p.locator(settings).focus();
  await key("Enter");
  await focused(activeTab);
  await key("Tab");
  await focused(".sheet-close");
  await key("Shift+Tab");
  await focused(activeTab);
  await key("Shift+Tab");
  await focused(".sheet-body button, .sheet-body input, .sheet-body select");
  await key("Tab");
  await focused(activeTab);
  await p.locator(settings).evaluate((button) => button.focus());
  await focused(activeTab);

  // Stack a command palette over a live sheet. Only the top dialog handles Escape.
  await key("Tab");
  await p.evaluate(() => store.getState().setPaletteOpen(true));
  await focused(".cmd-input-row input");
  await key("Shift+Tab");
  await focused(".cmd-item");
  await key("Tab");
  await focused(".cmd-input-row input");
  await key("ArrowDown");
  await focused(".cmd-input-row input");
  await p.locator(".cmd-input-row input").fill("settings");
  await key("Tab");
  await focused(".cmd-input-row button");
  await key("Enter");
  await focused(".cmd-input-row input");
  assert.equal(await p.locator(".cmd-input-row input").inputValue(), "");
  await key("Escape");
  await focused(".settings-sheet .sheet-close");

  await p.getByRole("tab", { name: "Shortcuts", exact: true }).click();
  const cancelComposition = (target) => target.evaluate((el) => el.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Escape", code: "Escape", keyCode: 229, bubbles: true, cancelable: true,
  })));
  const search = p.locator(".keys-search-bar input");
  await search.fill("abc");
  assert.ok(await cancelComposition(search), "the input method owns Escape while composing");
  assert.equal(await search.inputValue(), "abc");
  await key("Escape");
  assert.equal(await search.inputValue(), "");
  await p.locator('.key-profiles [data-op="saveAs"]').click();
  const name = p.locator(".key-profile-edit input");
  await name.fill("鸟");
  assert.ok(await cancelComposition(name));
  assert.equal(await name.inputValue(), "鸟");
  await key("Escape");
  await name.waitFor({ state: "detached" });
  const info = '[data-bind="keys.info"]';
  await p.locator(info).click();
  await focused("[data-shortcut-capture]");
  assert.ok(await cancelComposition(p.locator("[data-shortcut-capture]")));
  await focused("[data-shortcut-capture]");
  await key("Escape");
  await p.locator("[data-shortcut-capture]").waitFor({ state: "detached" });
  await focused(info);
  await key("Enter");
  await focused("[data-shortcut-capture]");
  await key("Tab"); // record the existing binding, without moving focus
  await p.locator("[data-shortcut-capture]").waitFor({ state: "detached" });
  await focused(info);

  await p.getByRole("tab", { name: "About", exact: true }).click();
  await p.locator(".privacy-row").click();
  await focused(".privacy-sheet article");
  await key("Tab");
  await focused(".privacy-sheet .sheet-close");
  await key("Escape");
  await focused(activeTab);
  await key("Escape");
  await focused(settings);
  await key("Tab");
  await key("Enter");
  await focused(".keys-customize");
  await key("Shift+Tab");
  await focused(".keys-pill");
  await key("Tab");
  await focused(".keys-customize");
  await key("Escape");
  await focused(".welcome-pill");
  await p.locator(settings).click();
  await focused(activeTab);
  await p.mouse.click(12, 150);
  await focused(settings);

  // A simulated busy confirmation cannot be dismissed, even without controls.
  await p.evaluate(() => store.setState({ sheet: "delete", doomed: { ids: [], busy: true, forGood: true } }));
  await focused(".sheet");
  await key("Shift+Tab");
  await key("Escape");
  await focused(".sheet");
  await key("Meta+,");
  assert.equal(await p.evaluate(() => store.getState().sheet), "delete", "Settings must not replace a busy confirmation");
  await p.evaluate(() => store.setState({ sheet: null, doomed: null }));
  await focused(".welcome-pill");

  if (photos) {
    // The save button enters the tab order only when the name is nonempty.
    copyFileSync(process.argv[2], join(photos, "test.jpg"));
    await p.evaluate((path) => store.getState().openFolder(path), photos);
    await p.locator(".cell img").first().waitFor();
    await p.evaluate(() => store.getState().setQuery("test"));
    await p.locator(".preset-save").click();
    await focused(".preset-name input");
    await key("Tab");
    await focused(".library-options footer button");
    await key("Shift+Tab");
    await p.locator(".preset-name input").fill("test");
    await key("Tab");
    await focused(".preset-name button");
    await key("Escape");
    await focused(".preset-save");

    // Library options and context menus own input without setting store.sheet.
    // Spy at the store boundary so even a regression cannot delete anything.
    const cell = p.locator(".cell").first();
    await cell.click();
    await p.evaluate(() => {
      window.calls = [];
      store.setState({
        tree: true, subfolder: "",
        deletePhotos: () => calls.push("delete"),
        flag: () => calls.push("pick"),
        stepFolder: (by, close) => calls.push(["navigate", by, close]),
      });
      const native = window.__TAURI_INTERNALS__;
      const invoke = native.invoke.bind(native);
      native.invoke = async (cmd, args) => {
        if (!cmd.startsWith("copy_")) return invoke(cmd, args);
        calls.push(cmd);
        return 1;
      };
      store.getState().setSettings({ alternateKeys: { delete: "SideBack", pick: "SideForward", copyOriginal: "Alt+SideBack" } });
    });
    const side = (button, altKey = false) => p.evaluate(async ([button, altKey]) => {
      // An outside press must not dismiss the popup before mousedown arrives.
      const target = document.querySelector(".sheet-backdrop") ?? document.body;
      const init = { button, altKey, bubbles: true, cancelable: true };
      target.dispatchEvent(new PointerEvent("pointerdown", { ...init, pointerType: "mouse" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      return ["mousedown", "mouseup", "auxclick"].map((type) => {
        const e = new MouseEvent(type, { ...init, altKey: type === "mousedown" && altKey });
        (target.isConnected ? target : document.body).dispatchEvent(e);
        return e.defaultPrevented;
      });
    }, [button, altKey]);
    const protectedPopup = async (selector) => {
      const popup = p.locator(selector);
      await popup.waitFor();
      assert.equal(await p.evaluate(() => store.getState().sheet), null);
      for (const button of [3, 4]) for (const alt of [false, true]) {
        assert.deepEqual(await side(button, alt), [true, true, true]);
        assert.ok(await popup.isVisible());
      }
      assert.deepEqual(await p.evaluate(() => calls), []);
      await key("Escape");
      await popup.waitFor({ state: "detached" });
    };
    await p.locator('.toolbar [aria-label="More"]').click();
    await p.getByRole("menuitem", { name: "Library view" }).click();
    await p.getByRole("menuitem", { name: "Customize toolbar" }).click();
    await protectedPopup(".library-options");
    await cell.click({ button: "right" });
    await protectedPopup(".context-menu");
    // The same events must once again be handled exactly once in the grid.
    await side(3);
    await side(4, true);
    assert.deepEqual(await p.evaluate(() => calls), ["delete", ["navigate", 1, false]]);
  }
  assert.deepEqual(errors, []);
  console.log("Sheet, palette, shortcut editor and keyboard map focus passed.");
} finally {
  await browser.close();
  if (photos) rmSync(photos, { recursive: true, force: true });
}
