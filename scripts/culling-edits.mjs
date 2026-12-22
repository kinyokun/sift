// Against an isolated dev bridge and Vite. Only writes disposable copies of the supplied JPEG.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const src = process.argv[2];
assert.ok(src && /\.jpe?g$/i.test(src), "Pass a JPEG for the temporary test folder");
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const dev = process.env.DEV ?? "http://localhost:1420";
const folder = mkdtempSync(join(tmpdir(), "sift-edits-"));
const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
try {
  for (const name of ["a", "b", "c", "d"]) copyFileSync(src, join(folder, name + ".jpg"));
  const p = await browser.newPage({ viewport: { width: 1350, height: 850 }, locale: "zh-CN" });
  p.setDefaultTimeout(8000);
  const errors = [], writes = [];
  p.on("pageerror", e => errors.push(e.message));
  await p.route("**/invoke/last_session", (r) => r.fulfill({ contentType: "application/json", body: "null", headers: { "Access-Control-Allow-Origin": "*" } }));
  await p.addInitScript(() => {
    if (!localStorage.getItem("sift.settings")) localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, localOnly: true, stacks: false }));
  });
  p.on("request", r => {
    if (/\/invoke\/(set_ratings|sync_xmp|delete_photos|rename_photos|unlock_photos)$/.test(r.url())) writes.push(r.url());
  });
  const open = async () => {
    await p.goto(dev + "/?bridge=" + bridge + "&pick=" + encodeURIComponent(folder) + "&platform=macos");
    await p.locator(".welcome button.primary").click();
    await p.locator(".cell img").first().waitFor();
    await p.waitForLoadState("networkidle");
    await p.evaluate(async () => {
      const { useStore } = await import("/src/lib/store.ts");
      window.s = useStore.getState;
      window.ids = s().items.map((it) => it.id);
    });
  };
  const press = (key) => p.keyboard.press(key);
  const cell = (id) => p.locator('.cell[data-id$="' + id + '.jpg"]');
  const grades = () => p.evaluate(() => ids.map((id) => s().ratings[id] || 0));
  await open();
  await p.evaluate(() => s().rate(ids, 0));
  await p.locator(".sb-stars-row button", { hasText: "0★" }).click();
  await cell("a").click();
  await cell("b").click({ modifiers: ["ControlOrMeta"] });
  await press("4");
  assert.deepEqual(await grades(), [4,4,0,0]);
  assert.deepEqual(await p.evaluate(() => [s().selection.length, s().hiddenSelection.length]), [0,2]);
  assert.equal(await p.locator(".selection-bar").count(), 0);
  await press("Control+z");
  assert.deepEqual(await grades(), [0,0,0,0]);
  assert.equal(await p.locator(".cell.selected").count(), 2);
  await press("Control+Shift+z");
  assert.deepEqual(await grades(), [4,4,0,0]);
  await p.locator(".filter-pill").click();
  await press("f");
  await press("Control+z");
  assert.deepEqual(await p.evaluate(() => s().flags), {});
  await press("Control+y");
  assert.deepEqual(await p.evaluate(() => s().flags), {"a.jpg":1, "b.jpg":1});
  await p.evaluate(() => {
    const tag = s().addTag("Proof");
    s().tag(ids, tag);
    s().setCrop([ids[0]], [0.1,0.2,0.4,0.3]);
    s().turn([ids[0]],1);
    s().setLook([ids[0]], "example.cube");
  });
  for (let i = 0; i < 4; ++i) await press("Control+z");
  assert.deepEqual(await p.evaluate(() => [s().tagged,s().crops,s().turns,s().looks]), [{},{},{},{}]);
  for (let i = 0; i < 3; ++i) await press("Control+Shift+z");
  await p.evaluate(() => {
    s().deletePhotos([ids[0]]);
    s().unlockPhotos([ids[0]]);
    s().setSheet("rename");
  });
  await p.waitForTimeout(700);
  assert.deepEqual(writes, []);
  assert.deepEqual(readdirSync(folder).sort(), ["a.jpg","b.jpg","c.jpg","d.jpg"]);
  for (const file of readdirSync(folder)) assert.equal(digest(join(folder,file)), digest(src));
  await open();
  await p.evaluate(() => s().refresh(true));
  assert.deepEqual(await grades(), [4,4,0,0]);
  assert.deepEqual(await p.evaluate(() => [s().turns["a.jpg"], Object.keys(s().tagged).length]), [1,4]);
  assert.deepEqual(writes, []);
  console.log("Local ratings, filter visibility, reversible edits, session restart and source hashes passed.");
  await p.evaluate(() => s().openSettings("storage"));
  await p.locator(".row", {hasText:"仅在本机选片"}).getByRole("switch").click();
  await p.getByRole("button",{name:"恢复写入"}).click();
  await p.getByRole("button",{name:"写回星级"}).click();
  assert.deepEqual(writes, []);
  await p.getByRole("button",{name:"开始",exact:true}).click();
  await p.waitForFunction(() => s().pendingRatings === 0 && !Object.keys(s().localRatings).length);
  await press("Escape");
  let failOnce=true;
  const calls=[];
  await p.route("**/invoke/set_ratings", async (r) => {
    const { shots } = r.request().postDataJSON();
    const names=shots.map((s) => s.paths[0].split("/").pop());
    calls.push(...names);
    const refused = failOnce ? names.indexOf("b.jpg") : -1;
    if (refused < 0) return r.continue();
    failOnce=false;
    const response = await r.fetch({ postData: JSON.stringify({ shots: shots.filter((_, i) => i !== refused) }) });
    return r.fulfill({ response, json: (await response.json()).toSpliced(refused, 0, null) });
  });
  await p.evaluate(() => s().rate(ids.slice(0,3),5));
  assert.deepEqual(await grades(),[5,4,5,0]);
  assert.deepEqual(calls, ["a.jpg","b.jpg","c.jpg"]);
  await p.evaluate(() => s().retryRatings());
  assert.deepEqual(calls, ["a.jpg","b.jpg","c.jpg","b.jpg"]);
  await p.evaluate(() => s().refresh(true));
  assert.deepEqual(await grades(),[5,5,5,0]);
  await press("Control+z");
  await p.waitForFunction(() => s().pendingRatings === 0);
  assert.deepEqual(await grades(),[5,4,5,0]);
  await press("Control+z");
  await p.waitForFunction(() => s().pendingRatings === 0);
  assert.deepEqual(await grades(),[4,4,0,0]);
  assert.deepEqual(errors, []);
  console.log("Explicit write-back, partial failure, retry-only-failed, disk readback and undo passed.");
} finally {
  await browser.close();
  rmSync(folder, {recursive:true,force:true});
}
