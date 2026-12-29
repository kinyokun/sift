// Drives the web UI in headless Chromium against the dev bridge and saves
// screenshots of every main screen. Used to review layout on desktop and
// phone-sized viewports.
//
//   cargo run -p sift --example bridge &
//   pnpm dev &
//   node scripts/shots.mjs /path/to/photos [outDir]
//
// BRIDGE and DEV name the two servers when they are not on their usual ports.
import { chromium } from "playwright-core";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

const folder = process.argv[2];
const out = process.argv[3] ?? "/tmp/sift-shots";
if (!folder) throw new Error("usage: node scripts/shots.mjs <photo folder> [outDir]");
mkdirSync(out, { recursive: true });

const only = process.env.ONLY?.split(",");
const lookFiles = (process.env.LOOKS ?? "").split(",").filter(Boolean);
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const baseFor = (dir) => `${process.env.DEV ?? "http://localhost:1420"}/?bridge=${bridge}&pick=${encodeURIComponent(dir)}${lookFiles.map((l) => `&look=${encodeURIComponent(l)}`).join("")}`;
const base = baseFor(folder);
const reset = () => fetch(`${bridge}/invoke/dev_reset`, { method: "POST", body: "{}" });
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });

async function session(name, { width, height, mobile = false, scheme = "dark", lang = "zh-CN", platform = "macos", query = "", pick, settings = {} }, steps) {
  if (only && !only.includes(name)) return;
  // A closing page still saves its progress; let that land before wiping it.
  await new Promise((r) => setTimeout(r, 500));
  await reset();
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    colorScheme: scheme,
    locale: lang,
    hasTouch: mobile,
    isMobile: mobile,
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log(`[${name}] page error: ${e.message}`));
  page.on("response", (r) => r.status() >= 400 && console.log(`[${name}] ${r.status()} ${decodeURIComponent(r.url()).slice(0, 160)}`));
  await page.addInitScript((settings) => localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, ...settings })), settings);
  await page.goto(`${pick ? baseFor(pick) : base}&platform=${platform}${mobile ? "&mobile" : ""}${query}`);
  let n = 0;
  const shot = async (label) => {
    await page.waitForTimeout(350);
    await page.screenshot({ path: `${out}/${name}-${String(++n).padStart(2, "0")}-${label}.png` });
  };
  try {
    await steps(page, shot);
  } catch (e) {
    console.log(`[${name}] FAILED: ${e.message.split("\n")[0]}`);
    await shot("failure");
  }
  await context.close();
}

const openLibrary = async (page) => {
  await page.locator(".welcome button.primary").click();
  await page.locator(".cell img").first().waitFor();
  await page.waitForLoadState("networkidle");
};

const desktop = { width: 1320, height: 860 };
const phone = { width: 390, height: 844, mobile: true, platform: "ios" };

await session("desktop", desktop, async (page, shot) => {
  await shot("welcome");
  await openLibrary(page);
  await page.locator(".cell").nth(1).click();
  await page.keyboard.press("3");
  await page.keyboard.press("F");
  await page.locator(".cell").nth(3).click();
  await page.keyboard.press("X");
  await page.locator(".cell").nth(0).click();
  await shot("library");

  await page.keyboard.press("Enter");
  await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
  await shot("viewer");
  await page.keyboard.press("Tab");
  await shot("viewer-no-sidebar");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Z");
  await shot("viewer-100");
  await page.keyboard.press("Z");
  await page.keyboard.press("G");
  await page.keyboard.press("G");
  await page.keyboard.press("G");
  await page.keyboard.press("R");
  await shot("viewer-spiral-crop");
  await page.keyboard.press("R");
  await page.keyboard.press("G");
  await page.keyboard.press("G");
  await page.keyboard.press("G");
  await page.keyboard.press("ArrowRight");
  await page.locator(".tier.full.ready").waitFor({ timeout: 30000 });
  await shot("viewer-pair");
  await page.keyboard.press("V");
  await page.waitForTimeout(300);
  await page.locator(".tier.full.ready").waitFor({ timeout: 30000 });
  await shot("viewer-original");
  await page.keyboard.press("V");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("C");
  await page.locator(".pane").nth(1).locator(".tier.full.ready").waitFor({ timeout: 20000 });
  await shot("compare");
  await page.keyboard.press("C");
  await page.keyboard.press("Escape");

  await page.locator('[aria-label="导出"]').click();
  await page.locator('.sheet [role="switch"]').first().click();
  await shot("export-copy");
  await page.getByRole("tab", { name: "加参数边框" }).click();
  await page.locator(".frame-preview img").waitFor({ timeout: 20000 });
  await shot("export-frame");
  await page.keyboard.press("Escape");
  await page.locator('[aria-label="更多"]').click();
  await page.getByRole("menuitem", { name: "打开与导入", exact: true }).click();
  await page.getByRole("menuitem", { name: "局域网传输" }).click();
  await page.locator(".qr svg").waitFor();
  await shot("transfer");
  await page.keyboard.press("Escape");
  await page.locator('[aria-label="更多"]').click();
  await shot("more-menu");
  await page.getByRole("menuitem", { name: "设置" }).click();
  await shot("settings");
  await page.keyboard.press("Escape");
  await page.locator('[aria-label="更多"]').click();
  await page.getByRole("menuitem", { name: "帮助" }).click();
  await shot("help");
});

// HDR photos (run on a folder that has some): the badge, narrowing to them, the info panel, and the
// setting that shows them as ordinary pictures.
await session("hdr", desktop, async (page, shot) => {
  await openLibrary(page);
  await page.locator(".cell-hdr").first().waitFor();
  await shot("library");
  await page.locator('[aria-label="星级"]').click();
  await shot("menu");
  await page.getByRole("menuitemcheckbox", { name: /只看 HDR/ }).click();
  await shot("only-hdr");
  await page.locator(".cell").first().dblclick();
  await page.locator(".tier.full.ready").waitFor({ timeout: 30000 });
  console.log("[hdr] viewer:", await page.locator(".tier").evaluateAll((els) => els.map((e) => e.getAttribute("src").replace(/^.*\/(\w+)\?/, "$1?").slice(0, 60))));
  await shot("viewer");
  await page.keyboard.press("Escape");
  await page.locator('[aria-label="更多"]').click();
  await page.getByRole("menuitem", { name: "设置" }).click();
  await page.locator(".settings-nav").getByRole("tab", { name: "查看与操作", exact: true }).click();
  await page.getByText("以 HDR 显示 HDR 照片").scrollIntoViewIfNeeded();
  await shot("settings");
  await page.getByText("以 HDR 显示 HDR 照片").locator("xpath=ancestor::div[contains(concat(' ', @class, ' '), ' row ')][1]").locator('[role="switch"]').click();
  await page.keyboard.press("Escape");
  await page.locator(".cell").first().dblclick();
  await page.locator(".tier.full.ready").waitFor({ timeout: 30000 });
  console.log("[hdr] viewer, HDR off:", await page.locator(".tier").evaluateAll((els) => els.map((e) => e.getAttribute("src").replace(/^.*\/(\w+)\?/, "$1?").slice(0, 60) + (e.getAttribute("src").includes("sdr=1") ? " sdr" : ""))));
});
await session("eyes", desktop, async (page, shot) => {
  await openLibrary(page);
  await page.locator(".cell", { has: page.locator('img[src*="portrait"]') }).dblclick();
  await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
  await page.keyboard.press("E");
  await page.waitForTimeout(1500);
  await shot("eye-zoom");
});

// Eye close-up on animals: run on a folder of pet and bird photos.
await session("animals", desktop, async (page, shot) => {
  await openLibrary(page);
  const count = await page.locator(".cell").count();
  await page.locator(".cell").first().dblclick();
  await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
  await page.keyboard.press("E");
  for (let i = 0; i < count; i++) {
    await page.waitForTimeout(1800);
    const toast = (await page.locator(".toast").count()) ? await page.locator(".toast").textContent() : "zoomed to the eyes";
    console.log(`[animals] photo ${i + 1}: ${toast}`);
    await shot(`eyes-${i + 1}`);
    await page.keyboard.press("ArrowRight");
  }
});

// AF points on every photo of a folder: run on a folder of camera samples.
await session("af", desktop, async (page, shot) => {
  await openLibrary(page);
  const count = await page.locator(".cell").count();
  await page.locator(".cell").first().dblclick();
  for (let i = 0; i < count; i++) {
    await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
    await page.waitForTimeout(800);
    await shot(`af-${i + 1}`);
    await page.keyboard.press("ArrowRight");
  }
});

// Import looks, apply one per photo, and export with them.
await session("looks", desktop, async (page, shot) => {
  if (!lookFiles.length) return console.log("[looks] skipped: set LOOKS=a.cube,b.NP3");
  await openLibrary(page);
  await page.locator(".cell", { has: page.locator(".cell-raw") }).first().dblclick();
  await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
  const pickLook = async (name) => {
    await page.locator('.dock [aria-label="滤镜"]').click();
    await page.getByRole("menuitem", { name }).click();
    await page.waitForTimeout(400);
    await page.locator(".tier.full.ready").waitFor({ timeout: 60000 });
  };
  await page.locator('.dock [aria-label="滤镜"]').click();
  await page.getByRole("menuitem", { name: "导入滤镜" }).click();
  await page.waitForTimeout(800);
  await page.locator('.dock [aria-label="滤镜"]').click();
  await shot("menu");
  await page.keyboard.press("Escape");
  for (const name of ["TealOrange", "Mono_Contrast", "Faded_Warm", "原片"]) {
    await pickLook(name);
    await shot(name);
  }
  await pickLook("TealOrange");
  await page.keyboard.press("F");
  await page.keyboard.press("Escape");
  await page.locator('[aria-label="导出"]').click();
  await shot("export");
});

// Watermarks: text with fields, tiled, put on a spot of the preview, and a
// picture (an SVG drawn by the webview); then an export that carries one.
await session("watermark", { ...desktop, query: `&mark=${encodeURIComponent(join(tmpdir(), "sift-mark.svg"))}` }, async (page, shot) => {
  writeFileSync(
    join(tmpdir(), "sift-mark.svg"),
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 80"><circle cx="40" cy="40" r="30" fill="none" stroke="#fff" stroke-width="8"/><circle cx="40" cy="40" r="10" fill="#e33"/><rect x="88" y="22" width="140" height="12" rx="6" fill="#fff"/><rect x="88" y="46" width="96" height="12" rx="6" fill="#fff"/></svg>`,
  );
  const dest = join(tmpdir(), `sift-marked-${process.pid}`);
  rmSync(dest, { recursive: true, force: true });
  await openLibrary(page);
  await page.evaluate((dir) => localStorage.setItem("sift.exportDest", dir), dest);
  await page.locator('[aria-label="导出"]').click();
  await page.getByRole("tab", { name: "生成 JPG", exact: true }).click();
  const preview = page.locator(".frame-preview img");
  const settled = async () => {
    await page.waitForTimeout(700);
    await preview.waitFor({ timeout: 20000 });
  };
  await page.locator('.row:has(.row-label > span:text-is("水印")) [role="switch"]').click();
  await settled();
  await shot("text");
  await page.locator(".mark-text textarea").fill("© {year} Sift Demo\n");
  await page.locator(".mark-fields button", { hasText: "相机" }).click();
  await page.getByRole("tab", { name: "粗" }).click();
  await page.getByRole("tab", { name: "平铺满图" }).click();
  await settled();
  await shot("tiled");
  // Every slider takes a number typed over its value.
  const angle = page.locator('.row:has(.row-label > span:text-is("角度")) .num-field input');
  const markAngle = () => page.evaluate(() => JSON.parse(localStorage.getItem("sift.exportOutput")).marks.find((m) => m.kind === "text").angle);
  await angle.click();
  await angle.fill("-12.5°");
  await angle.press("Enter");
  console.log(`[watermark] typed -12.5°: field ${await angle.inputValue()}, saved ${await markAngle()}`);
  await angle.click();
  await angle.fill("abc");
  await angle.press("Enter");
  console.log(`[watermark] typed abc: refused ${await angle.getAttribute("aria-invalid")}, still focused ${await angle.evaluate((el) => el === document.activeElement)}`);
  await angle.press("Escape");
  console.log(`[watermark] Escape: field ${await angle.inputValue()}, sheet still open ${(await page.locator(".sheet").count()) > 0}`);
  await angle.click();
  await angle.press("ArrowUp");
  await angle.press("Shift+ArrowUp");
  console.log(`[watermark] ↑ then Shift+↑: ${await markAngle()} (want -1.5)`);
  const size = page.locator('.row:has(.row-label > span:text-is("大小")) .num-field input');
  await size.fill("50");
  await size.press("Tab");
  console.log(`[watermark] size 50%: field ${await size.inputValue()}, saved ${await page.evaluate(() => JSON.parse(localStorage.getItem("sift.exportOutput")).marks.find((m) => m.kind === "text").size)}`);
  const quality = page.locator('.row:has(.row-label > span:text-is("JPG 质量")) .num-field input');
  await quality.fill("101");
  await quality.press("Enter");
  console.log(`[watermark] quality 101: ${await quality.inputValue()} (want 100)`);
  await settled();
  await shot("typed");
  await page.getByRole("tab", { name: "单个" }).click();
  const box = await preview.boundingBox();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.2, { steps: 4 });
  await page.mouse.up();
  await settled();
  console.log(`[watermark] placed at ${JSON.stringify(await page.evaluate(() => JSON.parse(localStorage.getItem("sift.exportOutput")).marks.map((m) => m.at)))}`);
  await shot("placed");
  await page.locator(".mark-presets button.add").click();
  await page.getByRole("tab", { name: "图片", exact: true }).click();
  await page.locator(".mark-presets img").waitFor();
  await page.locator(".mark-places button").nth(8).click();
  await settled();
  await shot("picture");
  await page.getByRole("button", { name: "下一张" }).click();
  await settled();
  await shot("next-photo");
  await page.locator(".sheet button.primary").click();
  await page.locator(".report strong").waitFor({ timeout: 60000 });
  console.log(`[watermark] ${await page.locator(".report strong").textContent()}: ${readdirSync(dest).join(" ")}`);
  await shot("exported");
});
// Nikon's engine (start the bridge with SIFT_NIKON_ROOT set): NP3 looks on a NEF come from it.
await session("sdk", desktop, async (page, shot) => {
  const info = await (await fetch(`${bridge}/invoke/app_info`, { method: "POST", body: "{}" })).json();
  if (!info.nikon_sdk || !lookFiles.length) return console.log("[sdk] skipped: needs a bridge with Nikon's engine and LOOKS=<NP3 files>");
  await openLibrary(page);
  await page.locator('[aria-label="更多"]').click();
  await page.getByRole("menuitem", { name: "设置" }).click();
  await page.locator(".settings-nav").getByRole("tab", { name: "滤镜", exact: true }).click();
  await page.getByText("已内置", { exact: true }).scrollIntoViewIfNeeded();
  await shot("settings");
  await page.keyboard.press("Escape");
  await page.locator(".cell", { has: page.locator(".cell-raw") }).first().dblclick();
  await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
  await page.locator('.dock [aria-label="滤镜"]').click();
  await page.getByRole("menuitem", { name: "导入滤镜" }).click();
  await page.waitForTimeout(1200);
  await page.locator('.dock [aria-label="滤镜"]').click();
  await shot("menu");
  const labels = await page.getByRole("menuitem").allTextContents();
  console.log(`[sdk] menu: ${labels.filter((l) => l.includes("·")).join(" | ")}`);
  await page.keyboard.press("Escape");
  for (const name of (process.env.SDK_LOOKS ?? "").split(",").filter(Boolean)) {
    const t0 = Date.now();
    await page.locator('.dock [aria-label="滤镜"]').click();
    await page.getByRole("menuitem", { name }).click();
    // The pill names the look once it is on screen; until then it says the look is being applied.
    await page.locator(".status-pill.quiet").waitFor({ timeout: 60000 });
    console.log(`[sdk] ${name}: shown after ${((Date.now() - t0) / 1000).toFixed(1)}s, label "${await page.locator(".status-pill").textContent()}"`);
    await page.locator(".histogram path").first().waitFor({ timeout: 20000 });
    await shot(name.replace(/\W+/g, "_"));
  }
  // The look list in Settings says who renders each look with the engine there.
  await page.keyboard.press("Escape");
  await page.locator('[aria-label="更多"]').click();
  await page.getByRole("menuitem", { name: "设置" }).click();
  await page.locator(".settings-nav").getByRole("tab", { name: "滤镜" }).click();
  await shot("settings-looks");
});

