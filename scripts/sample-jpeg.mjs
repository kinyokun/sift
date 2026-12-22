// Writes a photo-like JPEG for the scripts that check the UI, where no real photo is at hand (CI).
//   node scripts/sample-jpeg.mjs <out.jpg> [width] [height]
import { writeFileSync } from "node:fs";
import { chromium } from "playwright-core";

const [out, width = "1500", height = "1000"] = process.argv.slice(2);
if (!out) throw new Error("Usage: node scripts/sample-jpeg.mjs <out.jpg> [width] [height]");
const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
try {
  const page = await browser.newPage();
  const url = await page.evaluate(([w, h]) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
    const c = canvas.getContext("2d");
    const sky = c.createLinearGradient(0, 0, w, h);
    [["#123a6b", 0], ["#d98f5c", 0.55], ["#1d2a1f", 1]].forEach(([color, at]) => sky.addColorStop(at, color));
    c.fillStyle = sky;
    c.fillRect(0, 0, w, h);
    for (let i = 0; i < 400; i++) {
      c.fillStyle = `hsla(${(i * 47) % 360} 60% ${20 + (i * 13) % 60}% / 0.35)`;
      c.beginPath();
      c.arc((i * 7919) % w, (i * 104729) % h, 5 + (i * 31) % 60, 0, 7);
      c.fill();
    }
    return canvas.toDataURL("image/jpeg", 0.9);
  }, [Number(width), Number(height)]);
  writeFileSync(out, Buffer.from(url.split(",")[1], "base64"));
} finally {
  await browser.close();
}
