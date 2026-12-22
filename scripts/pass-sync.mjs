// The first pass started on one computer goes on at another: photos looked at
// and set aside travel in `.sift.json`, while only looking leaves no file.
// One bridge plays both computers, forgetting everything in between. Only
// writes disposable copies of the supplied JPEG.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const src = process.argv[2];
assert.ok(src && /\.jpe?g$/i.test(src), "Pass a JPEG for the temporary test folder");
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const dev = process.env.DEV ?? "http://localhost:1420";
const folder = mkdtempSync(join(tmpdir(), "sift-pass-"));
const results = join(folder, ".sift.json");
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const errors = [];
/** Opens the folder on a computer that has never seen it. */
const computer = async (work) => {
  await fetch(`${bridge}/invoke/dev_reset`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const context = await browser.newContext({ viewport: { width: 1350, height: 850 }, locale: "zh-CN" });
  const p = await context.newPage();
  p.setDefaultTimeout(8000);
  p.on("pageerror", (e) => errors.push(e.message));
  await p.addInitScript(() => localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, stacks: false, autoAdvance: true, xmpSync: false })));
  await p.goto(`${dev}/?bridge=${bridge}&pick=${encodeURIComponent(folder)}&platform=macos`);
  await p.locator(".welcome button.primary").click();
  await p.locator(".cell img").first().waitFor();
  await p.evaluate(async () => {
    const { useStore } = await import("/src/lib/store.ts");
    window.s = useStore.getState;
  });
  await work(p);
  await context.close();
};
const pass = (p) => p.evaluate(() => ({ viewed: [...s().viewed].sort(), later: Object.keys(s().later).sort() }));
const look = async (p, name) => {
  await p.evaluate((n) => s().openViewer(s().items.find((it) => it.id.endsWith("/" + n)).id), name);
  await p.waitForFunction((n) => s().viewed.has(n), name);
};
try {
  for (const name of "abcdef") copyFileSync(src, join(folder, `${name}.jpg`));
  await computer(async (p) => {
    await look(p, "a.jpg");
    await p.waitForTimeout(600);
    assert.ok(!existsSync(results), "looking at a photo makes no file");
    await p.evaluate(() => s().defer([s().items.find((it) => it.id.endsWith("/b.jpg")).id]));
    await p.waitForFunction(() => s().syncState === "saved");
    await look(p, "d.jpg");
    await p.evaluate(() => s().closeViewer());
    await p.evaluate(() => s().closeFolder());
    await p.evaluate(() => s().flushEdits());
    const file = JSON.parse(readFileSync(results, "utf8"));
    assert.deepEqual([file.viewed, file.later], [["a.jpg", "b.jpg", "d.jpg"], ["b.jpg"]]);
  });
  await computer(async (p) => {
    assert.deepEqual(await pass(p), { viewed: ["a.jpg", "b.jpg", "d.jpg"], later: ["b.jpg"] });
    await p.evaluate(() => s().startPass("unseen"));
    assert.deepEqual(await p.evaluate(() => s().viewer.ids.map((id) => id.split("/").at(-1))), ["c.jpg", "e.jpg", "f.jpg"], "only what nobody looked at");
  });
  assert.deepEqual(errors, []);
  console.log("The first pass goes on at another computer; only looking leaves no file.");
} finally {
  await browser.close();
  rmSync(folder, { recursive: true, force: true });
}
