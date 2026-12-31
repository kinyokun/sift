// Exercise a regional locale and RAW+JPEG write-back through the real Rust bridge.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const dir = mkdtempSync(join(tmpdir(), "sift-rating-"));
const raw = join(dir, "pair.NEF"), xmp = join(dir, "pair.xmp");
try {
  // Little-endian TIFF, one XMP entry pointing to the packet at byte 26.
  const header = Buffer.from("49492a00080000000100bc020100000000001a00000000000000", "hex");
  const packet = Buffer.from('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="3"/></x:xmpmeta>');
  header.writeUInt32LE(packet.length, 14);
  const original = Buffer.concat([header, packet]);
  writeFileSync(raw, original);
  const mtime = statSync(raw, { bigint: true }).mtimeNs;
  copyFileSync(process.argv[2], join(dir, "pair.JPG"));
  const page = await browser.newPage({ locale: "de-AT", viewport: { width: 640, height: 480 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(12000);
  await page.route("**/invoke/last_session", (r) => r.fulfill({ json: null, headers: { "Access-Control-Allow-Origin": "*" } }));
  await page.addInitScript(() => {
    if (!localStorage.getItem("sift.settings")) {
      localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, folderResults: false, xmpSync: false }));
    }
  });
  const open = async () => {
    await page.locator(".welcome button.primary").click();
    await page.locator(".cell img").first().waitFor();
    await page.evaluate(async () => { window.s = (await import("/src/lib/store.ts")).useStore.getState; });
    await page.waitForFunction(() => s().items.length === 1 && s().items[0].paths.length === 2);
    assert.equal(await page.locator("html").getAttribute("lang"), "de");
  };
  await page.goto(process.env.DEV + "/?bridge=" + process.env.BRIDGE + "&platform=macos&pick=" + encodeURIComponent(dir));
  await open();
  await page.evaluate(() => s().setSheet("keys"));
  await page.locator(".keys-close").waitFor();
  for (const width of [640, 1280]) {
    await page.setViewportSize({ width, height: width === 640 ? 480 : 800 });
    const clipped = await page.locator(".keys-overlay").evaluate((overlay) => {
      const top = overlay.querySelector(".keys-close").getBoundingClientRect().top;
      if (top < 0 || top >= innerHeight || overlay.scrollWidth > overlay.clientWidth + 1) return ["header"];
      return [...overlay.querySelectorAll(".cap span")].filter((el) =>
        el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 ||
        el.getBoundingClientRect().top < el.parentElement.querySelector("b").getBoundingClientRect().bottom - 1
      ).map((el) => el.textContent);
    });
    assert.deepEqual(clipped, []);
  }
  await page.locator(".keys-close").click();
  const toggle = page.getByRole("switch", { name: /RAW-Sterne in \.xmp/ });
  const storage = () => page.evaluate(() => s().openSettings("storage"));
  await storage();
  assert.equal(await toggle.isChecked(), false);
  await toggle.click();
  await page.evaluate(() => s().setSettings({ lang: "en" }));
  await page.waitForFunction(() => document.documentElement.lang === "en");
  const nativeMenu = page.waitForResponse((r) => r.url().endsWith("/invoke/set_menu_language") && r.request().method() === "POST" && r.request().postDataJSON()?.labels?.file === "Ablage");
  await page.evaluate(() => s().setSettings({ lang: "de" }));
  assert.ok((await nativeMenu).ok());
  await page.reload();
  await open();
  await storage();
  assert.ok(await toggle.isChecked());
  const local = page.getByRole("switch", { name: "Vorauswahl nur auf diesem Gerät speichern" });
  await local.click();
  await page.evaluate(() => s().rate([s().items[0].id], 5));
  assert.ok(!existsSync(xmp));
  await local.click();
  await page.getByRole("button", { name: "Schreiben fortsetzen" }).click();
  const publish = page.getByRole("button", { name: "Sterne schreiben" });
  const start = page.getByRole("button", { name: "Starten", exact: true });
  await publish.click();
  await start.waitFor();
  await toggle.click();
  await publish.waitFor();
  assert.ok(!existsSync(xmp));
  await toggle.click();
  await publish.click();
  await start.click();
  await page.waitForFunction(() => !s().pendingRatings && !Object.keys(s().localRatings).length);
  const stars = () => readFileSync(xmp, "utf8").match(/xmp:Rating="(\d)"/)?.[1];
  assert.equal(stars(), "5");
  await page.evaluate(() => s().rate([s().items[0].id], 0));
  assert.equal(stars(), "0");
  await page.evaluate(async () => { s().undoEdit(); await s().flushEdits(); });
  assert.equal(stars(), "5");
  await page.evaluate(async () => { s().redoEdit(); await s().flushEdits(); });
  assert.equal(stars(), "0");
  // Separate ratings must survive a fresh scan and a cached reopen. A
  // JPEG-only clear or undo must not mirror over the RAW's five stars.
  await page.evaluate(async (folder) => {
    s().setSheet(null);
    s().setSettings({ pair: false });
    await s().openFolder(folder);
  }, dir);
  await page.waitForFunction(() => s().items.length === 2 && !s().loading);
  const [nef, jpg] = await page.evaluate(() => [".NEF", ".JPG"].map((ext) => s().items.find((it) => it.name.endsWith(ext)).id));
  const onScreen = () => page.evaluate(([a, b]) => [s().ratings[a], s().ratings[b]], [nef, jpg]);
  await page.evaluate(async ([a, b]) => {
    await s().rate([a], 5);
    await s().rate([b], 2);
    await s().refresh(true);
  }, [nef, jpg]);
  assert.equal(stars(), "5");
  assert.deepEqual(await onScreen(), [5, 2]);
  await page.evaluate(async (id) => {
    await s().rate([id], 0);
    s().undoEdit();
    await s().flushEdits();
  }, jpg);
  await page.reload();
  await page.locator(".welcome button.primary").click();
  await page.evaluate(async () => { window.s = (await import("/src/lib/store.ts")).useStore.getState; });
  await page.waitForFunction(() => s().items.length === 2 && !s().loading);
  assert.deepEqual(await onScreen(), [5, 2]);
  assert.equal(stars(), "5");
  assert.deepEqual(readFileSync(raw), original);
  assert.equal(statSync(raw, { bigint: true }).mtimeNs, mtime);
  assert.deepEqual(errors, []);
  console.log("German keyboard, menu, paired write-back, independent ratings, undo and cached reopen passed.");
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
