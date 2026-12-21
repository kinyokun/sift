import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { Brief } from "../lib/api";
import { type Dict, useT } from "../lib/i18n";
import { CAPTIONS, configure, DEFAULT_TOOLS, presetFilters, snapshot, useLibraryTools, type Caption, type Tool } from "../lib/libraryTools";
import { keyCaps } from "../lib/shortcuts";
import { useStore } from "../lib/store";
import { IconButton, Row, Sheet, Toggle, tipProps } from "../ui/controls";
import { Icon } from "../ui/Icon";
import { formatShutter } from "./Inspector";

export type LibraryPanel = "toolbar" | "captions" | "presets";

export function toolLabels(t: Dict): Record<Tool, string> {
  return {
    size: t.size, aspect: t.libraryTools.aspect, sort: t.menuGroups.sort, looks: t.lookApply, tags: t.tags, presets: t.libraryTools.presets,
    inspector: t.libraryTools.inspector, export: t.export, undo: t.undoEdit, redo: t.redoEdit, names: t.fileNames, refresh: t.refresh,
  };
}

export const availableTools = (mobile: boolean) => (tool: Tool) => !mobile || !["size", "aspect", "inspector"].includes(tool);

export function captionText(
  fields: Caption[], ex: Pick<Brief, "iso" | "aperture" | "shutter"> | undefined,
  focal: number | undefined, camera: string | undefined, lens: string | undefined, date: string | undefined, fmt: Intl.DateTimeFormat,
): string {
  const values: string[] = [];
  for (const field of fields) {
    if (field === "focal" && focal) values.push(Number(focal.toFixed(1)) + " mm");
    if (field === "aperture" && ex?.aperture) values.push("ƒ/" + Number(ex.aperture.toFixed(1)));
    if (field === "shutter" && ex?.shutter) values.push(formatShutter(ex.shutter));
    if (field === "iso" && ex?.iso) values.push("ISO " + ex.iso);
    if (field === "camera" && camera) values.push(camera);
    if (field === "lens" && lens) values.push(lens);
    if (field === "time" && date?.includes(" ")) values.push(date.slice(11, 19));
    if (field === "date" && date) {
      // The camera's local date, without a conversion to the computer's time zone.
      const day = date.slice(0, 10).replaceAll(":", "-");
      const ms = Date.parse(day + "T00:00:00Z");
      if (Number.isFinite(ms)) values.push(fmt.format(ms));
    }
  }
  return values.join(" · ");
}

function Tools({ mobile }: { mobile: boolean }) {
  const t = useT();
  const labels = toolLabels(t);
  const { order, hidden } = useLibraryTools();
  const tools = order.filter(availableTools(mobile));
  const move = (from: number, to: number) => {
    const next = [...order];
    const i = order.indexOf(tools[from]), j = order.indexOf(tools[to]);
    [next[i], next[j]] = [next[j], next[i]];
    configure({ order: next });
  };
  return (
    <>
      <p className="note">{t.libraryTools.toolbarNote}</p>
      <div className="group">
        {tools.map((k, i) => (
          <Row key={k} label={labels[k]}>
            <IconButton icon="chevronDown" className="tool-up" size={15} label={t.libraryTools.moveUp + " · " + labels[k]} onClick={() => move(i, i - 1)} disabled={i === 0} />
            <IconButton icon="chevronDown" size={15} label={t.libraryTools.moveDown + " · " + labels[k]} onClick={() => move(i, i + 1)} disabled={i === tools.length - 1} />
            <Toggle label={labels[k]} checked={!hidden.includes(k)} onChange={(on) => configure({ hidden: on ? hidden.filter((a) => a !== k) : [...hidden, k] })} />
          </Row>
        ))}
      </div>
      <button className="button" onClick={() => configure(DEFAULT_TOOLS)}>{t.libraryTools.toolbarReset}</button>
    </>
  );
}

