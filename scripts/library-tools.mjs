// With Vite and a dev bridge: node scripts/library-tools.mjs photo.jpg photo.CR3
// All photos are disposable copies. No changes are written to the input files.
import assert from "node:assert/strict";
import { constants, copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { chromium } from "playwright-core";

const [jpg, raw] = process.argv.slice(2);
assert(jpg && raw && /\.jpe?g$/i.test(jpg), "Provide a camera JPEG with exposure metadata and a RAW");
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const dev = process.env.DEV ?? "http://127.0.0.1:1420";
const root = mkdtempSync(join(tmpdir(), "sift-library-"));
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const snap = async (page, name) => {
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, name + ".png") });
};
try {
  for (const dir of ["A", "B"]) mkdirSync(join(root, dir));
  for (let i = 0; i < 36; i++) copyFileSync(jpg, join(root, "A", "test-" + i + ".jpg"), constants.COPYFILE_FICLONE);
  const secondary = "test-42" + extname(raw);
  copyFileSync(jpg, join(root, "B", "test-42.jpg"));
  copyFileSync(raw, join(root, "B", secondary));
  const page = await browser.newPage({ viewport: { width: 1340, height: 740 }, locale: "zh-CN" });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/invoke/last_session", (r) => r.fulfill({ body: "null", contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" } }));
  await page.addInitScript(() => {
    if (!localStorage.getItem("sift.settings")) localStorage.setItem("sift.settings", JSON.stringify({
      localOnly: true, onboarded: true, stacks: false, folderView: "tree", fileNames: true,
    }));
  });
  const open = async () => {
    await page.goto(dev + "/?bridge=" + bridge + "&platform=macos&pick=" + encodeURIComponent(root));
    await page.locator(".welcome button.primary").click();
    await page.locator(".library").waitFor();
    await page.evaluate(async () => {
      const { useStore } = await import("/src/lib/store.ts");
      window.state = useStore.getState;
    });
    await page.waitForFunction(() => !state().loading && state().items.length === 37 && Object.keys(state().gridExif).length);
    await page.evaluate(() => state().setSubfolder("A"));
    await page.locator(".cell img").first().waitFor();
    await page.waitForFunction(() => document.querySelector(".cell img")?.naturalWidth > 0);
  };
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const menu = async (name) => {
    await page.locator(".toolbar").getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("menuitem", { name: "图库显示", exact: true }).click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  const tools = () => page.locator(".library-options");
  try {
    await open();
    const tips = page.locator(".library-tips");
    assert.equal(await tips.locator("kbd").count(), 5);
    await page.evaluate(() => state().setSettings({ keys: { ...state().settings.keys, pick: "Alt+P" } }));
    assert.match(await tips.locator("kbd").first().innerText(), /P/);
    await snap(page, "first");
    await tips.locator("button").click();
    await menu("自定义工具栏");
    await tools().getByRole("switch", { name: "标签", exact: true }).click();
    await tools().getByRole("switch", { name: "刷新", exact: true }).click();
    await tools().getByRole("button", { name: "上移 · 刷新", exact: true }).click();
    await snap(page, "toolbar");
    await page.keyboard.press("Escape");
    assert.equal(await tools().count(), 0);
    const labels = () => page.locator(".library-tools > button, .library-tools > .menu-anchor > button").evaluateAll((list) => list.map((b) => b.ariaLabel));
    const order = await labels();
    assert.ok(order.includes("刷新") && order.indexOf("刷新") < order.indexOf("导出"), JSON.stringify(order));
    await page.keyboard.press("t");
    await page.locator(".tag-menu").waitFor();
    await page.keyboard.press("Escape");
    await menu("缩略图拍摄信息");
    for (const field of ["感光度", "快门", "拍摄日期"]) await tools().getByRole("switch", { name: field }).click();
    await btn("完成").click();
    const caption = await page.locator(".cell-caption").first().innerText();
    assert.match(caption, /^ISO \d+.*s.*\d{4}/);
    await page.evaluate(() => {
      const s = state();
      s.setCameraFilter(Object.values(s.cameras)[0]);
      s.setQuery("test-");
    });
    await page.locator(".preset-save").click();
    await tools().locator("input").fill("常看");
    await tools().locator("input").press("Enter");
    await page.evaluate(() => state().clearFilters());
    await page.locator(".library-presets button").first().click();
    assert.ok(await page.evaluate(() => !!state().cameraFilter && state().query === "test-"));
    await snap(page, "presets");
    await page.evaluate(() => {
      const id = state().items.filter((it) => it.dir === "A")[20].id;
      state().select([id]);
    });
    await page.waitForFunction(() => document.querySelector(".grid-scroller").scrollTop > 0);
    const context = () => page.evaluate(() => {
      const { query, selection, cursor, cameraFilter, subfolder } = state();
      return { query, selection, cursor, cameraFilter, subfolder, top: document.querySelector(".grid-scroller").scrollTop };
    });
    const before = await context();
    await page.keyboard.press("Control+k");
    const input = page.locator(".cmd-input-row input");
    await input.fill("test-");
    await page.locator(".cmd-item", { hasText: "查看更多照片" }).click();
    assert.equal(await page.locator(".cmd-item .cmd-thumb").count(), 18);
    await page.locator(".cmd-item", { hasText: "下一页照片" }).click();
    await page.locator(".cmd-item", { hasText: "test-42" }).waitFor();
    await input.fill(secondary.toLowerCase());
    await page.locator(".cmd-item", { hasText: secondary }).click();
    await page.waitForFunction(() => !!state().viewer && state().subfolder === "B");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !state().viewer && state().subfolder === "A");
    await page.waitForTimeout(190);
    assert.deepEqual(await context(), before);
    await page.evaluate(() => state().flushEdits());
    await open();
    assert.equal(await tips.count(), 0);
    assert.deepEqual(await labels(), order);
    assert.equal(await page.locator(".cell-caption").first().innerText(), caption);
    await page.evaluate(() => state().setSettings({ lang: "en" }));
    for (const width of [1100, 800, 390]) {
      await page.setViewportSize({ width, height: 790 });
      await page.waitForTimeout(250);
      await snap(page, "library-en-" + width);
      const check = await page.locator(".toolbar").evaluate((el) => [el.clientWidth, el.scrollWidth]);
      assert.ok(check[1] <= check[0] + 1, JSON.stringify({ width, check }));
    }
    await page.locator(".toolbar").getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Library view", exact: true }).click();
    await page.getByRole("menuitem", { name: "Customize toolbar" }).click();
    await tools().getByRole("button", { name: "Restore default toolbar" }).click();
    await page.keyboard.press("Escape");
    await page.goto(dev + "/?bridge=" + bridge + "&mobile&platform=ios&pick=" + encodeURIComponent(join(root, "A")));
    await page.locator(".welcome button.primary").click();
    await page.locator(".cell-caption").first().waitFor();
    await page.waitForFunction(() => document.querySelector(".cell img")?.naturalWidth > 0);
    assert.equal(await tips.count(), 0);
    assert.match(await page.locator(".cell-caption").first().innerText(), /\d{2}\/\d{2}\/\d{4}/);
    await snap(page, "library-mobile");
    await page.locator(".toolbar").getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Library view", exact: true }).click();
    await page.getByRole("menuitem", { name: "Thumbnail details" }).click();
    assert.equal(await tools().getByRole("switch").count(), 8);
    await tools().getByRole("button", { name: "Done", exact: true }).click();
    assert.ok(await page.locator(".toolbar").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    assert.deepEqual(errors, []);
    console.log("PASS toolbar, grid captions, saved filters, five remapped hints, 3 command pages, paired RAW jump and exact return, reload, English 390–1100px, mobile layout");
  } catch (e) {
    console.error(errors, await page.locator("body").innerText().catch(() => "").then((x) => x.slice(0, 520)));
    await snap(page, "failure");
    throw e;
  }
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
