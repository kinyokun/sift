#!/usr/bin/env node
// Generates Homebrew Casks (direct + China mirror) and Winget manifest files
// from a release version and SHA256SUMS.txt.
//
// Usage:
//   node scripts/package-manifests.mjs homebrew --version 0.8.0 --dmg-sha256 <hex> --out <tapDir> [--repo kinyokun/sift] [--cn-base <url> | --cn-prefix <url>]
//   node scripts/package-manifests.mjs winget   --version 0.8.0 --exe-sha256 <hex> --out <manifestsRoot> [--repo kinyokun/sift] [--date YYYY-MM-DD]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const mode = args.shift();
const opts = {};
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith("--")) {
    opts[args[i].slice(2)] = args[i + 1] ?? "";
    i++;
  }
}

const repo = opts.repo || "kinyokun/sift";
const version = (opts.version || "").replace(/^v/, "");
const out = opts.out || "";

if (!mode || !version || !out) {
  console.error("usage: node scripts/package-manifests.mjs <homebrew|winget> --version <x.y.z> --out <dir> ...");
  process.exit(2);
}

const dmgUrl = `https://github.com/${repo}/releases/download/v#{version}/Sift_#{version}_universal.dmg`;

function renderCask({ token, sha256, url, desc, conflict, livecheck }) {
  const livecheckBlock = livecheck
    ? `
  livecheck do
    url :url
    strategy :github_latest
  end
`
    : "";
  return `cask "${token}" do
  version "${version}"
  sha256 "${sha256}"

  url "${url}"
  name "Sift"
  desc "${desc}"
  homepage "https://github.com/${repo}"
${livecheckBlock}
  auto_updates true
  conflicts_with cask: "${conflict}"
  depends_on macos: :big_sur

  app "Sift.app"

  zap trash: [
    "~/Library/Application Support/app.sift.culler",
    "~/Library/Caches/app.sift.culler",
    "~/Library/Preferences/app.sift.culler.plist",
    "~/Library/Saved Application State/app.sift.culler.savedState",
  ]
end
`;
}