// Look tools: clipping warning, keeping the in-camera recipe, the look wall and batch apply.
await session("tools", desktop, async (page, shot) => {
  if (!lookFiles.length) return console.log("[tools] skipped: set LOOKS=<look files>");
  await openLibrary(page);
  await page.locator(".cell", { has: page.locator(".cell-raw") }).first().dblclick();
  await page.locator(".tier.full.ready").waitFor({ timeout: 30000 });
  await page.locator('.dock [aria-label="滤镜"]').click();
  await page.getByRole("menuitem", { name: "导入滤镜" }).click();
  await page.waitForTimeout(1200);
  await page.keyboard.press("B");
  await page.locator(".tier.clip").waitFor({ timeout: 20000 });
  const mask = await page.locator(".tier.clip").evaluate((img) => img.decode().then(() => `${img.naturalWidth}x${img.naturalHeight}`));
  console.log(`[tools] clipping warning: ${mask}, button on: ${await page.locator('.dock [aria-label="过曝 / 欠曝警告"]').getAttribute("aria-pressed")}`);
  await shot("clipping");
  await page.keyboard.press("B");
  console.log(`[tools] clipping off: ${(await page.locator(".tier.clip").count()) === 0}`);
  const save = page.getByRole("button", { name: "存入滤镜库" });
  if (await save.count()) {
    await save.click();
    await page.locator(".toast").waitFor();
    console.log(`[tools] kept the camera's recipe: "${await page.locator(".toast").textContent()}", button gone: ${(await save.count()) === 0}`);
    await shot("recipe-saved");
  } else console.log("[tools] this photo has no recipe to keep (or the library has it already)");
  const t0 = Date.now();
  await page.keyboard.press("Shift+V");
  await page.locator(".look-wall").waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".look-tile-image.loading").length === 0, null, { timeout: 120000 });
  console.log(`[tools] wall: ${await page.locator(".look-tile").count()} tiles in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  await shot("wall");
  await page.locator(".look-tile").last().click();
  await page.locator(".status-pill.quiet").waitFor({ timeout: 60000 });
  console.log(`[tools] chosen from the wall: "${await page.locator(".status-pill").textContent()}", wall closed: ${(await page.locator(".look-wall").count()) === 0}`);
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+A");
  await page.locator('.toolbar [aria-label="给所选照片套用滤镜"]').click();
  await shot("batch-menu");
  await page.getByRole("menuitem").nth(2).click();
  console.log(`[tools] batch: "${await page.locator(".toast").textContent()}", cells with a look: ${await page.locator(".cell-look").count()} of ${await page.locator(".cell").count()}`);
  await shot("batch-applied");
});

// Selecting in the grid: clicks, ranges, ticks, dragging a rectangle, the bar, sorting.
// Best with a folder of a few hundred photos.
await session("select", desktop, async (page, shot) => {
  await openLibrary(page);
  const count = () => page.evaluate(() => window.__sift?.selection?.() ?? document.querySelectorAll(".cell.selected").length);
  const picked = async () => (await page.locator(".selection-bar strong").count()) ? await page.locator(".selection-bar strong").textContent() : `${await count()} (no bar)`;
  const cell = (i) => page.locator(".cell").nth(i);
  console.log(`[select] opened: ${await picked()} (want 0 (no bar))`);
  await cell(1).click();
  await cell(3).click({ modifiers: ["ControlOrMeta"] });
  console.log(`[select] click + mod-click: ${await picked()}`);
  await cell(6).click({ modifiers: ["Shift"] });
  console.log(`[select] shift-click to the 7th keeps the first pick: ${await picked()} (want 5)`);
  await cell(4).click({ modifiers: ["Shift"] });
  console.log(`[select] shift-click back shrinks the range: ${await picked()} (want 3)`);
  await cell(9).hover();
  await cell(9).locator(".cell-check").click();
  console.log(`[select] tick without a modifier: ${await picked()} (want 4)`);
  await shot("ticked");
  await cell(9).locator(".cell-check").click();
  console.log(`[select] untick: ${await picked()} (want 3)`);
  // A click on one of several selected photos waits to see whether it becomes a double click
  // before it selects that photo alone; a tick made meanwhile is not undone by it.
  const [held, other] = [await cell(1).boundingBox(), await cell(9).boundingBox()];
  await page.mouse.click(held.x + held.width / 2, held.y + held.height / 2);
  await page.mouse.click(other.x + 18, other.y + 18);
  await page.waitForTimeout(600);
  console.log(`[select] a tick right after a click inside the selection stays: ${await picked()} (want 4)`);
  await page.mouse.click(other.x + 18, other.y + 18);
  await cell(1).dblclick();
  await page.locator(".viewer").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".viewer").waitFor({ state: "detached" });
  console.log(`[select] after a look at one of them: ${await picked()} (want 3)`);
  await page.keyboard.press("Escape");
  console.log(`[select] Escape: ${await picked()} (want 0 (no bar))`);
  await cell(2).click();
  console.log(`[select] click one: ${await picked()} (want 1, with the bar)`);
  await cell(2).click();
  await page.waitForTimeout(600);
  console.log(`[select] click it again: ${await picked()} (want 0 (no bar))`);
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowLeft");
  console.log(`[select] shift+arrows 3 right, 1 left: ${await picked()} (want 3)`);
  // Drag a rectangle from the gap left of the first cell across two rows.
  const a = await cell(0).boundingBox();
  const b = await cell(3).boundingBox();
  const rowBelow = a.y + a.height * 1.5;
  await page.mouse.move(a.x - 8, a.y + 20);
  await page.mouse.down();
  await page.mouse.move(b.x + 30, rowBelow, { steps: 8 });
  await shot("marquee");
  const during = await picked();
  await page.mouse.up();
  console.log(`[select] dragged over 4 columns x 2 rows: ${during}, after release: ${await picked()} (want 8)`);
  // A drag that starts on a photo that is not selected selects; one on a selected photo carries the files out.
  await page.keyboard.press("Escape");
  await page.mouse.move(a.x + 30, a.y + 30);
  await page.mouse.down();
  await page.mouse.move(b.x + 30, a.y + 40, { steps: 6 });
  await page.mouse.up();
  console.log(`[select] a drag that starts on a photo: ${await picked()} (want 4)`);
  const handed = page.waitForRequest((r) => r.url().endsWith("/invoke/drag_out"), { timeout: 3000 }).catch(() => null);
  const from = await cell(1).boundingBox();
  await page.mouse.move(from.x + 30, from.y + 30);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y + 200, { steps: 6 });
  await page.mouse.up();
  const out = await handed;
  console.log(`[select] a drag from a selected photo hands out ${out ? JSON.parse(out.postData()).paths.length : 0} files (want 4), still ${await picked()} (want 4)`);
  await page.locator(".selection-bar .stars button").nth(3).click();
  await page.locator(".selection-bar .flag-button.pick").click();
  console.log(`[select] bar: ${await page.locator(".cell-stars").count()} rated, ${await page.locator(".cell-flag.pick").count()} picked (want 4, 4)`);
  await shot("bar");
  // Nor does that click take back a move with the arrow keys.
  await page.mouse.click(b.x + 30, a.y + 30);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(600);
  console.log(`[select] an arrow key right after a click inside the selection: ${await picked()}, on cell ${await page.locator(".cell").evaluateAll((cells) => cells.findIndex((c) => c.classList.contains("selected")) + 1)} (want 1, on cell 5)`);
  // Dragging to the bottom edge scrolls and keeps selecting.
  const view = page.viewportSize();
  await page.mouse.move(a.x - 8, a.y + 20);
  await page.mouse.down();
  await page.mouse.move(view.width - 40, view.height - 12, { steps: 6 });
  await page.waitForTimeout(1500);
  const scrolled = await page.locator(".grid-scroller").evaluate((el) => el.scrollTop);
  await page.mouse.up();
  console.log(`[select] drag to the bottom edge: scrolled ${Math.round(scrolled)} px, ${await picked()}`);
  await shot("drag-scrolled");
  await page.keyboard.press("ControlOrMeta+A");
  console.log(`[select] select all: ${await picked()}`);
  await page.locator(".grid-scroller").evaluate((el) => (el.scrollTop = 0));
  await page.waitForTimeout(300);
  // A click on empty space (the gap beside the first column) clears.
  const c = await page.locator(".cell").first().boundingBox();
  await page.mouse.click(c.x - 8, c.y + 30);
  console.log(`[select] click on empty space: ${await picked()} (want 0)`);
  // Flagging a photo far from the one clicked leaves the grid where it was scrolled to.
  await page.locator(".cell").nth(1).click();
  await page.waitForTimeout(600);
  const bottom = await page.locator(".grid-scroller").evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight));
  await page.waitForTimeout(400);
  await page.locator(".cell").last().hover();
  await page.locator(".cell").last().locator(".cell-quick-cull button").first().click();
  await page.waitForTimeout(400);
  console.log(`[select] quick pick after scrolling away: grid at ${Math.round(await page.locator(".grid-scroller").evaluate((el) => el.scrollTop))} (want ${Math.round(bottom)})`);
  await page.locator(".cell").last().locator(".cell-quick-cull button").first().click();
  await page.keyboard.press("Escape");
  // Sorting.
  const names = () => page.locator(".cell").evaluateAll((cells) => cells.slice(0, 3).map((el) => el.querySelector("img")?.src.match(/[^/%]+\.(JPG|NEF)/i)?.[0] ?? "?").join(", "));
  await page.locator(".grid-scroller").evaluate((el) => (el.scrollTop = 0));
  await page.waitForTimeout(300);
  console.log(`[select] by name: ${await names()}`);
  await page.locator('.toolbar [aria-label="排序与分组"]').click();
  await shot("sort-menu");
  await page.getByRole("menuitem", { name: "降序" }).click();
  const top = async () => {
    await page.waitForTimeout(200);
    await page.locator(".grid-scroller").evaluate((el) => (el.scrollTop = 0));
    await page.waitForTimeout(300);
  };
  await top();
  console.log(`[select] name, descending: ${await names()}`);
  await page.locator('.toolbar [aria-label="排序与分组"]').click();
  await page.getByRole("menuitem", { name: "星级" }).click();
  await top();
  console.log(`[select] by rating, descending: ${await page.locator(".cell").evaluateAll((cells) => cells.slice(0, 5).map((el) => el.querySelector(".cell-stars")?.textContent ?? "-").join(" "))}`);
  await shot("sorted-by-rating");
  await page.locator('.toolbar [aria-label="排序与分组"]').click();
  await page.getByRole("menuitem", { name: "拍摄时间" }).click();
  await top();
  console.log(`[select] by time, descending: ${await names()}`);
  // Scrolling: how many thumbnails are asked for when the grid is flung to the end.
  await page.locator('.toolbar [aria-label="排序与分组"]').click();
  await page.getByRole("menuitem", { name: "文件名" }).click();
  let asked = 0;
  page.on("request", (r) => r.url().includes("/thumb") && asked++);
  const t0 = Date.now();
  await page.locator(".grid-scroller").evaluate(async (el) => {
    for (let y = 0; y < el.scrollHeight; y += 400) {
      el.scrollTop = y;
      await new Promise((r) => requestAnimationFrame(r));
    }
  });
  await page.waitForFunction(() => [...document.querySelectorAll(".cell-frame")].every((f) => !f.classList.contains("pending")), null, { timeout: 30000 });
  console.log(`[select] flung to the end: ${asked} thumbnails asked for, settled in ${Date.now() - t0} ms, ${await page.locator(".cell").count()} cells mounted`);
});

await session("select-phone", phone, async (page, shot) => {
  await openLibrary(page);
  const first = await page.locator(".cell").first().boundingBox();
  const client = await page.context().newCDPSession(page);
  const touch = (type, x, y) => client.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  await touch("touchStart", first.x + 30, first.y + 30);
  await page.waitForTimeout(600);
  await touch("touchEnd");
  await page.waitForTimeout(200);
  console.log(`[select-phone] long press: "${await page.locator(".selection-bar strong").textContent()}", viewer open: ${(await page.locator(".viewer").count()) > 0}`);
  await page.locator(".cell").nth(2).tap();
  await page.locator(".cell").nth(4).tap();
  console.log(`[select-phone] two taps more: "${await page.locator(".selection-bar strong").textContent()}"`);
  await shot("selecting");
  await page.locator('.selection-bar [aria-label="完成"]').tap();
  await page.locator(".cell").nth(1).tap();
  console.log(`[select-phone] after Done a tap opens the photo: ${(await page.locator(".viewer").count()) > 0}`);
});

// Trackpad: a sideways two-finger swipe turns one page per swipe; pinch zooms about the pointer.
await session("trackpad", desktop, async (page) => {
  await openLibrary(page);
  await page.locator(".cell").nth(1).dblclick();
  await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
  const title = () => page.locator(".viewer-title b, .viewer-title strong").first().textContent();
  const zoom = async () => Number((await page.locator(".zoom-pill").textContent()).replace("%", ""));
  const box = await page.locator(".pane").boundingBox();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.4);
  const first = await title();
  // One swipe: many small events and a momentum tail, well past the threshold.
  for (let i = 0; i < 30; i++) await page.mouse.wheel(i < 12 ? 18 : 4, 0);
  await page.waitForTimeout(500);
  const second = await title();
  for (let i = 0; i < 30; i++) await page.mouse.wheel(i < 12 ? -18 : -4, 0);
  await page.waitForTimeout(500);
  const back = await title();
  console.log(`[trackpad] swipe: ${first} -> ${second} -> ${back} (one photo each way: ${second !== first && back === first})`);
  // Vertical scrolling while fitted does nothing.
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 30);
  await page.waitForTimeout(300);
  console.log(`[trackpad] vertical scroll keeps the photo: ${(await title()) === first}`);
  // Pinch (Chromium sends ctrl+wheel) zooms in around the pointer; scrolling then pans instead of turning pages.
  const fit = await zoom();
  await page.keyboard.down("Control");
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -10);
  await page.keyboard.up("Control");
  await page.waitForTimeout(300);
  const zoomed = await zoom();
  for (let i = 0; i < 20; i++) await page.mouse.wheel(20, 0);
  await page.waitForTimeout(400);
  console.log(`[trackpad] pinch: ${fit}% -> ${zoomed}%; scrolling while zoomed keeps the photo: ${(await title()) === first}`);
});

// Exercise the real gesture handlers. The dev bridge cannot move a native
// window, so check when the app hands the gesture to Tauri and when it pans.
for (const platform of ["macos", "windows"]) {
  const name = "immersive-drag-" + platform;
  await session(name, { ...desktop, platform, settings: { stacks: false, infoPinned: false, doubleClick: "zoom" } }, async (page) => {
    await openLibrary(page);
    await page.evaluate(() => {
      const api = window.__TAURI_INTERNALS__;
      const invoke = api.invoke.bind(api);
      window.dragTest = { drags: 0, positions: [], full: false };
      api.invoke = async (cmd, ...args) => {
        if (cmd === "plugin:window|start_dragging") window.dragTest.drags++;
        if (cmd === "plugin:window|set_position") window.dragTest.positions.push(args[0].value.toJSON().Logical);
        if (cmd === "plugin:window|is_fullscreen") return window.dragTest.full;
        return invoke(cmd, ...args);
      };
    });
    const check = (ok, why) => {
      if (!ok) throw Error(why);
    };
    const paint = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const count = () => page.evaluate(() => window.dragTest.drags + window.dragTest.positions.length);
    const drag = async (x, y, distance = 90, button = "left") => {
      await page.mouse.move(x, y);
      await page.mouse.down({ button });
      await page.mouse.move(x + distance, y + distance / 2, { steps: 6 });
      await page.mouse.up({ button });
      await paint();
    };
    const movedWindow = async (previous) => {
      const { drags, positions } = await page.evaluate(() => window.dragTest);
      if (platform === "windows") return drags === previous + 1 && !positions.length;
      const last = positions.at(-1);
      return !drags && positions.length > previous && Number.isFinite(last?.x) && Number.isFinite(last?.y);
    };
    const canvas = page.locator(".pane .canvas").first();
    const position = () => canvas.evaluate((el) => el.style.transform);
    await page.locator(".cell").first().dblclick();
    await page.locator(".tier.full.ready").first().waitFor();
    await drag(550, 380);
    check(await count() === 0, "dragging the ordinary viewer moved the window");
    await page.keyboard.press("Space");
    await page.locator(".viewer.immersive").waitFor();
    await paint();
    await drag(550, 380, 2);
    await drag(550, 380, 35, "right");
    check(await count() === 0, "a tiny movement or right drag moved the window");
    await drag(550, 380);
    check(await movedWindow(0), "expected window movement from the fitted picture");
    const fromPicture = await count();
    await drag(10, 360);
    check(await movedWindow(fromPicture), "expected window movement from the edge");
    const fromEdge = await count();
    await page.mouse.dblclick(620, 410);
    await page.locator(".pane.zoomed").waitFor({ timeout: 2000 });
    const before = await position();
    await drag(620, 410);
    check((await count()) === fromEdge && (await position()) !== before, "zoomed drag must only pan the image");
    if (platform === "macos") {
      const panned = await position();
      await drag(610, 18);
      check((await movedWindow(fromEdge)) && (await position()) === panned, "zoomed top edge must only drag the window");
    } else {
      check(await page.evaluate(() => document.elementFromPoint(610, 18)?.hasAttribute("data-tauri-drag-region")), "missing Windows titlebar");
    }
    await page.mouse.dblclick(620, 410);
    await page.locator(".pane:not(.zoomed)").waitFor({ timeout: 2000 });
    const total = await count();
    await page.evaluate(() => {
      window.dragTest.full = true;
      window.dispatchEvent(new Event("resize"));
    });
    await paint();
    await drag(550, 380);
    check(await count() === total, "fullscreen drag moved the window");
    await page.keyboard.press("Space");
    await page.locator(".viewer:not(.immersive)").waitFor();
    console.log(`[${name}] passed: fit, edge, double-click, pan, right drag and fullscreen`);
  });
}

// Mouse: what the wheel and a double click do in the viewer is chosen in Settings.
await session("mouse", { ...desktop, platform: "windows" }, async (page, shot) => {
  await openLibrary(page);
  const settings = async (...choices) => {
    await page.locator('[aria-label="更多"]').click();
    await page.getByRole("menuitem", { name: "设置" }).click();
    await page.locator(".settings-nav").getByRole("tab", { name: "查看与操作", exact: true }).click();
    for (const name of choices) await page.locator(".sheet-body").getByRole("tab", { name, exact: true }).click();
    const chosen = await page.locator('.sheet-body [role="tab"][aria-selected="true"]').allTextContents();
    return chosen.slice(1).join(", ");
  };
  const position = async () => Number((await page.locator(".viewer-title span").first().textContent()).split("/")[0]);
  const zoom = async () => Number((await page.locator(".zoom-pill").textContent()).replace("%", ""));
  const open = async () => {
    await page.locator(".cell").nth(4).dblclick();
    await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
    const box = await page.locator(".pane").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const notches = async (n, dy, wait) => {
    for (let i = 0; i < n; i++) {
      await page.mouse.wheel(0, dy);
      if (wait) await page.waitForTimeout(wait);
    }
    await page.waitForTimeout(250);
  };

  console.log(`[mouse] as installed on Windows: ${await settings()}`);
  await page.keyboard.press("Escape");
  let [x, y] = await open();
  const fit = await zoom();
  await notches(3, -100, 120);
  console.log(`[mouse] wheel zooms: ${fit}% -> ${await zoom()}%, photo ${await position()} (stays 5)`);
  await page.keyboard.press("Z");
  await page.mouse.dblclick(x, y);
  await page.waitForTimeout(300);
  console.log(`[mouse] double click zooms: ${fit}% -> ${await zoom()}%, viewer open: ${(await page.locator(".viewer").count()) > 0}`);
  await page.keyboard.press("Escape");

  console.log(`[mouse] chosen: ${await settings("切换照片", "返回列表")}`);
  await shot("settings");
  await page.keyboard.press("Escape");
  [x, y] = await open();
  const seen = [await position()];
  await notches(3, 100, 120);
  seen.push(await position());
  await notches(2, -100, 120);
  seen.push(await position());
  // Spun fast: every notch still counts (100 here is a notch on Windows whatever the display scale).
  await notches(6, 100, 0);
  seen.push(await position());
  await notches(6, -100, 0);
  seen.push(await position());
  // Sped up by the system, as on a Mac: slow notches are small and each turns a page.
  await notches(3, 4, 120);
  seen.push(await position());
  await notches(3, -4, 120);
  seen.push(await position());
  console.log(`[mouse] wheel turns pages: ${seen.join(" -> ")} (expected 5 -> 8 -> 6 -> 12 -> 6 -> 9 -> 6)`);
  // A trackpad sends a dense stream of small steps: a page per notch of travel, not one per event.
  await page.evaluate(async () => {
    const pane = document.querySelector(".pane");
    for (let i = 0; i < 40; i++) {
      pane.dispatchEvent(new WheelEvent("wheel", { deltaY: 5, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 10));
    }
  });
  await page.waitForTimeout(250);
  console.log(`[mouse] forty small steps 10 ms apart, four notches of travel: ${seen.at(-1)} -> ${await position()} (4 photos, not 40)`);
  await page.keyboard.down("Control");
  await notches(8, -10, 0);
  await page.keyboard.up("Control");
  const before = await position();
  console.log(`[mouse] Ctrl + wheel still zooms: ${fit}% -> ${await zoom()}%`);
  await notches(2, 100, 120);
  console.log(`[mouse] wheel turns pages from a zoomed photo too: ${before} -> ${await position()}`);
  const name = await page.locator(".viewer-title strong").textContent();
  await page.mouse.dblclick(x, y);
  await page.waitForTimeout(400);
  const cursor = await page.locator(".cell.selected, .cell.cursor").first().locator("img").first().getAttribute("src");
  console.log(`[mouse] double click goes back: viewer open ${(await page.locator(".viewer").count()) > 0}, the grid is on ${name}: ${decodeURIComponent(cursor ?? "").includes(name)}`);
  await page.locator(".cell.selected, .cell.cursor").first().dblclick();
  await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
  console.log(`[mouse] and a double click in the grid opens it again: ${(await page.locator(".viewer-title strong").textContent()) === name}`);
  // Cropping keeps the double click for itself.
  await page.keyboard.press("R");
  await page.mouse.dblclick(x, y);
  await page.waitForTimeout(300);
  console.log(`[mouse] double click while cropping stays in the viewer: ${(await page.locator(".viewer").count()) > 0}`);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.locator('[aria-label="更多"]').click();
  await page.getByRole("menuitem", { name: "快捷键" }).click();
  const rows = await page.locator(".keys-overlay footer section > div").allTextContents();
  console.log(`[mouse] help lists: ${rows.filter((r) => /滚轮|双击/.test(r)).join(" | ")}`);
  await shot("help");
  await page.keyboard.press("Escape");

  // A setting saved by 0.4.2, where the wheel either zoomed or did not.
  await page.addInitScript(() => localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, wheelZoom: false })));
  await page.reload();
  await page.locator(".cell img").first().waitFor();
  console.log(`[mouse] "wheel zooms" switched off in 0.4.2 becomes: ${await settings()}`);
});

// Turning pages: holding a key, or spinning a wheel set to turn them, passes no photo unseen and never
// shows an empty pane, also when the pictures arrive slowly (SLOW=<ms> on each picture and its metadata).
await session("hold", { ...desktop, platform: "windows" }, async (page) => {
  await page.addInitScript(() => localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, wheel: "turn", autoAdvance: true })));
  const slow = Number(process.env.SLOW ?? 150);
  let heavy = 0;
  page.on("request", (r) => /\/img\/(full|dev|orig|look|clip|live)\b/.test(r.url()) && heavy++);
  const position = async () => Number((await page.locator(".viewer-title span").first().textContent()).split("/")[0]);
  // A reload forgets the pictures the page holds; the folder, and the photo that was open, come back by themselves.
  const open = async (first) => {
    await page.reload();
    await page.locator(".welcome button.primary, .cell img, .viewer").first().waitFor();
    await page.locator(".welcome button.primary").click({ timeout: 1000 }).catch(() => {});
    await page.locator(".cell img, .viewer").first().waitFor();
    if (first && (await page.locator(".viewer").count())) await page.keyboard.press("Escape");
    if (!(await page.locator(".viewer").count())) await page.locator(".cell").first().dblclick();
    await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
    const box = await page.locator(".pane").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(600);
  };
  // What the pane shows, frame by frame: the photo the title names, whole, in its own shape.
  const watch = (pane = 0) =>
    page.evaluate((pane) => {
      const log = (window.__turns = { frames: [], on: true });
      const tick = () => {
        const at = Number(document.querySelector(".viewer-title span")?.textContent.split("/")[0]);
        const name = document.querySelector(".viewer-title strong")?.textContent ?? "";
        const img = document.querySelectorAll(".pane")[pane]?.querySelector(".canvas .tier:not(.full):not(.clip)");
        const full = img?.parentElement;
        const there = !!img && img.complete && img.naturalWidth > 0 && decodeURIComponent(img.getAttribute("src")).includes(name);
        const shaped = there && Math.abs(full.offsetWidth / full.offsetHeight / (img.naturalWidth / img.naturalHeight) - 1) < 0.02;
        log.frames.push([at, there, shaped, performance.now()]);
        if (log.on) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, pane);
  const watched = async () => {
    // Let the last page asked for arrive.
    for (let last = -1, at = await position(); at !== last; last = at, at = await position()) await page.waitForTimeout(400 + slow * 2);
    const frames = await page.evaluate(() => ((window.__turns.on = false), window.__turns.frames));
    const passed = [...new Set(frames.map((f) => f[0]))];
    const seen = new Set(frames.filter((f) => f[1] && f[2]).map((f) => f[0]));
    const turning = frames.filter((f) => f[0] !== frames[0][0] && f[0] !== frames.at(-1)[0]);
    const pace = turning.length > 1 ? ((passed.length - 2) / (turning.at(-1)[3] - turning[0][3])) * 1000 : 0;
    const unseen = passed.filter((p) => !seen.has(p));
    const text = `${passed[0]} to ${passed.at(-1)}, ${passed.length} photos, ${unseen.length} never shown${unseen.length ? ` (${unseen.join(" ")})` : ""}, ${frames.filter((f) => !f[1]).length} of ${frames.length} frames without the picture, ${frames.filter((f) => f[1] && !f[2]).length} out of shape, ${pace.toFixed(0)} photos a second`;
    return { text, passed };
  };
  const hold = async (key, events) => {
    for (let i = 0; i < events; i++) {
      await page.keyboard.down(key);
      await page.waitForTimeout(33);
    }
    await page.keyboard.up(key);
  };
  const spin = async (notches, dy, gap) => {
    for (let i = 0; i < notches; i++) {
      await page.mouse.wheel(0, dy);
      await page.waitForTimeout(gap);
    }
  };
  const pass = async (label, run, pane) => {
    heavy = 0;
    await watch(pane);
    await run();
    console.log(`[hold] ${label}: ${(await watched()).text}; ${heavy} full-size pictures asked for on the way`);
  };

  await open(true);
  await pass("→ held, 24 repeats", () => hold("ArrowRight", 24));
  await pass("← held, 24 repeats", () => hold("ArrowLeft", 24));
  await pass("wheel, 12 notches", () => spin(12, 100, 40));

  // The same with every picture and its metadata arriving late.
  await page.route(/\/img\/(screen|thumb)|\/invoke\/read_meta/, async (route) => {
    await new Promise((r) => setTimeout(r, slow));
    await route.continue();
  });
  await open(true);
  await pass(`→ held, 30 repeats, pictures ${slow} ms late`, () => hold("ArrowRight", 30));
  await open();
  await pass(`← held, 12 repeats, pictures ${slow} ms late`, () => hold("ArrowLeft", 12));
  await open();
  await pass(`wheel, 8 notches, pictures ${slow} ms late`, () => spin(8, 100, 40));
  await pass(`wheel back, 5 notches a quarter second apart, pictures ${slow} ms late`, () => spin(5, -100, 250));
  // A single press on a photo that was rested on turns at once: its neighbours are fetched ahead.
  await page.waitForTimeout(800 + slow * 2);
  const before = await position();
  const took = await page.evaluate(
    () =>
      new Promise((done) => {
        const title = document.querySelector(".viewer-title span");
        const was = title.textContent;
        const start = performance.now();
        const look = () => (title.textContent !== was && document.querySelector(".pane .canvas .tier").complete ? done(Math.round(performance.now() - start)) : requestAnimationFrame(look));
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
        look();
      }),
  );
  console.log(`[hold] one press after a rest, pictures ${slow} ms late: ${before} -> ${await position()}, shown after ${took} ms`);

  // Going from stack to stack waits for its pictures the same way.
  await open(true);
  await watch();
  await hold("ArrowDown", 30);
  const stacks = await watched();
  console.log(`[hold] ↓ held, stack to stack, pictures ${slow} ms late: ${stacks.text}; stopped at ${stacks.passed.join(" ")}`);

  // Comparing, the pane in use is the one that waits; the other keeps its photo.
  await open(true);
  await page.keyboard.press("C");
  await page.keyboard.press("Shift+Tab");
  await page.waitForTimeout(600 + slow * 2);
  const names = () => page.locator(".slot-name span").allTextContents();
  const [left] = await names();
  await pass(`→ held in the second of two panes, pictures ${slow} ms late`, () => hold("ArrowRight", 12), 1);
  console.log(`[hold] the first pane kept its photo: ${(await names())[0] === left}`);
  await page.keyboard.press("Escape");

  // Marking with "go to the next photo" switched on turns the page at once: the next key is for the next photo.
  await page.waitForTimeout(600 + slow * 2);
  const marked = await position();
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("F");
    await page.waitForTimeout(50);
  }
  await page.waitForTimeout(300 + slow * 2);
  const moved = await position();
  const picks = [];
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(250 + slow);
    picks.push(await page.locator(".dock .pick.on").count());
  }
  console.log(`[hold] F five times 50 ms apart, pictures ${slow} ms late: ${marked} -> ${moved}; picked, going back over them: ${picks.join(" ")} (want 1 1 1 1 1)`);

  // A picture that cannot be had holds nothing up; one that never arrives holds the page for two seconds, not for ever.
  const lost = { how: "", url: "" };
  await page.route(/\/img\/screen/, (route) => {
    const url = route.request().url();
    if (lost.how && !lost.url) lost.url = url;
    if (url !== lost.url) return route.fallback();
    if (lost.how === "broken") return route.abort();
  });
  const lostName = () => decodeURIComponent(lost.url).match(/[^/\\]+(?=&v=)/)?.[0];
  await page.waitForTimeout(600 + slow * 2);
  lost.how = "broken";
  await watch();
  await hold("ArrowRight", 12);
  const broken = await watched();
  console.log(`[hold] → held past a picture that cannot be read (${lostName()}): ${broken.text}`);
  await page.waitForTimeout(600 + slow * 2);
  Object.assign(lost, { how: "stalled", url: "" });
  const from = await position();
  let start = Date.now();
  await hold("ArrowRight", 12);
  await page.waitForFunction((name) => document.querySelector(".viewer-title strong").textContent === name, lostName(), { timeout: 10000 });
  const waited = Date.now() - start;
  const stuck = await position();
  start = Date.now();
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction((was) => !document.querySelector(".viewer-title span").textContent.startsWith(`${was} `), stuck, { timeout: 10000 });
  console.log(`[hold] → held into a picture that never arrives (${lostName()}): ${from} to ${stuck}, turned to after ${waited} ms; pressed again there, the page turned after ${Date.now() - start} ms to ${await position()}`);
});
// Touch: pinch keeps the point between the fingers in place, never turns the page, and a flick glides.
await session("touch", phone, async (page, shot) => {
  await openLibrary(page);
  await page.locator(".cell").nth(1).tap();
  await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const view = () =>
    page.evaluate(() => {
      const m = new DOMMatrix(getComputedStyle(document.querySelector(".canvas")).transform);
      return { scale: m.a, tx: m.e, ty: m.f };
    });
  const title = () => page.locator(".viewer-title b, .viewer-title strong").first().textContent();
  const box = await page.locator(".pane").boundingBox();
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  const first = await title();
  const before = await view();
  // The image point under the midpoint of the fingers at the start.
  const anchor = [(cx - box.x - before.tx) / before.scale, (cy - box.y - before.ty) / before.scale];
  await touch("touchStart", [[cx - 30, cy], [cx + 30, cy]]);
  // Spread the fingers to 4x while dragging the pair 40 px right and 60 px down.
  for (let i = 1; i <= 12; i++) {
    const spread = 30 + (i / 12) * 90;
    const [mx, my] = [cx + (i / 12) * 40, cy + (i / 12) * 60];
    await touch("touchMove", [[mx - spread, my], [mx + spread, my]]);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(80);
  const pinched = await view();
  const where = [anchor[0] * pinched.scale + pinched.tx + box.x, anchor[1] * pinched.scale + pinched.ty + box.y];
  // Sideways the photo can always follow; up and down it stays centred until it is taller than the pane.
  console.log(`[touch] pinch x${(pinched.scale / before.scale).toFixed(2)}; anchor is ${(where[0] - (cx + 40)).toFixed(1)} px sideways and ${(where[1] - (cy + 60)).toFixed(1)} px vertically from the fingers' midpoint`);
  // Lifting the fingers after a pinch neither turns the page nor changes the zoom.
  await touch("touchEnd", []);
  await page.waitForTimeout(400);
  console.log(`[touch] after the pinch the photo is still ${first}: ${(await title()) === first}, zoom kept: ${((await view()).scale / before.scale).toFixed(2)}x`);
  await shot("pinched");
  // A flick keeps moving after the finger lifts.
  const start = await view();
  await touch("touchStart", [[cx, cy]]);
  for (let i = 1; i <= 6; i++) {
    await touch("touchMove", [[cx - i * 14, cy]]);
    await page.waitForTimeout(10);
  }
  await touch("touchEnd", []);
  const released = await view();
  await page.waitForTimeout(700);
  const settled = await view();
  console.log(`[touch] flick: dragged ${(released.tx - start.tx).toFixed(0)} px, glided a further ${(settled.tx - released.tx).toFixed(0)} px`);
  // Double tap returns to fit; double tap again goes to the focus-check zoom at the tapped point.
  await page.touchscreen.tap(cx, cy);
  await page.touchscreen.tap(cx, cy);
  await page.waitForTimeout(400);
  const fitted = await view();
  await page.touchscreen.tap(cx + 60, cy - 80);
  await page.touchscreen.tap(cx + 60, cy - 80);
  await page.waitForTimeout(400);
  const close = await view();
  console.log(`[touch] double tap: fit x${(fitted.scale / before.scale).toFixed(2)}, then x${(close.scale / before.scale).toFixed(2)} (1 image px = ${(close.scale * 2).toFixed(2)} device px)`);
  // Fitted again, a sideways swipe turns the page and a vertical one switches the look.
  await page.touchscreen.tap(cx, cy);
  await page.touchscreen.tap(cx, cy);
  await page.waitForTimeout(400);
  await touch("touchStart", [[cx + 80, cy]]);
  for (let i = 1; i <= 5; i++) await touch("touchMove", [[cx + 80 - i * 30, cy]]);
  await touch("touchEnd", []);
  await page.waitForTimeout(500);
  console.log(`[touch] swipe while fitted turns the page: ${(await title()) !== first}`);
});

