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
  const search = p.locator(".keys-search-bar input");
  await search.fill("abc");
  await key("Escape");
  assert.equal(await search.inputValue(), "");
  const info = '[data-bind="keys.info"]';
  await p.locator(info).click();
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
  }
  assert.deepEqual(errors, []);
  console.log("Sheet, palette, shortcut editor and keyboard map focus passed.");
} finally {
  await browser.close();
  if (photos) rmSync(photos, { recursive: true, force: true });
}
