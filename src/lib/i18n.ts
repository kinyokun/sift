import { useSyncExternalStore } from "react";
import { useStore } from "./store";
import { locales, resolveLang, type Dict } from "./locales/registry";

export { languageOptions, languageSetting, resolveLang, stringsFor, type Dict, type LanguageSetting } from "./locales/registry";

function watchLanguage(change: () => void) {
  window.addEventListener("languagechange", change);
  return () => window.removeEventListener("languagechange", change);
}

const ignore = () => () => {};

export function useLocale() {
  const setting = useStore((s) => s.settings.lang);
  const language = useSyncExternalStore(setting === "auto" ? watchLanguage : ignore, () => resolveLang(setting));
  return locales[language];
}

export function useT(): Dict {
  return useLocale().messages;
}