// Crop is confirmed explicitly; guides and looks cycle with key combinations.
await session("crop", desktop, async (page, shot) => {
  await openLibrary(page);
  await page.locator(".cell", { has: page.locator(".cell-raw") }).first().dblclick();
  await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
  await page.locator('.dock [aria-label="裁剪预览"]').click();
  await page.getByRole("menuitem", { name: "1:1" }).click();
  await shot("editing");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  await shot("confirmed");
  for (let i = 0; i < 5; i++) await page.keyboard.press("G");
  await shot("golden-triangle");
  await page.keyboard.press("Alt+G");
  await shot("golden-triangle-rotated");
  await page.keyboard.press("Shift+G");
  await page.keyboard.press("Shift+G");
  await page.keyboard.press("Alt+G");
  await shot("spiral-rotated");
  await page.keyboard.press("Meta+D");
  await page.waitForTimeout(400);
  await page.locator(".tier.full.ready").waitFor({ timeout: 60000 });
  const look = await page.locator(".status-pill").textContent();
  console.log(`[crop] Cmd+D switched the look to: ${look}`);
  await shot("look-cycled");
  const keys = await page.evaluate(() => JSON.parse(localStorage.getItem("sift.settings")).keys);
  const used = Object.values(keys).filter(Boolean);
  console.log(`[crop] ${used.length} bindings, ${new Set(used).size} distinct`);
});

// The camera's level: shown over the photo with L and in the info panel, and the crop straightens
// to it in one click. The crop takes a ratio typed in, keeps it in its menu, and turns it on its side.
for (const [name, size] of [["level", desktop], ["level-phone", phone]]) {
  await session(name, size, async (page, shot) => {
    const mobile = name === "level-phone";
    await openLibrary(page);
    const cell = page.locator('.cell[data-id$="CZP_0299.NEF"]');
    await (mobile ? cell.tap() : cell.dblclick());
    await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
    if (!mobile) {
      const row = page.locator(".info-side div", { has: page.locator("small", { hasText: "水平仪" }) });
      console.log(`[${name}] info: ${await row.locator("span").textContent()}`);
      await page.keyboard.press("L");
    } else await page.locator('.dock [aria-label="水平仪"]').tap();
    await page.waitForTimeout(300);
    console.log(`[${name}] level drawn: ${await page.locator(".overlay .level").count()}, label ${await page.locator(".overlay .level text").textContent()}`);
    await shot("level");
    const click = (l) => (mobile ? l.tap() : l.click());
    await click(page.locator('.dock [aria-label="裁剪预览"]'));
    await click(page.getByRole("menuitem", { name: "原始比例" }));
    await click(page.locator(".crop-bar button", { hasText: "按水平仪" }));
    await page.waitForTimeout(300);
    const angle = page.locator(".crop-bar .num-field input");
    console.log(`[${name}] straightened to ${await angle.inputValue()}, level green: ${await page.locator(".overlay .level.flat").count()}`);
    await shot("straightened");
    // The angle typed in, past the slider's steps and range.
    await click(angle);
    await angle.fill("-2.35");
    await angle.press("Enter");
    await page.waitForTimeout(200);
    console.log(`[${name}] typed -2.35: field ${await angle.inputValue()}, slider ${await page.locator(".crop-bar input.slider").inputValue()}`);
    await click(angle);
    await angle.fill("99");
    await angle.press("Enter");
    console.log(`[${name}] typed 99: field ${await angle.inputValue()} (want 45)`);
    await click(page.locator(".crop-bar button", { hasText: "按水平仪" }));
    const field = page.locator(".crop-bar .ratio-field input");
    await click(field);
    await field.fill("65:24");
    await field.press("Enter");
    await page.waitForTimeout(300);
    // The rectangle's own size: its box on screen also takes in half the stroke on every side.
    const aspect = async () => {
      const f = page.locator(".overlay .crop-frame");
      return (Number(await f.getAttribute("width")) / Number(await f.getAttribute("height"))).toFixed(3);
    };
    console.log(`[${name}] typed 65:24: field ${await field.inputValue()}, crop aspect ${await aspect()} (want ${(65 / 24).toFixed(3)})`);
    await shot("ratio-typed");
    await click(page.locator('.crop-bar [aria-label="宽高互换"]'));
    await page.waitForTimeout(300);
    console.log(`[${name}] swapped: field ${await field.inputValue()}, crop aspect ${await aspect()} (want ${(24 / 65).toFixed(3)})`);
    await click(field);
    await field.fill("abc");
    await field.press("Enter");
    console.log(`[${name}] nonsense refused: ${await field.getAttribute("aria-invalid")}, still ${await field.inputValue()}`);
    await field.press("Escape");
    await click(page.locator('.dock [aria-label="裁剪预览"]'));
    const items = await page.getByRole("menuitem").allTextContents();
    console.log(`[${name}] menu: ${items.join(" | ")}`);
    await shot("menu");
    await click(page.getByRole("menuitem", { name: "自定义比例…" }));
    await page.waitForTimeout(200);
    console.log(`[${name}] custom ratio focuses the field: ${await page.evaluate(() => document.activeElement?.closest(".ratio-field") != null)}`);
    await page.keyboard.type("1.91");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    console.log(`[${name}] 1.91: field ${await field.inputValue()}, crop aspect ${await aspect()}`);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    console.log(`[${name}] confirmed, crop bar gone: ${(await page.locator(".crop-bar").count()) === 0}, saved ratios ${await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem("sift.settings")).cropRatios))}`);
    await shot("confirmed");
  });
}

