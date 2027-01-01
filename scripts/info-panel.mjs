// Start the development bridge and Vite as in shots.mjs, then run
// node scripts/info-panel.mjs photo.jpg. The button of the info panel, and notices below the toolbar.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const dev = process.env.DEV ?? "http://localhost:1420";
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const root = mkdtempSync(join(tmpdir(), "sift-info-"));
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const errors = [];
try {
  for (const name of ["a", "b", "c"]) copyFileSync(process.argv[2], join(root, name + ".jpg"));
  for (const platform of ["macos", "windows"]) {
    const p = await browser.newPage({ viewport: { width: 1320, height: 800 }, locale: "en-US" });
    p.setDefaultTimeout(7000);
    p.on("pageerror", (e) => errors.push(e.message));
    await p.route(/\/invoke\/(last|load|save)_session$/, (r) =>
      r.fulfill({ body: "null", contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" } }));
    await p.addInitScript(() => localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, lang: "en", folderResults: false, stacks: false })));
    await p.goto(`${dev}/?bridge=${bridge}&platform=${platform}&pick=${encodeURIComponent(root)}`);
    await p.locator(".welcome button.primary").click();
    await p.locator(".cell img").first().waitFor();
    await p.evaluate(async () => { window.st = (await import("/src/lib/store.ts")).useStore.getState; });
    const button = (name) => p.getByRole("button", { name, exact: true });
    const settle = () => p.waitForTimeout(250);

    // A second click in the same place closes the panel again, also after scrolling in it.
    for (const [width, sidebar] of [[1320, true], [1100, true], [1320, false], [1000, false]]) {
      const where = `${platform}, ${width}, sidebar ${sidebar}`;
      await p.setViewportSize({ width, height: 460 });
      await p.evaluate((sidebar) => st().setSettings({ sidebar, libInspector: false }), sidebar);
      await settle();
      const at = await button("Show Inspector").boundingBox();
      const click = () => p.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
      await click();
      await p.locator(".lib-inspector").waitFor();
      await settle();
      assert.equal(await button("Hide Inspector").count(), 1, `one button, ${where}`);
      await p.locator(".lib-inspector").evaluate((e) => { e.scrollTop = e.scrollHeight; });
      await click();
      await settle();
      assert.equal(await p.locator(".viewer").count(), 0, `a second click opens the viewer, ${where}`);
      assert.equal(await p.locator(".lib-inspector").count(), 0, `a second click leaves the panel open, ${where}`);
    }

    // Its head lines up with the toolbar, and without a photo there is nothing to scroll.
    await p.setViewportSize({ width: 1320, height: 800 });
    await p.evaluate(() => { st().setSettings({ sidebar: true, libInspector: true }); st().setQuery("none of them"); });
    await p.locator(".lib-insp-empty").waitFor();
    await settle();
    assert.equal(await p.locator(".lib-inspector").evaluate((e) => e.scrollHeight - e.clientHeight), 0, `an empty panel scrolls, ${platform}`);
    await p.evaluate(() => { st().setQuery(""); st().setSettings({ libInspector: false }); });

    // Notices leave the toolbar and the filters in it readable, however many rows it has.
    await p.setViewportSize({ width: 1320, height: 800 });
    for (const [query, width] of [["", 1320], ["a", 1320], ["a", 900]]) {
      await p.setViewportSize({ width, height: 800 });
      await p.evaluate((query) => st().setQuery(query), query);
      await settle();
      await p.evaluate(() => st().notify("selectFirst"));
      await p.locator(".toast").waitFor();
      await settle();
      const toast = await p.locator(".toast").boundingBox(), bar = await p.locator(".toolbar").boundingBox();
      assert.ok(toast.y >= bar.y + bar.height, `a notice covers the toolbar, ${platform}, ${width}, query "${query}"`);
    }
    await p.evaluate(() => st().setQuery(""));
    await p.close();
  }
  assert.deepEqual(errors, []);
  console.log("Info panel button and notices below the toolbar passed.");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
