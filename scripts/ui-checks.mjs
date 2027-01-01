// Runs the scripts that check the UI, one after the other, against a bridge and
// a dev server of its own and a photo made for them: `pnpm check:ui [name...]`.
// Needs Google Chrome (or CHANNEL=msedge). editor-extensions and library-tools
// also need a RAW file, and straighten a folder of photos; they are run by hand.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const ALL = ["held-keys", "pass-sync", "folder-tabs", "folder-nav", "sharpest", "culling-edits", "filter-selection", "review-workflow", "two-pass", "compare-selection", "export-presets", "menus", "info-panel", "personalization", "raw-sidecar", "sheet-focus", "shortcut-actions", "shortcut-settings"];
/** Longer than any of them takes, on a slow machine too. */
const LIMIT_MS = 240_000;

const wanted = process.argv.slice(2);
const names = wanted.length ? wanted : ALL;
const temp = mkdtempSync(join(tmpdir(), "sift-ui-"));
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
const [bridgePort, devPort] = [await freePort(), await freePort()];
const [BRIDGE, DEV] = [`http://127.0.0.1:${bridgePort}`, `http://localhost:${devPort}`];
const servers = [];
const start = (command, args) => {
  const child = spawn(command, args, { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, TMPDIR: temp } });
  child.once("exit", (code) => (child.ended = code ?? 1));
  child.once("error", () => (child.ended = 1));
  servers.push(child);
  return child;
};
const answers = async (url, child) => {
  for (let i = 0; i < 150; i++) {
    if (child.ended !== undefined) throw new Error(`${child.spawnfile} stopped`);
    if (await fetch(url, { method: url === BRIDGE ? "POST" : "GET" }).then(() => true, () => false)) return;
    await sleep(200);
  }
  throw new Error(`${url} does not answer`);
};

let failed = [];
try {
  if (spawnSync("cargo", ["build", "--locked", "-p", "sift", "--example", "bridge"], { stdio: "inherit" }).status) throw new Error("The bridge does not build");
  const exe = process.platform === "win32" ? ".exe" : "";
  const target = process.env.CARGO_TARGET_DIR ?? "target";
  await answers(BRIDGE, start(join(target, "debug", "examples", `bridge${exe}`), [String(bridgePort)]));
  await answers(DEV, start(process.execPath, ["node_modules/vite/bin/vite.js", "--port", String(devPort), "--strictPort"]));
  const photo = join(temp, "photo.jpg");
  const run = (name, args) => spawnSync(process.execPath, [`scripts/${name}.mjs`, ...args], { stdio: "inherit", timeout: LIMIT_MS, env: { ...process.env, BRIDGE, DEV } }).status === 0;
  if (!run("sample-jpeg", [photo])) throw new Error("No photo to check with");
  for (const name of names) {
    console.log(`\n== ${name}`);
    if (!run(name, [photo])) failed.push(name);
  }
} finally {
  for (const child of servers) child.kill();
  await sleep(300);
  rmSync(temp, { recursive: true, force: true });
}
console.log(failed.length ? `\nFailed: ${failed.join(", ")}` : `\nAll ${names.length} passed.`);
process.exitCode = failed.length ? 1 : 0;