// Dragging a crop on a straightened photo: a corner dragged out grows the crop up to the
// picture's edge and keeps it there however far the pointer goes, the crop slides along a
// slanted edge, and every drag keeps up with the pointer. Results printed.
await session("crop-drag", desktop, async (page, shot) => {
  await openLibrary(page);
  await page.locator(".cell").first().dblclick();
  await page.locator(".tier.full.ready, .tier.whole").first().waitFor({ timeout: 20000 });
  const frame = async () => {
    const svg = await page.locator(".overlay").first().boundingBox();
    const f = page.locator(".overlay .crop-frame");
    const [x, y, w, h] = await Promise.all(["x", "y", "width", "height"].map(async (a) => Number(await f.getAttribute(a))));
    return { x: svg.x + x, y: svg.y + y, w, h };
  };
  const fmt = (f) => `${f.x.toFixed(1)},${f.y.toFixed(1)} ${f.w.toFixed(1)}x${f.h.toFixed(1)}`;
  // Drags from one point to another in steps, noting the frame after each and how long the moves took.
  const drag = async (x0, y0, x1, y1, steps = 40) => {
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    const seen = [];
    const t0 = Date.now();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
      seen.push(await frame());
    }
    const ms = Date.now() - t0;
    await page.mouse.up();
    // Where it was left: drawn frames trail the pointer by up to a frame while the drag lasts.
    seen.push(await frame());
    return { seen, ms };
  };
  const start = async (ratio, angle) => {
    if (await page.locator(".crop-bar").count()) await page.keyboard.press("Escape");
    await page.locator('.dock [aria-label="裁剪预览"]').click();
    await page.getByRole("menuitem", { name: ratio }).click();
    const field = page.locator(".crop-bar .num-field input");
    await field.click();
    await field.fill(String(angle));
    await field.press("Enter");
    await page.waitForTimeout(200);
  };
  for (const [ratio, angle] of [["自由", 8], ["原始比例", 8], ["1:1", -12]]) {
    await start(ratio, angle);
    const first = await frame();
    // Shrink from the bottom right corner, then drag it back out far past the picture.
    const se = await drag(first.x + first.w, first.y + first.h, first.x + first.w - first.w * 0.4, first.y + first.h - first.h * 0.4, 10);
    const small = se.seen.at(-1);
    const grow = await drag(small.x + small.w, small.y + small.h, small.x + small.w + 600, small.y + small.h + 500);
    const widths = grow.seen.map((f) => f.w);
    const peak = Math.max(...widths);
    const end = widths.at(-1);
    const shrankBack = widths.some((w, i) => i > 0 && w < widths[i - 1] - 0.5);
    console.log(`[crop-drag] ${ratio} ${angle}°: start ${fmt(first)}, shrunk ${fmt(small)}, grown to ${fmt(grow.seen.at(-1))} (peak width ${peak.toFixed(1)}, end ${end.toFixed(1)}, ever shrank while dragging out: ${shrankBack})`);
    // Shrink, push the crop up against the edge, then pull its top right corner out sideways (and a
    // little up). The top, as the crop bar covers the bottom of the photo.
    const third = await frame();
    await drag(third.x + third.w, third.y + third.h, third.x + third.w * 0.6, third.y + third.h * 0.6, 10);
    const high = await frame();
    await drag(high.x + high.w / 2, high.y + high.h / 2, high.x + high.w / 2, high.y + high.h / 2 - 800, 20);
    const resting = await frame();
    const sideways = await drag(resting.x + resting.w, resting.y, resting.x + resting.w + 300, resting.y - 40, 30);
    const after = sideways.seen.at(-1);
    console.log(`[crop-drag] ${ratio} against the top edge ${fmt(resting)}, corner pulled right: ${fmt(after)} (grew ${(after.w - resting.w).toFixed(1)} px, bottom left corner kept: ${Math.abs(after.x - resting.x) < 0.5 && Math.abs(after.y + after.h - resting.y - resting.h) < 0.5})`);
    // Shrink again, then move the crop each way and toward a corner far past the picture.
    const again = await frame();
    await drag(again.x + again.w, again.y + again.h, again.x + again.w * 0.6, again.y + again.h * 0.6, 10);
    for (const [label, dx, dy] of [["left", -150, 0], ["right", 300, 0], ["up", 0, -150], ["down", 0, 300], ["far top-left", -900, -700], ["far bottom-right", 1400, 1000]]) {
      const before = await frame();
      const cx = before.x + before.w / 2;
      const cy = before.y + before.h / 2;
      const moved = await drag(cx, cy, cx + dx, cy + dy, 30);
      const after = moved.seen.at(-1);
      console.log(`[crop-drag] ${ratio} move ${label}: ${(after.x - before.x).toFixed(1)},${(after.y - before.y).toFixed(1)} (size kept: ${Math.abs(after.w - before.w) < 0.5 && Math.abs(after.h - before.h) < 0.5}), ${(moved.ms / 30).toFixed(1)} ms a move`);
    }
    await shot(`${ratio === "自由" ? "free" : ratio === "原始比例" ? "original" : "square"}`);
  }
});
// Settings saved with the old defaults move to the new ones, and what the user chose stays: here
// pick on K, and the look wall on G, which the guides get by default now (so they are left without a key).
// The digit 0 clears a rating and nothing else; the letter O (version 2's "original") is unassigned.
await session("keys", desktop, async (page) => {
  const OLD = { prev: "A", next: "D", stackPrev: "ArrowUp", stackNext: "ArrowDown", pick: "K", reject: "X", unflag: "U", rate0: "0", af: "F", original: "N", wall: "G", clipping: "H", guides: "Alt+D", info: "I", side: "Tab", link: "L" };
  await page.addInitScript((keys) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, keysVersion: 9, keys }));
  }, OLD);
  await page.reload();
  await openLibrary(page);
  await page.locator(".cell", { has: page.locator(".cell-raw") }).first().dblclick();
  await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
  const state = async () => ({
    stars: await page.locator(".dock .stars button.on").count(),
    look: (await page.locator(".status-pill").count()) ? await page.locator(".status-pill").textContent() : "",
    picked: await page.locator(".dock .pick.on").count(),
    af: await page.locator('.dock [aria-label="对焦点"]').getAttribute("aria-pressed"),
    info: await page.locator(".info-side").count(),
  });
  const after = async (key, wait = 300) => {
    await page.keyboard.press(key);
    await page.waitForTimeout(wait);
    return JSON.stringify(await state());
  };
  console.log(`[keys] start: ${JSON.stringify(await state())}`);
  console.log(`[keys] 3: ${await after("3")}`);
  console.log(`[keys] letter O (nothing): ${await after("O")}`);
  console.log(`[keys] digit 0 (no stars): ${await after("0")}`);
  console.log(`[keys] V (original): ${await after("V", 600)}`);
  await page.keyboard.press("V");
  console.log(`[keys] K (the user's pick): ${await after("K")}`);
  await page.keyboard.press("K");
  console.log(`[keys] F (old af, new pick, both taken: nothing): ${await after("F")}`);
  console.log(`[keys] Q (focus points off): ${await after("Q")}`);
  await page.keyboard.press("Q");
  console.log(`[keys] Tab (info off): ${await after("Tab")}`);
  await page.keyboard.press("Tab");
  console.log(`[keys] G (the user's look wall): ${(await page.keyboard.press("G"), await page.waitForTimeout(300), await page.locator(".look-wall").count())} wall`);
  await page.keyboard.press("Escape");
  const keys = await page.evaluate(() => JSON.parse(localStorage.getItem("sift.settings")).keys);
  const used = Object.values(keys).filter(Boolean);
  console.log(`[keys] migrated: pick=${keys.pick} af=${keys.af} original=${keys.original} wall=${keys.wall} guides=${JSON.stringify(keys.guides)} info=${keys.info} side=${keys.side} stackPrev=${keys.stackPrev} rate0=${keys.rate0}; ${used.length} bindings, ${new Set(used).size} distinct`);
  // ↑ and ↓ still go through a burst with nothing on them.
  console.log(`[keys] ArrowDown unbound: ${!Object.values(keys).includes("ArrowDown")}`);
});

// The ~ key shows the keyboard map on any screen and hides it again; hovering a control names its key.
for (const [name, size, lang] of [["help", desktop, "zh-CN"], ["help-small", { width: 1024, height: 640 }, "zh-CN"], ["help-en", desktop, "en-US"], ["help-windows", { ...desktop, platform: "windows" }, "zh-CN"]]) {
  await session(name, { ...size, lang }, async (page, shot) => {
    const open = async () => {
      await page.waitForTimeout(300);
      return page.locator(".keys-overlay").count();
    };
    if (name === "help-windows") {
      await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "platform", { get: () => "Win32" }));
      await page.reload();
    }
    await page.locator(".welcome button.primary").waitFor();
    await page.keyboard.press("Backquote");
    const onWelcome = await open();
    await page.keyboard.press("Backquote");
    const closed = await open();
    await openLibrary(page);
    await page.keyboard.press("Backquote");
    const inGrid = await open();
    const fits = await page.locator(".keys-overlay").evaluate((el) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth);
    const clipped = await page.locator(".keys-overlay .cap").evaluateAll((caps) =>
      caps.flatMap((cap) => {
        const spans = [...cap.querySelectorAll("span")];
        const glyph = cap.querySelector("b").getBoundingClientRect();
        const cut = spans.filter((s) => s.scrollHeight > s.clientHeight + 1 || s.scrollWidth > s.clientWidth + 1).map((s) => s.textContent);
        // The names stack up from the bottom and must stay clear of the key's own letter.
        const top = spans.length ? spans[0].getBoundingClientRect().top : Infinity;
        return [...cut, ...(spans.length && top < glyph.bottom - 1 && !cap.classList.contains("arrow") ? [`over the letter: ${spans.map((s) => s.textContent).join(" | ")}`] : [])];
      }),
    );
    await shot("map-grid");
    await page.keyboard.press("Escape");
    await page.locator(".cell").first().dblclick();
    await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
    await page.keyboard.press("Shift+Backquote");
    const inViewer = await open();
    await shot("map-viewer");
    await page.keyboard.press("Backquote");
    console.log(`[${name}] welcome: ${onWelcome}, toggled off: ${closed === 0}, grid: ${inGrid}, fits without scrolling: ${fits}, cut-off labels: ${JSON.stringify(clipped)}, viewer (with Shift): ${inViewer}, viewer still open: ${await page.locator(".viewer").count()}`);
    for (const label of ["选中", "Pick", "删除", "Delete", "返回", "Back"]) {
      const button = page.locator(`.viewer [aria-label="${label}"]`).first();
      if (!(await button.count())) continue;
      await button.hover();
      await page.locator(".tip").waitFor({ timeout: 2000 });
      console.log(`[${name}] hover "${label}": "${await page.locator(".tip").innerText()}"`.replace(/\n/g, " "));
    }
    await page.locator(".viewer .stars button").nth(2).hover();
    await page.waitForTimeout(500);
    console.log(`[${name}] hover the third star: "${(await page.locator(".tip").innerText()).replace(/\n/g, " ")}"`);
    await page.locator('.dock [aria-label="对焦点"], .dock [aria-label="Focus points"]').first().hover();
    await page.waitForTimeout(500);
    await shot("tooltip");
  });
}

// Progress survives a restart: flags, filter position and the open photo come back.
await session("resume", desktop, async (page, shot) => {
  await openLibrary(page);
  await page.locator(".cell").nth(2).dblclick();
  await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
  await page.keyboard.press("F");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("4");
  await page.waitForTimeout(600);
  await page.reload();
  await page.locator(".viewer .tier.full.ready").waitFor({ timeout: 20000 });
  await shot("after-restart");
  const title = await page.locator(".viewer-title strong").textContent();
  await page.keyboard.press("Escape");
  const picked = await page.locator(".cell-flag.pick").count();
  console.log(`[resume] reopened on ${title}, ${picked} pick restored`);
});

// Read-only walk through a real folder: never rates, so no file is modified.
await session("browse", desktop, async (page, shot) => {
  const t0 = Date.now();
  await page.locator(".welcome button.primary").click();
  await page.locator(".cell img").first().waitFor();
  const count = await page.locator(".toolbar-title > span").textContent();
  await page.waitForFunction(() => [...document.querySelectorAll(".cell img")].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 60000 });
  console.log(`[browse] ${count}; first screen of thumbnails after ${Date.now() - t0} ms`);
  await shot("library");
  const total = parseInt(count, 10) || 0;
  const start = Math.min(7, Math.max(0, total - 2));
  await page.locator(".cell").nth(start).dblclick();
  await page.locator(".tier.full.ready").waitFor({ timeout: 30000 });
  await shot("viewer");
  const steps = [];
  // Stop at the last photo: small folders have fewer than 12 to step through.
  for (let i = 0; i < Math.min(12, total - start - 1); i++) {
    const before = await page.locator(".viewer-title strong").textContent();
    const t = Date.now();
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction((b) => document.querySelector(".viewer-title strong")?.textContent !== b && document.querySelector(".tier.full.ready")?.naturalWidth > 0, before, { timeout: 30000 });
    steps.push(Date.now() - t);
  }
  console.log(`[browse] full-resolution ready after stepping: ${steps.join(", ")} ms`);
  await shot("viewer-later");
  await page.keyboard.press("Escape");
  await page.locator(".grid-scroller").evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.waitForFunction(() => [...document.querySelectorAll(".cell img")].every((i) => i.complete), null, { timeout: 60000 });
  await shot("library-end");
});

await session("light", { ...desktop, scheme: "light", lang: "en-US", platform: "windows" }, async (page, shot) => {
  await shot("welcome");
  await openLibrary(page);
  await page.locator(".cell").nth(2).click();
  await page.keyboard.press("5");
  await shot("library");
  await page.locator('[aria-label="More"]').click();
  await page.getByRole("menuitem", { name: "File actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Find RAW" }).click();
  await shot("find-raw");
});


await session("phone", phone, async (page, shot) => {
  await shot("welcome");
  await openLibrary(page);
  await shot("library");
  await page.locator(".cell").first().tap();
  await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
  await shot("viewer");
  await page.locator('[aria-label="信息"]').tap();
  await shot("viewer-info");
  await page.locator('[aria-label="信息"]').tap();
  await page.locator('.viewer [aria-label="返回"]').tap();
  await page.locator('[aria-label="导出"]').tap();
  await page.locator(".frame-preview img").waitFor({ timeout: 20000 });
  await shot("export");
});

await session("tablet", { width: 1024, height: 768, mobile: true, platform: "ios", scheme: "light" }, async (page, shot) => {
  await openLibrary(page);
  await shot("library");
  await page.locator(".cell").nth(4).tap();
  await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
  await shot("viewer");
});

await session("compare", desktop, async (page, shot) => {
  await openLibrary(page);
  const names = () => page.locator(".slot-name span").allTextContents();
  // The first frame identifies a folded burst even when a later pick supplies the thumbnail.
  const cellOf = (name) => page.locator(`.cell[data-id*=${JSON.stringify(name)}]`).first();
  await cellOf(process.env.BURST ?? "pied-kingfisher-0").dblclick();
  await page.locator(".tier.full.ready").first().waitFor({ timeout: 30000 });
  await page.keyboard.press("C");
  console.log(`[compare] C: ${JSON.stringify(await names())} (want the photo and the next)`);
  await page.locator(".slot-name").nth(1).click();
  const option = page.locator(".compare-picker button").nth(Number(process.env.PICK ?? 0));
  const picked = await option.getAttribute("aria-label");
  await shot("picker");
  await option.click();
  console.log(`[compare] picker put ${picked} in pane 2: ${JSON.stringify(await names())}, picker open: ${await page.locator(".compare-picker").count()}`);
  await page.locator(".pane-count button", { hasText: "4" }).click();
  await page.locator(".slot").nth(3).locator(".tier.full.ready").waitFor({ timeout: 30000 });
  const before = await names();
  console.log(`[compare] 4 panes: ${JSON.stringify(before)}`);
  await shot("four");
  await page.keyboard.press("Z");
  await page.waitForTimeout(300);
  console.log(`[compare] Z with linked zoom: ${await page.locator(".pane.zoomed").count()} of 4 panes zoomed (want 4)`);
  await page.keyboard.press("Z");
  await page.waitForTimeout(300);
  await page.locator(".slot").nth(2).locator(".slot-step").nth(1).click();
  const after = await names();
  console.log(`[compare] next in pane 3 only: changed ${after.map((n, i) => n !== before[i]).join(",")} (want false,false,true,false)`);
  console.log(`[compare] active after its arrow: ${await page.locator(".slot-bar.active .slot-number").textContent()} (want 3)`);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("3");
  console.log(`[compare] Shift+Tab then 3: pane ${await page.locator(".slot-bar.active .slot-number").textContent()} has ${await page.locator(".slot-bar.active .slot-stars").textContent().catch(() => "none")} (want 4, ★3)`);
  await page.keyboard.press("ArrowRight");
  console.log(`[compare] → moves pane 4 only: ${JSON.stringify(await names())}`);
  await page.locator(".slot-bar").first().locator(".slot-number").click();
  const frames = page.locator(".stack-strip-frames button");
  if (await frames.count()) {
    console.log(`[compare] strip marks: ${JSON.stringify(await page.locator(".stack-strip-frames i.slot-mark").allTextContents())}`);
    const last = frames.last();
    const title = await last.getAttribute("aria-label");
    await last.click();
    console.log(`[compare] last burst frame ${title} into pane 1: ${(await names())[0]}`);
    await shot("burst");
  } else console.log("[compare] no burst strip on pane 1");
  await page.keyboard.press("Shift+C");
  console.log(`[compare] Shift+C from 4: ${await page.locator(".slot").count()} panes (want 2)`);
  await page.keyboard.press("Shift+C");
  console.log(`[compare] Shift+C again: ${await page.locator(".slot").count()} panes (want 3)`);
  await page.locator(".slot").nth(2).locator(".slot-number").click();
  const third = (await names())[2];
  await page.keyboard.press("Escape");
  console.log(`[compare] Escape leaves on pane 3's photo: ${await page.locator(".viewer-title strong").textContent()} (want ${third}), panes ${await page.locator(".slot").count()}`);
  await page.keyboard.press("Escape");
  await page.locator(".viewer").waitFor({ state: "detached" });
  await page.locator(".cell").nth(1).click();
  await page.locator(".cell").nth(4).click({ modifiers: ["ControlOrMeta"] });
  await page.locator(".cell").nth(6).click({ modifiers: ["ControlOrMeta"] });
  await page.locator('.selection-bar [aria-label="对比所选"]').click();
  await page.locator(".slot").nth(2).locator(".tier.full.ready").waitFor({ timeout: 30000 });
  console.log(`[compare] from the grid selection: ${JSON.stringify(await names())}`);
  await shot("from-grid");
});

