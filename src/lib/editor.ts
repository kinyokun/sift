import { open } from "@tauri-apps/plugin-dialog";
import { api, isRawPath, type Item } from "./api";
import { stringsFor } from "./i18n";
import { useStore } from "./store";
import type { MenuItem } from "../ui/controls";

/** What an editor is called: its file name without `.app` or `.exe`. */
export function editorName(program: string): string {
  return (program.split(/[\\/]/).pop() ?? program).replace(/\.(app|exe)$/i, "");
}

/** Asks for the program photos are edited in and remembers it; null when the user gives none. */
export async function chooseEditor(): Promise<string | null> {
  const st = useStore.getState();
  const mac = st.info?.platform === "macos";
  const picked = await open({
    multiple: false,
    directory: false,
    defaultPath: mac ? "/Applications" : undefined,
    filters: [{ name: stringsFor(st.settings.lang).editorApp, extensions: [mac ? "app" : "exe"] }],
  });
  if (typeof picked !== "string") return null;
  st.setSettings({ editor: st.settings.editor ?? picked, editors: [...new Set([...editorList(st.settings), picked])] });
  return picked;
}

/** Opens photos in the editor, asking for one the first time; a pair opens its RAW unless that is switched off. */
export async function editIn(items: Item[], chosen?: string): Promise<void> {
  const st = useStore.getState();
  if (!items.length || st.info?.mobile) return;
  const program = chosen ?? st.settings.editor ?? (await chooseEditor());
  if (!program) return;
  const files = items.map((it) => (st.settings.editorRaw && it.paths.find(isRawPath)) || it.id);
  try {
    await api.openWith(files, program);
  } catch {
    st.notify(stringsFor(st.settings.lang).editorOpenFailed);
  }
}

export function editorList(settings: { editor: string | null; editors: string[] }): string[] {
  return [...new Set([settings.editor, ...(settings.editors ?? [])].filter((e): e is string => !!e))];
}

export function editorChoices(items: Item[], options?: { omitDefault: boolean }): MenuItem[] {
  const st = useStore.getState();
  const apps = editorList(st.settings).filter((app) => !options?.omitDefault || app !== st.settings.editor);
  const t = stringsFor(st.settings.lang);
  return [
    ...apps.map((app) => ({
      label: editorName(app), checked: app === st.settings.editor,
      onSelect: () => void editIn(items, app),
    })),
    ...(apps.length ? ["divider" as const] : []),
    { label: t.editorAdd, icon: "plus", onSelect: async () => {
      const app = await chooseEditor();
      if (app) await editIn(items, app);
    } },
    { label: t.menuGroups.manageEditors, icon: "gear", onSelect: () => st.openSettings("editors") },
  ];
}
