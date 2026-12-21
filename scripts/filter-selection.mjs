// With Vite and a dev bridge running (DEV and BRIDGE as in shots.mjs):
// node scripts/filter-selection.mjs /path/to/photo.jpg
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const src = process.argv[2];
assert.ok(src && /\.jpe?g$/i.test(src), "Provide a JPEG to copy for the test");
const dev = process.env.DEV ?? "http://localhost:1420";
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const root = mkdtempSync(join(tmpdir(), "sift-filter-"));
const folder = join(root, "photos"), other = join(folder, "other"), out = join(root, "out");
try {
  mkdirSync(other, { recursive: true });
  mkdirSync(out);
  for (const name of ["a.jpg", "b.jpg", "c.jpg", "d.jpg", "other/e.jpg"]) copyFileSync(src, join(folder, name));
  const page = await browser.newPage({ viewport: { width: 1400, height: 920 }, locale: "zh-CN" });
  page.setDefaultTimeout(8000);
  await page.route(/\/invoke\/(last|load|save)_session$/, (route) =>
    route.fulfill({ contentType: "application/json", body: "null", headers: { "Access-Control-Allow-Origin": "*" } }),
  );
  await page.addInitScript((dest) => {
    if (!localStorage.getItem("sift.settings")) localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, folderResults: false, xmpSync: false }));
    localStorage.setItem("sift.exportDest", dest);
  }, out);
  const load = async () => {
    await page.locator(".welcome button.primary").click();
    await page.locator(".cell img").first().waitFor();
    await page.waitForLoadState("networkidle");
    // Only the test metadata is synthetic: the cells and their file IDs come from the scan.
    await page.evaluate(async () => {
      const { useStore, visibleEntries, framesOf } = await import("/src/lib/store.ts");
      window.store = useStore;
      window.state = useStore.getState;
      window.selected = () => framesOf(visibleEntries(state()), state().selection).map((m) => m.id);
      const [a, b, c] = state().items.filter((i) => !i.dir).map((i) => i.id).sort();
      useStore.setState({
        ratings: { [a]: 5, [b]: 5, [c]: 4 }, flags: { "a.jpg": 1, "c.jpg": 1 },
        tags: [{ id: "t", name: "Test", color: 1 }], tagged: { "b.jpg": ["t"], "c.jpg": ["t"] },
        cameras: { [a]: "X" }, lenses: { [b]: "Y" }, focals: { [b]: 50 }, hdr: { [a]: true },
        stacks: [], stackOf: {}, expanded: [],
      });
    });
  };
  const cell = (id) => page.locator('.cell[data-id$="' + id + '.jpg"]');
  const star = (n) => page.locator(".sb-stars-row button", { hasText: n + "★" }).click();
  const remove = () => page.locator(".filter-pill").click();
  const check = async (visible, hidden = "") => {
    const found = await page.evaluate(() => {
      const names = (ids) => ids.map((id) => state().itemById.get(id).name[0]);
      return [names(selected()).join(""), names(state().hiddenSelection).sort().join("")];
    });
    assert.deepEqual(found, [visible, hidden]);
    const count = page.locator(".filter-hidden-count");
    if (hidden) assert.equal(await count.textContent(), "有 " + hidden.length + " 张已选照片被隐藏");
    else assert.equal(await count.count(), 0);
  };
  const exportTo = async (button, expected) => {
    await page.locator(button).click();
    await page.getByRole("button", { name: "开始", exact: true }).click();
    await page.locator(".report").waitFor();
    assert.deepEqual(readdirSync(out).sort(), expected);
    await page.getByRole("button", { name: "完成", exact: true }).click();
  };
  const settings = async () => {
    await page.locator('.toolbar [aria-label="更多"]').click();
    await page.getByRole("menuitem", { name: "设置", exact: true }).click();
    await page.getByRole("tab", { name: "图库", exact: true }).click();
    return page.locator(".row", { hasText: "切换筛选时保留选择" }).getByRole("switch");
  };
  await page.goto(dev + "/?bridge=" + bridge + "&pick=" + encodeURIComponent(folder) + "&platform=macos");
  await load();
  await star(5);
  await cell("a").click();
  await cell("b").click({ modifiers: ["ControlOrMeta"] });
  await remove();
  await check("ab");
  assert.equal(await page.locator(".cell.selected").count(), 2);
  const search = page.locator(".lib-search input");
  await search.fill("a.jpg");
  await check("a", "b");
  await exportTo('.selection-bar [aria-label="导出所选"]', ["a.jpg"]);
  // Sharing is a separate JPEG-only job, also restricted to the visible selection.
  const share = join(root, "share");
  await page.evaluate((dir) => localStorage.setItem("sift.exportDest", dir), share);
  await page.locator('.selection-bar [aria-label="导出所选"]').click();
  await page.getByRole("tab", { name: "分享 JPG", exact: true }).click();
  const sent = page.waitForRequest((r) => r.url().endsWith("/invoke/export_files"));
  await page.getByRole("button", { name: "开始", exact: true }).click();
  const { plan, shots } = (await sent).postDataJSON();
  assert.equal(plan.output.share_jpeg, true);
  assert.equal(plan.output.strip, true);
  assert.deepEqual(shots, [[join(folder, "a.jpg")]]);
  await page.locator(".report").waitFor({ timeout: 30000 });
  assert.deepEqual(readdirSync(share), ["a.jpg"]);
  await page.getByRole("button", { name: "完成", exact: true }).click();
  await page.evaluate((dir) => localStorage.setItem("sift.exportDest", dir), out);
  await page.locator('.selection-bar [aria-label="向右旋转 90°"]').click();
  assert.deepEqual(await page.evaluate(() => state().turns), { "a.jpg": 1 });
  // With every selection hidden, the default must not fall back to flagged photos a and c.
  await search.fill("d.jpg");
  await check("", "ab");
  // The selection-specific sheet cannot switch to the shown or picked photos,
  // even if its selection disappears before the sheet opens.
  await page.evaluate(() => state().setSheet("exportSelection"));
  await page.locator(".sheet").waitFor();
  assert.equal(await page.getByRole("button", { name: "开始", exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole("tab", { name: /当前筛选|入选旗标/ }).count(), 0);
  assert.deepEqual(readdirSync(out), ["a.jpg"]);
  await page.keyboard.press("Escape");
  await exportTo(".toolbar-export", ["a.jpg", "d.jpg"]);
  await page.locator(".lib-search-clear").click();
  await check("ab");
  await page.locator(".sb-item", { hasText: "Test" }).click();
  await check("b", "a");
  await page.locator(".sb-item:has(.sb-dot.pick)").click();
  await check("", "ab");
  await page.locator(".filter-pill-reset").click();
  await check("ab");
  for (const [method, value, kept, hidden] of [
    ["setCameraFilter", "X", "a", "b"], ["setLensFilter", "Y", "b", "a"], ["setFocalFilter", "standard", "b", "a"],
    ["setHdrOnly", true, "a", "b"], ["setTypeFilter", "raw", "", "ab"],
  ]) {
    await page.evaluate(([method, value]) => state()[method](value), [method, value]);
    await check(kept, hidden);
    await remove();
    await check("ab");
  }
  await star(4);
  await check("", "ab");
  await page.keyboard.press("Escape");
  await remove();
  await check("");
  console.log("Multiple selection, filter changes, export, rotation, restoration and Escape passed.");

  // A single frame of a folded burst must not select the rest when the filter clears.
  await page.evaluate(() => {
    const ids = state().items.filter((i) => !i.dir).map((i) => i.id).sort().slice(0, 3);
    store.setState({ stacks: [{ kind: "burst", ids }], stackOf: Object.fromEntries(ids.map((id, i) => [id, [0, i]])) });
  });
  await star(4);
  await cell("c").click();
  await remove();
  await check("c");
  assert.equal(await page.locator(".cell.selected").count(), 1);
  await page.evaluate(() => state().setSubfolder("other"));
  await check("");
  await cell("e").click();
  await star(5);
  await check("", "e");
  await page.evaluate(() => state().setSubfolder(""));
  await check("");
  await remove();
  await cell("a").click();
  await star(4);
  await check("", "a");
  await page.evaluate((dir) => state().openFolder(dir), other);
  await check("");
  console.log("Partial burst selection and folder changes passed.");

  await cell("e").click();
  await search.fill("none");
  await check("", "e");
  const toggle = await settings();
  assert.equal(await toggle.getAttribute("aria-checked"), "true");
  await toggle.click();
  await page.keyboard.press("Escape");
  await page.locator(".lib-search-clear").click();
  await check("");
  await page.reload();
  await load();
  assert.equal(await (await settings()).getAttribute("aria-checked"), "false");
  await page.keyboard.press("Escape");
  await star(5);
  await cell("a").click();
  await remove();
  await check("");
  console.log("Library setting defaults on, persists off and disables retention.");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
