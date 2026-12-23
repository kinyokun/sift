// "Sharpest" in the burst strip goes to the frame that is in focus, marks it
// and says how the others compare. The frames are made here, blurred by known
// amounts; only the grouping is stood in for, since they have no maker note.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const dev = process.env.DEV ?? "http://localhost:1420";
const folder = mkdtempSync(join(tmpdir(), "sift-sharpest-"));
const blur = [5, 2, 0, 3];
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
try {
  const p = await browser.newPage({ viewport: { width: 1350, height: 850 }, locale: "zh-CN" });
  p.setDefaultTimeout(8000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  for (const [i, px] of blur.entries()) {
    const url = await p.evaluate((px) => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 1500, height: 1000 });
      const c = canvas.getContext("2d");
      for (let n = 0; n < 3000; n++) {
        c.fillStyle = `hsl(${(n * 47) % 360} 40% ${20 + ((n * 13) % 60)}%)`;
        c.fillRect((n * 7919) % 1500, (n * 104729) % 1000, 4 + (n % 40), 4 + ((n * 3) % 40));
      }
      const out = Object.assign(document.createElement("canvas"), { width: 1500, height: 1000 });
      const o = out.getContext("2d");
      o.filter = px ? `blur(${px}px)` : "none";
      o.drawImage(canvas, 0, 0);
      return out.toDataURL("image/jpeg", 0.92);
    }, px);
    writeFileSync(join(folder, `${i + 1}.jpg`), Buffer.from(url.split(",")[1], "base64"));
  }
  await p.route("**/invoke/last_session", (r) => r.fulfill({ contentType: "application/json", body: "null", headers: { "Access-Control-Allow-Origin": "*" } }));
  let compared = 0;
  const delayed = Promise.withResolvers();
  await p.route("**/invoke/compare_sharpness", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await delayed.promise;
    await route.continue();
  });
  p.on("request", (r) => r.url().endsWith("/invoke/compare_sharpness") && r.method() === "POST" && compared++);
  await p.addInitScript(() => localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, xmpSync: false })));
  await p.route("**/invoke/group_shots", (r) =>
    r.fulfill({ contentType: "application/json", body: JSON.stringify([{ kind: "burst", ids: r.request().postDataJSON().paths }]), headers: { "Access-Control-Allow-Origin": "*" } }));
  await p.goto(`${dev}/?bridge=${bridge}&pick=${encodeURIComponent(folder)}&platform=macos`);
  await p.locator(".welcome button.primary").click();
  await p.locator(".cell img").first().waitFor();
  await p.locator(".cell").first().click();
  await p.keyboard.press("Enter");
  const button = p.locator(".stack-strip").getByRole("button", { name: "最清晰" });
  const frames = p.locator(".stack-strip-track button");
  await button.click();
  await p.locator('.stack-strip [aria-busy="true"]').waitFor();
  await frames.nth(2).click({ modifiers: ["Shift"] });
  delayed.resolve();
  await p.locator(".stack-strip i.best").waitFor();
  assert.equal(await frames.first().getAttribute("aria-current"), "true", "a manual selection prevents a late jump");
  assert.equal(await p.locator(".stack-strip-track button.picked").count(), 3);
  await button.click();
  assert.equal(await p.locator(".stack-strip-track button.picked").count(), 3, "choosing a selected frame preserves the group");
  assert.equal(await frames.nth(2).locator("i.best").count(), 1, "the frame in focus carries the mark");
  assert.equal(await frames.nth(2).getAttribute("aria-current"), "true", "and is the one on screen");
  const names = await frames.evaluateAll((all) => all.map((b) => b.getAttribute("aria-label")));
  const scores = names.map((n) => Number(/(\d+)%/.exec(n)?.[1]));
  assert.equal(scores[2], 100);
  assert.ok(scores[1] > scores[3] && scores[3] > scores[0], `the others in order of blur: ${names.join(", ")}`);
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT });
  await frames.first().click();
  await button.click();
  assert.equal(await frames.nth(2).getAttribute("aria-current"), "true");
  assert.equal(compared, 1, "a burst is compared once");
  if (process.env.SHOT) {
    await p.setViewportSize({ width: 420, height: 800 });
    await p.waitForTimeout(500);
    await p.screenshot({ path: process.env.SHOT.replace(".png", "-narrow.png") });
  }
  assert.deepEqual(errors, []);
  console.log(`The sharpest frame of a burst is found, marked and shown (${scores.join(", ")}%).`);
} finally {
  await browser.close();
  rmSync(folder, { recursive: true, force: true });
}
