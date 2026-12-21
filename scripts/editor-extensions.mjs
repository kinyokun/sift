// With Vite and the dev bridge running (DEV and BRIDGE as in personalization.mjs):
// node scripts/editor-extensions.mjs /path/to/photo.jpg /path/to/raw.NEF
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { chromium } from "playwright-core";

const [jpeg, raw] = process.argv.slice(2);
assert.ok(jpeg && /\.jpe?g$/i.test(jpeg) && raw && extname(raw), "Pass a JPEG and a RAW sample.");
const ext = extname(raw).slice(1).toLowerCase();
const first = "/Applications/First.app", second = "/Applications/Second.app";
const dev = process.env.DEV ?? "http://localhost:1420";
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const folder = mkdtempSync(join(tmpdir(), "sift-editor-"));
try {
  const jpg = join(folder, "a.JPG"), single = join(folder, "b." + ext.toUpperCase());
  const pairJpg = join(folder, "c.jpg"), pairRaw = join(folder, "c." + ext);
  for (const path of [jpg, pairJpg]) copyFileSync(jpeg, path);
  for (const path of [single, pairRaw]) copyFileSync(raw, path);

  const p = await browser.newPage({ locale: "en-US", viewport: { width: 1320, height: 800 } });
  p.setDefaultTimeout(10000);
  const calls = [], errors = [];
  p.on("pageerror", (error) => errors.push(error.message));
  const ok = (route) => route.fulfill({ contentType: "application/json", body: "null", headers: { "Access-Control-Allow-Origin": "*" } });
  await p.route(/\/invoke\/(last|set_last|load|save)_session$/, ok);
  await p.route("**/invoke/open_with", (route) => {
    calls.push(route.request().postDataJSON());
    return ok(route); // Never launch an editor, including on a failed assertion.
  });
  // The old profile has no extension table. Keep the saved profile on reload.
  await p.addInitScript(({ first, second }) => {
    if (!localStorage.getItem("sift.settings")) localStorage.setItem("sift.settings", JSON.stringify({
      lang: "en", onboarded: true, stacks: false, xmpSync: false, folderResults: false,
      editor: first, editors: [first, second],
    }));
  }, { first, second });
  const key = (k) => p.keyboard.press(k);
  const openFolder = async () => {
    await p.locator(".welcome button.primary").click();
    await p.waitForFunction(() => document.querySelectorAll(".cell").length === 3);
    await p.waitForLoadState("networkidle");
  };
  const editors = async () => {
    await key("ControlOrMeta+,");
    await p.getByRole("tab", { name: "Editors", exact: true }).click();
  };
  const settings = () => p.evaluate(() => JSON.parse(localStorage.getItem("sift.settings")));
  const expectCalls = async (expected, trigger = () => key("ControlOrMeta+e")) => {
    await Promise.all([
      ...expected.map(({ program }) => p.waitForResponse((r) =>
        r.url().endsWith("/invoke/open_with") && r.request().postDataJSON().program === program)),
      trigger(),
    ]);
    const byProgram = (a, b) => a.program.localeCompare(b.program);
    assert.deepEqual(calls.splice(0).sort(byProgram), expected.sort(byProgram));
  };

  await p.goto(dev + "/?bridge=" + bridge + "&platform=macos&pick=" + encodeURIComponent(folder));
  await openFolder();
  await key("ControlOrMeta+a");
  const all = { program: first, paths: [jpg, single, pairRaw] };
  await expectCalls([all]);
  await editors();
  const inputs = p.locator(".editor-rule input");
  assert.equal(await inputs.count(), 2);
  const field = inputs.nth(1);
  const rules = { nef: second, arw: second, [ext]: second };
  await field.fill(".NEF, *.arw、nef" + (["nef", "arw"].includes(ext) ? "" : " " + ext));
  await field.press("Enter");
  assert.deepEqual((await settings()).editorByExtension, rules);
  await inputs.first().fill("ArW");
  await inputs.first().press("Enter");
  assert.deepEqual((await settings()).editorByExtension, rules);
  await p.getByRole("button", { name: "Use First instead" }).click();
  assert.deepEqual((await settings()).editorByExtension, { ...rules, arw: first });
  await p.getByRole("button", { name: "Remove .ARW from First" }).click();
  assert.ok(!("arw" in (await settings()).editorByExtension));
  await field.fill("arw");
  await field.press("Enter");
  const makeDefault = p.getByRole("button", { name: "Make default", exact: true });
  await makeDefault.click();
  assert.equal((await settings()).editor, second);
  assert.deepEqual((await settings()).editorByExtension, rules);
  await makeDefault.click();
  await key("Escape");

  const mixed = [{ program: first, paths: [jpg] }, { program: second, paths: [single, pairRaw] }];
  await expectCalls(mixed);
  await expectCalls(mixed, () => p.locator(".selection-bar").getByRole("button", { name: "Open in 2 editors by extension" }).click());
  await expectCalls(mixed, async () => {
    await p.locator(".cell").first().click({ button: "right" });
    await p.getByRole("menuitem", { name: "Open in editor", exact: true }).click();
    await p.getByRole("menuitem", { name: "Open in 2 editors by extension" }).click();
  });
  await expectCalls([all], async () => {
    await p.locator(".cell").first().click({ button: "right" });
    await p.getByRole("menuitem", { name: "Open in editor", exact: true }).click();
    await p.locator(".context-menu").getByText("First", { exact: true }).click();
  });
  assert.deepEqual((await settings()).editorByExtension, rules);

  await p.reload();
  await openFolder();
  await key("ControlOrMeta+a");
  await expectCalls(mixed);
  await editors();
  await p.getByRole("switch", { name: "Open the RAW when there is one" }).click();
  // Display the RAW but hand off the JPEG. Routing must use the real file, not the grid ID.
  await p.getByRole("tab", { name: "Library", exact: true }).click();
  await p.getByRole("switch", { name: "Show the RAW preview for RAW+JPEG pairs" }).click();
  await p.locator(`.cell[data-id$="c.${ext}"]`).waitFor({ state: "attached" });
  await key("Escape");
  await key("ControlOrMeta+a");
  await expectCalls([{ program: first, paths: [jpg, pairJpg] }, { program: second, paths: [single] }]);
  await editors();
  await p.getByText("Remove", { exact: true }).last().click();
  const saved = await settings();
  assert.deepEqual(saved.editors, [first]);
  assert.deepEqual(saved.editorByExtension, {});
  await key("Escape");
  await expectCalls([{ program: first, paths: [jpg, single, pairJpg] }]);
  assert.deepEqual(errors, []);
  console.log("Default changes, conflicts, mixed editors, manual override, reload, RAW+JPEG routing and rule cleanup passed.");
} finally {
  await browser.close();
  rmSync(folder, { recursive: true, force: true });
}
