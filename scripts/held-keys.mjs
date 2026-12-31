// A key held a moment too long marks one photo, not the run of photos after it,
// and still turns pages. Only writes disposable copies of the supplied JPEG.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const src = process.argv[2];
assert.ok(src && /\.jpe?g$/i.test(src), "Pass a JPEG for the temporary test folder");
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const dev = process.env.DEV ?? "http://localhost:1420";
const folder = mkdtempSync(join(tmpdir(), "sift-held-"));
const files = Array.from({ length: 12 }, (_, i) => join(folder, `${String(i + 10)}.jpg`));
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const reply = (r, body) => r.fulfill({ contentType: "application/json", body: JSON.stringify(body), headers: { "Access-Control-Allow-Origin": "*" } });
try {
  for (const file of files) copyFileSync(src, file);
  const p = await browser.newPage({ viewport: { width: 1350, height: 850 }, locale: "zh-CN" });
  p.setDefaultTimeout(8000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.route("**/invoke/last_session", (r) => reply(r, null));
  // Nothing but the copies may ever be deleted by this script.
  await p.route("**/invoke/delete_photos", (r) => {
    for (const file of r.request().postDataJSON().shots.flat()) if (file.startsWith(folder)) rmSync(file, { force: true });
    return reply(r, { failed: [], reason: null, locked: [] });
  });
  await p.addInitScript(() => localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, stacks: false, autoAdvance: true, xmpSync: false })));
  await p.goto(`${dev}/?bridge=${bridge}&pick=${encodeURIComponent(folder)}&platform=macos`);
  // This is the first cold start on CI. Keep the shorter interaction
  // timeout for every keyboard assertion after the app has opened.
  await p.locator(".welcome button.primary").click({ timeout: 20000 });
  await p.locator(".cell img").first().waitFor();
  await p.evaluate(async () => {
    const { useStore } = await import("/src/lib/store.ts");
    window.s = useStore.getState;
  });
  /** One press and the repeats a finger left on the key makes. */
  const hold = async (key, repeats = 5) => {
    const keys = key.split("+");
    for (const k of keys.slice(0, -1)) await p.keyboard.down(k);
    for (let i = 0; i <= repeats; i++) {
      await p.keyboard.down(keys.at(-1));
      await p.waitForTimeout(80);
    }
    for (const k of keys.toReversed()) await p.keyboard.up(k);
    await p.waitForFunction(() => s().pendingRatings === 0);
    await p.waitForTimeout(300);
  };
  const place = () => p.evaluate(() => s().viewer?.index);
  const count = (what) => p.evaluate((w) => (w === "rejected" ? Object.values(s().flags).filter((f) => f === -1) : Object.values(s().ratings).filter((r) => r === 3)).length, what);

  await p.locator(".cell").first().click();
  await p.keyboard.press("Enter");
  await p.locator(".viewer").waitFor();
  await hold("x");
  assert.deepEqual([await count("rejected"), await place()], [1, 1], "X in the viewer");
  await hold("3");
  assert.deepEqual([await count("rated"), await place()], [1, 2], "a star in the viewer");
  // The viewer coalesces repeat events while the next photo is decoding.
  // Hold the same key across two real page turns, rather than assuming
  // they both fit into a fixed time on the CI runner.
  const from = await place();
  await p.keyboard.down("ArrowRight");
  try {
    await p.waitForFunction((i) => s().viewer?.index === i, from + 1);
    await p.keyboard.down("ArrowRight"); // repeat, without keyup
    await p.waitForFunction((i) => s().viewer?.index === i, from + 2);
  } finally {
    await p.keyboard.up("ArrowRight");
  }
  assert.equal(await place(), from + 2, "the arrows still turn pages while held");
  await hold("Meta+Backspace");
  assert.equal(files.filter(existsSync).length, 11, "one photo deleted from the viewer");
  await p.waitForFunction(() => s().items.length === 11);
  await p.keyboard.press("Escape");
  await p.locator(".viewer").waitFor({ state: "detached" });

  await p.locator(".cell").first().click();
  await hold("Meta+Backspace");
  assert.equal(files.filter(existsSync).length, 10, "one photo deleted from the grid");
  await p.waitForFunction(() => s().items.length === 10);
  await p.locator(".cell").first().click();
  const cursor = () => p.evaluate(() => s().items.findIndex((it) => it.id === s().cursor));
  await hold("ArrowRight", 3);
  assert.ok((await cursor()) >= 2, "the arrows still move through the grid while held");
  await hold("f");
  assert.equal(await p.evaluate(() => Object.values(s().flags).filter((f) => f === 1).length), 1, "F in the grid does not toggle back");
  assert.deepEqual(errors, []);
  console.log("Held keys mark, rate and delete one photo; the arrows keep going.");
} finally {
  await browser.close();
  rmSync(folder, { recursive: true, force: true });
}
