// node --experimental-strip-types scripts/straighten.mjs
// Add a folder with a landscape JPEG for the real slider test. Run the dev bridge
// and Vite as for shots.mjs, with a fresh TMPDIR for the bridge.
import assert from "node:assert/strict";
import { fitCrop, spin } from "../src/lib/turn.ts";

const crops = [
  { x: 0, y: 0, w: 1, h: 1 },
  { x: 0.5, y: 0, w: 0.5, h: 0.5 },
  { x: 0, y: 0, w: 0.3, h: 0.3 },
  { x: 0.1, y: 0.72, w: 0.65, h: 0.28 },
];
for (const size of [{ w: 6000, h: 4000 }, { w: 4000, h: 6000 }, { w: 1000, h: 1000 }]) {
  for (const box of crops) {
    let last;
    for (let step = -450; step <= 450; step++) {
      const angle = step / 10;
      const c = fitCrop(box, angle, size);
      assert.ok(c.w > 0 && c.h > 0 && Math.abs(c.w / c.h - box.w / box.h) < 1e-8);
      for (const x of [c.x, c.x + c.w]) for (const y of [c.y, c.y + c.h]) {
        for (const v of [x, y, ...spin(x, y, -angle, size)]) assert.ok(v >= -1e-6 && v <= 1 + 1e-6, "empty corner at " + angle);
      }
      // A tenth of a degree must never send the frame back to the middle.
      if (last) for (const k of ["x", "y", "w", "h"]) assert.ok(Math.abs(last[k] - c[k]) < 0.01, k + " jumped at " + angle);
      assert.deepEqual(fitCrop(c, angle, size), c);
      if (!step) assert.deepEqual(c, box);
      last = c;
    }
  }
}
console.log("Crop continuity, coverage and aspect passed from -45° to 45°.");

const folder = process.argv[2];
if (folder) {
  const { chromium } = await import("playwright-core");
  const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
  const dev = process.env.DEV ?? "http://localhost:1420";
  const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
  try {
    for (const mobile of [false, true]) {
      const viewport = mobile ? { width: 390, height: 844 } : { width: 1320, height: 860 };
      const page = await browser.newPage({ viewport, deviceScaleFactor: 2, hasTouch: mobile, isMobile: mobile, locale: "zh-CN" });
      // Leave the bridge's saved sessions and the photo folder untouched.
      await page.route(/\/invoke\/(last|load|save)_session$/, (route) =>
        route.fulfill({ contentType: "application/json", body: "null", headers: { "Access-Control-Allow-Origin": "*" } }),
      );
      await page.addInitScript(() => localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, folderResults: false })));
      await page.goto(dev + "/?bridge=" + bridge + "&pick=" + encodeURIComponent(folder) + (mobile ? "&mobile&platform=ios" : ""));
      await page.locator(".welcome button.primary").click();
      const cell = page.locator(".cell").first();
      await (mobile ? cell.tap() : cell.dblclick());
      await page.locator(".tier.full.ready, .tier.whole").first().waitFor();
      const open = async () => {
        await page.locator('.dock [aria-label="裁剪预览"]').click();
        await page.getByRole("menuitem", { name: "原始比例" }).click();
        await page.locator(".crop-frame").waitFor();
      };
      await open();
      const slider = page.locator(".straighten .slider");
      const field = page.locator(".straighten .num-field input");
      const frame = () => page.locator(".crop-frame").boundingBox();
      const start = await frame();
      const track = await slider.boundingBox();
      const x = Math.round(track.x + track.width / 2);
      const y = track.y + track.height / 2;
      assert.ok(track.x >= 0 && track.x + track.width <= viewport.width);
      let at = 0;
      for (const end of [-36, 36]) {
        const dir = Math.sign(end - at);
        await page.mouse.move(x + at, y);
        await page.mouse.down();
        let angle = Number(await slider.inputValue());
        while (at !== end) {
          at += dir;
          await page.mouse.move(x + at, y);
          const next = Number(await slider.inputValue());
          assert.ok((next - angle) * dir >= 0 && Math.abs(next - angle) < 1.2, "angle reversed or jumped");
          assert.deepEqual(await slider.boundingBox(), track, "slider moved under pointer");
          angle = next;
        }
        await page.mouse.up();
        assert.equal(Number(await slider.inputValue()), angle);
        assert.ok(dir * angle > 20);
      }
      const type = async (angle) => {
        await field.fill(String(angle));
        await field.press("Enter");
      };
      await type(0);
      assert.deepEqual(await frame(), start, "successive drags shrank the crop");
      await type(-12.35);
      const before = await frame();
      await page.locator(".crop-bar button.primary").click();
      await open();
      assert.equal(await field.inputValue(), "-12.35");
      assert.deepEqual(await frame(), before, "crop shifted on reopening");
      await page.close();
      console.log(viewport.width + "px slider, release, reset and reopen passed.");
    }
  } finally {
    await browser.close();
  }
}