if (mode === "homebrew") {
  const sha = (opts["dmg-sha256"] || "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha)) {
    console.error(`invalid --dmg-sha256: ${sha}`);
    process.exit(1);
  }
  const casksDir = join(out, "Casks");
  mkdirSync(casksDir, { recursive: true });

  const direct = renderCask({
    token: "sift",
    sha256: sha,
    url: dmgUrl,
    desc: "Fast photo culling for JPEG, HEIF and RAW",
    conflict: "sift-cn",
    livecheck: true,
  });

  const cnBase = (opts["cn-base"] || "").trim().replace(/\/+$/, "");
  const cnPrefix = (opts["cn-prefix"] || "https://ghfast.top/").trim();
  let cnUrl;
  if (cnBase) {
    cnUrl = `${cnBase}/v#{version}/Sift_#{version}_universal.dmg`;
  } else {
    const normalized = cnPrefix.endsWith("/") ? cnPrefix : `${cnPrefix}/`;
    cnUrl = `${normalized}https://github.com/${repo}/releases/download/v#{version}/Sift_#{version}_universal.dmg`;
  }

  const china = renderCask({
    token: "sift-cn",
    sha256: sha,
    url: cnUrl,
    desc: "Fast photo culling for JPEG, HEIF and RAW (China mirror)",
    conflict: "sift",
    livecheck: false,
  });

  writeFileSync(join(casksDir, "sift.rb"), direct);
  writeFileSync(join(casksDir, "sift-cn.rb"), china);
  console.log(`wrote Casks/sift.rb and Casks/sift-cn.rb for ${version}`);
} else if (mode === "winget") {
  const sha = (opts["exe-sha256"] || "").toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(sha)) {
    console.error(`invalid --exe-sha256: ${sha}`);
    process.exit(1);
  }
  const date = opts.date || new Date().toISOString().slice(0, 10);
  const id = "kinyokun.Sift";
  const dir = join(out, "manifests", "k", "kinyokun", "Sift", version);
  mkdirSync(dir, { recursive: true });

  const schemaVer = "1.28.0";
  const versionYaml = `# yaml-language-server: $schema=https://aka.ms/winget-manifest.version.${schemaVer}.schema.json

PackageIdentifier: ${id}
PackageVersion: ${version}
DefaultLocale: en-US
ManifestType: version
ManifestVersion: ${schemaVer}
`;

  const installerYaml = `# yaml-language-server: $schema=https://aka.ms/winget-manifest.installer.${schemaVer}.schema.json

PackageIdentifier: ${id}
PackageVersion: ${version}
InstallerLocale: en-US
InstallerType: nullsoft
Scope: user
UpgradeBehavior: install
ReleaseDate: ${date}
FileExtensions:
  - jpg
  - jpeg
  - png
  - webp
  - gif
  - bmp
  - tif
  - tiff
  - heic
  - heif
  - hif
  - avif
  - jxl
  - cr3
  - cr2
  - nef
  - nrw
  - arw
  - sr2
  - srf
  - dng
  - raf
  - orf
  - rw2
  - rwl
  - pef
  - 3fr
  - iiq
  - erf
  - srw
  - fff
  - x3f
  - gpr
  - arq
  - crm
Installers:
  - Architecture: x64
    InstallerUrl: https://github.com/${repo}/releases/download/v${version}/Sift_${version}_x64-setup.exe
    InstallerSha256: ${sha}
ManifestType: installer
ManifestVersion: ${schemaVer}
`;

  const enYaml = `# yaml-language-server: $schema=https://aka.ms/winget-manifest.defaultlocale.${schemaVer}.schema.json

PackageIdentifier: ${id}
PackageVersion: ${version}
PackageLocale: en-US
Publisher: kinyokun
PublisherUrl: https://github.com/${repo}
PublisherSupportUrl: https://github.com/${repo}/issues
PrivacyUrl: https://github.com/${repo}/blob/main/PRIVACY.en.md
PackageName: Sift
PackageUrl: https://github.com/${repo}
License: GPL-3.0-or-later
LicenseUrl: https://github.com/${repo}/blob/main/LICENSE
Copyright: Copyright 2026 kinyokun and the Sift contributors
ShortDescription: Fast photo culling for JPEG, HEIF and RAW
Description: >-
  Fast desktop photo culler for JPEG, HEIF, AVIF, JPEG XL, and camera RAW files.
  Flips through full-size embedded RAW previews without waiting for decoding,
  shows camera AF points, level and in-camera looks, zooms to human and animal
  eyes, previews 3D LUTs and Nikon NP3 recipes, and saves star ratings in
  photo metadata or XMP sidecars.
Moniker: sift
Tags:
  - photo
  - photography
  - raw
  - culling
  - image-viewer
  - exif
  - hdr
  - lut
ReleaseNotesUrl: https://github.com/${repo}/releases/tag/v${version}
ManifestType: defaultLocale
ManifestVersion: ${schemaVer}
`;

  const zhYaml = `# yaml-language-server: $schema=https://aka.ms/winget-manifest.locale.${schemaVer}.schema.json

PackageIdentifier: ${id}
PackageVersion: ${version}
PackageLocale: zh-CN
Publisher: kinyokun
PublisherUrl: https://github.com/${repo}
PublisherSupportUrl: https://github.com/${repo}/issues
PrivacyUrl: https://github.com/${repo}/blob/main/PRIVACY.md
PackageName: Sift
PackageUrl: https://github.com/${repo}
License: GPL-3.0-or-later
LicenseUrl: https://github.com/${repo}/blob/main/LICENSE
ShortDescription: 快速选片，支持 JPEG、HEIF、AVIF、JXL 与各家相机 RAW
Description: >-
  快速桌面看图与选片软件，支持 JPEG、HEIF、AVIF、JPEG XL 及各大品牌相机 RAW。
  直接读取 RAW 内嵌全尺寸预览图，翻页不等解码；支持原厂对焦点、电子水平仪、
  人眼与动物眼部检测、多品牌机内风格与 LUT/NP3 滤镜对比墙，星级可保存到照片元数据或 XMP 旁车文件。
Tags:
  - 摄影
  - 选片
  - 看图
  - raw
  - exif
  - hdr
  - lut
ReleaseNotesUrl: https://github.com/${repo}/releases/tag/v${version}
ManifestType: locale
ManifestVersion: ${schemaVer}
`;

  writeFileSync(join(dir, `${id}.yaml`), versionYaml);
  writeFileSync(join(dir, `${id}.installer.yaml`), installerYaml);
  writeFileSync(join(dir, `${id}.locale.en-US.yaml`), enYaml);
  writeFileSync(join(dir, `${id}.locale.zh-CN.yaml`), zhYaml);
  console.log(`wrote Winget manifests in ${dir}`);
} else {
  console.error(`unknown mode: ${mode}`);
  process.exit(2);
}