await session("burst-pick", desktop, async (page, shot) => {
  await openLibrary(page);
  await page.locator(".cell").first().dblclick();
  await page.locator(".tier.full.ready").first().waitFor({ timeout: 30000 });
  const frames = page.locator(".stack-strip-frames button");
  await frames.first().waitFor({ timeout: 10000 });
  const count = await frames.count();
  const picked = () => page.locator(".stack-strip-frames button.picked").count();
  console.log(`[burst-pick] burst of ${count}`);
  const on = await page.evaluate(() => [...document.querySelectorAll(".stack-strip-frames button")].findIndex((b) => b.getAttribute("aria-current") === "true"));
  // Mod-click with nothing picked takes the frame on screen and the one clicked.
  await frames.nth(on === 1 ? 2 : 1).click({ modifiers: ["ControlOrMeta"] });
  console.log(`[burst-pick] Mod-click: ${await picked()} picked (want 2), label ${await page.locator(".stack-strip-picked").textContent()}`);
  // Shift-click takes the run from the frame on screen.
  await frames.nth(on < count / 2 ? count - 1 : 0).click({ modifiers: ["Shift"] });
  console.log(`[burst-pick] Shift-click to the last: ${await picked()} picked (want ${count})`);
  await page.locator(".stack-strip-picked .icon-button").click();
  await page.locator(".stack-strip .button", { hasText: "全选" }).click();
  console.log(`[burst-pick] select all: ${await picked()} picked (want ${count})`);
  await shot("all-picked");

  // Edits made in the viewer go to every picked frame.
  await page.locator('.dock [aria-label="向右旋转 90°"]').click();
  await page.waitForTimeout(200);
  console.log(`[burst-pick] turned frames after one turn: ${await page.locator(".stack-strip-frames button.turned").count()} (want ${count})`);
  await page.locator('.dock [aria-label="RAW 曝光"]').click();
  await page.locator(".ev-bar input[type=range]").fill("1");
  await page.waitForTimeout(500);
  await frames.nth(count - 1).click();
  await page.waitForTimeout(300);
  console.log(`[burst-pick] last frame after +1 EV on the first: ${await page.locator(".dock-pill-label").textContent().catch(() => "none")} (want +1.0 EV), still ${await picked()} picked`);
  await page.keyboard.press("Escape");
  await shot("edited");

  // The Live Photo editor starts on the picked frames and offers to develop them from RAW.
  await page.locator(".stack-strip-action", { hasText: "实况照片" }).click();
  await page.locator(".live-editor").waitFor();
  console.log(`[burst-pick] live editor: ${await page.locator(".live-length").textContent()}, source choice ${await page.locator(".live-editor .segmented", { hasText: "RAW" }).count()} (want 1)`);
  await shot("live");
  await page.locator(".live-editor button.primary").click();
  await page.locator(".live-editor").waitFor({ state: "detached", timeout: 120000 });
  console.log(`[burst-pick] saved: ${await page.locator(".toast").first().textContent().catch(() => "no toast")}`);

  // Mod-click takes one out; a plain click on a frame that is not picked lets them all go.
  await page.locator(".stack-strip-frames button").first().waitFor({ timeout: 20000 });
  await page.locator(".stack-strip .button", { hasText: "全选" }).click().catch(() => {});
  await frames.nth(1).click({ modifiers: ["ControlOrMeta"] });
  console.log(`[burst-pick] Mod-click a picked frame: ${await picked()} picked (want ${count - 1})`);
  await frames.nth(1).click();
  console.log(`[burst-pick] plain click on it: ${await picked()} picked (want 0)`);
  // Afterwards an edit is the frame's own again.
  await page.locator('.dock [aria-label="向右旋转 90°"]').click();
  await page.waitForTimeout(200);
  console.log(`[burst-pick] one turn more on one frame: ${await page.locator(".stack-strip-frames button.quarter").count()} frames a quarter turned (want ${count - 1})`);
});
// Tone curves (run on a folder with a NEF, other RAW files and a JPEG; NEF by the SDK when the bridge has it):
// a point dragged shows at once on a quick copy, the render follows, and the curve is kept.
await session("curve", desktop, async (page, shot) => {
  await openLibrary(page);
  const cells = await page.locator(".cell").count();
  for (let i = 0; i < cells; i++) {
    await page.locator(".cell").nth(i).dblclick();
    await page.locator(".tier.full.ready").first().waitFor({ timeout: 30000 });
    const name = await page.evaluate(() => document.querySelector(".viewer .tier.full.ready")?.getAttribute("src")?.match(/p=([^&]+)/)?.[1]);
    const file = decodeURIComponent(name ?? "").split("/").pop();
    await page.locator('.dock [aria-label="曲线"]').click();
    const editor = page.locator(".curve-editor");
    await editor.waitFor();
    const box = await editor.boundingBox();
    // The editor's square sits 6 of 267 units in from each side.
    const at = (x, y) => [box.x + ((x + 6) / 267) * box.width, box.y + ((255 + 6 - y) / 267) * box.height];
    const [sx, sy] = at(64, 64);
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    const started = Date.now();
    const [tx, ty] = at(64, 30);
    await page.mouse.move(tx, ty, { steps: 6 });
    await page.locator("canvas.tier.full.ready").waitFor({ timeout: 10000 }).catch(() => {});
    const preview = (await page.locator("canvas.tier.full.ready").count()) ? `${Date.now() - started} ms` : "none";
    await shot(`${i}-dragging`);
    await page.mouse.up();
    const committed = Date.now();
    await page.waitForFunction(() => [...document.querySelectorAll("img.tier.full.ready")].some((img) => /[?&]c=/.test(img.getAttribute("src") ?? "")), null, { timeout: 60000 }).catch(() => {});
    const rendered = await page.evaluate(() => [...document.querySelectorAll("img.tier.full.ready")].map((img) => img.getAttribute("src")).find((s) => /[?&]c=/.test(s ?? "")));
    console.log(`[curve] ${file}: preview ${preview}, render ${rendered ? `${Date.now() - committed} ms` : "none"} (${decodeURIComponent(rendered ?? "").replace(/^.*\/img\//, "").replace(/p=[^&]*&/, "")}), canvas left ${await page.locator("canvas.tier").count()}, pill "${await page.locator(".status-pill").textContent().catch(() => "")}"`);
    await shot(`${i}-rendered`);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.locator(".viewer").waitFor({ state: "detached" });
  }
  // Kept with the folder's progress, and on the next visit shown from the start.
  await page.reload();
  await page.locator(".cell img").first().waitFor({ timeout: 20000 });
  await page.locator(".cell").first().dblclick();
  await page.waitForFunction(() => [...document.querySelectorAll("img.tier.full.ready")].some((img) => /[?&]c=/.test(img.getAttribute("src") ?? "")), null, { timeout: 60000 }).catch(() => {});
  console.log(`[curve] after a reload: curve button on ${await page.locator('.dock [aria-label="曲线"].on').count()} (want 1), pill "${await page.locator(".status-pill").textContent().catch(() => "")}"`);
  await shot("reloaded");
});
await session("compare-phone", phone, async (page, shot) => {
  await openLibrary(page);
  await page.locator(".cell").nth(2).tap();
  await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
  await page.locator('.dock [aria-label="对比"]').tap();
  const boxes = await page.locator(".slot").evaluateAll((els) => els.map((e) => [Math.round(e.getBoundingClientRect().x), Math.round(e.getBoundingClientRect().y)]));
  console.log(`[compare-phone] pane positions: ${JSON.stringify(boxes)} (want one above the other)`);
  const clipped = await page.locator(".dock-capsule button").evaluateAll((buttons) =>
    buttons.filter((b) => {
      const r = b.getBoundingClientRect();
      return r.left < 0 || r.right > innerWidth || !b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }).map((b) => b.getAttribute("aria-label") || b.textContent),
  );
  if (clipped.length) throw Error(`Unreachable compare controls: ${clipped.join(", ")}`);
  await shot("two");
  await page.locator(".pane-count button", { hasText: "4" }).tap();
  await page.waitForFunction(() => {
    const slots = [...document.querySelectorAll(".slot")];
    return slots.length === 4 && slots.every((slot) => [...slot.querySelectorAll("img.tier")].some((img) => img.complete && img.naturalWidth));
  });
  console.log("[compare-phone] four panes loaded after tapping 4");
  await shot("four");
});

// The updater exists in official builds only; the bridge shim plays its part
// (see src/dev/mock.ts). With automatic updates, the default, a new release is
// downloaded first and offered once it is ready: restart, later, skip, as printed.
const openSettings = async (page, about = "关于", more = "更多", settings = "设置") => {
  await page.locator(`[aria-label="${more}"]`).click();
  await page.getByRole("menuitem", { name: settings }).click();
  await page.locator(".settings-nav").getByRole("tab", { name: about }).click();
};

await session("update", { ...desktop, query: "&update=0.4.1" }, async (page, shot) => {
  const dialog = page.locator('.sheet[aria-label="发现新版本"]');
  const t0 = Date.now();
  await dialog.waitFor({ timeout: 15000 });
  const restart = await dialog.getByRole("button", { name: "立即重启" }).count();
  console.log(`[update] offered ${((Date.now() - t0) / 1000).toFixed(1)} s after launch, downloaded: ${restart} (want 1); ${(await dialog.locator(".update-versions").textContent()).trim()}; releases: ${await dialog.locator(".release h4").allTextContents()}`);
  await shot("ready");
  await dialog.getByRole("button", { name: "以后再说" }).click();
  console.log(`[update] later: dialog ${await dialog.count()} (want 0)`);
  await openLibrary(page);
  await openSettings(page);
  const row = page.locator(".sheet .row", { hasText: "Sift " }).first();
  console.log(`[update] in Settings: ${await row.locator("small").textContent()}`);
  await shot("settings-ready");
  await row.getByRole("button", { name: "查看" }).click();
  await dialog.getByRole("button", { name: "跳过这个版本" }).click();
  // Every load starts from fresh settings (see `session`), so the saved ones are put back.
  const saved = await page.evaluate(() => localStorage.getItem("sift.settings"));
  const skipped = JSON.parse(saved).skippedUpdate;
  await page.addInitScript((settings) => localStorage.setItem("sift.settings", settings), saved);
  await page.reload();
  await page.locator(".cell img").first().waitFor();
  await page.waitForTimeout(6000);
  console.log(`[update] skipped ${skipped}; dialog after the next launch: ${await dialog.count()} (want 0)`);
  await openSettings(page);
  console.log(`[update] in Settings then: ${await row.locator("small").textContent()}`);
  await row.getByRole("button", { name: "查看" }).click();
  console.log(`[update] a skipped release can still be opened from Settings: ${await dialog.count()}, to download: ${await dialog.getByRole("button", { name: "更新并重启" }).count()}`);
});

// Automatic updates off: checked by hand, downloaded when asked, which can go on
// in the background or be cancelled.
await session("update-manual", { ...desktop, query: "&update=0.4.1&install=stall", settings: { checkUpdates: false } }, async (page, shot) => {
  const dialog = page.locator('.sheet[aria-label="发现新版本"]');
  await openLibrary(page);
  await page.waitForTimeout(4500);
  console.log(`[update-manual] dialog at launch: ${await dialog.count()} (want 0)`);
  await openSettings(page);
  await page.getByRole("button", { name: "检查更新" }).click();
  await dialog.waitFor();
  console.log(`[update-manual] offered: ${(await dialog.locator(".update-versions").textContent()).trim()}`);
  await shot("offer");
  await dialog.getByRole("button", { name: "更新并重启" }).click();
  await dialog.locator(".progress small", { hasText: "2.8 / 7.1 MB" }).waitFor();
  await shot("downloading");
  await page.keyboard.press("Escape");
  console.log(`[update-manual] closed while downloading: dialog ${await dialog.count()} (want 0)`);
  const row = page.locator(".sheet .row", { hasText: "Sift " }).first();
  if (!(await row.count())) await openSettings(page);
  console.log(`[update-manual] in Settings: ${await row.locator("small").textContent()}`);
  await row.getByRole("button", { name: "查看" }).click();
  await dialog.getByRole("button", { name: "取消" }).click();
  await dialog.getByRole("button", { name: "更新并重启" }).waitFor();
  console.log(`[update-manual] cancelled: offered again`);
});

await session("update-install", { ...desktop, query: "&update=0.4.1" }, async (page, shot) => {
  const dialog = page.locator('.sheet[aria-label="发现新版本"]');
  await dialog.waitFor({ timeout: 15000 });
  await dialog.getByRole("button", { name: "立即重启" }).click();
  await dialog.locator(".progress small", { hasText: "正在安装" }).waitFor();
  console.log(`[update-install] installing: buttons left ${await dialog.locator("footer button").count()} (want 0)`);
  await shot("installing");
});

await session("update-en", { ...desktop, scheme: "light", lang: "en-US", platform: "windows", query: "&update=0.4.1&install=fail&delta=none", settings: { checkUpdates: false } }, async (page, shot) => {
  const dialog = page.locator('.sheet[aria-label="Update available"]');
  await openLibrary(page);
  await openSettings(page, "About", "More", "Settings");
  await page.getByRole("button", { name: "Check now" }).click();
  await dialog.waitFor();
  await shot("offer");
  await dialog.getByRole("button", { name: "Update and restart" }).click();
  await dialog.locator(".note.bad").waitFor();
  console.log(`[update-en] failed: ${(await dialog.locator(".note.bad").textContent()).slice(0, 90)}`);
  await shot("failed");
  await dialog.getByRole("button", { name: "Close" }).last().click();
  await openSettings(page, "About", "More", "Settings");
  await shot("settings");
});

