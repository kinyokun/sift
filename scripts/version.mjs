#!/usr/bin/env node
// Sets or checks Sift's version across desktop and mobile manifests:
//   package.json, Cargo.toml, src-tauri/tauri.conf.json,
//   src-tauri/gen/apple/sift_iOS/Info.plist, src-tauri/gen/apple/project.yml,
//   and src-tauri/gen/android/app/tauri.properties.
//   node scripts/version.mjs 0.2.0           set everywhere (and Cargo.lock)
//   node scripts/version.mjs --check v0.2.0  fail unless every manifest matches
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const files = {
  package: `${root}package.json`,
  cargo: `${root}Cargo.toml`,
  tauri: `${root}src-tauri/tauri.conf.json`,
  iosPlist: `${root}src-tauri/gen/apple/sift_iOS/Info.plist`,
  iosProject: `${root}src-tauri/gen/apple/project.yml`,
  androidProps: `${root}src-tauri/gen/android/app/tauri.properties`,
};
const cargoVersion = /(\[workspace\.package\][^[]*?\nversion\s*=\s*")([^"]+)(")/;
const plistShortVersion = /(<key>CFBundleShortVersionString<\/key>\s*<string>)([^<]+)(<\/string>)/;
const plistBuildVersion = /(<key>CFBundleVersion<\/key>\s*<string>)([^<]+)(<\/string>)/;
const ymlShortVersion = /(CFBundleShortVersionString:\s*)([^\s\n]+)/;
const ymlBuildVersion = /(CFBundleVersion:\s*")([^"]+)(")/;
const androidNameRe = /(tauri\.android\.versionName=)([^\r\n]+)/;
const androidCodeRe = /(tauri\.android\.versionCode=)(\d+)/;

/** Apple plist versions only accept numeric major.minor.patch (no pre-release suffix). */
function numericVersion(v) {
  return v.replace(/-.*$/, "");
}

/** Monotonic Android versionCode matching Tauri's `major * 1_000_000 + minor * 1_000 + patch`. */
function androidCodeFor(v) {
  const [maj, min, pat] = numericVersion(v).split(".").map(Number);
  return String(maj * 1_000_000 + min * 1_000 + pat);
}

function current() {
  const out = {
    "package.json": JSON.parse(readFileSync(files.package, "utf8")).version,
    "Cargo.toml": readFileSync(files.cargo, "utf8").match(cargoVersion)?.[2],
    "src-tauri/tauri.conf.json": JSON.parse(readFileSync(files.tauri, "utf8")).version,
  };
  if (existsSync(files.iosPlist)) {
    const plist = readFileSync(files.iosPlist, "utf8");
    out["Info.plist (ShortVersion)"] = plist.match(plistShortVersion)?.[2];
    out["Info.plist (BundleVersion)"] = plist.match(plistBuildVersion)?.[2];
  }
  if (existsSync(files.iosProject)) {
    const yml = readFileSync(files.iosProject, "utf8");
    out["project.yml (ShortVersion)"] = yml.match(ymlShortVersion)?.[2];
    out["project.yml (BundleVersion)"] = yml.match(ymlBuildVersion)?.[2];
  }
  if (existsSync(files.androidProps)) {
    const props = readFileSync(files.androidProps, "utf8");
    out["tauri.properties (versionName)"] = props.match(androidNameRe)?.[2];
    out["tauri.properties (versionCode)"] = props.match(androidCodeRe)?.[2];
  }
  return out;
}

const args = process.argv.slice(2);
if (args[0] === "--check") {
  const want = (args[1] ?? "").replace(/^v/, "");
  const wantNum = numericVersion(want);
  const wantCode = /^\d+\.\d+\.\d+/.test(want) ? androidCodeFor(want) : "";
  const found = current();
  const expected = (key) => {
    if (key.includes("Info.plist") || key.includes("project.yml")) return wantNum;
    if (key.includes("versionCode")) return wantCode;
    return want;
  };
  const wrong = Object.entries(found).filter(([file, v]) => v !== expected(file));
  for (const [file, v] of wrong) console.error(`${file} has ${v}, expected ${expected(file)}`);
  if (!want || wrong.length) process.exit(1);
  console.log(`version ${want} everywhere`);
} else if (/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(args[0] ?? "")) {
  const v = args[0];
  const vNum = numericVersion(v);
  const vCode = androidCodeFor(v);
  // Edit the text in place so formatting, comments and key order stay as they are.
  const setJson = (path) => {
    const text = readFileSync(path, "utf8");
    writeFileSync(path, text.replace(/("version"\s*:\s*")[^"]+(")/, `$1${v}$2`));
  };
  setJson(files.package);
  setJson(files.tauri);
  writeFileSync(files.cargo, readFileSync(files.cargo, "utf8").replace(cargoVersion, `$1${v}$3`));
  if (existsSync(files.iosPlist)) {
    const plist = readFileSync(files.iosPlist, "utf8")
      .replace(plistShortVersion, `$1${vNum}$3`)
      .replace(plistBuildVersion, `$1${vNum}$3`);
    writeFileSync(files.iosPlist, plist);
  }
  if (existsSync(files.iosProject)) {
    const yml = readFileSync(files.iosProject, "utf8")
      .replace(ymlShortVersion, `$1${vNum}`)
      .replace(ymlBuildVersion, `$1${vNum}$3`);
    writeFileSync(files.iosProject, yml);
  }
  if (existsSync(files.androidProps)) {
    const props = readFileSync(files.androidProps, "utf8")
      .replace(androidNameRe, `$1${v}`)
      .replace(androidCodeRe, `$1${vCode}`);
    writeFileSync(files.androidProps, props);
  }
  execFileSync("cargo", ["update", "--workspace", "--offline"], { cwd: root, stdio: "inherit" });
  console.log(current());
} else {
  console.error("usage: node scripts/version.mjs <x.y.z> | --check <tag>");
  process.exit(2);
}
