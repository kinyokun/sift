// Captures the screenshots and screen recordings used on the README from a folder of
// public sample photos, in headless Chrome against the dev bridge (see AGENTS.md).
//
//   cargo run -p sift --example bridge &
//   pnpm dev &
//   LOOKS=a.cube,b.cube node scripts/readme-shots.mjs <photo folder> [outDir]
//
// LANG_UI=en switches the UI to English; ONLY=library,viewer picks sessions;
// LOOK_PHOTO and LOOK_NAME choose the photo and look of the looks session.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";

const folder = process.argv[2];
const lang = process.env.LANG_UI ?? "zh";
const out = `${process.argv[3] ?? "/tmp/sift-readme"}/${lang}`;
if (!folder) throw new Error("usage: node scripts/readme-shots.mjs <photo folder> [outDir]");
mkdirSync(out, { recursive: true });
const only = process.env.ONLY?.split(",");
const lookFiles = (process.env.LOOKS ?? "").split(",").filter(Boolean);
const bridge = "http://127.0.0.1:4777";
const base = `http://localhost:1420/?bridge=${bridge}&pick=${encodeURIComponent(folder)}${lookFiles.map((l) => `&look=${encodeURIComponent(l)}`).join("")}`;
const T = {
  zh: { looks: "滤镜", importLooks: "导入滤镜…", export: "导出", frame: "加参数边框", livePhoto: "实况照片", byTag: "按标签分文件夹", shown: "当前筛选", more: "更多", transfer: "局域网传输", tags: ["交付客户", "发朋友圈", "打印"], dest: "/Users/me/Pictures/精选", locale: "zh-CN" },
  en: { looks: "Looks", importLooks: "Import looks…", export: "Export", frame: "Add info frame", livePhoto: "Live Photo", byTag: "A folder for each tag", shown: "Filtered", more: "More", transfer: "Local Transfer", tags: ["Client", "Instagram", "Print"], dest: "/Users/me/Pictures/Picks", locale: "en-US" },
}[lang];

const browser = await chromium.launch({ channel: "chrome" });
const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844, mobile: true, platform: "ios" };