function Captions({ mobile }: { mobile: boolean }) {
  const t = useT();
  const captions = useLibraryTools((s) => s.captions);
  const labels: Record<Caption, string> = {
    iso: t.isoLabel, aperture: t.apertureLabel, focal: t.focalLabel, shutter: t.shutterLabel,
    camera: t.camera, lens: t.lens, date: t.libraryTools.date, time: t.libraryTools.time,
  };
  return (
    <>
      <p className="note">{t.libraryTools.captionNote}{!mobile && t.libraryTools.hoverCaption}</p>
      <div className="group">
        {CAPTIONS.map((k) => (
          <Row key={k} label={labels[k]}>
            {captions.includes(k) && <span className="caption-number tabular">{captions.indexOf(k) + 1}</span>}
            <Toggle label={labels[k]} checked={captions.includes(k)} onChange={(on) => configure({ captions: on ? [...captions, k] : captions.filter((a) => a !== k) })} />
          </Row>
        ))}
      </div>
    </>
  );
}

function Presets({ summary, close }: { summary: string; close: () => void }) {
  const t = useT();
  const l = t.libraryTools;
  const [name, setName] = useState("");
  const presets = useLibraryTools((s) => s.presets);
  const tags = useStore((s) => s.tags);
  const trimmed = name.trim();
  const duplicate = !!trimmed && presets.some((p) => p.name.toLowerCase() === trimmed.toLowerCase());
  return (
    <>
      <p className="note">{summary || l.noFilters}</p>
      {summary && (
        <form className="preset-name" onSubmit={(e) => {
          e.preventDefault();
          if (!trimmed || duplicate) return;
          configure({ presets: [...presets, snapshot(trimmed, useStore.getState())] });
          close();
        }}>
          <input className="text" autoFocus value={name} aria-label={l.name} maxLength={48} placeholder={l.name} onChange={(e) => setName(e.target.value)} />
          <button className="primary" disabled={!trimmed || duplicate}>{l.save}</button>
        </form>
      )}
      {duplicate && <p role="alert" className="note">{l.exists}</p>}
      {!!presets.length && (
        <div className="group">
          {presets.map((p) => {
            const filters = presetFilters(p, tags);
            return (
              <Row key={p.name} label={
                <button className="preset-open" disabled={!filters} onClick={() => {
                  if (filters) useStore.getState().applyLibraryFilters(filters);
                  close();
                }}>{p.name}</button>
              } hint={!filters ? l.missingTags + " · " + p.tagNames.join(", ") : undefined}>
                <IconButton icon="trash" size={15} label={l.delete + " · " + p.name} onClick={() => configure({ presets: presets.filter((v) => v !== p) })} />
              </Row>
            );
          })}
        </div>
      )}
    </>
  );
}

export function LibraryOptions({ panel, summary, close, mobile }: { panel: LibraryPanel; summary: string; close: () => void; mobile: boolean }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (!box.current?.contains(active)) box.current?.querySelector<HTMLElement>("button")?.focus();
    return () => { if (active instanceof HTMLElement && active.isConnected) active.focus(); };
  }, []);
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key !== "Tab") return;
    const controls = box.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)");
    if (!controls?.length) return;
    const first = controls[0], last = controls[controls.length - 1];
    if (document.activeElement === (e.shiftKey ? first : last)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  };
  return createPortal(
    <div ref={box} onKeyDown={onKey}>
      <Sheet className="library-options" title={t.libraryTools[panel]} onClose={close} footer={<button className="primary" onClick={close}>{t.done}</button>}>
        {panel === "toolbar" ? <Tools mobile={mobile} /> : panel === "captions" ? <Captions mobile={mobile} /> : <Presets summary={summary} close={close} />}
      </Sheet>
    </div>, document.body,
  );
}

export function LibraryTips() {
  const t = useT();
  const keys = useStore((s) => s.settings.keys);
  const rate = [keys.rate1, keys.rate2, keys.rate3, keys.rate4, keys.rate5];
  const defaults = rate.join(",") === "1,2,3,4,5";
  const tips = [
    [keys.pick, t.actions.pick],
    [keys.reject, t.reject],
    [defaults ? "1–5" : keys.rate5, defaults ? t.libraryTools.rate : t.starsExact(5)],
    [keys.tags, t.tags],
    [keys.compare, t.compare],
  ];
  return (
    <div className="library-tips" role="region" aria-label={t.libraryTools.tutorial}>
      <div>
        {tips.map(([binding, label]) => (
          <span key={label}><kbd>{binding ? keyCaps(binding).join("") : t.unassigned}</kbd>{label}</span>
        ))}
      </div>
      <button aria-label={t.libraryTools.dismiss} {...tipProps(t.libraryTools.dismiss)} onClick={() => configure({ tipsHidden: true })}><Icon name="x" size={13} /></button>
    </div>
  );
}
