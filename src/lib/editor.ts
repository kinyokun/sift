import { open } from "@tauri-apps/plugin-dialog";
import { api, type Item } from "./api";
import { editorBatches, editorFile, editorForFile, editorList, type Editors } from "./editorRules";
import { stringsFor, type Dict } from "./i18n";
import { useStore } from "./store";
import type { MenuItem } from "../ui/controls";

/** What an editor is called: its file name without `.app` or `.exe`. */
export function editorName(program: string): string {
  return (program.split(/[\\/]/).pop() ?? program).replace(/\.(app|exe)$/i, "");
}

/** Asks for the program photos are edited in and remembers it; null when the user gives none. */
export async function chooseEditor(): Promise<string | null> {
  const st = useStore.getState();
  if (st.info?.mobile) return null;
  const mac = st.info?.platform === "macos";
  const picked = await open({
    multiple: false,
    directory: false,
    defaultPath: mac ? "/Applications" : undefined,
    filters: [{ name: stringsFor(st.settings.lang).editorApp, extensions: [mac ? "app" : "exe"] }],
  });
  if (typeof picked !== "string") return null;
  const { settings } = useStore.getState();
  st.setSettings({ editor: settings.editor ?? picked, editors: [...editorList(settings), picked] });
  return picked;
}

/** Ask once for a default, then dispatch mixed selections by the actual file sent. */
export async function editIn(items: Item[], chosen?: string): Promise<void> {
  const st = useStore.getState();
  if (!items.length || st.info?.mobile) return;
  if (!chosen && !st.settings.editor && !(await chooseEditor())) return;
  const batches = editorBatches(items, useStore.getState().settings, chosen);
  const failed: string[] = [];
  for (const [program, files] of batches) {
    try {
      await api.openWith(files, program);
    } catch {
      // A missing editor must not prevent unrelated files from opening in the others.
      failed.push(editorName(program));
    }
  }
  if (failed.length) st.notify(stringsFor(st.settings.lang).editorOpenFailed(failed.join(", ")));
}

/** The viewer already offers its automatic choice on the first level. */
export function editorMenu(items: Item[], settings: Editors, t: Dict, viewer = false) {
  const hasRules = Object.keys(settings.editorByExtension).length > 0;
  const programs = new Set<string>();
  if (hasRules) {
    for (const item of items) {
      const program = editorForFile(editorFile(item, settings.editorRaw), settings);
      if (program) programs.add(program);
    }
  }
  const automatic = programs.size > 1 ? null : programs.values().next().value ?? settings.editor;
  const apps = editorList(settings).filter((app) => !viewer || app !== automatic);
  const label = automatic ? t.editWithApp(editorName(automatic)) : programs.size > 1 ? t.editorSplit(programs.size) : t.actions.editor;
  const choices: MenuItem[] = [
    ...(programs.size > 1 ? [{ label, icon: "openIn", onSelect: () => void editIn(items) }, "divider" as const] : []),
    ...apps.map((app) => ({
      label: editorName(app), checked: app === automatic,
      hint: hasRules && app === settings.editor ? t.editorDefault : undefined,
      onSelect: () => void editIn(items, app),
    })),
    ...(apps.length ? ["divider" as const] : []),
    { label: t.editorAdd, icon: "plus", onSelect: async () => {
      const app = await chooseEditor();
      if (app) await editIn(items, app);
    } },
    { label: t.menuGroups.manageEditors, icon: "gear", onSelect: () => useStore.getState().openSettings("editors") },
  ];
  return { choices, automatic, label };
}
