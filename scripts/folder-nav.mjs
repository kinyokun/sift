// Start the development bridge and Vite as in shots.mjs, then run
// node scripts/folder-nav.mjs photo.jpg. Going through the folders inside an opened one:
// back and forward, the place each was left at, and the menu with the way down.
// With SHOTS=<folder> it also saves pictures of the toolbar.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { chromium } from "playwright-core";

const dev = process.env.DEV ?? "http://localhost:1420";
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const root = mkdtempSync(join(tmpdir(), "sift-nav-"));
const other = mkdtempSync(join(tmpdir(), "sift-nav-other-"));
const put = (dir, count, base = root) => {
  mkdirSync(join(base, dir), { recursive: true });
  for (let i = 0; i < count; i++) copyFileSync(process.argv[2], join(base, dir, `p${String(i).padStart(2, "0")}.jpg`));
};
const trip = "2025/08-31 Zoo (A7R IV)";
const deep = `${trip}/Selects/For the family album/Printed on paper`;
put(trip, 60);
put(deep, 2);
for (let i = 0; i < 40; i++) put(`2024/Day ${i + 1}`, 1);
put("inner", 1, other);
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const errors = [];
try {
  const p = await browser.newPage({ viewport: { width: 1320, height: 800 }, locale: "en-US" });
  p.setDefaultTimeout(7000);
  p.on("pageerror", (e) => errors.push(e.message));
  // Sessions contain the folder and its current photo. Navigation history lives only in the tab.
  const sessions = new Map();
  await p.route(/\/invoke\/(last|load|save)_session$/, (r) => {
    const { folder, session } = r.request().postDataJSON() ?? {};
    if (r.request().url().endsWith("save_session")) sessions.set(folder, session);
    const data = r.request().url().endsWith("load_session") ? sessions.get(folder) : null;
    return r.fulfill({ body: JSON.stringify(data ?? null), contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" } });
  });
  await p.addInitScript(() => localStorage.setItem("sift.settings", JSON.stringify({ onboarded: true, lang: "en", folderResults: false, stacks: false })));
  await p.goto(dev + "/?bridge=" + bridge + "&platform=macos&pick=" + encodeURIComponent(root));
  await p.locator(".welcome button.primary").click();
  await p.locator(".folder-card").first().waitFor();
  await p.evaluate(async () => { window.st = (await import("/src/lib/store.ts")).useStore.getState; });

  const settle = () => p.waitForTimeout(250);
  const here = () => p.evaluate(() => st().subfolder);
  const back = p.locator(".toolbar .icon-button:has(+ .folder-forward), .toolbar .icon-button[aria-label^='Back']").first();
  const forward = p.locator(".toolbar .folder-forward");
  const title = p.locator(".toolbar-title strong");
  const under = p.locator(".toolbar-title > span");
  const card = (name) => p.locator(".folder-card", { hasText: name }).click();
  const top = () => p.locator(".grid-scroller").evaluate((el) => Math.round(el.scrollTop));
  const scroll = (y) => p.locator(".grid-scroller").evaluate((el, to) => (el.scrollTop = to), y);
  const shot = (name) => process.env.SHOTS && p.screenshot({ path: join(process.env.SHOTS, `nav-${name}.png`) });

  // The opened folder has no photos of its own, and says how many folders instead of "0 photos".
  assert.equal(await title.textContent(), basename(root));
  assert.equal(await under.textContent(), "2 folders");
  await p.evaluate(() => { document.querySelector(".toolbar-title strong").firstChild.data = "Longer than below"; });
  assert.ok(await title.evaluate((el) => el.scrollWidth <= el.clientWidth), "a name longer than the line below it is not cut off");
  assert.equal(await forward.isDisabled(), true);
  assert.equal(await back.getAttribute("aria-label"), "Back to the start page");

  // Only two folders here and no photos. The grid must never end up with
  // just a collapsed heading, even if the last folder was folded.
  await p.evaluate(() => st().setSettings({ folderCardsHidden: true }));
  assert.equal(await p.locator(".folder-card").count(), 2);
  assert.equal(await p.locator(".folder-heading h5 button").count(), 0);
  assert.equal(await p.locator(".folder-card").first().locator("img").count(), 3);
  await p.getByRole("button", { name: "Compact list" }).click();
  assert.equal(await p.locator(".folder-card").first().locator("img").count(), 1);
  await p.evaluate(() => st().setSettings({ folderCardsHidden: false }));

  // Down, and back to the folder before, at the photo and the place it was left at.
  await card("2025");
  await card("Zoo");
  await settle();
  const fold = p.locator(".folder-heading h5 button");
  assert.equal(await p.locator(".folder-cards.list").count(), 1);
  await p.getByRole("button", { name: "Folder covers" }).click();
  const y = () => p.locator(".cell").first().evaluate((el) => el.getBoundingClientRect().top);
  await settle();
  const expandedY = await y();
  await fold.click();
  await settle();
  assert.equal(await p.locator(".folder-card").count(), 0);
  assert.ok(await y() < expandedY - 40, "folding recovers room for photos");
  await fold.click();
  await settle();
  assert.equal(await y(), expandedY);
  // Fit cells are wider than they are high. Verify the last two columns
  // across two rows, where using the row stride for both axes misses cells.
  const grid = await p.locator(".cell").evaluateAll((cells) => cells.map((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { id: el.dataset.id, x, y, width, height };
  }));
  const columns = grid.findIndex((cell) => cell.y > grid[0].y);
  assert.ok(columns >= 3 && grid[0].width > grid[0].height);
  const from = grid[columns - 2], to = grid[2 * columns - 1];
  await p.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await p.mouse.down();
  await p.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 });
  await p.mouse.up();
  assert.deepEqual(await p.evaluate(() => st().selection),
    [from.id, grid[columns - 1].id, grid[2 * columns - 2].id, to.id]);
  await p.keyboard.press("Escape");
  await settle();
  assert.equal(await under.textContent(), "in 2025 · 60 photos · 1 folder");
  const at = await back.boundingBox();
  await scroll(900);
  await settle();
  // The virtual grid also renders rows above the viewport. Clicking one
  // would scroll it into view and undo the scroll we're testing.
  const cells = p.locator(".cell");
  const visible = await cells.evaluateAll((els) => els.findIndex((el) => {
    const r = el.getBoundingClientRect();
    return r.top >= innerHeight / 3 && r.bottom <= innerHeight;
  }));
  assert.ok(visible >= 0);
  await cells.nth(visible).click();
  await settle();
  const [left, cursor] = [await top(), await p.evaluate(() => st().cursor)];
  assert.ok(left > 300, `scrolled down (${left})`);
  await p.evaluate((dir) => st().setSubfolder(dir), deep);
  await settle();
  assert.equal(await top(), 0, "a folder opened anew starts at its top");
  assert.deepEqual(await back.boundingBox(), at, "the back button stays where it is");
  await shot("deep");
  await back.click();
  await settle();
  assert.equal(await here(), trip);
  assert.ok(Math.abs((await top()) - left) <= 1, `back at ${left}, not ${await top()}`);
  assert.equal(await p.evaluate(() => st().cursor), cursor);

  // A command-palette preview in another folder clears the filter ribbon.
  // Restoring that ribbon remeasures the header after the viewer closes.
  await p.evaluate(() => st().setQuery("p"));
  await settle();
  await scroll(left);
  await settle();
  await p.evaluate(async (dir) => {
    const { previewSearchHit } = await import("/src/lib/libraryTools.ts");
    previewSearchHit(st().items.find((it) => it.dir === dir).id);
  }, deep);
  await p.locator(".viewer").waitFor();
  assert.equal(await here(), deep);
  await p.keyboard.press("Escape");
  await settle();
  assert.equal(await here(), trip);
  assert.equal(await p.evaluate(() => st().query), "p");
  assert.ok(Math.abs((await top()) - left) <= 1, "a preview restores the scroll offset after the toolbar resizes");
  await p.evaluate((id) => { st().clearFilters(); st().select([], id); }, cursor);
  await settle();

  // Restoring a tab keeps its scroll offset, cursor and both directions of history.
  const openTab = async (dir) => {
    await p.evaluate((d) => st().openFolder(d), dir);
    await p.waitForFunction((d) => st().folder === d && !st().loading, dir);
    await settle();
  };
  await openTab(other);
  assert.equal(await back.getAttribute("aria-label"), "Back to the start page");
  await openTab(root);
  assert.equal(await here(), trip);
  assert.equal(await p.evaluate(() => st().cursor), cursor);
  assert.ok(Math.abs((await top()) - left) <= 1, "returning to a tab restores the previous scroll offset");
  assert.ok(await p.evaluate((d) => st().trails[d].past.length > 0, root));
  // Going to the welcome screen unmounts the grid, but the other tab is
  // still open. Keep even a scroll position well away from its cursor.
  await scroll(1350);
  await settle();
  const beforeWelcome = await top();
  assert.ok(beforeWelcome > 300, "the tab must be scrolled before the grid unmounts");
  await openTab(other);
  await back.click();
  await p.locator(".welcome").waitFor();
  await p.locator(".folder-tab-name").click();
  await p.waitForFunction((d) => st().folder === d && !st().loading, root);
  await settle();
  assert.equal(await here(), trip);
  assert.equal(await p.evaluate(() => st().cursor), cursor);
  assert.ok(Math.abs((await top()) - beforeWelcome) <= 1, `the open tab kept its scroll offset of ${beforeWelcome}, got ${await top()}`);

  // Forward again, back twice, and a new way forgets what lay ahead.
  await forward.click();
  assert.equal(await here(), deep);
  await back.click();
  await back.click();
  assert.equal(await here(), "2025");
  await back.click();
  assert.equal(await here(), "");
  assert.equal(await back.getAttribute("aria-label"), "Back to the start page");
  await card("2024");
  assert.equal(await forward.isDisabled(), true);
  await p.keyboard.press("Meta+ArrowUp");
  assert.equal(await here(), "", "the key for the folder above still works");
  await back.click();
  assert.equal(await here(), "2024", "and is a step like any other");

  // The side buttons of a mouse.
  const side = (button, down = {}) => p.evaluate(([b, d]) => {
    for (const [type, keys] of [["mousedown", d], ["mouseup", {}]]) document.body.dispatchEvent(new MouseEvent(type, { button: b, bubbles: true, cancelable: true, ...keys }));
  }, [button, down]);
  await side(4);
  assert.equal(await here(), "");
  await side(3);
  assert.equal(await here(), "2024");

  // A button bound to an action does that and nothing else, also when the modifier goes up first.
  const bind = (alternateKeys) => p.evaluate((k) => st().setSettings({ alternateKeys: k }), alternateKeys);
  await p.evaluate(() => { st().setSubfolder("2024/Day 1"); st().select([], st().items.find((i) => i.dir === "2024/Day 1").id); });
  const flagged = () => p.evaluate(() => Object.values(st().flags).filter((f) => f === 1).length);
  for (const [binding, down] of [["SideBack", {}], ["Alt+SideBack", { altKey: true }]]) {
    await bind({ pick: binding });
    const flags = await flagged();
    await side(3, down);
    assert.equal(await here(), "2024/Day 1", `${binding} is bound and does not go back`);
    assert.notEqual(await flagged(), flags, `${binding} does what it is bound to`);
  }
  // The other button, and this one without its modifier, still go through the folders.
  await side(3);
  assert.equal(await here(), "2024");
  await side(4);
  assert.equal(await here(), "2024/Day 1");
  await bind({});
  await side(3);

  // The name opens the way down from the opened folder, each name in full.
  await p.evaluate((dir) => st().setSubfolder(dir), deep);
  await title.click();
  const names = p.locator(".menu .menu-label");
  assert.deepEqual(await names.allTextContents(), [basename(root), ...deep.split("/"), "Close folder"]);
  for (const name of await names.all()) assert.ok(await name.evaluate((el) => el.scrollWidth <= el.clientWidth), `${await name.textContent()} is cut off`);
  await shot("menu");
  await p.getByRole("menuitem", { name: "2025", exact: true }).click();
  assert.equal(await here(), "2025");

  // The tree in the sidebar follows.
  await p.evaluate(() => st().setSubfolder("2024/Day 40"));
  await settle();
  const seen = await p.locator(".sb-tree .sb-item.on").evaluate((el) => {
    const [r, box] = [el.getBoundingClientRect(), el.closest(".sb-scroll").getBoundingClientRect()];
    return r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
  });
  assert.equal(seen, true, "the folder shown is in view in the sidebar");

  // Find a folder under a different branch without changing the photo query.
  const find = p.locator(".folder-search-toggle");
  await find.click();
  const query = p.locator(".folder-search input");
  await query.fill("no such folder");
  await p.locator(".sb-folders [role=status]").waitFor();
  await query.press("Escape");
  assert.equal(await here(), "2024/Day 40");
  await find.click();
  await query.fill("day 1");
  await query.press("ArrowDown");
  const target = await p.locator(".folder-result.on span").evaluate((el) => el.firstChild.textContent);
  await query.press("Enter");
  assert.equal(await here(), "2024/" + target);
  assert.equal(await p.evaluate(() => st().query), "");
  await find.click();
  await query.fill("PRINTED");
  await p.locator(".folder-result").click();
  assert.equal(await here(), deep);
  await back.click();
  assert.equal(await here(), "2024/" + target);

  // The name stays readable with both panels open and in a small window.
  await p.evaluate((dir) => { st().setSubfolder(dir); st().setSettings({ libInspector: true }); }, trip);
  for (const [width, sidebar] of [[1460, true], [1320, true], [1100, true], [900, true], [1100, false], [900, false], [700, false]]) {
    await p.setViewportSize({ width, height: 800 });
    await p.evaluate((on) => st().setSettings({ sidebar: on }), sidebar);
    await settle();
    const wide = await title.evaluate((el) => el.getBoundingClientRect().width);
    const tools = await p.locator(".toolbar").evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    await shot(`${width}-${sidebar ? "sidebar" : "plain"}`);
    assert.ok(wide >= 70, `the name has ${Math.round(wide)} px at ${width}, sidebar ${sidebar}`);
    assert.ok(tools, `the toolbar fits at ${width}`);
  }
  await p.setViewportSize({ width: 1320, height: 800 });
  await p.evaluate(() => st().setSettings({ sidebar: true, libInspector: false }));

  // A folder that is gone, or has another name now, is passed over.
  await p.evaluate(() => { st().setSubfolder("2024/Day 2"); st().setSubfolder("2024/Day 3"); });
  renameSync(join(root, "2024/Day 2"), join(root, "2024/Second day"));
  await p.evaluate(() => st().refresh(true));
  await settle();
  await back.click();
  assert.equal(await here(), trip);

  // A photo deleted elsewhere: the grid goes to the same height instead.
  await scroll(700);
  await settle();
  const height = await top();
  const first = await p.evaluate(() => st().items.filter((it) => it.dir === st().subfolder).map((it) => it.name).sort());
  await p.evaluate(() => st().setSubfolder("2025"));
  for (const name of first.slice(0, 40)) rmSync(join(root, trip, name), { force: true });
  await p.evaluate(() => st().refresh(true));
  await settle();
  await back.click();
  await settle();
  const most = await p.locator(".grid-scroller").evaluate((el) => el.scrollHeight - el.clientHeight);
  assert.ok(Math.abs((await top()) - Math.min(height, most)) <= 2, "at the same height when the photo is gone");

  // Closing a background tab discards its navigation caches while the grid stays mounted.
  const [firstId, lastId] = await p.evaluate(() => {
    const photos = st().items.filter((i) => i.dir === st().subfolder);
    return [photos[0].id, photos.at(-1).id];
  });
  assert.notEqual(firstId, lastId);
  await p.evaluate((id) => st().select([], id), lastId);
  await settle();
  await p.evaluate((dir) => st().setSubfolder(dir), deep);
  await openTab(other);
  await p.evaluate((d) => st().closeTab(d), root);
  assert.deepEqual(await p.evaluate(() => st().trails), {});
  await openTab(root);
  await p.evaluate((d) => st().closeTab(d), other);
  assert.equal(await here(), deep, "the saved session restores the folder but has no history");
  const parents = ["", "2025", trip, `${trip}/Selects`, `${trip}/Selects/For the family album`, deep];
  for (const dir of parents.slice(0, -1).reverse()) {
    await back.click();
    assert.equal(await here(), dir, "each Back without history goes up another level");
    if (dir === trip) {
      assert.equal(await p.evaluate(() => st().cursor), firstId, "closed tab leaves no old cursor behind");
      await settle();
      assert.equal(await top(), 0, "closed tab leaves no old scroll offset behind");
    }
  }
  for (const dir of parents.slice(1)) {
    await forward.click();
    assert.equal(await here(), dir, "implicit upward steps preserve the full forward chain");
  }

  // Even if the previous folder disappears, a mouse side button never closes the tab.
  for (let i = 1; i < parents.length; i++) await back.click();
  await card("2024");
  await p.keyboard.press("Meta+ArrowUp");
  renameSync(join(root, "2024"), join(root, "2024-renamed"));
  await p.evaluate(() => st().refresh(true));
  await p.waitForFunction(() => !st().items.some((item) => item.dir.startsWith("2024/")));
  await side(3);
  assert.equal(await here(), "");
  assert.equal(await p.evaluate(() => st().folder), root);
  assert.deepEqual(await p.evaluate((d) => st().trails[d].past, root), []);
  await back.click();
  await p.locator(".welcome").waitFor();
  assert.deepEqual(errors, []);
  console.log("Folder navigation passed");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(other, { recursive: true, force: true });
}
