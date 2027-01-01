// With Vite and an isolated development bridge running, as for shots.mjs:
//   node scripts/privacy-check.mjs [optional-screenshot-folder]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const dev = process.env.DEV ?? "http://localhost:1420";
const bridge = process.env.BRIDGE ?? "http://127.0.0.1:4777";
const out = process.argv[2];
if (out) mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
const allowed = new Set([new URL(dev).origin, new URL(bridge).origin]);

async function check(width, height, platform, lang) {
  const mobile = platform === "ios";
  // The browser locale is deliberately opposite to the configured language.
  const zh = lang === "zh";
  const expected = readFileSync(new URL(zh ? "../PRIVACY.md" : "../PRIVACY.en.md", import.meta.url), "utf8")
    .trim().split(/\r?\n\s*\r?\n/).slice(2).map(b => b.replace(/^## /, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1"));
  const label = zh ? "隐私说明" : "Privacy Notice";
  const name = platform + "-" + lang + "-" + width;
  const page = await browser.newPage({
    viewport: { width, height }, hasTouch: mobile, isMobile: mobile, locale: zh ? "en-US" : "zh-CN", colorScheme: zh ? "light" : "dark",
  });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/^https?:/, (r) => {
    const { origin } = new URL(r.request().url());
    if (allowed.has(origin)) return r.continue();
    errors.push(origin);
    return r.abort();
  });
  const shot = async (suffix) => {
    if (out) await page.screenshot({ path: join(out, name + "-" + suffix + ".png"), animations: "disabled" });
  };
  await page.addInitScript(lang => localStorage.setItem("sift.settings", JSON.stringify({ lang, onboarded: true, checkUpdates: false })), lang);
  await page.goto(dev + "/?bridge=" + bridge + "&platform=" + platform + (mobile ? "&mobile" : ""));
  await page.locator(".welcome-ver").waitFor();
  await page.waitForLoadState("networkidle");
  const welcome = page.locator(".welcome-links");
  const first = welcome.getByRole("button", { name: label, exact: true });
  const reachable = await first.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
  assert.ok(reachable, name + " welcome button is clipped");
  await shot("welcome");
  const notice = page.getByRole("dialog", { name: label, exact: true });
  const about = page.getByRole("tab", { name: zh ? "关于" : "About", exact: true });
  const activate = el => mobile ? el.tap() : el.click();
  // Both routes must work after the network is gone, including scrolling to the contact section.
  await page.context().setOffline(true);
  await activate(first);
  await notice.waitFor();
  assert.deepEqual(await notice.locator("article > *").allTextContents(), expected);
  assert.equal(await notice.locator("article").getAttribute("lang"), lang);
  assert.equal(await notice.locator("article button.link").textContent(), "GitHub Issues");
  await shot("notice");
  const body = notice.locator(".sheet-body");
  assert.ok(await body.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth + 1));
  await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await notice.locator("article button.link").last().scrollIntoViewIfNeeded();
  assert.ok(await body.evaluate(el => el.scrollTop > 0));
  await shot("contact");
  await activate(notice.locator(".sheet-close"));
  await notice.waitFor({ state: "detached" });
  assert.equal(await page.getByRole("dialog").count(), 0);
  await page.context().setOffline(false);
  await activate(welcome.getByRole("button", { name: zh ? "设置" : "Settings", exact: true }));
  await activate(about);
  const entry = page.getByRole("button", { name: label, exact: true }).and(page.locator(".privacy-row"));
  await entry.waitFor();
  await page.waitForLoadState("networkidle");
  await shot("about");
  await page.context().setOffline(true);
  for (const close of ["Escape", "button"]) {
    await activate(entry);
    await notice.waitFor();
    assert.equal(await body.evaluate(el => el.scrollTop), 0);
    assert.deepEqual(await notice.locator("article > *").allTextContents(), expected);
    if (close === "Escape") await page.keyboard.press("Escape");
    else await activate(notice.locator(".sheet-close"));
    await entry.waitFor();
    assert.equal(await about.getAttribute("aria-selected"), "true");
  }
  assert.deepEqual(errors, []);
  await page.close();
  console.log(name, "pass: offline, full text, both routes, scroll, close & Esc, no external requests");
}

try {
  for (const lang of ["zh", "en"]) {
    await check(1320, 860, "windows", lang);
    await check(1320, 860, "macos", lang);
    await check(390, 844, "ios", lang);
    await check(320, 640, "ios", lang);
  }
} finally {
  await browser.close();
}