async function session(name, { width, height, mobile = false, scheme = "dark", platform = "macos", scale = 2 }, steps) {
  if (only && !only.includes(name)) return;
  await new Promise((r) => setTimeout(r, 500));
  await fetch(`${bridge}/invoke/dev_reset`, { method: "POST", body: "{}" });
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, colorScheme: scheme, locale: T.locale, hasTouch: mobile, isMobile: mobile });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log(`[${name}] page error: ${e.message}`));
  page.on("response", async (r) => r.status() >= 400 && console.log(`[${name}] ${r.status()} ${decodeURIComponent(r.url()).slice(0, 200)} ${(await r.text().catch(() => "")).slice(0, 200)}`));
  await page.addInitScript((settings) => localStorage.setItem("sift.settings", settings), JSON.stringify({ onboarded: true, folderResults: false, xmpSync: false }));
  await page.goto(`${base}&platform=${platform}${mobile ? "&mobile" : ""}`);
  const shot = async (label) => {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/${name}-${label}.png` });
    console.log(`[${name}] ${label}`);
  };
  try {
    await steps(page, shot);
  } catch (e) {
    console.log(`[${name}] FAILED: ${e.message.split("\n")[0]}`);
    await page.screenshot({ path: `${out}/${name}-failure.png` });
  }
  await context.close();
}

// Records the page as JPEG frames with their timestamps (Chrome's screencast), for
// turning into an animation afterwards.
async function record(page, dir) {
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  cdp.on("Page.screencastFrame", async ({ data, metadata, sessionId }) => {
    const file = `${dir}/${String(frames.length).padStart(4, "0")}.jpg`;
    writeFileSync(file, Buffer.from(data, "base64"));
    frames.push({ file, t: metadata.timestamp });
    await cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  const size = page.viewportSize();
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: size.width * 2, maxHeight: size.height * 2, everyNthFrame: 1 });
  return async () => {
    await cdp.send("Page.stopScreencast");
    writeFileSync(`${dir}/frames.json`, JSON.stringify(frames));
    console.log(`recorded ${frames.length} frames in ${dir}`);
  };
}

const openLibrary = async (page) => {
  await page.locator(".welcome button.primary").click();
  await page.locator(".cell img").first().waitFor();
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => [...document.querySelectorAll(".cell img")].every((i) => i.complete), null, { timeout: 60000 });
};
const cell = (page, name) => page.locator(".cell", { has: page.locator(`img[src*="${encodeURIComponent(name)}"]`) }).first();
const ready = (page) => page.locator(".tier.full.ready").first().waitFor({ timeout: 60000 });
const open = async (page, name) => {
  await cell(page, name).dblclick();
  await ready(page);
  await page.waitForTimeout(600);
};
const rate = async (page) => {
  for (const [name, keys] of [["cat-portrait", ["5", "F"]], ["kingfisher-on-a-rock", ["4", "F"]], ["cross-fox", ["4", "F"]], ["boxer", ["X"]], ["horse.jpg", ["3"]], ["squirrel.jpg", ["2"]], ["DSC0018", ["5", "F"]]]) {
    await cell(page, name).click();
    for (const k of keys) await page.keyboard.press(k);
  }
  await page.waitForTimeout(1050);
};
const importLooks = async (page) => {
  await page.locator(`.dock [aria-label="${T.looks}"]`).click();
  await page.getByRole("menuitem", { name: T.importLooks }).click();
  await page.waitForTimeout(800);
};
const pickLook = async (page, name) => {
  await page.locator(`.dock [aria-label="${T.looks}"]`).click();
  await page.getByRole("menuitem", { name }).click();
  await page.waitForTimeout(500);
  await ready(page);
  await page.waitForTimeout(800);
};

await session("library", desktop, async (page, shot) => {
  await openLibrary(page);
  await rate(page);
  await cell(page, "cat-portrait").click();
  await page.mouse.move(5, 890);
  await shot("grid");
});

await session("viewer", desktop, async (page, shot) => {
  await openLibrary(page);
  await open(page, "kingfisher-on-a-rock");
  await shot("photo");
  await page.keyboard.press("Escape");
  await open(page, "DSC0070");
  await shot("af");
  await page.keyboard.press("Z");
  await page.waitForTimeout(1500);
  await shot("af-100");
});

await session("eyes", desktop, async (page, shot) => {
  await openLibrary(page);
  for (const name of ["kingfisher-on-a-rock", "cat-portrait", "cross-fox"]) {
    await open(page, name);
    await shot(`${name}-fit`);
    await page.keyboard.press("E");
    await page.waitForTimeout(2200);
    await shot(`${name}-eye`);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.locator(".viewer").waitFor({ state: "detached" }).catch(() => {});
  }
});

await session("looks", desktop, async (page, shot) => {
  if (!lookFiles.length) return console.log("[looks] skipped: set LOOKS");
  await openLibrary(page);
  await open(page, process.env.LOOK_PHOTO ?? "R5A_2034");
  await importLooks(page);
  await pickLook(page, process.env.LOOK_NAME ?? "Teal Orange");
  await shot("applied");
  await page.keyboard.press("Shift+V");
  await page.locator(".look-wall").waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".look-tile-image.loading").length === 0, null, { timeout: 180000 });
  // Larger tiles, so the wall fills the window.
  const wall = await page.locator(".look-wall").boundingBox();
  await page.mouse.move(wall.x + wall.width / 2, wall.y + wall.height / 2);
  await page.keyboard.down("Control");
  for (let i = 0; i < Number(process.env.WALL_ZOOM ?? 10); i++) {
    await page.mouse.wheel(0, -12);
    await page.waitForTimeout(30);
  }
  await page.keyboard.up("Control");
  await page.waitForTimeout(800);
  await page.waitForFunction(() => document.querySelectorAll(".look-tile-image.loading").length === 0, null, { timeout: 180000 });
  await page.mouse.move(5, 5);
  await shot("wall");
});

await session("stack", desktop, async (page, shot) => {
  await openLibrary(page);
  await open(page, "pied-kingfisher-03");
  await shot("strip");
  await page.keyboard.press("C");
  await page.waitForTimeout(500);
  await page.locator(".pane-count button", { hasText: "4" }).click();
  await page.locator(".pane").nth(3).locator(".tier.full.ready").waitFor({ timeout: 30000 });
  await page.mouse.move(5, 5);
  await shot("compare");
  await page.keyboard.press("C");
  const live = page.getByRole("button", { name: T.livePhoto });
  if (await live.count()) {
    await live.first().click();
    await page.waitForTimeout(2500);
    await shot("live");
  }
});

await session("clipping", desktop, async (page, shot) => {
  await openLibrary(page);
  await open(page, "cat-in-the-sun");
  await page.keyboard.press("B");
  await page.locator(".tier.clip").waitFor({ timeout: 20000 });
  await shot("on");
});

await session("export", desktop, async (page, shot) => {
  await openLibrary(page);
  await cell(page, "kingfisher-on-a-rock").click();
  await page.locator(`[aria-label="${T.export}"]`).click();
  await page.locator(".sheet button", { hasText: T.frame }).click();
  await page.locator(".frame-preview img").waitFor({ timeout: 20000 });
  await shot("frame");
});

// Tags: three of them over the folder, several on some photos, then the export
// sheet with a folder for each.
await session("tags", desktop, async (page, shot) => {
  await openLibrary(page);
  await rate(page);
  const tagged = [
    ["kingfisher-on-a-rock", [0, 1]], ["cat-portrait", [0, 2]], ["cross-fox", [0, 1]], ["DSC0018", [0]], ["white-throated-kingfisher", [0]],
    ["pied-kingfisher-on-a-twig", [1]], ["squirrel.jpg", [1]], ["horse.jpg", [2]], ["tabby-on-the-porch", [2]], ["kingfisher-on-a-branch", [1, 2]],
  ];
  // The first photo makes the tags (a new tag goes onto it), then drops the ones it should not have.
  await cell(page, tagged[0][0]).click();
  await page.keyboard.press("T");
  for (const name of T.tags) {
    await page.locator(".tag-new input").fill(name);
    await page.locator(".tag-new input").press("Enter");
  }
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+3");
  for (const [name, tags] of tagged.slice(1)) {
    await cell(page, name).click();
    for (const n of tags) await page.keyboard.press(`Shift+${n + 1}`);
  }
  await page.locator(".toast").waitFor({ state: "detached", timeout: 8000 }).catch(() => {});
  await cell(page, "cat-portrait").click();
  await page.mouse.move(5, 890);
  await shot("grid");
  await page.evaluate((dir) => localStorage.setItem("sift.exportDest", dir), T.dest);
  await page.locator(`.toolbar [aria-label="${T.export}"]`).click();
  await page.getByRole("switch").first().waitFor();
  await page.locator(".sheet button", { hasText: T.shown }).click();
  await page.locator(".row", { hasText: T.byTag }).getByRole("switch").click();
  await page.waitForTimeout(800);
  await shot("export");
});
// Extra 0.7.0 showcase shots: Welcome, Apple Photos browser, Keys overlay, Settings,
// Context menu, Level + Crop, and LAN Transfer (used in README and promo cards).
await session("showcase07", desktop, async (page, shot) => {
  await page.evaluate((folder) => {
    const cur = JSON.parse(localStorage.getItem("sift.settings") || "{}");
    localStorage.setItem("sift.settings", JSON.stringify({
      ...cur,
      onboarded: true,
      folderResults: false,
      xmpSync: false,
      recents: [
        folder,
        "/Users/me/Pictures/2026-Kyoto-RAW",
        "/Users/me/Pictures/Wildlife-Z8-Birds",
        "/Users/me/Pictures/Street-Tokyo-Film",
      ],
    }));
  }, folder);
  await page.goto(`${base}&platform=macos&demoPhotos=${lang}`);
  await page.locator(".welcome button.primary").waitFor();
  await shot("welcome");

  // Open Apple Photos sheet right from Welcome
  await page.locator(".welcome-actions button").nth(2).click();
  await page.locator(".ap-row").first().waitFor({ timeout: 10000 });
  await shot("apple-photos");
  await page.keyboard.press("Escape");

  // Enter Library with ratings and tags
  await openLibrary(page);
  await rate(page);
  const tagged = [
    ["kingfisher-on-a-rock", [0, 1]], ["cat-portrait", [0, 2]], ["cross-fox", [0, 1]],
    ["DSC0018", [0]], ["squirrel.jpg", [1]], ["horse.jpg", [2]],
  ];
  await cell(page, tagged[0][0]).click();
  await page.keyboard.press("T");
  for (const name of T.tags) {
    await page.locator(".tag-new input").fill(name);
    await page.locator(".tag-new input").press("Enter");
  }
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+3");
  for (const [name, tags] of tagged.slice(1)) {
    await cell(page, name).click();
    for (const n of tags) await page.keyboard.press(`Shift+${n + 1}`);
  }
  await page.locator(".toast").waitFor({ state: "detached", timeout: 6000 }).catch(() => {});

  // Right-click rich context menu (inline 5-star + quick tags)
  await cell(page, "cat-portrait").click({ button: "right" });
  await page.locator(".menu").waitFor();
  await shot("context-menu");
  await page.keyboard.press("Escape");

  // Redesigned Keys overlay (hover a key to showcase the live inspect detail bar)
  await page.keyboard.press("Backquote");
  await page.locator(".keys-overlay").waitFor();
  await page.locator(".cap.g-mark").first().hover();
  await page.waitForTimeout(200);
  await shot("keys");
  await page.keyboard.press("Escape");

  // Split-pane Settings
  await page.keyboard.press("Meta+,");
  await page.locator(".sheet").waitFor();
  await shot("settings");
  await page.keyboard.press("Escape");

  // LAN Transfer sheet
  await page.locator(`.toolbar [aria-label="${T.more}"]`).click();
  await page.getByRole("menuitem", { name: lang === "zh" ? "打开与导入" : "Open & import" }).click();
  await page.getByRole("menuitem", { name: T.transfer }).click();
  await page.locator(".qr").waitFor({ timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(500);
  await shot("transfer");
  await page.keyboard.press("Escape");

  // Electronic Level + Crop bar on Nikon Z6 II NEF
  await open(page, "CZP_0299");
  await page.keyboard.press("L");
  await page.waitForTimeout(400);
  await page.keyboard.press("R");
  await page.waitForTimeout(600);
  await shot("level-crop");
});

// 0.10.0 Liquid Glass studio showcase: Library Quick Inspector + Square Grid + Exact Multi-Select Stars, and Cmd+K Command Palette.
await session("showcase10", desktop, async (page, shot) => {
  await openLibrary(page);
  await rate(page);
  await cell(page, "kingfisher-on-a-rock").click();
  await page.keyboard.press("Tab");
  await page.waitForTimeout(900);
  // Switch to Apple Photos Square Crop mode
  await page.locator(".toolbar .size-slider + .icon-button").click();
  await page.waitForTimeout(500);
  // Show exact multi-select star filtering (4★ + 5★) with active filter chips
  await page.locator(".sb-stars-row button", { hasText: "4★" }).click();
  await page.locator(".sb-stars-row button", { hasText: "5★" }).click();
  await page.waitForTimeout(400);
  await cell(page, "kingfisher-on-a-rock").click();
  await page.waitForTimeout(700);
  await page.mouse.move(5, 890);
  await shot("inspector");

  // Reset stars & open Spotlight Command Palette (Cmd+K)
  await page.locator(".sb-stars-row button").first().click();
  await page.waitForTimeout(300);
  await page.keyboard.press("Meta+k");
  await page.locator(".cmd-palette").waitFor();
  await page.waitForTimeout(300);
  await shot("palette");
});

await session("light", { ...desktop, scheme: "light", platform: "windows" }, async (page, shot) => {
  await openLibrary(page);
  await rate(page);
  await cell(page, "kingfisher-on-a-rock").click();
  await shot("grid");
  await open(page, "kingfisher-on-a-rock");
  await shot("viewer");
});

await session("phone", phone, async (page, shot) => {
  await openLibrary(page);
  await shot("grid");
  await cell(page, process.env.PHONE_PHOTO ?? "cross-fox").scrollIntoViewIfNeeded();
  await cell(page, process.env.PHONE_PHOTO ?? "cross-fox").tap();
  await ready(page);
  await shot("viewer");
});

// Flipping through RAW files straight after opening the folder (nothing cached).
await session("flip", { ...desktop, scale: 1 }, async (page) => {
  await openLibrary(page);
  await cell(page, "CZP_0299").dblclick();
  await ready(page);
  await page.waitForTimeout(800);
  const stop = await record(page, `${out}/flip`);
  await page.waitForTimeout(600);
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(450);
  }
  await page.waitForTimeout(600);
  await stop();
});

// Pinching the grid into a photo and back out (Ctrl + wheel, as Chrome reports a trackpad pinch).
await session("zoom", { ...desktop, scale: 1 }, async (page) => {
  await openLibrary(page);
  await page.waitForTimeout(500);
  const target = await cell(page, process.env.ZOOM_TARGET ?? "kingfisher-on-a-branch").boundingBox();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
  const stop = await record(page, `${out}/zoom`);
  const viewer = () => page.locator(".viewer").count();
  const pinch = async (dy, until, max = 200) => {
    for (let i = 0; i < max && !(await until()); i++) {
      await page.mouse.wheel(0, dy);
      await page.waitForTimeout(25);
    }
  };
  await page.waitForTimeout(500);
  await page.keyboard.down("Control");
  // In to two a row, a pause, then on into the photo under the pointer.
  let columns = await page.evaluate(() => getComputedStyle(document.querySelector(".grid") ?? document.body).gridTemplateColumns?.split(" ").length ?? 0);
  await pinch(-12, async () => (await viewer()) > 0, 60);
  await page.waitForTimeout(700);
  await pinch(-12, async () => (await viewer()) > 0);
  await page.keyboard.up("Control");
  await ready(page);
  await page.waitForTimeout(1500);
  // Out again: a pause at fit, then back to the grid, and further out to small thumbnails.
  await page.keyboard.down("Control");
  await pinch(12, async () => (await viewer()) === 0);
  await page.waitForTimeout(400);
  await pinch(12, async () => false, 45);
  await page.waitForTimeout(900);
  // Back to where it started, so the loop has no jump.
  await pinch(-12, async () => false, 45);
  await page.keyboard.up("Control");
  await page.waitForTimeout(1200);
  await stop();
  console.log(`[zoom] opened and closed the viewer, ${columns} columns at the start`);
});

// Timings for the README: opening the folder, and stepping through it in the viewer.
// Run on a large folder with the thumbnail cache cleared and the bridge built with --release.
await session("perf", { ...desktop, scale: 1 }, async (page) => {
  const t0 = Date.now();
  await page.locator(".welcome button.primary").click();
  await page.locator(".cell img").first().waitFor();
  const firstCell = Date.now() - t0;
  await page.waitForFunction(() => [...document.querySelectorAll(".cell img")].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 60000 });
  const firstScreen = Date.now() - t0;
  const count = await page.locator(".toolbar-title span").textContent();
  await page.locator(".cell").first().dblclick();
  await ready(page);
  const steps = [];
  for (let i = 0; i < Number(process.env.STEPS ?? 30); i++) {
    const before = await page.locator(".viewer-title strong").textContent();
    const t = Date.now();
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction((b) => {
      const title = document.querySelector(".viewer-title strong")?.textContent;
      const img = document.querySelector(".pane .tier:not(.full):not(.clip)");
      return title !== b && img?.complete && img.naturalWidth > 0;
    }, before, { timeout: 30000 });
    const shown = Date.now() - t;
    await page.waitForFunction(() => document.querySelector(".tier.full.ready")?.naturalWidth > 0, null, { timeout: 30000 });
    steps.push({ name: await page.locator(".viewer-title strong").textContent(), shown, full: Date.now() - t });
  }
  console.log(JSON.stringify({ count, firstCell, firstScreen, steps }));
});

await browser.close();
console.log(`output in ${out}`);
