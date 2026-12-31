// Folders kept open as tabs, folders handed over by the Dock, and culling in
// two passes switched off. Only writes disposable copies of the supplied JPEG.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { chromium } from "playwright-core";

const src = process.argv[2];
assert.ok(src && /\.jpe?g$/i.test(src), "Pass a JPEG for the temporary test folders");
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const dev = process.env.DEV ?? "http://localhost:1420";
const root = mkdtempSync(join(tmpdir(), "sift-tabs-"));
const folder = (...parts) => {
  const dir = join(root, ...parts);
  mkdirSync(dir, { recursive: true });
  for (const name of "abcdef") copyFileSync(src, join(dir, `${name}.jpg`));
  return dir;
};
const [one, two, three, twin] = [folder("one"), folder("two"), folder("three"), folder("trip", "two")];
const ask = (cmd, body = {}) => fetch(`${bridge}/invoke/${cmd}`, { method: "POST", body: JSON.stringify(body) });
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const errors = [];
try {
  await ask("dev_reset");
  const context = await browser.newContext({ viewport: { width: 1350, height: 850 }, locale: "zh-CN" });
  const p = await context.newPage();
  p.setDefaultTimeout(8000);
  p.on("pageerror", (e) => errors.push(e.message));
  await p.addInitScript(() => (localStorage["sift.settings"] ??= JSON.stringify({ onboarded: true, stacks: false, xmpSync: false })));
  const hook = () => p.evaluate(async () => {
    const { useStore } = await import("/src/lib/store.ts");
    window.s = useStore.getState;
  });
  const start = async (pick = one) => {
    await p.goto(`${dev}/?bridge=${bridge}&pick=${encodeURIComponent(pick)}&platform=macos`);
    await p.waitForFunction(() => document.documentElement.dataset.platform === "macos");
    await hook();
  };
  const at = async (dir) => {
    await p.waitForFunction((d) => s().folder === d && !s().loading && s().items.length > 0, dir);
    await p.locator(".cell img").first().waitFor();
  };
  const tabs = async () => (await p.locator(".folder-tab-name span").allTextContents()).join(" ");
  const active = () => p.locator(".folder-tab.on .folder-tab-name span").textContent();
  const tab = (name) => p.locator(".folder-tab", { has: p.locator("span", { hasText: new RegExp(`^${name}$`) }) });
  const handOver = async (...paths) => {
    for (const path of paths) await ask("dev_open", { path });
    await p.evaluate(async () => s().openPaths(await window.__TAURI_INTERNALS__.invoke("take_opened")));
  };
  const cursor = () => p.evaluate(() => s().cursor?.split("/").at(-1));

  await start();
  await p.locator(".welcome button.primary").click();
  await at(one);
  assert.equal(await p.locator(".folder-tabs").count(), 0, "one folder needs no tabs");

  // Another folder joins the first, and each is found as it was left.
  await p.evaluate(() => s().select([s().items[3].id]));
  await p.evaluate((dir) => s().openFolder(dir), two);
  await at(two);
  assert.equal(await tabs(), "one two");
  assert.equal(await active(), "two");
  await p.evaluate(() => s().setFilter("picked"));
  // Stop the next listing at the bridge. A tab switch must not paint an
  // empty sidebar (or let clicks hit the last folder) during a slow read.
  const sidebar = () => p.locator(".lib-sidebar").evaluate((el) => ({
    total: el.querySelector(".sb-section:not(.pass-panel) .sb-item b")?.textContent,
    progress: !!el.querySelector(".sb-progress"),
    top: el.querySelector(".sb-scroll").getBoundingClientRect().top,
  }));
  const old = await sidebar();
  assert.equal(old.total, "6");
  const resume = Promise.withResolvers();
  const pause = async (route) => {
    if (route.request().method() === "POST") {
      await resume.promise;
    }
    await route.continue();
  };
  await p.route("**/invoke/scan_folder", pause);
  let during, inert;
  try {
    await tab("one").locator(".folder-tab-name").click();
    await p.waitForFunction((path) => s().loading && s().folder === path, one);
    during = await sidebar();
    inert = await p.locator(".lib-sidebar .sb-scroll").evaluate((el) => !!el.closest("[inert]"));
  } finally {
    resume.resolve();
  }
  await at(one);
  await p.unroute("**/invoke/scan_folder", pause);
  assert.deepEqual(during, old, "the sidebar keeps the previous layout until the next folder is ready");
  assert.ok(inert, "last folder controls are inactive during loading");
  assert.equal(await p.locator(".lib-sidebar .sb-scroll").evaluate((el) => !!el.closest("[inert]")), false);
  assert.equal(await p.locator(".sb-folder-title strong").textContent(), "one");
  assert.equal(await cursor(), "d.jpg");
  assert.equal(await p.evaluate(() => s().filter), "all");
  await p.keyboard.press("Control+Tab");
  await p.waitForFunction((d) => s().folder === d && !s().loading, two);
  assert.equal(await p.evaluate(() => s().filter), "picked");
  await p.evaluate(() => s().setFilter("all"));
  await p.keyboard.press("Control+Tab");
  await at(one);
  await p.keyboard.press("Control+Shift+Tab");
  await at(two);

  // The "+" offers the recent folders that are not open, and folders named alike say where they are.
  await p.evaluate((dir) => s().openFolder(dir), twin);
  await at(twin);
  assert.deepEqual(await p.locator(".folder-tab small").allTextContents(), [basename(root), "trip"]);
  await p.locator(".folder-tab.on .folder-tab-close").click();
  await at(two);
  await p.locator(".folder-tabs .menu-anchor button").click();
  await p.getByRole("menuitem", { name: /^two/ }).click();
  await at(twin);
  await p.keyboard.press("Meta+w");
  await at(two);
  assert.equal(await tabs(), "one two");

  // In the viewer too: the folder comes back with the photo that was open.
  await p.evaluate(() => s().openViewer(s().items[2].id));
  await p.locator(".viewer").waitFor();
  await p.keyboard.press("Control+Tab");
  await at(one);
  assert.equal(await p.locator(".viewer").count(), 0);
  await p.keyboard.press("Control+Tab");
  await p.locator(".viewer").waitFor();
  assert.equal(await p.evaluate(() => s().viewer.ids[s().viewer.index].split("/").at(-1)), "c.jpg");
  await p.evaluate(() => s().closeViewer());

  // Several folders dropped on the Dock's icon all open. A photo brings its folder, which the next one replaces.
  await handOver(three, one);
  await at(three);
  assert.equal(await tabs(), "one two three");
  await tab("three").click({ button: "middle" });
  await at(two);
  await handOver(join(three, "b.jpg"));
  await p.locator(".viewer").waitFor();
  await handOver(join(twin, "e.jpg"));
  await p.waitForFunction((d) => s().folder === d && s().viewer, twin);
  await p.evaluate(() => s().closeViewer());
  assert.equal(await tabs(), "one two two");

  // Closing the folder leaves the other tabs on the welcome screen, and they are still there after a restart.
  await p.locator(".sb-top button").last().click();
  await p.locator(".welcome").waitFor();
  assert.equal(await tabs(), "one two");
  await start();
  await p.locator(".welcome .folder-tab").first().waitFor();
  assert.equal(await tabs(), "one two");
  await tab("two").locator(".folder-tab-name").click();
  await at(two);

  // A folder that cannot be opened: no tab for a new one, but a tab that was there stays.
  await p.evaluate((dir) => s().openFolder(dir), join(root, "nowhere"));
  await p.waitForFunction(() => !s().folder);
  assert.equal(await tabs(), "one two");
  renameSync(one, `${one}-away`);
  await tab("one").locator(".folder-tab-name").click();
  await p.locator(".toast.alert").waitFor();
  assert.equal(await tabs(), "one two");
  renameSync(`${one}-away`, one);
  await tab("one").locator(".folder-tab-name").click();
  await at(one);
  await tab("one").click({ button: "right" });
  await p.getByRole("menuitem", { name: "关闭其他标签页" }).click();
  await p.waitForFunction(() => s().settings.tabs.length === 1);
  assert.equal(await p.locator(".folder-tabs").count(), 0);

  // Two passes switched off: what offers them is gone, what was recorded stays, and saving is still reported.
  await p.evaluate(() => s().defer([s().items[1].id]));
  await p.evaluate(() => s().setFilter("later"));
  assert.equal(await p.locator(".pass-row").count(), 2);
  await p.getByRole("button", { name: "更多", exact: true }).click();
  await p.getByRole("menuitem", { name: "图库显示" }).click();
  await p.getByRole("menuitem", { name: "两轮选片" }).or(p.getByRole("menuitemcheckbox", { name: "两轮选片" })).click();
  await p.waitForFunction(() => !s().settings.twoPass);
  await p.keyboard.press("Escape");
  await p.keyboard.press("Escape");
  assert.equal(await p.locator(".pass-row").count(), 0);
  assert.equal(await p.locator(".pass-status").count(), 1);
  assert.equal(await p.evaluate(() => s().filter), "all");
  const later = () => p.evaluate(() => Object.keys(s().later).join());
  await p.locator(".cell").nth(4).click();
  await p.keyboard.press("h");
  await p.evaluate(() => s().openViewer(s().items[2].id));
  await p.locator(".viewer").waitFor();
  await p.keyboard.press("h");
  await p.waitForTimeout(200);
  assert.equal(await later(), "b.jpg", "H does nothing");
  await p.evaluate(() => s().closeViewer());
  await p.locator(".cell").nth(1).click({ button: "right" });
  await p.getByRole("menuitem", { name: /打开/ }).waitFor();
  assert.equal(await p.getByRole("menuitem", { name: /待定/ }).count(), 0);
  await p.keyboard.press("Escape");
  await p.evaluate(() => s().openSettings("library"));
  await p.getByRole("switch", { name: "两轮选片" }).click();
  await p.keyboard.press("Escape");
  assert.equal(await p.locator(".pass-row").count(), 2);
  assert.equal(await later(), "b.jpg");

  assert.deepEqual(errors, []);
  console.log("Folders stay open as tabs, are found as they were left, and the two passes can be put away.");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
