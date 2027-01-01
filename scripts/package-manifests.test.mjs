import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const current = JSON.parse(readFileSync(new URL("package.json", root), "utf8")).version;
const repo = "https://github.com/kinyokun/sift";
const schema = "1.28.0";

// The initial submission and new releases share the same public policy URLs.
for (const version of ["0.10.0", current]) {
  test(`WinGet manifests and privacy notices for ${version}`, (t) => {
    const out = mkdtempSync(join(tmpdir(), "sift-winget-"));
    t.after(() => rmSync(out, { recursive: true, force: true }));
    const sha = "ab".repeat(32);
    execFileSync(process.execPath, [
      "scripts/package-manifests.mjs", "winget", "--version", `v${version}`, "--exe-sha256", sha, "--out", out,
    ], { cwd: root });
    const dir = join(out, "manifests", "k", "kinyokun", "Sift", version);
    for (const [suffix, type, policy] of [
      ["", "version"],
      [".installer", "installer"],
      [".locale.en-US", "defaultLocale", "PRIVACY.en.md"],
      [".locale.zh-CN", "locale", "PRIVACY.md"],
    ]) {
      const lines = readFileSync(join(dir, `kinyokun.Sift${suffix}.yaml`), "utf8").split(/\r?\n/);
      // WinGet parses the type in the schema URL case-sensitively, including the L in defaultLocale.
      assert.equal(lines[0], `# yaml-language-server: $schema=https://aka.ms/winget-manifest.${type}.${schema}.schema.json`);
      const field = (key, value) => assert.ok(lines.includes(`${key}: ${value}`), `${type} needs ${key} = ${value}`);
      field("PackageVersion", version);
      field("ManifestType", type);
      field("ManifestVersion", schema);
      if (type === "installer") {
        field("    InstallerUrl", `${repo}/releases/download/v${version}/Sift_${version}_x64-setup.exe`);
        field("    InstallerSha256", sha.toUpperCase());
      }
      if (policy) {
        field("PrivacyUrl", `${repo}/blob/main/${policy}`);
        const notice = readFileSync(new URL(policy, root), "utf8");
        const series = version.replace(/\.\d+$/, ".x");
        assert.ok(notice.includes(version) || (version !== "0.10.0" && notice.includes(series)), `Review ${policy} for ${version}`);
      }
    }
  });
}