// Every release so far, from Settings.
await session("changelog", { ...desktop }, async (page, shot) => {
  await openLibrary(page);
  await openSettings(page);
  await page.locator(".sheet .row", { hasText: "更新日志" }).getByRole("button", { name: "查看" }).click();
  const sheet = page.locator('.sheet[aria-label="更新日志"]');
  await sheet.waitFor();
  const versions = await sheet.locator(".release h4").allTextContents();
  console.log(`[changelog] ${versions.length} releases, from ${versions[0]} to ${versions.at(-1)}`);
  await shot("changelog");
  await page.keyboard.press("Escape");
  console.log(`[changelog] closed: back in Settings ${await page.locator(".settings-nav").count()} (want 1)`);
});
// Nothing newer, a failing check, a build that does not update itself, a phone.
for (const [name, query, view] of [
  ["update-none", "&update=none", desktop],
  ["update-fail", "&update=fail", desktop],
  ["update-off", "", desktop],
  ["update-phone", "&update=0.4.1", phone],
]) {
  await session(name, { ...view, query }, async (page, shot) => {
    await openLibrary(page);
    await page.waitForTimeout(4500);
    const prompted = await page.locator(".sheet").count();
    await page.locator('[aria-label="更多"]').click();
    await page.getByRole("menuitem", { name: "设置" }).click();
    await page.locator(".settings-nav").getByRole("tab", { name: "关于" }).click();
    const section = page.locator(".sheet h4", { hasText: "软件更新" });
    const shown = await section.count();
    let result = "";
    if (shown) {
      await section.scrollIntoViewIfNeeded();
      await page.getByRole("button", { name: "检查更新" }).click();
      await page.waitForTimeout(900);
      result = (await page.locator(".sheet .row", { hasText: "Sift " }).first().locator("small").textContent()) ?? "";
      await shot("settings");
    }
    console.log(`[${name}] prompt at launch: ${prompted}, section in Settings: ${shown}, check now: ${result || "-"}`);
  });
}
// Photos in folders inside the opened one, and a folder whose photos come and
// go while it is open. The session builds its own folder from the first JPEGs
// of the one given:
//   <tmp>/day 1/{a,b,c}   <tmp>/day 2/{d,e, a again}   <tmp>/day 2/more/{f}
// First as a folder tree, then flat.
if (!only || only.includes("folders")) {
  const jpegs = readdirSync(folder).filter((f) => /\.jpe?g$/i.test(f)).sort();
  if (jpegs.length < 10) console.log("[folders] skipped: needs a folder with 10 JPEGs");
  else {
    const root = join(tmpdir(), `sift-folders-${process.pid}`);
    rmSync(root, { recursive: true, force: true });
    const put = (n, to) => (mkdirSync(dirname(join(root, to)), { recursive: true }), copyFileSync(join(folder, jpegs[n]), join(root, to)));
    [[0, "day 1/a.jpg"], [1, "day 1/b.jpg"], [2, "day 1/c.jpg"], [3, "day 2/d.jpg"], [4, "day 2/e.jpg"], [6, "day 2/a.jpg"], [5, "day 2/more/f.jpg"]].forEach(([n, to]) => put(n, to));
    // Photos, not cells: frames shot in one burst fold into one cell.
    const photos = async (page) => Number((await page.locator(".toolbar-title > span").textContent()).match(/(\d+) 张/)?.[1] ?? -1);
    const until = async (page, want) => {
      const t0 = Date.now();
      while ((await photos(page)) !== want && Date.now() - t0 < 9000) await page.waitForTimeout(200);
      return `${await photos(page)} after ${((Date.now() - t0) / 1000).toFixed(1)} s`;
    };
    const toast = async (page) => ((await page.locator(".toast").count()) ? await page.locator(".toast").textContent() : "(none)");
    // The samples may carry flags of their own, so the flags given are read from the folders' files.
    const flagged = () =>
      JSON.stringify(
        Object.fromEntries(
          ["", "day 1", "day 2"].flatMap((dir) => {
            try {
              return [[dir || ".", JSON.parse(readFileSync(join(root, dir, ".sift.json"), "utf8")).flags ?? {}]];
            } catch {
              return [];
            }
          }),
        ),
      );
    const crumbs = async (page) => page.locator(".toolbar-title strong").innerText();
    const cards = (page) => page.locator(".folder-card").evaluateAll((els) => els.map((e) => e.innerText.replace(/\s*\n\s*/g, " ")));
    const tree = (page) => page.locator(".sb-tree-row").evaluateAll((rows) => rows.map((r) => `${"  ".repeat(Number(r.style.getPropertyValue("--depth")))}${r.innerText.replace(/\s+/g, " ")}${r.querySelector(".sb-item.on") ? " *" : ""}`));
    await session("folders", { ...desktop, pick: root }, async (page, shot) => {
      await page.locator(".welcome button.primary").click();
      await page.locator(".folder-card").first().waitFor();
      console.log(`[folders] a folder with no photos of its own: ${await photos(page)} photos (want 0), folders ${JSON.stringify(await cards(page))} (want day 1 and day 2), toast "${await toast(page)}"`);
      console.log(`[folders] sidebar: ${JSON.stringify(await tree(page))}`);
      await shot("top");
      await page.locator(".folder-card", { hasText: "day 1" }).click();
      console.log(`[folders] day 1: ${await until(page, 3)} (want 3), "${await crumbs(page)}"`);
      await page.locator(".cell").nth(0).click();
      await page.keyboard.press("X");
      await page.waitForTimeout(800);
      await page.locator(".sb-tree-row .sb-item", { hasText: "day 2" }).click();
      console.log(`[folders] day 2: ${await until(page, 3)} (want 3), folders ${JSON.stringify(await cards(page))} (want more), rejecting day 1/a.jpg left day 2/a.jpg alone: ${flagged()} (want -1 on day 1/a.jpg only)`);
      await shot("day-2");
      await page.keyboard.press("Meta+ArrowUp");
      await page.waitForTimeout(300);
      console.log(`[folders] ⌘↑: "${await crumbs(page)}" (want the folder itself), flags ${flagged()}`);

      put(7, "day 1/new.jpg");
      const t0 = Date.now();
      while (!(await cards(page)).some((c) => c.includes("day 1 4 张")) && Date.now() - t0 < 9000) await page.waitForTimeout(200);
      console.log(`[folders] a photo copied into day 1: ${JSON.stringify(await cards(page))} (want day 1 with 4), toast "${await toast(page)}"`);

      // The folder on screen goes away with its only photo: the viewer moves on, the grid shows the folder above.
      await page.locator(".sb-tree-row .sb-item", { hasText: "more" }).click();
      await page.locator(".cell").first().dblclick();
      await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
      rmSync(join(root, "day 2/more/f.jpg"));
      const t1 = Date.now();
      while ((await page.locator(".viewer").count()) && (await page.locator(".viewer-title strong").textContent()) === "f.jpg" && Date.now() - t1 < 9000) await page.waitForTimeout(200);
      await page.waitForTimeout(500);
      console.log(`[folders] viewer on day 2/more/f.jpg, file deleted: viewer ${(await page.locator(".viewer").count()) ? `on "${await page.locator(".viewer-title strong").textContent()}"` : "closed"}, toast "${await toast(page)}"`);
      await shot("folder-gone");
      if (await page.locator(".viewer").count()) await page.keyboard.press("Escape");
      console.log(`[folders] grid: "${await crumbs(page)}" (want day 2), ${await photos(page)} photos (want 3), sidebar ${JSON.stringify(await tree(page))}`);

      await page.keyboard.press("Meta+R");
      await page.locator(".toast", { hasText: "已刷新" }).waitFor({ timeout: 5000 }).catch(() => {});
      console.log(`[folders] refresh with nothing new: "${await toast(page)}", flags ${flagged()}`);
      await page.waitForTimeout(300);
      put(8, "day 2/late.jpg");
      rmSync(join(root, "day 2/d.jpg"));
      await page.keyboard.press("Meta+R");
      await page.locator(".toast", { hasText: "新增" }).waitFor({ timeout: 5000 }).catch(() => {});
      console.log(`[folders] refresh after one came and one went: "${await toast(page)}", ${await photos(page)} photos (want 3)`);

      // The folder shown is kept with the folder's progress.
      await page.waitForTimeout(600);
      await page.reload();
      await page.locator(".cell img").first().waitFor();
      console.log(`[folders] reopened: "${await crumbs(page)}" (want day 2), ${await photos(page)} photos (want 3), flags ${flagged()}`);
      await page.locator(".toolbar-title strong").click();
      await page.getByRole("menuitem", { name: "sift-folders" }).click();
      put(9, "top.jpg");
      console.log(`[folders] a photo in the folder itself: ${await until(page, 1)} (want 1), folders ${JSON.stringify(await cards(page))}`);
      await shot("top-with-photo");
      await page.setViewportSize({ width: 760, height: 760 });
      await page.locator('.toolbar [aria-label="文件夹"]').click();
      console.log(`[folders] narrow window, folder menu: ${JSON.stringify(await page.getByRole("menuitem").allInnerTexts())}`);
      await shot("narrow-menu");
      console.log(`[folders] at the end: flags ${flagged()}`);
    });
    await session("folders", { ...desktop, pick: root, settings: { folderView: "flat", sidebar: false } }, async (page, shot) => {
      await openLibrary(page);
      console.log(`[folders] flat: ${await until(page, 8)} (want 8), flags kept: ${flagged()} (want -1 on day 1/a.jpg)`);
      await page.locator('[aria-label="只看其中一个文件夹"]').click();
      console.log(`[folders] flat, folders offered: ${JSON.stringify(await page.getByRole("menuitem").allTextContents())}`);
      await shot("flat-menu");
      await page.getByRole("menuitem", { name: "day 2 · 3" }).click();
      console.log(`[folders] flat, day 2 alone: ${await until(page, 3)} (want 3), "${await page.locator(".toolbar-title > span").textContent()}"`);
      await page.locator('.toolbar [aria-label="排序与分组"]').click();
      await page.getByRole("menuitem", { name: "文件夹树" }).click();
      console.log(`[folders] back to the tree: "${await crumbs(page)}" (want day 2), ${await photos(page)} photos (want 3)`);
      await page.locator('[aria-label="更多"]').click();
      await page.getByRole("menuitem", { name: "设置" }).click();
      await shot("settings");
    });
    rmSync(root, { recursive: true, force: true });
  }
}
// Tags: making them while culling, several on one photo, narrowing the grid to
// some, and an export with a folder for each. The session builds its own
// folder from the first JPEGs and the first RAW of the one given, and exports
// next to it.
if (!only || only.includes("tags") || only.includes("tags-phone")) {
  const files = readdirSync(folder).sort();
  const jpegs = files.filter((f) => /\.jpe?g$/i.test(f));
  const raw = files.find((f) => /\.(nef|arw|cr2|cr3|raf|dng)$/i.test(f));
  if (jpegs.length < 8) console.log("[tags] skipped: needs a folder with 8 JPEGs");
  else {
    const root = join(tmpdir(), `sift-tags-${process.pid}`);
    const dest = `${root}-out`;
    rmSync(root, { recursive: true, force: true });
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    "abcdefgh".split("").forEach((name, n) => copyFileSync(join(folder, jpegs[n]), join(root, `${name}.jpg`)));
    if (raw) copyFileSync(join(folder, raw), join(root, `i.${raw.split(".").pop()}`));
    const total = raw ? 9 : 8;
    const tree = (dir) =>
      Object.fromEntries(
        readdirSync(dir, { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => [e.name, readdirSync(join(dir, e.name)).sort()]),
      );
    await session("tags", { ...desktop, pick: root }, async (page, shot) => {
      const cell = (i) => page.locator(".cell").nth(i);
      const cells = () => page.locator(".cell").count();
      const bar = () => page.locator(".tag-bar button:not(.clear)").allTextContents();
      const on = (i) => cell(i).locator(".cell-tags").allTextContents();
      const toast = async () => ((await page.locator(".toast").count()) ? await page.locator(".toast").textContent() : "(none)");
      const add = async (name) => {
        await page.locator(".tag-new input").fill(name);
        await page.locator(".tag-new input").press("Enter");
      };
      await openLibrary(page);
      console.log(`[tags] photos: ${await cells()} (want ${total}), tag bar before any tag: ${await page.locator(".tag-bar").count()} (want 0)`);

      // T opens the menu on the photo the keys act on; a name and Enter makes a tag and puts it on.
      await cell(0).click();
      await page.keyboard.press("T");
      await page.locator(".tag-menu").waitFor();
      await shot("menu-empty");
      console.log(`[tags] T opens the menu, typing goes to the name: ${await page.evaluate(() => document.activeElement?.closest(".tag-new") != null)}`);
      await add("小明");
      await add("合影");
      console.log(`[tags] two tags made on the first photo: bar ${JSON.stringify(await bar())}, cell ${JSON.stringify(await on(0))}`);
      await shot("menu-two");
      await page.keyboard.press("Escape");
      console.log(`[tags] Escape closes the menu only: menu ${await page.locator(".tag-menu").count()} (want 0), cells ${await cells()}`);

      await cell(1).click();
      await page.keyboard.press("Shift+1");
      const put = await toast();
      await page.keyboard.press("Shift+1");
      const off = await toast();
      await page.keyboard.press("Shift+1");
      console.log(`[tags] Shift+1 on the second photo: "${put}", again: "${off}", a third time: ${JSON.stringify(await on(1))}`);

      // Several photos at once, from the bar that comes up for them.
      await cell(2).click();
      await cell(3).click({ modifiers: ["ControlOrMeta"] });
      await page.locator(".toolbar [aria-label='给所选照片打标签']").click();
      await page.locator(".toolbar .tag-menu").getByRole("menuitemcheckbox", { name: "合影" }).click();
      console.log(`[tags] 合影 on two selected photos: ${JSON.stringify([await on(2), await on(3)])}, bar ${JSON.stringify(await bar())}`);
      await shot("selection-bar");
      await page.keyboard.press("Escape");
      // A key for a tag that does not exist yet opens the menu to make it.
      await page.keyboard.press("Shift+3");
      console.log(`[tags] Shift+3 with two tags opens the menu: ${await page.locator(".toolbar .tag-menu").count()} (want 1)`);
      await add("客户");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      console.log(`[tags] three tags: bar ${JSON.stringify(await bar())}, third photo ${JSON.stringify(await on(2))}`);
      await shot("grid");

      // Narrowing the grid.
      await page.locator(".tag-bar button", { hasText: "小明" }).click();
      const one = await cells();
      await page.locator(".tag-bar button", { hasText: "客户" }).click();
      const two = await cells();
      await shot("filtered");
      await page.locator(".tag-bar .clear").click();
      console.log(`[tags] only 小明: ${one} (want 2), 小明 or 客户: ${two} (want 4), all again: ${await cells()} (want ${total})`);

      // In the viewer a tag goes on the photo on screen.
      await cell(4).dblclick();
      await page.locator(".viewer").waitFor();
      await page.keyboard.press("Shift+2");
      await page.locator(".dock [aria-label='标签']").click();
      await page.locator(".dock .tag-menu").getByRole("menuitemcheckbox", { name: "小明" }).click();
      await shot("viewer-menu");
      console.log(`[tags] viewer, Shift+2 then 小明 from the dock: title ${JSON.stringify(await page.locator(".viewer-title em.tag").allTextContents())}, info ${JSON.stringify(await page.locator(".info-tags").allTextContents())}`);
      await page.keyboard.press("Escape");
      console.log(`[tags] Escape closes the menu, not the viewer: ${await page.locator(".viewer").count()} (want 1)`);
      await page.keyboard.press("Escape");
      await page.locator(".viewer").waitFor({ state: "detached" });

      // A crop on the first photo (two tags), so the export has something to render.
      await cell(0).dblclick();
      await page.locator(".viewer").waitFor();
      await page.locator(".dock [aria-label='裁剪预览']").click();
      await page.getByRole("menuitem", { name: "1:1" }).click();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await page.locator(".viewer").waitFor({ state: "detached" });

      // Tags are part of the folder's progress.
      await page.waitForTimeout(600);
      const kept = await page.evaluate(() => localStorage.getItem("sift.settings"));
      await page.addInitScript((settings) => localStorage.setItem("sift.settings", settings), kept);
      await page.reload();
      await page.locator(".cell img").first().waitFor();
      console.log(`[tags] reopened: bar ${JSON.stringify(await bar())}, first photo ${JSON.stringify(await on(0))}`);

      // Renaming, recolouring and deleting.
      await page.locator(".toolbar [aria-label='给所选照片打标签']").click();
      await page.getByRole("button", { name: "修改标签" }).click();
      const names = page.locator(".tag-edit input");
      await names.nth(2).fill("小明");
      await names.nth(2).blur();
      console.log(`[tags] renaming 客户 to a name in use: "${await toast()}", still ${JSON.stringify(await names.nth(2).inputValue())}`);
      await names.nth(2).fill("Client: A");
      await names.nth(2).blur();
      await page.locator(".tag-edit .tag-color").nth(2).click();
      await shot("edit");
      console.log(`[tags] renamed: bar ${JSON.stringify(await bar())}, third photo ${JSON.stringify(await on(2))}`);

      // Export sorted by tag, renamed {tag}_{seq}.
      await page.keyboard.press("Escape");
      await page.evaluate((dir) => localStorage.setItem("sift.exportDest", dir), dest);
      await page.locator(".toolbar [aria-label='导出']").click();
      await page.getByRole("switch").first().waitFor();
      await page.locator(".row", { hasText: "按标签分文件夹" }).getByRole("switch").click();
      await page.locator(".row-label small", { hasText: "示例" }).waitFor({ timeout: 5000 }).catch(() => {});
      console.log(`[tags] export sheet: folders ${JSON.stringify(await page.locator(".tag-folders button").allTextContents())}, ${JSON.stringify(await page.locator(".row", { hasText: "重命名" }).locator("small").allTextContents())}, notes ${JSON.stringify(await page.locator(".sheet .note").allTextContents())}`);
      await shot("export");
      await page.getByRole("button", { name: "开始" }).click();
      await page.locator(".report").waitFor({ timeout: 60000 });
      console.log(`[tags] exported: "${await page.locator(".report strong").textContent()}" ${JSON.stringify(tree(dest))}`);
      const same = (x, y) => readFileSync(x).equals(readFileSync(y));
      console.log(`[tags] the cropped photo is one rendering in both folders: ${same(join(dest, "小明", "小明_001.jpg"), join(dest, "合影", "合影_001.jpg"))}, and not the file itself: ${!same(join(dest, "小明", "小明_001.jpg"), join(root, "a.jpg"))}; an untouched photo is a plain copy: ${same(join(dest, "小明", "小明_002.jpg"), join(root, "b.jpg"))}`);
      await page.getByRole("button", { name: "完成" }).click();

      // Again without the photos that have no tag, names kept, and one tag left out.
      rmSync(dest, { recursive: true, force: true });
      await page.locator(".toolbar [aria-label='导出']").click();
      await page.locator(".row", { hasText: "按标签分文件夹" }).getByRole("switch").click();
      await page.locator(".tag-folders button", { hasText: "未分类" }).click();
      await page.locator(".tag-folders button", { hasText: "合影" }).click();
      await page.locator(".row", { hasText: "重命名" }).getByRole("switch").click();
      console.log(`[tags] 未分类 and 合影 switched off: ${JSON.stringify(await page.locator(".tag-folders button[aria-pressed=true]").allTextContents())}, notes ${JSON.stringify(await page.locator(".sheet .note").allTextContents())}`);
      await page.getByRole("button", { name: "开始" }).click();
      await page.locator(".report").waitFor({ timeout: 60000 });
      console.log(`[tags] no untagged, 合影 left out, names kept: "${await page.locator(".report strong").textContent()}" ${JSON.stringify(tree(dest))}`);
      await page.getByRole("button", { name: "完成" }).click();

      // Framed, sorted by tag.
      rmSync(dest, { recursive: true, force: true });
      await page.locator(".toolbar [aria-label='导出']").click();
      await page.getByRole("tab", { name: "加参数边框" }).click();
      await page.locator(".row", { hasText: "按标签分文件夹" }).getByRole("switch").click();
      await page.getByRole("button", { name: "开始" }).click();
      await page.locator(".report").waitFor({ timeout: 120000 });
      console.log(`[tags] framed: "${await page.locator(".report strong").textContent()}" ${JSON.stringify(tree(dest))}`);
      console.log(`[tags] framed once, copied to the other folder: ${same(join(dest, "小明", "小明_001.jpg"), join(dest, "合影", "合影_001.jpg"))}`);
      await page.getByRole("button", { name: "完成" }).click();

      // Deleting a tag takes it off its photos.
      await page.locator(".toolbar [aria-label='给所选照片打标签']").click();
      await page.getByRole("button", { name: "修改标签" }).click();
      await page.locator(".tag-edit .tag-remove").nth(2).click();
      const asked = await page.locator(".tag-edit .tag-remove").nth(2).textContent();
      await page.locator(".tag-edit .tag-remove").nth(2).click();
      console.log(`[tags] delete asks first ("${asked}"), then: bar ${JSON.stringify(await bar())}, third photo ${JSON.stringify(await on(2))}`);
      await page.keyboard.press("Escape");

      // Another folder is offered the names used before.
      await page.locator(".toolbar [aria-label='给所选照片打标签']").click();
      console.log(`[tags] names remembered for other folders, minus the ones this folder has: ${JSON.stringify(await page.locator(".tag-suggest button").allTextContents())}`);
      await page.keyboard.press("Escape");
      await page.locator('[aria-label="更多"]').click();
      await page.getByRole("menuitem", { name: "设置" }).click();
      await page.locator(".settings-nav").getByRole("tab", { name: "快捷键" }).click();
      await page.locator(".group.keys .row", { hasText: "打上 / 去掉标签 1" }).scrollIntoViewIfNeeded();
      await shot("settings-keys");
    });
    await session("tags-phone", { ...phone, pick: root }, async (page, shot) => {
      await page.locator(".welcome button.primary").click().catch(() => {});
      await page.locator(".cell img").first().waitFor();
      await page.locator(".cell").nth(0).tap();
      await page.locator(".viewer").waitFor();
      await page.locator(".dock [aria-label='标签']").tap();
      await shot("viewer-menu-empty");
      await page.locator(".tag-new input").fill("小明");
      await page.locator(".tag-new input").press("Enter");
      await page.locator(".tag-new input").fill("很长很长的一个标签名字用来看看放不放得下");
      await page.locator(".tag-new input").press("Enter");
      await shot("viewer-menu");
      const menu = await page.locator(".tag-menu").boundingBox();
      console.log(`[tags-phone] menu inside the screen: ${menu.x >= 0 && menu.x + menu.width <= 390} (${Math.round(menu.x)}..${Math.round(menu.x + menu.width)} of 390), title ${JSON.stringify(await page.locator(".viewer-title em.tag").allTextContents())}`);
      await page.locator(".viewer-title").tap();
      await page.locator(".viewer-bar [aria-label='返回']").tap();
      await page.locator(".viewer").waitFor({ state: "detached" });
      await shot("grid");
      await page.locator('[aria-label="更多"]').tap();
      await page.getByRole("menuitem", { name: "选择照片" }).tap();
      await page.locator(".cell").nth(1).tap();
      await page.locator(".cell").nth(2).tap();
      await page.locator(".toolbar [aria-label='给所选照片打标签']").tap();
      await shot("selection-menu");
      const bar = await page.locator(".selection-bar").boundingBox();
      const pop = await page.locator(".toolbar .tag-menu").boundingBox();
      const reach = await page.evaluate(() => Math.max(...[...document.querySelector(".selection-bar").children].map((el) => el.getBoundingClientRect().right)));
      console.log(`[tags-phone] selection bar ${Math.round(bar.x)}..${Math.round(bar.x + bar.width)}, its buttons end at ${Math.round(reach)}, its menu ${Math.round(pop.x)}..${Math.round(pop.x + pop.width)} of 390`);
      await page.locator(".toolbar .tag-menu").getByRole("menuitemcheckbox", { name: "小明" }).tap();
      console.log(`[tags-phone] tagged from the bar: ${JSON.stringify(await page.locator(".tag-bar button:not(.clear)").allTextContents())}`);
    });
    rmSync(root, { recursive: true, force: true });
    rmSync(dest, { recursive: true, force: true });
  }
}
// Deleting photos: one at once, several after a question, the rejects in one go,
// from the viewer, and where there is no trash. The sessions build their own
// folder from the first JPEGs and the first RAW of the one given, so nothing
// of it is deleted. `delete` uses the real trash: the copies it deletes are
// left in the trash of the volume the temp folder is on (`TMPDIR`).
for (const [name, view, query] of [
  ["delete", desktop, ""],
  ["delete-none", { ...desktop, scheme: "light", platform: "linux" }, "&trash=none"],
  ["delete-refused", desktop, "&trash=refuse"],
  ["delete-phone", phone, ""],
]) {
  if (only && !only.includes(name)) continue;
  const files = readdirSync(folder).sort();
  const jpegs = files.filter((f) => /\.jpe?g$/i.test(f));
  const raw = files.find((f) => /\.(nef|arw|cr2|cr3|raf|dng)$/i.test(f));
  if (jpegs.length < 9 || !raw) {
    console.log(`[${name}] skipped: needs a folder with 9 JPEGs and a RAW`);
    continue;
  }
  const root = join(tmpdir(), `sift-${name}-${process.pid}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  "abcdefgh".split("").forEach((letter, n) => copyFileSync(join(folder, jpegs[n]), join(root, `${letter}.jpg`)));
  // A pair with a rating sidecar, which goes with it.
  const rawName = `i.${raw.split(".").pop()}`;
  copyFileSync(join(folder, jpegs[8]), join(root, "i.jpg"));
  copyFileSync(join(folder, raw), join(root, rawName));
  writeFileSync(join(root, "i.xmp"), "<x:xmpmeta xmlns:x='adobe:ns:meta/'/>");
  const left = () => readdirSync(root).sort().join(" ");
  await session(name, { ...view, pick: root, query }, async (page, shot) => {
    const photos = async () => Number((await page.locator(".toolbar-title > span").textContent()).match(/(\d+) 张/)?.[1] ?? -1);
    const toast = async () => ((await page.locator(".toast").count()) ? await page.locator(".toast").textContent() : "(none)");
    const until = async (want) => {
      const t0 = Date.now();
      while ((await photos()) !== want && Date.now() - t0 < 6000) await page.waitForTimeout(50);
      return `${await photos()} photos after ${Date.now() - t0} ms (want ${want})`;
    };
    const sheet = page.locator(".sheet");
    const asked = async () => ((await sheet.count()) ? `"${(await sheet.locator(".sheet-body").innerText()).replace(/\s+/g, " ")}" [${(await sheet.locator("footer button").allTextContents()).join(" | ")}]` : "(no question)");
    await openLibrary(page);
    const total = await photos();
    console.log(`[${name}] opened: ${total} photos (want 9), trash: ${(await (await fetch(`${bridge}/invoke/app_info`, { method: "POST", body: "{}" })).json()).trash}`);

    if (name === "delete-phone") {
      // No trash on a phone: a question first, and the bar has room for its button.
      await page.locator('[aria-label="更多"]').tap();
      await page.getByRole("menuitem", { name: "选择照片" }).tap();
      await page.waitForTimeout(300);
      // The first photo is selected from the start.
      await page.locator(".cell").nth(1).tap();
      const bar = await page.locator(".selection-bar").boundingBox();
      const reach = await page.evaluate(() => Math.max(...[...document.querySelector(".selection-bar").children].map((el) => el.getBoundingClientRect().right)));
      console.log(`[${name}] selection bar ${Math.round(bar.x)}..${Math.round(bar.x + bar.width)}, its buttons end at ${Math.round(reach)} of 390`);
      await shot("bar");
      await page.locator('.selection-bar [aria-label="删除"]').tap();
      await sheet.waitFor();
      console.log(`[${name}] two selected, delete: ${await asked()}`);
      await shot("ask");
      await sheet.locator("footer button.primary").tap();
      console.log(`[${name}] confirmed: ${await until(total - 2)}, toast "${await toast()}", left: ${left()}`);
      await page.locator(".cell").nth(0).tap({ timeout: 2000 }).catch(() => {});
      await shot("after");
      return;
    }

    // One photo in the grid.
    await page.locator(".cell").nth(0).click();
    await page.keyboard.press("Meta+Backspace");
    if (name === "delete") {
      const went = await until(total - 1);
      await page.locator(".toast").waitFor({ timeout: 2000 }).catch(() => {});
      console.log(`[${name}] one photo, the key: ${went}, ${await asked()}, toast "${await toast()}", ${await page.locator(".cell.selected").count()} selected (want 1)`);
      console.log(`[${name}] left: ${left()}`);
      await shot("one-gone");
    } else {
      await sheet.waitFor();
      console.log(`[${name}] one photo, the key: ${await asked()}, still ${await photos()} photos`);
      await shot("ask-one");
      if (name === "delete-none") {
        // Enter is not "yes" to what cannot be taken back.
        await page.keyboard.press("Enter");
        await page.waitForTimeout(300);
        console.log(`[${name}] Enter: sheet ${await sheet.count()} (want 0), ${await photos()} photos (want ${total}), left: ${left()}`);
        await page.keyboard.press("Meta+Backspace");
        await sheet.waitFor();
      }
      await sheet.locator("footer button.primary").click();
      console.log(`[${name}] confirmed: ${await until(total - 1)}, toast "${await toast()}", left: ${left()}`);
      await shot("one-gone");
      if (name === "delete-refused") {
        // Several: the question whether to move them to the trash, then the one about what the trash refused.
        await page.keyboard.press("Meta+A");
        await page.keyboard.press("Meta+Backspace");
        await sheet.waitFor();
        console.log(`[${name}] all of them, the key: ${await asked()}`);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(500);
        console.log(`[${name}] Enter, and the trash refuses: ${await asked()}, ${await photos()} photos (want ${total - 1})`);
        await shot("refused");
        await page.keyboard.press("Enter");
        await page.waitForTimeout(300);
        console.log(`[${name}] Enter again: sheet ${await sheet.count()} (want 0), ${await photos()} photos (want ${total - 1}), left: ${left()}`);
        await page.keyboard.press("Meta+Backspace");
        await sheet.waitFor();
        await page.keyboard.press("Enter");
        await page.waitForTimeout(500);
        await sheet.locator("footer button.primary").click();
        console.log(`[${name}] asked twice and answered with the button: ${await until(0)}, toast "${await toast()}", left: "${left()}"`);
        return;
      }
    }

    // The rejects: all of them selected, a question, and Escape leaves them.
    for (const i of [0, 1, 2]) {
      await page.locator(".cell").nth(i).click();
      await page.keyboard.press("X");
    }
    await page.getByRole("tab", { name: /排除/ }).click();
    await page.keyboard.press("Meta+A");
    console.log(`[${name}] rejects: ${await page.locator(".cell").count()} cells, bar "${await page.locator(".selection-bar strong").textContent()}"`);
    await page.locator('.selection-bar [aria-label="删除"]').click();
    await sheet.waitFor();
    console.log(`[${name}] delete from the bar: ${await asked()}`);
    await shot("ask-several");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    console.log(`[${name}] Escape: sheet ${await sheet.count()} (want 0), ${await photos()} photos (want 3), left: ${left()}`);
    await page.keyboard.press("Meta+Backspace");
    await sheet.waitFor();
    if (name === "delete") await page.keyboard.press("Enter");
    else await sheet.locator("footer button.primary").click();
    console.log(`[${name}] the key, then ${name === "delete" ? "Enter" : "the button"}: ${await until(0)}, toast "${await toast()}"`);
    console.log(`[${name}] left: ${left()}`);
    await shot("rejects-gone");
    await page.getByRole("tab", { name: "全部" }).click();
    console.log(`[${name}] all: ${await photos()} photos (want ${total - 4})`);

    // The rejects again, from the menu, without selecting them. One is asked about by name.
    await page.locator(".cell").nth(1).click();
    await page.keyboard.press("X");
    await page.locator('[aria-label="更多"]').click();
    await page.getByRole("menuitem", { name: "文件操作", exact: true }).click();
    console.log(`[${name}] more menu: ${JSON.stringify((await page.getByRole("menuitem").allTextContents()).filter((label) => label.includes("删除")))}`);
    await shot("menu");
    await page.getByRole("menuitem", { name: /删除排除的/ }).click();
    await sheet.waitFor();
    console.log(`[${name}] rejects from the menu: ${await asked()}`);
    await sheet.locator("footer button.primary").click();
    console.log(`[${name}] confirmed: ${await until(total - 5)}, toast "${await toast()}", left: ${left()}`);

    // In the viewer: the pair on screen goes with its RAW and its sidecar, and the next photo comes up.
    await page.locator(".cell").last().dblclick();
    await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
    const title = () => page.locator(".viewer-title strong").textContent();
    const place = () => page.locator(".viewer-title span").first().textContent();
    const before = `${await title()} (${(await place()).trim().split(/\s/).slice(0, 3).join(" ")})`;
    await page.keyboard.press("Meta+Backspace");
    if (name !== "delete") await sheet.locator("footer button.primary").click();
    await page.waitForTimeout(700);
    console.log(`[${name}] viewer on ${before}, the key: now "${await title()}" (${(await place()).trim().split(/\s/).slice(0, 3).join(" ")}), toast "${await toast()}"`);
    console.log(`[${name}] left: ${left()}`);
    await shot("viewer");
    // The button, and a file that went away on its own a moment before.
    const doomed = await title();
    rmSync(join(root, doomed));
    await page.locator('.viewer-bar [aria-label="删除"]').click();
    if (name !== "delete") await sheet.locator("footer button.primary").click();
    await page.waitForTimeout(700);
    console.log(`[${name}] the button on ${doomed}, already gone from the disk: now "${await title()}", toast "${await toast()}"`);
    await page.keyboard.press("Escape");
    console.log(`[${name}] back in the grid: ${await photos()} photos (want ${total - 7}), ${await page.locator(".cell.selected").count()} selected (want 1), left: ${left()}`);
    // The last ones, until the folder is empty.
    await page.keyboard.press("Meta+A");
    await page.keyboard.press("Meta+Backspace");
    await sheet.waitFor();
    await sheet.locator("footer button.primary").click();
    await page.locator(".empty").waitFor({ timeout: 5000 }).catch(() => {});
    console.log(`[${name}] the rest: "${(await page.locator(".empty").count()) ? await page.locator(".empty p").textContent() : "(not empty)"}", left: "${left()}"`);
    await shot("empty");
  });
  rmSync(root, { recursive: true, force: true });
}
// The bridge exercises Windows shortcut routing and payloads, without writing
// to the host clipboard. A two-photo selection still copies pixels separately.
await session("copy-windows", { ...desktop, platform: "windows", settings: { stacks: false, libInspector: true } }, async (page) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "Win32" });
    Object.defineProperty(navigator, "clipboard", { value: undefined });
  });
  await page.reload();
  await openLibrary(page);
  const cells = page.locator(".cell");
  const copy = async (kind, action) => {
    const received = page.waitForRequest(`**/invoke/copy_${kind}`, { timeout: 3000 });
    await action();
    return (await received).postDataJSON();
  };
  const press = () => page.keyboard.press("Control+c");
  const first = await cells.first().getAttribute("data-id");
  const second = await cells.nth(1).getAttribute("data-id");
  await cells.first().click();
  const name = page.locator(".info-filename:visible").first();
  const { text } = await copy("text", () => name.click());
  if (!text || !text.includes(first.split(/[\\/]/).pop())) throw Error("wrong file name");
  await page.route("**/invoke/copy_text", (route) => route.abort(), { times: 1 });
  await name.click();
  await page.locator(".toast").filter({ hasText: "文字复制失败" }).waitFor({ timeout: 3000 });
  await cells.nth(1).click({ modifiers: ["Shift"] });
  const grid = await copy("image", press);
  if (grid.path !== second || grid.paths) throw Error("grid copied the wrong photo");
  await cells.nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "文件操作", exact: true }).click();
  const { paths } = await copy("files", () => page.getByText("复制原文件（2 个）").click());
  if (paths.length !== 2 || !paths.includes(first) || !paths.includes(second)) throw Error("incomplete file list");
  await cells.nth(1).dblclick();
  await page.locator(".viewer").waitFor();
  const viewer = await copy("image", press);
  if (JSON.stringify(viewer) !== JSON.stringify(grid)) throw Error("grid and viewer copies differ");
  console.log("[copy-windows] text, two original files, grid and viewer Ctrl+C passed");
});

// Sift as the system's image viewer: a photo handed over by the system opens straight in the viewer
// among the rest of its folder; Open Photo; a small picture at its own size, transparency kept; the
// keys of an image viewer; the slideshow; copying; the file's place. Builds its own folder from the
// first JPEGs of the one given.
if (!only || only.includes("viewer-mode")) {
  const jpegs = readdirSync(folder).filter((f) => /\.jpe?g$/i.test(f)).sort();
  if (jpegs.length < 6) console.log("[viewer-mode] skipped: needs a folder with 6 JPEGs");
  else {
    const root = join(tmpdir(), `sift-viewer-${process.pid}`);
    const other = `${root}-other`;
    for (const dir of [root, other]) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
    }
    "abcdef".split("").forEach((name, n) => copyFileSync(join(folder, jpegs[n]), join(root, `${name}.jpg`)));
    copyFileSync(join(folder, jpegs[0]), join(other, "x.jpg"));
    // 40 × 30, the left half transparent.
    writeFileSync(join(root, "tiny.png"), png(40, 30, (x) => (x < 20 ? [0, 0, 0, 0] : [230, 60, 40, 255])));
    writeFileSync(join(root, "notes.txt"), "not a photo");
    const handOver = (path) => fetch(`${bridge}/invoke/dev_open`, { method: "POST", body: JSON.stringify({ path }) });
    await session("viewer-mode", { ...desktop, pick: root, query: `&file=${encodeURIComponent(join(root, "e.jpg"))}`, settings: { slideshowSeconds: 2, infoPinned: true } }, async (page, shot) => {
      const title = () => page.locator(".viewer-title strong").textContent();
      const place = async () => (await page.locator(".viewer-title span").first().textContent()).trim().split(" · ")[0];
      const zoom = async () => ((await page.locator(".zoom-pill").count()) ? await page.locator(".zoom-pill").textContent() : "-");
      // The zoom shows once the frame after a key is painted.
      const press = async (key) => {
        await page.keyboard.press(key);
        await page.waitForTimeout(150);
      };
      const toast = async () => ((await page.locator(".toast").count()) ? await page.locator(".toast").textContent() : "(none)");
      // Handed over before the window is up, as a double click in Finder does (once the first load has asked).
      await page.waitForLoadState("networkidle");
      await handOver(join(root, "c.jpg"));
      await page.reload();
      await page.locator(".viewer").waitFor({ timeout: 10000 });
      await page.locator(".pane .tier").first().waitFor();
      console.log(`[viewer-mode] opened with c.jpg: viewer on "${await title()}" ${await place()} (want c.jpg 3 / 7)`);
      await shot("opened");
      await page.keyboard.press("End");
      await page.locator(".tier.whole").waitFor({ timeout: 10000 });
      await page.waitForTimeout(300);
      const tiny = await page.locator(".tier.whole").boundingBox();
      console.log(`[viewer-mode] End: "${await title()}" ${await place()}, shown ${Math.round(tiny.width)}×${Math.round(tiny.height)} px (want tiny.png 7 / 7, 40×30), zoom ${await zoom()}, info ${JSON.stringify(await page.locator(".info-side .info-row").allInnerTexts().then((rows) => rows.filter((r) => /尺寸|大小|位置/.test(r)).map((r) => r.replace(/\n/, ": "))))}`);
      await shot("tiny-own-size");
      await press("=");
      await press("=");
      const zoomedIn = await zoom();
      const pixels = await page.locator(".pane.pixels").count();
      await press("-");
      const zoomedOut = await zoom();
      await press("Shift+Equal");
      const plus = await zoom();
      console.log(`[viewer-mode] = twice: ${zoomedIn} (pixels drawn square: ${pixels === 1}), - once: ${zoomedOut}, + once: ${plus}`);
      await shot("tiny-zoomed");
      await press("Meta+0");
      console.log(`[viewer-mode] ⌘0: ${await zoom()}`);
      await page.keyboard.press("Home");
      await page.locator(".tier.full.ready").waitFor({ timeout: 20000 });
      console.log(`[viewer-mode] Home: "${await title()}" ${await place()} (want a.jpg 1 / 7)`);
      const before = await zoom();
      await press("=");
      const after = await zoom();
      await press("Meta+0");
      console.log(`[viewer-mode] a photo: fits at ${before}, = gives ${after}, ⌘0 back to ${await zoom()}`);

      // Copying: Mod+C puts the picture on the clipboard (the bridge prints what it was asked).
      const copied = page.waitForRequest((r) => r.url().endsWith("/invoke/copy_image"), { timeout: 3000 }).catch(() => null);
      await page.keyboard.press("Meta+C");
      const asked = await copied;
      await page.locator(".toast").waitFor({ timeout: 2000 }).catch(() => {});
      console.log(`[viewer-mode] ⌘C: asked to copy ${asked ? JSON.parse(asked.postData()).path.split("/").pop() : "(nothing)"}, toast "${await toast()}"`);
      console.log(`[viewer-mode] location row: "${await page.locator(".info-side .info-path").textContent()}" (want ${root})`);

      // The slideshow: whole screen, no controls, a page every two seconds, Escape stops it.
      const fullscreen = [];
      page.on("request", (r) => r.url().includes("set_fullscreen") && fullscreen.push(r.postData()));
      await page.keyboard.press("P");
      await page.waitForTimeout(100);
      const on = await page.locator(".viewer.slideshow.immersive").count();
      const first = await title();
      await page.waitForTimeout(2600);
      const second = await title();
      await shot("slideshow");
      await page.waitForTimeout(2200);
      const third = await title();
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      console.log(`[viewer-mode] slideshow: on ${on === 1}, ${first} → ${second} → ${third}, Escape: off ${(await page.locator(".viewer.slideshow").count()) === 0}, controls back ${(await page.locator(".viewer.immersive").count()) === 0}, still in the viewer ${(await page.locator(".viewer").count()) === 1}`);
      await page.waitForTimeout(2300);
      console.log(`[viewer-mode] stopped stays on "${await title()}" (want ${third})`);

      // Enlarging small pictures, from Settings.
      await page.keyboard.press("End");
      await page.locator(".tier.whole").waitFor();
      await page.keyboard.press("Escape");
      await page.locator('[aria-label="更多"]').click();
      await page.getByRole("menuitem", { name: "设置" }).click();
      await page.locator(".settings-nav").getByRole("tab", { name: "查看与操作", exact: true }).click();
      await page.getByText("放大小图片").scrollIntoViewIfNeeded();
      await shot("settings");
      await page.getByText("放大小图片").locator("xpath=ancestor::div[contains(concat(' ', @class, ' '), ' row ')][1]").locator('[role="switch"]').click();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Enter");
      await page.locator(".tier.whole").waitFor();
      await page.waitForTimeout(300);
      const big = await page.locator(".tier.whole").boundingBox();
      console.log(`[viewer-mode] enlarged: "${await title()}" shown ${Math.round(big.width)}×${Math.round(big.height)} px`);
      await shot("tiny-enlarged");

      // Open Photo (⌘O) in the folder that is open, and in another.
      await page.keyboard.press("Meta+O");
      await page.waitForTimeout(800);
      console.log(`[viewer-mode] ⌘O on e.jpg of the same folder: "${await title()}" ${await place()}`);
      await page.keyboard.press("Escape");
      await page.locator(".cell.cursor").waitFor({ timeout: 3000 });
      const gridCopy = page.waitForRequest("**/invoke/copy_image", { timeout: 3000 });
      await page.keyboard.press("Meta+c");
      if (!(await gridCopy).postDataJSON().path.endsWith("/e.jpg")) throw Error("wrong photo at the grid cursor");
      console.log("[viewer-mode] Escape: grid shortcut copied e.jpg at the cursor");
    });
    await session("viewer-mode-welcome", { ...desktop, pick: other, query: `&file=${encodeURIComponent(join(other, "x.jpg"))}` }, async (page, shot) => {
      await shot("welcome");
      await page.getByRole("button", { name: "打开照片…" }).click();
      await page.locator(".viewer").waitFor({ timeout: 10000 });
      console.log(`[viewer-mode-welcome] Open Photo…: viewer on "${await page.locator(".viewer-title strong").textContent()}"`);
      await page.keyboard.press("Escape");
      await page.locator(".cell img").first().waitFor();
      console.log(`[viewer-mode-welcome] Escape: the grid of its folder, ${await page.locator(".cell").count()} photo(s)`);
      await fetch(`${bridge}/invoke/dev_open`, { method: "POST", body: JSON.stringify({ path: join(root, "notes.txt") }) });
      await page.reload();
      await page.locator(".toast").waitFor({ timeout: 5000 }).catch(() => {});
      console.log(`[viewer-mode-welcome] opened with notes.txt: toast "${(await page.locator(".toast").count()) ? await page.locator(".toast").textContent() : "(none)"}"`);
      await shot("not-a-photo");
    });
    rmSync(root, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
}

// Results kept beside the photos (`.sift.json`): what one computer does in a folder, another opening it
// finds, also while both have it open; and the star filter that shows the photos without stars. Two
// computers are played by one bridge, forgetting everything (`dev_reset`) in between. Builds its own
// folder, with a folder inside it, from the first JPEGs of the one given.
if (!only || only.includes("folder-results")) {
  const jpegs = readdirSync(folder).filter((f) => /\.jpe?g$/i.test(f)).sort();
  if (jpegs.length < 6) console.log("[folder-results] skipped: needs a folder with 6 JPEGs");
  else {
    const root = join(tmpdir(), `sift-results-${process.pid}`);
    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, "day 2"), { recursive: true });
    "abcd".split("").forEach((name, n) => copyFileSync(join(folder, jpegs[n]), join(root, `${name}.jpg`)));
    "ef".split("").forEach((name, n) => copyFileSync(join(folder, jpegs[n + 4]), join(root, "day 2", `${name}.jpg`)));
    const kept = (dir) => {
      try {
        const { saved, ...rest } = JSON.parse(readFileSync(join(dir, ".sift.json"), "utf8"));
        return JSON.stringify(rest);
      } catch {
        return "(none)";
      }
    };
    const options = { ...desktop, pick: root, settings: { folderView: "flat" } };
    const cell = (page, i) => page.locator(".cell").nth(i);
    const counts = (page) => page.locator(".toolbar-filter i").allTextContents();
    await session("folder-results", options, async (page, shot) => {
      await openLibrary(page);
      await cell(page, 0).click();
      await page.keyboard.press("F");
      await cell(page, 1).click();
      await page.keyboard.press("X");
      await cell(page, 2).click();
      await page.keyboard.press("T");
      await page.locator(".tag-new input").fill("家人");
      await page.locator(".tag-new input").press("Enter");
      await page.keyboard.press("Escape");
      await cell(page, 3).click();
      await page.keyboard.press("Alt+D");
      await cell(page, 4).click();
      await page.keyboard.press("F");
      await cell(page, 5).click();
      await page.keyboard.press("2");
      await page.waitForTimeout(800);
      console.log(`[folder-results] computer A wrote: ${kept(root)}`);
      console.log(`[folder-results] and in day 2: ${kept(join(root, "day 2"))}`);
    });
    await session("folder-results", options, async (page, shot) => {
      await openLibrary(page);
      await page.waitForTimeout(300);
      const turned = await cell(page, 3).locator("img").getAttribute("style");
      console.log(`[folder-results] computer B opens it: counts ${JSON.stringify(await counts(page))} (want 2 picked, 1 rejected), tags ${JSON.stringify(await cell(page, 2).locator(".cell-tags").allTextContents())} (want 家人), d turned ${/rotate\(90deg\)/.test(turned ?? "")}`);
      await shot("computer-b");

      // Computer A goes on while B has the folder open: B takes it in without being asked.
      const file = JSON.parse(readFileSync(join(root, ".sift.json"), "utf8"));
      file.flags["c.jpg"] = -1;
      file.saved = Date.now();
      writeFileSync(join(root, ".sift.json"), JSON.stringify(file));
      const began = Date.now();
      while (Date.now() - began < 12000 && JSON.stringify(await counts(page)) !== JSON.stringify(["2", "2"])) await page.waitForTimeout(250);
      console.log(`[folder-results] A rejects c.jpg meanwhile: B shows ${JSON.stringify(await counts(page))} after ${((Date.now() - began) / 1000).toFixed(1)} s (want 2 picked, 2 rejected)`);

      // B's own change goes over, and keeps A's.
      await cell(page, 0).click();
      await page.keyboard.press("X");
      await page.waitForTimeout(800);
      console.log(`[folder-results] B rejects a.jpg: file ${kept(root)}`);

      // The stars of f.jpg were written into it by A, and the samples may come with stars of their own:
      // the filter for photos without stars shows those the grid shows none on.
      const unstarred = await page.locator(".cell").evaluateAll((cells) => cells.filter((c) => !c.querySelector(".cell-stars")).length);
      await page.getByRole("button", { name: "星级" }).click();
      await shot("stars-menu");
      await page.getByRole("menuitemcheckbox", { name: "未打星" }).click();
      await page.waitForTimeout(300);
      console.log(`[folder-results] 未打星: ${await page.locator(".cell").count()} photos (want ${unstarred}), button "${(await page.getByRole("button", { name: "星级" }).textContent()).trim()}"`);
      await shot("unrated");
    });
    await session("folder-results-off", { ...options, settings: { folderView: "flat", folderResults: false } }, async (page, shot) => {
      rmSync(join(root, ".sift.json"), { force: true });
      await openLibrary(page);
      await cell(page, 1).click();
      await page.keyboard.press("F");
      await page.waitForTimeout(800);
      console.log(`[folder-results-off] switched off: root file ${kept(root)} (want none), counts ${JSON.stringify(await counts(page))} (want 1 picked: the files are not read either)`);
    });
    rmSync(root, { recursive: true, force: true });
  }
}
// The grid's own order by dragging, file names under the photos, exporting what is selected, renaming in
// place and undoing it, and the zoom that stays from photo to photo. Builds its own folder from the first
// JPEGs of the one given.
if (!only || only.includes("feedback")) {
  const jpegs = readdirSync(folder).filter((f) => /\.jpe?g$/i.test(f)).sort();
  if (jpegs.length < 6) console.log("[feedback] skipped: needs a folder with 6 JPEGs");
  else {
    const root = join(tmpdir(), `sift-feedback-${process.pid}`);
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    "abcdef".split("").forEach((name, n) => copyFileSync(join(folder, jpegs[n]), join(root, `${name}.jpg`)));
    writeFileSync(join(root, "b.xmp"), "<x:xmpmeta/>");
    const files = () => readdirSync(root).filter((f) => !f.startsWith(".")).sort().join(" ");
    await session("feedback", { ...desktop, pick: root }, async (page, shot) => {
      const names = async () => (await page.locator(".cell-name").allTextContents()).join(" ");
      const toast = async () => ((await page.locator(".toast").count()) ? await page.locator(".toast").first().textContent() : "(none)");
      const menu = async (button, ...path) => {
        await page.locator(`[aria-label="${button}"]`).first().click();
        for (const item of path) await page.getByRole("menuitem", { name: item }).or(page.getByRole("menuitemcheckbox", { name: item })).first().click();
        await page.waitForTimeout(200);
      };
      const tabs = async () => (await page.locator(".sheet .segmented").first().locator("button").evaluateAll((bs) => bs.map((b) => (b.getAttribute("aria-selected") === "true" ? `[${b.textContent}]` : b.textContent)))).join(" ");
      await openLibrary(page);
      await menu("更多", "图库显示", "显示文件名");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      console.log(`[feedback] file names: ${await names()}`);
      await shot("names");

      await menu("排序与分组", "自定义顺序");
      console.log(`[feedback] custom order chosen: toast "${await toast()}"`);
      const from = await page.locator(".cell").nth(0).boundingBox();
      const onto = await page.locator(".cell").nth(3).boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(onto.x + onto.width * 0.9, onto.y + onto.height / 2, { steps: 15 });
      const marks = await page.locator(".drop-mark").count();
      const lifted = await page.locator(".cell.lifted").count();
      await shot("dragging");
      await page.mouse.up();
      await page.waitForTimeout(300);
      console.log(`[feedback] drag a after d: mark ${marks}, lifted ${lifted}, now ${await names()} (want b c d a e f)`);
      // Two at once, to the front.
      await page.locator(".cell").nth(4).click();
      await page.locator(".cell").nth(5).click({ modifiers: ["Shift"] });
      const e = await page.locator(".cell").nth(4).boundingBox();
      const first = await page.locator(".cell").nth(0).boundingBox();
      await page.mouse.move(e.x + e.width / 2, e.y + e.height / 2);
      await page.mouse.down();
      await page.mouse.move(first.x + first.width * 0.1, first.y + first.height / 2, { steps: 15 });
      await page.mouse.up();
      await page.waitForTimeout(300);
      console.log(`[feedback] drag e f to the front: ${await names()} (want e f b c d a)`);
      await page.keyboard.press("Escape");

      // A reload finds the order again (and keeps the settings it had rather than the ones the page began with).
      await page.waitForTimeout(800);
      const settings = await page.evaluate(() => localStorage.getItem("sift.settings"));
      await page.context().addInitScript((s) => localStorage.setItem("sift.settings", s), settings);
      await page.reload();
      await page.locator(".welcome button.primary, .cell img").first().waitFor();
      if (await page.locator(".welcome button.primary").count()) await openLibrary(page);
      await page.locator(".cell-name").first().waitFor();
      console.log(`[feedback] after a reload: ${await names()} (want e f b c d a)`);

      // Exporting the selection: the bar's button, and a single selected photo.
      await page.locator(".cell").nth(1).click();
      await page.keyboard.press("F");
      await page.locator(".cell").nth(2).click();
      await page.locator(".cell").nth(4).click({ modifiers: ["Meta"] });
      await shot("selection-bar");
      await page.getByRole("button", { name: "导出所选" }).click();
      await page.locator(".sheet").waitFor();
      console.log(`[feedback] export from the bar with 2 selected: ${await tabs()}`);
      await shot("export-selection");
      await page.keyboard.press("Escape");
      await page.locator(".cell").nth(3).click();
      await page.locator('[aria-label="导出"]').first().click();
      await page.locator(".sheet").waitFor();
      console.log(`[feedback] export with 1 selected and 1 picked: ${await tabs()}`);
      await page.keyboard.press("Escape");

      // Renaming in place in the order shown, then undoing it.
      console.log(`[feedback] files before: ${files()}`);
      await menu("更多", "文件操作", "重命名照片…");
      await page.getByRole("tab", { name: /当前显示/ }).click();
      await page.locator(".sheet input.text").first().fill("trip_{seq}");
      await page.waitForTimeout(600);
      await shot("rename-sheet");
      console.log(`[feedback] rename sheet: ${await tabs()}, "${await page.locator(".sheet .note").allTextContents().then((n) => n.filter((x) => x.includes("→")).join(""))}"`);
      await page.locator(".sheet footer button.primary").click();
      await page.locator(".sheet").waitFor({ state: "detached", timeout: 10000 });
      await page.waitForTimeout(500);
      console.log(`[feedback] renamed: toast "${await toast()}", files ${files()}`);
      console.log(`[feedback] grid: ${await names()} (want trip_1 … trip_6), picked ${await page.locator(".cell .cell-flag.pick, .cell.picked").count()}, counts ${JSON.stringify(await page.locator(".toolbar-filter i").allTextContents())}`);
      await shot("renamed");
      await menu("更多", "文件操作", /撤销重命名/);
      await page.waitForTimeout(500);
      console.log(`[feedback] undone: toast "${await toast()}", files ${files()}`);
      console.log(`[feedback] grid: ${await names()} (want e f b c d a), counts ${JSON.stringify(await page.locator(".toolbar-filter i").allTextContents())}`);
      await page.keyboard.press("Escape");

      // The zoom stays from photo to photo until the photo is fitted again; - and + step through 75, 50, 25 %.
      const zoom = async () => ((await page.locator(".zoom-pill").count()) ? (await page.locator(".zoom-pill").textContent()).trim() : "-");
      const press = async (key) => {
        await page.keyboard.press(key);
        await page.waitForTimeout(200);
      };
      await page.locator(".cell").nth(0).dblclick();
      await page.locator(".viewer .pane .tier").first().waitFor();
      await page.waitForTimeout(500);
      await press("Z");
      const steps = [await zoom()];
      for (const key of ["-", "-", "-", "-", "=", "="]) {
        await press(key);
        steps.push(await zoom());
      }
      console.log(`[feedback] Z then - - - - = =: ${steps.join(" → ")}`);
      const canvas = async () => page.locator(".pane .canvas").first().evaluate((c) => c.style.transform);
      const before = await canvas();
      await press("ArrowRight");
      await page.waitForTimeout(600);
      console.log(`[feedback] next photo: "${await page.locator(".viewer-title strong").textContent()}" zoom ${await zoom()} (want ${steps.at(-1)}), ${before} → ${await canvas()}`);
      await shot("zoom-kept");
      await press("ArrowRight");
      await page.waitForTimeout(600);
      console.log(`[feedback] and the next: zoom ${await zoom()}`);
      await press("Meta+0");
      const fitted = await canvas();
      await press("ArrowRight");
      await page.waitForTimeout(600);
      console.log(`[feedback] fitted, then next: zoom ${await zoom()}, ${fitted} → ${await canvas()}`);
      await shot("fitted-next");

      // The custom order is kept beside the photos too: it is in the folder's .sift.json, and one
      // written there meanwhile comes in without being asked for.
      await page.keyboard.press("Escape");
      await page.locator(".cell").first().waitFor();
      await page.waitForTimeout(800);
      const kept = JSON.parse(readFileSync(join(root, ".sift.json"), "utf8"));
      console.log(`[feedback] .sift.json: order ${JSON.stringify(kept.order)} (want e f b c d a)`);
      kept.order = ["c.jpg", "a.jpg", "f.jpg", "b.jpg", "e.jpg", "d.jpg"];
      kept.saved = Date.now();
      writeFileSync(join(root, ".sift.json"), JSON.stringify(kept));
      const began = Date.now();
      while (Date.now() - began < 15000 && (await names()) !== "c.jpg a.jpg f.jpg b.jpg e.jpg d.jpg") await page.waitForTimeout(300);
      console.log(`[feedback] the order changed meanwhile: ${await names()} after ${((Date.now() - began) / 1000).toFixed(1)} s (want c a f b e d)`);
      await shot("order-from-elsewhere");

      // In a custom order, only a drag that leaves the window hands the files out.
      const handed = page.waitForRequest((r) => r.url().endsWith("/invoke/drag_out"), { timeout: 4000 }).catch(() => null);
      const held = await page.locator(".cell").nth(0).boundingBox();
      await page.mouse.move(held.x + held.width / 2, held.y + held.height / 2);
      await page.mouse.down();
      await page.mouse.move(held.x + held.width / 2, held.y + held.height + 30, { steps: 6 });
      const marked = await page.locator(".drop-mark").count();
      await page.mouse.move(0, held.y + held.height / 2, { steps: 4 });
      const out = await handed;
      await page.mouse.up();
      await page.waitForTimeout(300);
      console.log(`[feedback] a drag that leaves the window: mark inside ${marked}, handed ${out ? JSON.stringify(JSON.parse(out.postData()).paths.map((p) => p.split("/").pop())) : "(nothing)"}, marks now ${await page.locator(".drop-mark").count()}, order still ${await names()}`);
    });
    await session("feedback-share", { ...desktop, pick: root, settings: { sortBy: "custom", fileNames: true } }, async (page, shot) => {
      const names = async () => (await page.locator(".cell-name").allTextContents()).join(" ");
      await openLibrary(page);
      await page.locator(".cell-name").first().waitFor();
      console.log(`[feedback-share] another computer, the order from the file: ${await names()} (want c a f b e d)`);
      await shot("order");
    });
    rmSync(root, { recursive: true, force: true });
  }
}
// Focus points switched off stay off: on the next photo, back in the viewer, after a reload. Runs on the
// folder RAWS names, of photos that record their focus points.
if (process.env.RAWS && (!only || only.includes("af-persist"))) {
  await session("af-persist", { ...desktop, pick: process.env.RAWS }, async (page, shot) => {
    const on = () => page.getByRole("button", { name: "对焦点" }).getAttribute("aria-pressed");
    const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem("sift.settings")).focusPoints);
    await openLibrary(page);
    await page.locator(".cell").nth(0).dblclick();
    await page.locator(".tier.full.ready").waitFor({ timeout: 30000 });
    console.log(`[af-persist] at first: button ${await on()}`);
    await shot("on");
    await page.keyboard.press("Q");
    await page.waitForTimeout(200);
    console.log(`[af-persist] Q: button ${await on()}, setting ${await kept()}`);
    await page.keyboard.press("ArrowRight");
    await page.locator(".tier.full.ready").waitFor({ timeout: 30000 });
    console.log(`[af-persist] next photo: button ${await on()}`);
    await shot("off-next");
    await page.keyboard.press("Escape");
    await page.locator(".cell").nth(2).dblclick();
    await page.locator(".tier.full.ready").waitFor({ timeout: 30000 });
    console.log(`[af-persist] viewer again: button ${await on()}`);
    const settings = await page.evaluate(() => localStorage.getItem("sift.settings"));
    await page.context().addInitScript((s) => localStorage.setItem("sift.settings", s), settings);
    await page.reload();
    // The viewer that was open comes back by itself.
    await page.locator(".tier.full.ready").waitFor({ timeout: 30000 });
    console.log(`[af-persist] after a reload: button ${await on()}`);
    await page.keyboard.press("Q");
    await page.waitForTimeout(200);
    console.log(`[af-persist] Q again: button ${await on()}, setting ${await kept()}`);
    await shot("on-again");

    // Zoom steps on a photo larger than the screen.
    const zoom = async () => (await page.locator(".zoom-pill").textContent()).trim();
    const steps = [await zoom()];
    for (const key of ["Z", "-", "-", "-", "-", "=", "=", "="]) {
      await page.keyboard.press(key);
      await page.waitForTimeout(200);
      steps.push(`${key} ${await zoom()}`);
    }
    console.log(`[af-persist] zoom: ${steps.join(" → ")}`);
  });
}
/** A PNG of `w` × `h` pixels, each `[r, g, b, a]` from `at(x, y)`. */
function png(w, h, at) {
  const rows = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) Buffer.from(at(x, y)).copy(rows, y * (w * 4 + 1) + 1 + x * 4);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
await browser.close();
console.log(`screenshots in ${out}`);
