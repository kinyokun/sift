// Run with Vite and a bridge as in scripts/filter-selection.mjs. The test only opens temporary copies.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const src = process.argv[2];
assert.ok(src && /\.jpe?g$/i.test(src), "Pass a sample JPEG to copy for the test.");
const dev = process.env.DEV ?? "http://localhost:1420";
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const folder = mkdtempSync(join(tmpdir(), "sift-compare-"));
const files = "abcdefghijkl".split("").map((letter) => letter + ".jpg");
const errors = [];
try {
  for (const file of files) copyFileSync(src, join(folder, file));
  for (const mobile of [false, true]) {
    const page = await browser.newPage({
      viewport: mobile ? { width: 375, height: 812 } : { width: 1350, height: 870 },
      locale: mobile ? "en-US" : "zh-CN", hasTouch: mobile, isMobile: mobile,
    });
    page.setDefaultTimeout(8000);
    page.on("pageerror", (e) => {
      console.error(e.message);
      errors.push(e.message);
    });
    await page.route(/\/invoke\/(last|load|save)_session$/, (route) =>
      route.fulfill({ contentType: "application/json", body: "null", headers: { "Access-Control-Allow-Origin": "*" } }),
    );
    await page.addInitScript(() => localStorage.setItem("sift.settings",
      JSON.stringify({ onboarded: true, folderResults: false, xmpSync: false, stacks: false, infoPinned: false })));
    await page.goto(dev + "/?bridge=" + bridge + "&pick=" + encodeURIComponent(folder) + (mobile ? "&platform=ios&mobile" : "&platform=macos"));
    await page.locator(".welcome button.primary").click();
    await page.locator(".cell img").first().waitFor();
    await page.waitForLoadState("networkidle");
    await page.evaluate(async () => {
      const { useStore } = await import("/src/lib/store.ts");
      window.state = useStore.getState;
      window.selectByName = (files) => state().select(state().items.filter((it) => files.includes(it.name)).map((it) => it.id));
      useStore.setState({ flags: { "a.jpg": -1, "k.jpg": 1 } });
    });
    const shot = async (name) => {
      if (process.env.REVIEW_SHOTS) await page.screenshot({ path: join(process.env.REVIEW_SHOTS, name + ".png") });
    };
    const check = async (names) => {
      await page.waitForFunction((expected) => {
        const shown = Array.from(document.querySelectorAll(".slot-name span")).map((el) => el.textContent[0]).join("");
        return shown === expected && !document.querySelector(".review-bar .button:disabled");
      }, names).catch(async (error) => {
        console.error("Expected panes", names, "got", await page.locator(".slot-name span").allTextContents());
        await shot("comparison-failure");
        throw error;
      });
    };
    const compare = async (names) => {
      await page.evaluate((ids) => window.selectByName(ids), names.split("").map((x) => x + ".jpg"));
      await page.keyboard.press("c");
    };
    const flags = () => page.evaluate(() => window.state().flags);
    if (!mobile) {
      await compare("ace");
      await check("ace");
      await page.keyboard.press("ArrowRight");
      await check("cae");
      await page.locator(".slot-name").nth(1).click();
      assert.deepEqual(await page.locator(".compare-picker button").evaluateAll((bs) => bs.map((b) => b.ariaLabel)), ["a.jpg", "c.jpg", "e.jpg"]);
      await page.locator(".compare-picker button").nth(2).click();
      await check("cea");
      await page.locator(".pane-count button").first().click();
      await check("ce");
      await page.keyboard.press("Shift+c");
      await check("cea");
      await shot("scoped");
      await page.locator(".compare-scope").click();
      await check("cea");
      await page.locator(".slot-step").first().click();
      await check("bea");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.locator(".viewer").waitFor({ state: "hidden" });
      await compare("acegik");
      await check("ac");
      await page.keyboard.press("ArrowRight");
      await check("ce");
      await page.keyboard.press("Control+z");
      await check("ac");
      await page.keyboard.press("Escape");
      await page.locator(".viewer").waitFor({ state: "hidden" });
      assert.deepEqual(await flags(), { "a.jpg": -1, "k.jpg": 1 });
    }
    await compare("acegik");
    await check("ac");
    await page.waitForLoadState("networkidle");
    await shot(mobile ? "phone" : "round");
    assert.ok(await page.locator(".review-bar button").evaluateAll((bs) =>
      bs.every((b) => b.getBoundingClientRect().left >= 0 && b.getBoundingClientRect().right <= innerWidth)));
    await page.locator(".review-second").click();
    await check("ce");
    await page.keyboard.press("x");
    await page.keyboard.press("3");
    await page.keyboard.press("ArrowLeft");
    await check("cg");
    await page.keyboard.press("ArrowRight");
    await check("gi");
    await page.keyboard.press("ArrowLeft");
    await check("gk");
    await page.keyboard.press("ArrowRight");
    await check("k");
    await page.locator(".review-bar .icon-button").last().click();
    await check("gk");
    await page.locator(".review-first").click();
    await check("g");
    await shot(mobile ? "phone-final" : "final");
    assert.deepEqual(await flags(), { "a.jpg": -1, "k.jpg": 1 });
    if (mobile) await page.locator(".review-confirm").tap();
    else await page.keyboard.press("Enter");
    await page.locator(".viewer").waitFor({ state: "hidden" });
    assert.deepEqual(await flags(), { "a.jpg": -1, "k.jpg": 1, "g.jpg": 1 });
    assert.deepEqual(errors, []);
    console.log((mobile ? "Mobile" : "Desktop") + " comparison review passed.");
    await page.close();
  }
} finally {
  await browser.close();
  rmSync(folder, { recursive: true, force: true });
}
