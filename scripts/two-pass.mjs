// Desktop UI, against the isolated development bridge. Work on disposable JPEG copies only.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { copyFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dev = process.env.DEV ?? "http://localhost:1420";
const api = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const src = process.argv[2];
assert.ok(src && /\.jpe?g$/i.test(src));
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const root = mkdtempSync(join(tmpdir(), "sift-pass-"));
const errors = [];
try {
  for (const lang of ["zh", "en"]) {
    const folder = join(root, lang === "zh" ? "城市散步" : "City walk");
    mkdirSync(folder);
    for (const n of "abcdef") copyFileSync(src, join(folder, n + ".jpg"));
    const page = await browser.newPage({ locale: lang === "zh" ? "en-US" : "zh-CN",
      viewport: { width: 1320, height: 860 }, colorScheme: lang === "zh" ? "dark" : "light" });
    const en = lang === "en";
    page.setDefaultTimeout(9000);
    page.on("pageerror", (e) => errors.push(e.message));
    const shot = async (name) => {
      if (process.env.SHOTS) {
        await page.waitForTimeout(350);
        await page.screenshot({ path: join(process.env.SHOTS, lang + "-" + name + ".png"), animations: "disabled" });
      }
    };
    const wait = (ms) => page.waitForTimeout(ms);
    const key = (k) => page.keyboard.press(k);
    const click = (n) => page.locator(".cell").nth(n).click();
    const expectAt = (n) => page.waitForFunction((i) => st().viewer?.index === i, n);
    const setup = async () => page.evaluate(async () => {
      const { useStore } = await import("/src/lib/store.ts");
      window.st = useStore.getState;
      window.ids = st().items.map((it) => it.id);
    });
    const skipLast = (route) => route.fulfill({ contentType: "application/json", body: "null", headers: { "Access-Control-Allow-Origin": "*" } });
    await page.route("**/invoke/last_session", skipLast);
    await page.addInitScript((lang) => {
      if (!localStorage.getItem("sift.settings")) localStorage.setItem("sift.settings", JSON.stringify({
        lang, onboarded: true, stacks: false, infoPinned: false, localOnly: true, fileNames: true, autoAdvance: false,
      }));
      localStorage.setItem("sift.libraryTools.v1", JSON.stringify({ tipsHidden: true }));
    }, lang);
    await page.goto(dev + "/?bridge=" + api + "&platform=macos&pick=" + encodeURIComponent(folder));
    await page.locator(".welcome button.primary").click();
    await page.locator(".cell img").first().waitFor();
    await page.waitForLoadState("networkidle");
    await setup();
    await page.unroute("**/invoke/last_session", skipLast);
    try {
      await page.evaluate(() => st().rate(ids, 0));
      await page.locator(".pass-play").first().click();
      await page.waitForFunction(() => st().viewed.has("a.jpg"));
      await shot("first-pass");
      await key("f");
      await expectAt(1);
      await key("h");
      await expectAt(2);
      await page.waitForFunction(() => st().viewed.has("c.jpg"));
      await key("ArrowRight");
      await expectAt(3);
      await page.evaluate(() => st().flushEdits());
      await page.reload();
      await page.locator(".pass-badge").waitFor();
      await setup();
      assert.equal(await page.evaluate(() => st().viewer?.pass), "unseen");
      await expectAt(3);
      await key("x");
      await expectAt(4);
      await key("4");
      await expectAt(5);
      await key("5");
      await page.locator(".viewer").waitFor({state:"detached"});
      await shot("grid");
      assert.equal(await page.locator(".pass-row b").last().textContent(), "2");
      await page.locator(".pass-play").last().click();
      assert.deepEqual(await page.evaluate(() => st().viewer.ids.map((id) => id.split("/").pop())), ["b.jpg","c.jpg"]);
      await key("f");
      await expectAt(1);
      await key("x");
      await page.locator(".viewer").waitFor({state:"detached"});
      assert.deepEqual(await page.locator(".pass-row b").allTextContents(),["0","0"]);
      await page.evaluate(() => {
        st().setExposure([ids[0]],0.7);
        st().setCurve([ids[0]],"0,0,128,140,255,255");
        st().setCrop([ids[1]],[0.1,0,0.6,0.4]);
        st().turn([ids[0]],1);
      });
      await click(0);
      await key("ControlOrMeta+Shift+c");
      await page.locator(".cell").nth(1).click();
      await page.locator(".cell").nth(3).click({modifiers:["Shift"]});
      await key("ControlOrMeta+Shift+v");
      await page.locator(".sheet").waitFor();
      await shot("edits");
      await page.locator(".sheet button.primary").last().click();
      const snap = () => page.evaluate(() => [st().exposures, st().curves, st().crops, st().turns]);
      const edited = await snap();
      assert.deepEqual(edited[0], {"a.jpg":.7,"b.jpg":.7,"c.jpg":.7,"d.jpg":.7});
      assert.equal(Object.keys(edited[1]).length, 4);
      assert.deepEqual(edited[2], { "b.jpg":[0.1,0,0.6,0.4] });
      assert.deepEqual(edited[3], { "a.jpg":1 });
      await key("ControlOrMeta+z");
      assert.deepEqual((await snap())[0],{"a.jpg":.7});
      await key("ControlOrMeta+Shift+z");
      assert.deepEqual(await snap(),edited);
      await page.evaluate(() => { st().setQuery(".jpg"); st().setTypeFilter("jpg"); });
      await page.evaluate(() => st().flushEdits());
      await page.reload();
      await page.locator(".cell img").first().waitFor();
      await setup();
      assert.deepEqual(await page.evaluate(() => [st().query,st().selection.length,st().typeFilter]),[".jpg",3,"jpg"]);
      await page.evaluate(() => st().openSettings("keys"));
      const select = page.getByLabel(en ? "Shortcut preset" : "快捷键方案", {exact: true});
      await select.selectOption("lightroom");
      assert.equal(await page.evaluate(() => st().settings.keys.pick),"P");
      await select.selectOption("mechanic");
      assert.equal(await page.evaluate(() => st().settings.keys.pick),"T");
      await shot("keys");
      await select.selectOption("sift");
      await key("Escape");
      await page.evaluate(() => st().closeFolder());
      await page.locator(".recent-item").waitFor();
      await shot("projects");
      assert.ok((await page.locator(".recent-progress").textContent()).includes("6"));
      assert.equal(await page.locator(".recent-icon img").count(),1);
      console.log(lang,"first/second pass, restart, automatic next, editor batch/undo, filter, selection, shortcut profiles, recent cover passed");
    } catch (e) {
      await shot("failure");
      console.error(await page.evaluate(() => [window.st?.().viewer,window.st?.().sheet, document.body.innerText.slice(-650)]),errors);
      throw e;
    } finally { await page.close(); }
  }
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
  rmSync(root,{recursive:true,force:true});
}
