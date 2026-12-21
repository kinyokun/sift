// Run with Vite and a dev bridge in an isolated TMPDIR. Only disposable copies are exported.
// DEV=http://127.0.0.1:1420 BRIDGE=http://127.0.0.1:4777 node scripts/export-presets.mjs image.jpg
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const dev = process.env.DEV ?? "http://localhost:1420";
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const source = process.argv[2];
assert(source && /\.jpe?g$/i.test(source), "Provide a JPEG to copy for the test");
const root = mkdtempSync(join(tmpdir(), "sift-presets-"));
const input = join(root, "photos"), output = join(root, "out");
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const errors = [];
try {
  mkdirSync(input);
  mkdirSync(output);
  for (const file of ["a.jpg", "b.jpg"]) copyFileSync(source, join(input, file));
  writeFileSync(join(output, "a.jpg"), "pre-existing");
  const page = await browser.newPage({ viewport: { width: 1300, height: 860 }, locale: "zh-CN" });
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((dest) => {
    localStorage.setItem("sift.exportDest", dest);
    localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, localOnly: true, stacks: false }));
  }, output);
  await page.route("**/invoke/last_session", (route) =>
    route.fulfill({ contentType: "application/json", body: "null", headers: { "Access-Control-Allow-Origin": "*" } }));
  const sheet = page.locator(".sheet");
  const button = (name) => sheet.getByRole("button", { name, exact: true });
  const tab = (name) => sheet.getByRole("tab", { name, exact: true });
  const toggle = (label) => sheet.locator(".row", { has: page.locator(".row-label > span", { hasText: label }) }).getByRole("switch");
  const goto = async () => {
    await page.goto(dev + "/?bridge=" + bridge + "&pick=" + encodeURIComponent(input) + "&platform=macos");
    await page.locator(".welcome button.primary").click();
    await page.locator(".cell img").first().waitFor();
    await page.waitForLoadState("networkidle");
    await page.evaluate(async () => {
      const { useStore } = await import("/src/lib/store.ts");
      window.st = useStore.getState;
      st().setSheet("export");
    });
    await sheet.waitFor();
  };
  const screenshot = async (name) => {
    if (!process.env.PRESET_SHOTS) return;
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(process.env.PRESET_SHOTS, name + ".png") });
  };
  const fit = async () => {
    await page.waitForTimeout(350);
    const delta = await page.locator(".sheet-body").evaluate((node) => node.scrollWidth - node.clientWidth);
    assert(delta <= 1, "Horizontal overflow: " + delta);
  };
  await goto();
  assert.equal(await tab("复制原片").getAttribute("aria-selected"), "true");
  await tab("生成 JPG").click();
  await sheet.getByText("1 个同名将跳过").waitFor();
  await screenshot("delivery");
  await toggle("水印").click();
  await sheet.locator(".mark-text textarea").fill("");
  await sheet.getByRole("alert").waitFor();
  assert.equal(await button("开始").isEnabled(), true);
  await screenshot("empty-mark");
  await button("开始").click();
  await page.locator(".report").waitFor();
  assert.equal(readFileSync(join(output,"a.jpg"), "utf8"), "pre-existing");
  assert.equal(readdirSync(output).length, 2);
  await button("打开目录").click();
  await button("复制本次文件").click();
  await sheet.getByText("已复制本次生成的 1 个文件").waitFor();
  await button("继续导出").click();
  await sheet.locator(".mark-text textarea").fill("Studio Proof");
  await toggle("重命名").click();
  await sheet.locator(".rename input.text").first().fill("proof_{seq}");
  await sheet.locator(".rename input[type=number]").fill("7");
  await sheet.locator(".row select").first().selectOption("1080");
  await button("存为预设").click();
  await sheet.getByLabel("预设名称").fill("客户 A");
  await button("存为预设").click();
  await tab("分享 JPG").click();
  assert.equal(await sheet.locator(".row select").first().inputValue(), "2048");
  await tab("生成 JPG").click();
  assert.equal(await sheet.locator(".row select").first().inputValue(), "1080");
  assert.equal(await sheet.locator(".mark-text textarea").inputValue(), "Studio Proof");
  await tab("复制原片").click();
  await tab("仅复制非 RAW").click();
  await page.keyboard.press("Escape");
  await goto();
  assert.equal(await tab("仅复制非 RAW").getAttribute("aria-selected"), "true");
  await sheet.getByLabel("导出预设").selectOption({ label: "客户 A" });
  await sheet.locator("summary").click();
  await button("原片备份").click();
  await button("社交分享").click();
  await button("参数边框").click();
  await button("小红书 3:4").click();
  await sheet.locator(".export-check").getByText("2 张照片 · 10 个文件").waitFor();
  await screenshot("multi");
  await button("开始").click();
  await page.locator(".report").waitFor({timeout:30000});
  assert.deepEqual(readdirSync(join(output,"客户 A")).sort(),["proof_007.jpg","proof_008.jpg"]);
  for(const d of ["原片备份","社交分享","参数边框","小红书 3×4"]) assert.equal(readdirSync(join(output,d)).length,2);
  const portrait = await page.evaluate(async (bytes) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: "image/jpeg" }));
    return [image.width, image.height];
  }, Array.from(readFileSync(join(output, "小红书 3×4", "a.jpg"))));
  assert(portrait[1] <= 2160 && portrait[0] * 4 === portrait[1] * 3, "Portrait 3:4 dimensions");
  assert.deepEqual(readFileSync(join(output,"原片备份","b.jpg")),readFileSync(join(input,"b.jpg")));
  await button("复制本次文件").click();
  await sheet.getByText("已复制本次生成的 10 个文件").waitFor();
  await screenshot("report");
  writeFileSync(join(output, "客户 A", "proof_007.jpg"), "changed after export");
  await button("复制本次文件").click();
  await sheet.getByText(/部分文件已移动/).waitFor();
  await button("继续导出").click();
  await page.evaluate(() => st().setSettings({ lang:"en" }));
  await page.setViewportSize({ width: 390, height: 844 });
  await tab("Make JPEG").waitFor();
  await fit();
  await screenshot("narrow");
  await tab("Copy originals").click();
  await fit();
  await screenshot("narrow-copy");
  // Loading and missing watermarks must never block the export action.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/invoke/watermark", async (route) => {
    await held;
    await route.fulfill({ body: Buffer.alloc(0), headers: { "Access-Control-Allow-Origin": "*" } });
  });
  await page.evaluate(() => {
    const book = JSON.parse(localStorage.getItem("sift.exportProfiles.v1"));
    book.current = "jpeg";
    const draft = book.drafts.jpeg;
    draft.marked = true;
    draft.marks[0].kind = "picture";
    draft.marks[0].picture = "1234567890abcde0";
    draft.markId = draft.marks[0].id;
    localStorage.setItem("sift.exportProfiles.v1", JSON.stringify(book));
  });
  await goto();
  await sheet.getByText(/正在读取水印图片/).waitFor();
  assert(await button("开始").isEnabled());
  release();
  await sheet.getByText(/未找到水印图片/).waitFor();
  assert(await button("开始").isEnabled());
  await button("开始").click();
  await sheet.getByText(/已跳过不可用的水印/).waitFor();
  await button("完成").click();
  await page.evaluate(() => {
    st().openViewer(st().items[0].id);
    st().setSheet("exportWinner");
  });
  await sheet.waitFor();
  assert.equal(await sheet.locator(".segmented").first().getByRole("tab").count(), 1);
  await sheet.locator(".export-check").getByText("1 张照片 · 1 个文件").waitFor();
  assert.deepEqual(errors,[]);
  console.log("Profiles, mode memory, mark warning, conflict check, named multi-export, copy receipts, locale and narrow width passed.");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
