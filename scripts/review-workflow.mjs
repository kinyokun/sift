// Vite and a dedicated local bridge, as in scripts/compare-selection.mjs.
// Uses real file scanning, preview serving and store. Face positions are fixed
// fixtures so this test does not require photos of people or model inference.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const src = process.argv[2];
assert.ok(src && /\.jpe?g$/i.test(src), "Pass a sample JPEG to copy for the test.");
const dev = process.env.DEV ?? "http://localhost:1420";
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const root = mkdtempSync(join(tmpdir(), "sift-review-"));
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
try {
  for (const mobile of [false, true]) {
    const folder = join(root, mobile ? "phone" : "desktop");
    mkdirSync(folder);
    const exported = mobile ? join(folder, "Export") : join(root, "exported");
    if (!mobile) mkdirSync(exported);
    for (const c of "abcdefghi") copyFileSync(src, join(folder, c + ".jpg"));
    const page = await browser.newPage({
      viewport: mobile ? { width: 375, height: 812 } : { width: 1320, height: 840 },
      locale: mobile ? "en-US" : "zh-CN", hasTouch: mobile, isMobile: mobile,
    });
    const errors = [];
    page.on("pageerror", (e) => { errors.push(e.message); console.error(e.message); });
    page.setDefaultTimeout(9000);
    const fulfill = (route, result) => route.fulfill({
      contentType: "application/json", body: JSON.stringify(result), headers: { "Access-Control-Allow-Origin": "*" },
    });
    await page.route(/\/invoke\/(last|load|save|set_last)_session$/, (route) => fulfill(route, null));
    await page.route("**/invoke/locate_eyes", (route) => {
      // The same three face positions, different focus and order in the adjacent frame.
      const right = route.request().postDataJSON().path.endsWith("c.jpg");
      const faces = (right ? [0.78, 0.51, 0.23] : [0.49, 0.22, 0.79])
        .map((x) => ({ x, y: 0.43, face: [x - 0.09, 0.3, 0.18, 0.29] }));
      return fulfill(route, { ...faces[0], kind: "face", faces });
    });
    await page.addInitScript(() => localStorage.setItem("sift.settings",
      JSON.stringify({ onboarded: true, folderResults: false, xmpSync: false, stacks: false, infoPinned: false })));
    const url = dev + "/?bridge=" + bridge + "&pick=" + encodeURIComponent(folder) + (mobile ? "&platform=ios&mobile" : "&platform=macos");
    const load = async () => {
      await page.goto(url);
      await page.locator(".welcome button.primary").click();
      await page.locator(".cell img").first().waitFor();
      await page.waitForLoadState("networkidle");
      await page.evaluate(async () => {
        const { useStore } = await import("/src/lib/store.ts");
        window.state = useStore.getState;
      });
    };
    const key = (k) => page.keyboard.press(k);
    const click = (selector) => page.locator(selector).first().click();
    const shot = async (label) => {
      if (process.env.REVIEW_SHOTS) await page.screenshot({ path: join(process.env.REVIEW_SHOTS, (mobile ? "en-" : "zh-") + label + ".png") });
    };
    const compare = async (names) => {
      await page.evaluate((wanted) => state().select(state().items.filter((it) => wanted.includes(it.name[0])).map((it) => it.id)), names);
      await key("c");
    };
    const check = async (names) => page.waitForFunction((wanted) => {
      const seen = [...document.querySelectorAll(".slot-name span")].map((s) => s.textContent[0]).join("");
      return seen === wanted && !document.querySelector(".review-bar .button:disabled");
    }, names);
    const fits = async (selector) => {
      const buttons = page.locator(selector);
      assert(await buttons.count());
      assert(await buttons.evaluateAll((bs) => bs.every((b) => {
        const r = b.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
      })), selector);
    };
    try {
      await load();
      await compare("aceg");
      await check("aceg");
      await click(".pane-count button");
      await check("ac");
      await click(".slot-pin");
      await key("ArrowRight");
      await check("ae");
      await key("ArrowRight");
      await check("ag");
      await shot("pinned");
      await key("ArrowLeft");
      await check("ae");
      await key("ArrowLeft");
      await check("ac");
      await key("e");
      const counter = page.locator(".face-position");
      await counter.waitFor();
      await page.waitForFunction(() => document.querySelectorAll(".pane.zoomed").length === 2);
      await key("Shift+Tab");
      await key("]");
      assert.match(await counter.textContent(), /2 \/ 3/);
      await key("Shift+Tab");
      assert.match(await counter.textContent(), /3 \/ 3/);
      await counter.click();
      await page.locator(".faces-grid button").last().waitFor();
      await fits(".faces-grid button");
      await page.locator(".faces-grid img").evaluateAll((photos) => Promise.all(photos.map((image) => image.decode())));
      await shot("faces-fixture");
      await page.locator(".faces-grid button").nth(1).click();
      assert.match(await counter.textContent(), /2 \/ 3/);
      await key("[");
      assert.match(await counter.textContent(), /1 \/ 3/);
      await key("e");
      await key("Escape");
      await key("Escape");
      await compare("acegi");
      await check("ac");
      await key("ArrowRight");
      await check("ce");
      await key("ArrowLeft");
      await check("cg");
      await load();
      await page.locator(".review-resume").waitFor();
      await fits(".review-notice button");
      await shot("resume");
      await click(".review-resume");
      await check("cg");
      await key("Control+z");
      await check("ce");
      await key("ArrowRight");
      await check("eg");
      await key("ArrowLeft");
      await check("ei");
      await key("ArrowLeft");
      await check("e");
      await click(".review-confirm");
      await page.locator(".review-export").waitFor();
      await fits(".review-notice button");
      await shot("winner");
      await click(".review-edit");
      await page.locator(".viewer-title strong").waitFor();
      assert.equal(await page.locator(".viewer-title strong").innerText(), "e.jpg");
      await key("Escape");
      await page.evaluate((path) => localStorage.setItem("sift.exportDest", path), exported);
      await click(".review-export");
      await page.locator(".sheet").waitFor();
      assert.deepEqual(await page.evaluate(() => [state().sheet, state().viewer.ids.map((id) => state().itemById.get(id).name)]), ["exportWinner", ["e.jpg"]]);
      await page.locator(".sheet .segmented").first().waitFor();
      assert.equal(await page.locator(".sheet .segmented").first().locator("button").count(), 1);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(450);
      await shot("winner-export");
      await page.locator(".sheet footer button.primary").click();
      await page.locator(".report").waitFor({ timeout: 30000 });
      const outputs = readdirSync(exported).filter((name) => /\.jpg$/i.test(name));
      assert.equal(outputs.length, 1);
      assert.match(outputs[0], /^e(?:_framed)?\.jpg$/i);
      await page.locator(".sheet footer button").last().click();
      await page.locator(".sheet").waitFor({ state: "hidden" });
      await key("Escape");
      await click(".review-resume");
      await check("ac");
      await key("ArrowRight");
      await check("ce");
      await key("Escape");
      await page.locator(".review-resume").waitFor();
      renameSync(join(folder, "c.jpg"), join(folder, "c.missing"));
      await load();
      await page.locator(".review-caption span").waitFor();
      await shot("missing");
      await click(".review-resume");
      await check("ae");
      await key("Escape");
      await click(".review-discard");
      await page.locator(".review-notice").waitFor({ state: "hidden" });
      assert.deepEqual(errors, []);
      console.log(mobile ? "EN narrow" : "ZH desktop", "pinning, face review, resume + undo, single winner export, re-review and missing files passed.");
    } catch (e) {
      await shot("error");
      console.error((await page.locator("body").innerText()).slice(-500));
      throw e;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
