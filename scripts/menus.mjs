// Start the development bridge and Vite as in shots.mjs, then run
// node scripts/menus.mjs photo.jpg. All actions target disposable copies.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const src = process.argv[2];
assert.ok(src && /\.jpe?g$/i.test(src), "Pass a JPEG for the temporary folder");
const dev = process.env.DEV ?? "http://localhost:1420";
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const root = mkdtempSync(join(tmpdir(), "sift-menus-"));
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const errors = [];
const shot = async (p, name) => {
  if (process.env.SHOTS) await p.screenshot({ path: join(process.env.SHOTS, name + ".png"), animations: "disabled" });
};
async function open(mobile) {
  const p = await browser.newPage({
    viewport: mobile ? { width: 360, height: 720 } : { width: 1240, height: 760 },
    hasTouch: mobile, isMobile: mobile, locale: mobile ? "en-US" : "zh-CN", colorScheme: mobile ? "dark" : "light",
  });
  p.setDefaultTimeout(7000);
  p.on("pageerror", (e) => errors.push(e.message));
  await p.route(/\/invoke\/(last|load|save)_session$/, (r) =>
    r.fulfill({ body: "null", contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" } }));
  await p.addInitScript(() => {
    // Start with pre-time-lapse preferences and leave later changes intact across a reload.
    if (!localStorage.getItem("sift.settings")) localStorage.setItem("sift.settings", JSON.stringify({
      onboarded: true, localOnly: true, folderResults: false, stacks: false, stackSeries: true, cropRatios: ["7:5", "5:7"],
    }));
  });
  await p.goto(dev + "/?bridge=" + bridge + "&pick=" + encodeURIComponent(root) + (mobile ? "&mobile&platform=ios" : "&platform=macos"));
  await p.locator(".welcome button.primary").click();
  await p.locator(".cell img").first().waitFor();
  await p.waitForLoadState("networkidle");
  await p.evaluate(async () => {
    const { useStore } = await import("/src/lib/store.ts");
    window.st = useStore.getState;
    for (let n = 1; n <= 26; n++) st().addTag("Tag " + n);
  });
  return p;
}
const entry = (p, label) => p.locator(".menu-panel [data-menu-index]").filter({ has: p.getByText(label, { exact: true }) });
const pane = (p, name) => p.locator(".settings-nav").getByRole("tab", { name, exact: true });
async function fits(p, maxRows) {
  const menu = p.locator(".menu-panel");
  await menu.waitFor();
  assert.ok(await menu.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
  }), "The menu must fit the viewport");
  if (maxRows) {
    assert.ok(await menu.locator("[data-menu-index]").count() <= maxRows);
    assert.ok(await menu.evaluate((el) => el.scrollHeight <= el.clientHeight + 1), "Root needs scrolling");
  }
}
try {
  for (const name of ["a", "b", "c", "d"]) copyFileSync(src, join(root, name + ".jpg"));
  const p = await open(false);
  const key = (name) => p.keyboard.press(name);
  const esc = () => key("Escape");
  const more = () => p.locator('.toolbar [aria-label="更多"]').click();
  const cells = p.locator(".cell");
  await cells.first().click();
  await cells.nth(1).click({ modifiers: ["Shift"] });
  // The bar for the selected photos stays inside the grid, and the last photos scroll clear of it.
  for (const lang of ["de", "en", "zh"]) for (const width of [1320, 1100, 900, 760, 640]) {
    await p.setViewportSize({ width, height: 420 });
    await p.evaluate((lang) => st().setSettings({ lang, sidebar: true, libInspector: true }), lang);
    await p.waitForTimeout(250);
    const wrong = await p.evaluate(() => {
      const bar = document.querySelector(".selection-bar"), grid = document.querySelector(".grid-scroller");
      grid.scrollTop = grid.scrollHeight;
      const area = grid.getBoundingClientRect(), own = bar.getBoundingClientRect();
      const out = [...bar.querySelectorAll("button")].filter((b) => {
        const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return r.left < own.left - 0.5 || r.right > own.right + 0.5 || !b.contains(hit) && !b.disabled;
      }).map((b) => b.ariaLabel || b.textContent);
      if (own.left < area.left || own.right > area.right) out.push("bar outside the grid");
      const last = Math.max(...[...document.querySelectorAll(".cell")].map((c) => c.getBoundingClientRect().bottom));
      if (last > own.top) out.push(`photo under the bar by ${last - own.top}`);
      return out;
    });
    assert.deepEqual(wrong, [], `selection bar, ${lang} at ${width}`);
    if (lang === "de") await shot(p, `selection-${width}`);
  }
  // At 640 px the four photos fill two rows. Move to the last row without
  // manually scrolling it clear of the bar, including when Shift first opens it.
  await key("ArrowLeft");
  await esc();
  for (const [binding, index] of [["Shift+ArrowDown", 3], ["Shift+ArrowUp", 0], ["ArrowDown", 3], ["Shift+ArrowRight", 3], ["ArrowUp", 0]]) {
    // At the last photo Shift can bring the bar back without moving the cursor.
    if (binding === "Shift+ArrowRight") await esc();
    await key(binding);
    await p.waitForFunction((i) => {
      const cell = document.querySelectorAll(".cell")[i];
      if (!cell || cell.dataset.id !== st().cursor || !cell.classList.contains("selected")) return false;
      const rect = cell.getBoundingClientRect();
      return rect.top >= document.querySelector(".toolbar").getBoundingClientRect().bottom - 1 &&
        rect.bottom <= document.querySelector(".selection-bar").getBoundingClientRect().top + 1;
    }, index, { timeout: 2000 });
  }
  await key("Shift+ArrowRight");
  await p.setViewportSize({ width: 1240, height: 760 });
  await p.evaluate(() => st().setSettings({ lang: "zh", libInspector: false }));
  await more();
  await fits(p, 10);
  await shot(p, "more");
  const files = entry(p, "文件操作");
  await files.focus();
  await key("ArrowRight");
  await entry(p, "找回 RAW").waitFor();
  await key("ArrowLeft");
  assert.ok(await files.evaluate((el) => el === document.activeElement));
  await key("ArrowRight");
  await esc();
  await key("5");
  await key("Backspace");
  assert.equal(await p.locator(".cell-stars, .sheet").count(), 0);
  await esc();
  assert.equal(await p.evaluate(() => document.activeElement.ariaLabel), "更多");
  await cells.first().click({ button: "right" });
  await fits(p, 12);
  await shot(p, "context");
  await entry(p, "标签").click();
  await fits(p);
  const search = p.locator(".context-menu input");
  await search.fill("Tag 26");
  await esc();
  assert.equal(await search.inputValue(), "");
  await p.locator(".context-menu").hover();
  await p.mouse.wheel(0, 380);
  await p.waitForFunction(() => document.querySelector(".context-menu")?.scrollTop > 0);
  await search.fill("Tag 26");
  await search.press("Enter");
  assert.deepEqual(await p.evaluate(() => Object.keys(st().tagged).sort()), ["a.jpg", "b.jpg"]);
  await cells.first().click({ button: "right" });
  await entry(p, "外部编辑").click();
  await entry(p, "管理编辑软件…").click();
  assert.equal(await pane(p, "编辑软件").getAttribute("aria-selected"), "true");
  await esc();
  await p.locator(".pass-status").click();
  assert.equal(await pane(p, "存储与同步").getAttribute("aria-selected"), "true");
  await shot(p, "storage");
  await esc();
  for (const [term, tab] of [["缓存", "存储与同步"], ["滚轮", "查看与操作"], ["外部编辑器", "编辑软件"]]) {
    await key("Control+k");
    await p.locator(".cmd-input-row input").fill(term);
    await p.locator(".cmd-item", { hasText: tab }).click();
    assert.equal(await pane(p, tab).getAttribute("aria-selected"), "true");
    await esc();
  }

  // When the toolbar is customized, its hidden tools retain the same search and selection.
  await p.evaluate(async () => {
    const { configure, TOOLS } = await import("/src/lib/libraryTools.ts");
    configure({ hidden: TOOLS });
    const looks = Array.from({ length: 30 }, (_, i) => ({ id: "id"+i, name: "Look "+i, kind: "lut" }));
    const groups = Array.from({ length: 10 }, (_, i) => "Folder "+i);
    st().setLibrary(looks);
    st().setSettings({ lookGroups: groups, lookMeta: Object.fromEntries(looks.map((look, i) => [look.id, { group: groups[i % 10], pinned: i < 8 }])) });
  });
  await more();
  await entry(p, "编辑").click();
  await entry(p, "给所选照片套用滤镜").click();
  await entry(p, "分组").click();
  await p.locator(".menu-search input").fill("Folder 9");
  await entry(p, "Folder 9").click();
  await entry(p, "Look 29").waitFor();
  await esc();
  assert.equal(await p.locator(".menu-search input").inputValue(), "Folder 9");
  await esc();
  await esc();
  await p.locator(".menu-search input").fill("Look 27");
  await entry(p, "Look 27").waitFor();
  await esc();
  await esc();
  await entry(p, "标签").click();
  await p.locator(".tag-menu .tag-new input").fill("Tag 26");
  assert.equal(await p.getByRole("menuitemcheckbox").count(), 1);
  await esc();
  assert.equal(await p.getByRole("menuitemcheckbox").count(), 26);
  await esc();
  await more();
  await entry(p, "排序与分组").click();
  assert.equal(await entry(p, "折叠连拍照片").getAttribute("aria-checked"), "false");
  assert.equal(await entry(p, "折叠延时摄影").getAttribute("aria-checked"), "false");
  await entry(p, "折叠连拍照片").click();
  const folding = () => p.evaluate(async () => {
    const { stacks, stackTimelapse, stackSeries } = (await import("/src/lib/store.ts")).useStore.getState().settings;
    return [stacks, stackTimelapse, stackSeries];
  });
  assert.deepEqual(await folding(), [true, false, true]);
  await more();
  await entry(p, "排序与分组").click();
  await entry(p, "折叠延时摄影").click();
  assert.deepEqual(await folding(), [true, true, true]);
  await key("Control+k");
  await p.locator(".cmd-input-row input").fill("延时摄影");
  await p.locator(".cmd-item", { hasText: "折叠延时摄影" }).click();
  assert.deepEqual(await folding(), [true, false, true]);
  await more();
  await entry(p, "图库显示").click();
  const slider = p.locator(".menu input[type=range]");
  await slider.focus();
  const before = Number(await slider.inputValue());
  await key("ArrowLeft");
  assert.ok(Number(await slider.inputValue()) < before);
  await esc();
  await esc();
  await p.evaluate(() => st().setSheet("looks"));
  await p.locator(".looks-toolbar .menu-anchor > button").last().click();
  await p.locator(".looks-toolbar .menu-level").click();
  await esc();
  assert.equal(await p.locator(".looks-toolbar .menu-level").count(), 1);
  await esc();
  const lookSearch = p.locator(".looks-search input");
  await lookSearch.fill("Look 27");
  await esc();
  assert.equal(await lookSearch.inputValue(), "");
  await esc();
  await p.locator(".looks-sheet").waitFor({ state: "detached" });
  await p.evaluate(() => st().openViewer(st().items[0].id));
  await p.locator(".tier.full.ready").first().waitFor();
  await p.locator('.dock [aria-label="辅助显示"]').click();
  await entry(p, "构图线").click();
  await entry(p, "黄金螺旋").click();
  await p.locator('.dock [aria-label="裁剪预览"]').click();
  await entry(p, "竖幅比例").click();
  await entry(p, "3:4").click();
  await p.locator(".crop-bar").waitFor();
  await p.keyboard.press("Enter");
  await p.locator(".crop-bar").waitFor({ state: "detached" });
  assert.equal(await p.locator('.dock [aria-label="裁剪预览"]').getAttribute("aria-expanded"), "false");
  assert.ok(await p.evaluate(() => Object.keys(st().crops).length > 0));
  await p.reload();
  assert.deepEqual(await folding(), [true, false, true]);
  await p.close();
  console.log("Library, context selection, keyboard, settings links, hidden tools, looks, tags, guides and crop passed.");

  const phone = await open(true);
  await phone.locator('.toolbar [aria-label="More"]').tap();
  await fits(phone);
  await entry(phone, "Library view").tap();
  await fits(phone);
  await phone.locator(".menu-back").tap();
  await entry(phone, "Settings").tap();
  assert.equal(await phone.locator(".settings-nav [role=tab]").count(), 7);
  await pane(phone, "Storage & Sync").tap();
  assert.equal(await pane(phone, "Storage & Sync").getAttribute("aria-selected"), "true");
  await shot(phone, "mobile-settings");
  await phone.locator(".sheet-close").tap();
  await phone.locator('.toolbar [aria-label="More"]').tap();
  await entry(phone, "Select photos").tap();
  await phone.locator(".selection-bar").waitFor();
  await phone.close();
  assert.deepEqual(errors, []);
  console.log("English touch menu, back navigation, settings and selection passed.");
} catch (error) {
  for (const context of browser.contexts()) for (const p of context.pages()) {
    await shot(p, "failure");
    console.error(errors, (await p.locator("body").innerText()).slice(-640));
  }
  throw error;
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
