import { de } from "./de";
import { en } from "./en";
import { zh, type Dict } from "./zh";

export type { Dict } from "./zh";

/** Functions keep their argument types. Indexed lists may supply a translated prefix. */
type PartialText<T> = T extends (...args: never[]) => unknown ? T
  : T extends readonly unknown[] ? T
  : T extends object ? { [K in keyof T]?: PartialText<T[K]> }
  : T;
export type Translation = PartialText<Dict>;

// Walk the known keys only. Missing leaves, including functions, keep their
// English implementation. Never evaluate a formatter while building a pack.
function fill(base: unknown, patch: unknown): unknown {
  if (patch === undefined || patch === null || typeof patch !== typeof base) return base;
  if (Array.isArray(base)) {
    return Array.isArray(patch) ? base.map((item, i) => fill(item, patch[i])) : base;
  }
  if (base && typeof base === "object") {
    if (Array.isArray(patch)) return base;
    const local = patch as Record<string, unknown>;
    return Object.fromEntries(Object.entries(base).map(([key, item]) =>
      [key, fill(item, Object.prototype.hasOwnProperty.call(local, key) ? local[key] : undefined)]));
  }
  return patch;
}

/** Resolve a partial language once, at registration, never on each render. */
export function withEnglishFallback(messages: Translation): Dict {
  return fill(en, messages) as Dict;
}

type Locale = {
  name: string;
  html: string;
  format: string;
  documents: "zh" | "en";
  messages: Dict;
};

// The keys are saved preferences. Use a BCP 47 language tag and a native name.
export const locales = {
  zh: { name: "中文", html: "zh-CN", format: "zh-CN", documents: "zh", messages: zh },
  en: { name: "English", html: "en", format: "en-US", documents: "en", messages: en },
  de: { name: "Deutsch", html: "de", format: "de-DE", documents: "en", messages: withEnglishFallback(de) },
} satisfies Record<string, Locale>;

export type Language = keyof typeof locales;
export type LanguageSetting = Language | "auto";
const ids = Object.keys(locales) as Language[];
export const languageOptions = ids.map((value) => ({ value, label: locales[value].name }));

export function languageSetting(value: unknown): LanguageSetting {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(locales, value) ? value as Language : "auto";
}

function preferredLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : [navigator.language || "en"];
}

export function resolveLang(setting: LanguageSetting, preferred?: readonly string[]): Language {
  const selected = languageSetting(setting);
  if (selected !== "auto") return selected;
  for (const tag of preferred ?? preferredLanguages()) {
    let part = tag.toLowerCase().replaceAll("_", "-");
    while (part) {
      const match = ids.find((id) => id.toLowerCase() === part);
      if (match) return match;
      const dash = part.lastIndexOf("-");
      if (dash < 0) break;
      part = part.slice(0, dash);
    }
  }
  return "en";
}

export function stringsFor(setting: LanguageSetting): Dict {
  return locales[resolveLang(setting)].messages;
}
