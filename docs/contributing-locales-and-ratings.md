# Contributing a language or a RAW rating option

These changes can be reviewed independently. Please use a separate pull request for each and start from the latest `main`. For the general contribution and licensing rules, see [CONTRIBUTING.md](../CONTRIBUTING.md).

## Add a language

1. Create a file named after the new language tag in `src/lib/locales/`. The examples below use the existing [German pack](../src/lib/locales/de.ts). Import the `Translation` type and export just the entries you have translated. Use [en.ts](../src/lib/locales/en.ts) as the reference. TypeScript checks the keys and formatter parameters.

```ts
import type { Translation } from "./registry";

export const de = {
  // Add translated keys here, including nested ones.
} satisfies Translation;
```

2. Import `de` in [registry.ts](../src/lib/locales/registry.ts) and add one entry to `locales`.

```ts
de: {
  name: "Deutsch",
  html: "de",
  format: "de-DE",
  documents: "en",
  messages: withEnglishFallback(de),
},
```

3. Add the supported language to `CFBundleLocalizations` in [Info.plist](../src-tauri/Info.plist) for the system-provided macOS menu items. Translations for Sift's own menu labels live under `nativeMenu`. Keep the `{app}` placeholder in About, Hide and Quit. The settings picker, language preference type, HTML language and date formatting all use the registry.

English fills in missing labels, including nested `actions`, `exportText` and `nativeMenu` entries. Omit missing keys. An empty string is intentional. For indexed lists such as `guideNames`, keep the original order. Translate a formatter as a function with the same parameters. `documents` selects the available privacy statement and bilingual release notes.

Use `pnpm typecheck`, `pnpm test` and `pnpm check:ui personalization export-presets`. Check automatic selection with a regional locale such as `de-AT`, switching the language without restarting, persistence after relaunch and longer labels on a narrow screen. Check the menu bar on a Mac if available.

## RAW rating destinations

“Keep RAW star ratings in .xmp files” is off by default. When enabled, `rawSidecar` sends RAW ratings to the matching XMP sidecar. This is independent of flag and keyword synchronization. Older requests without the option use automatic placement.

- [store.ts](../src/lib/store.ts) queues ratings, undo and retries in `rateTargets`. `publishRatings` writes local ratings on explicit request. Capture the setting when the operation is requested. Local-only mode must continue to avoid writes to the photo folder.
- [api.ts](../src/lib/api.ts), [commands.rs](../src-tauri/src/commands.rs) and [the test bridge](../src-tauri/examples/bridge.rs) carry the batch. Keep compatibility with older requests and preserve the order of writes to common sidecars.
- In [rating.rs](../crates/sift-core/src/rating.rs), `destination` selects the write path for each file. Keep the original XMP packet and the Sony MakerNote behind the same policy. `SidecarUse::Override` supports an explicit zero rating. Do not touch the original's modification time or fall back to modifying it when sidecar storage fails.
- A writable JPEG with a RAW companion keeps its own rating, including an explicit zero. The RAW owns the shared XMP rating. A separate grade that cannot be stored independently must fail without replacing the companion's stars. A paired shot with identical local grades is written as one group.
- Prepare every member and check sidecars again before publishing. Keep the retry action when a later sync fails and keep undo when a fresh read confirms the primary grade changed. This is not an atomic transaction across multiple files.
- Pass the pairing setting to fresh and cached reads. Only paired shots can borrow a sibling's Nikon rating. Invalidate the affected cached grades even when the originals keep their size and modification time.
- Sift updates existing Nikon, Capture One and DxO sidecars without creating them. On refresh, a nonzero Nikon rating takes priority. Otherwise RAW files use the XMP sidecar before the embedded rating, including an explicit zero. Capture One and DxO may supply stars when the result is zero. A failed sync that would bring back an old rating must remain retryable.
- Run `pnpm check:ui raw-sidecar` to test the German interface, local-only mode, confirmation, write-back and undo on a generated pair.

Test with disposable copies. Check 0–5 stars, clearing an existing embedded rating, toggling the setting, reopening the folder, undo, batched changes and failed sidecar writes. Verify byte-for-byte original file integrity and preservation of existing Lightroom adjustments. Include NEF and ARW cases when samples are available. Run `cargo test -p sift-core rating`, `cargo test -p sift --lib` and `pnpm test`. Please do not commit photos or SDK materials.
