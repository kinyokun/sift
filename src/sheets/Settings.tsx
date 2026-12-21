import { openUrl } from "@tauri-apps/plugin-opener";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { PRESETS, api, shotKey } from "../lib/api";
import { chooseEditor, editorName, editorList } from "../lib/editor";
import { addPresets, importLooks } from "../lib/looks";
import { resolveLang, useT } from "../lib/i18n";
import privacyZh from "../../PRIVACY.md?raw";
import privacyEn from "../../PRIVACY.en.md?raw";
import { ACTIONS, DEFAULT_KEYS, KEY_STYLES, keyStyleOf, type KeyStyle, comboOf, keyCaps, type Action } from "../lib/shortcuts";
import {
  DEFAULT_INSPECTOR_LAYOUT,
  INSPECTOR_CARD_FIELDS,
  useStore,
  wheelModeOf,
  type InspectorCardId,
  type InspectorFieldId,
  type Settings,
  type SettingsTab,
  type WheelMode,
} from "../lib/store";
import { Row, Segmented, Sheet, Toggle, tipProps } from "../ui/controls";
import { Icon } from "../ui/Icon";
import { GROUPS, type Group } from "./Keys";
import { UpdateSettings } from "./Update";

const INSPECTOR_CARD_ICONS: Record<InspectorCardId, string> = {
  histogram: "activity",
  exposure: "aperture",
  tags: "tag",
  camera: "camera",
  recipe: "sparkles",
  file: "info",
  crop: "crop",
};

const REPO = "https://github.com/kinyokun/sift";
/** What Nikon asks of everyone using the engine that official builds include. */
const NIKON_SDK_TERMS = `${REPO}/blob/main/NIKON_SDK_TERMS.md`;

const WHEEL_MODES: WheelMode[] = ["zoom", "turn", "pan"];
const DOUBLE_CLICKS: Settings["doubleClick"][] = ["zoom", "back"];
const SLIDESHOW_SECONDS = [2, 3, 5, 10];

function openLink(url: string) {
  openUrl(url).catch((e) => useStore.getState().notify(String(e)));
}

/** Local text only. Open the feedback link only on request. */
function privacyText(text: string) {
  return text.split(/(\[[^\]]+\]\([^)]+\))/).map((part, i) => {
    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (!link) return part;
    const [, label, url] = link;
    if (url !== `${REPO}/issues`) return label;
    return <button key={i} className="link" onClick={() => openLink(url)}>{label}</button>;
  });
}

export function PrivacySheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const lang = useStore((s) => resolveLang(s.settings.lang));
  const content = lang === "zh" ? privacyZh : privacyEn;
  const article = useRef<HTMLElement>(null);
  useEffect(() => article.current?.focus({ preventScroll: true }), []);
  return (
    <Sheet title={t.privacy} className="privacy-sheet" onClose={onClose}>
      <article ref={article} lang={lang} tabIndex={-1}>
        {content.trim().split(/\r?\n\s*\r?\n/).map((block, i) => {
          // The sheet title and app language setting replace the title and language switch in the file.
          if (block.startsWith("# ") || /^\[[^\]]+\]\(PRIVACY(?:\.en)?\.md\)$/.test(block)) return null;
          if (block.startsWith("## ")) return <h3 key={i}>{block.slice(3)}</h3>;
          return <p key={i}>{privacyText(block)}</p>;
        })}
      </article>
    </Sheet>
  );
}

function KeyCap({ children }: { children: React.ReactNode }) {
  return <kbd>{children}</kbd>;
}

/** A binding such as `Shift+G` drawn as one key cap per key. */
function Binding({ value }: { value: string }) {
  const t = useT();
  if (!value) return <span className="dim">{t.unassigned}</span>;
  return (
    <>
      {keyCaps(value).map((cap, i) => (
        <KeyCap key={i}>{cap}</KeyCap>
      ))}
    </>
  );
}

type Tab = SettingsTab;

function InspectorSettings() {
  const t = useT();
  const layout = useStore((s) => s.settings.inspector);
  const setSettings = useStore((s) => s.setSettings);
  const [expanded, setExpanded] = useState<InspectorCardId | null>(null);
  const [dragState, setDragState] = useState<{ id: InspectorCardId; offsetY: number } | null>(null);

  const cardElsRef = useRef<Map<InspectorCardId, HTMLDivElement>>(new Map());
  const dragRef = useRef<{
    id: InspectorCardId;
    startClientY: number;
    lastClientY: number;
    grabOffset: number;
    currentOffsetY: number;
    active: boolean;
  } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  // Re-anchor the dragged card right under the cursor whenever DOM order or expanded height shifts.
  useLayoutEffect(() => {
    const drag = dragRef.current;
    if (!drag?.active) return;
    const el = cardElsRef.current.get(drag.id);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const layoutTop = rect.top - drag.currentOffsetY;
    const nextOffset = drag.lastClientY - drag.grabOffset - layoutTop;
    if (Math.abs(nextOffset - drag.currentOffsetY) > 0.5) {
      drag.currentOffsetY = nextOffset;
      setDragState({ id: drag.id, offsetY: nextOffset });
    }
  }, [layout.order, expanded]);

  const hiddenCards = new Set(layout.hiddenCards);
  const hiddenFields = new Set(layout.hiddenFields);

  const isDefault =
    layout.hiddenCards.length === 0 &&
    layout.hiddenFields.length === 0 &&
    layout.order.every((id, i) => id === DEFAULT_INSPECTOR_LAYOUT.order[i]);

  const toggleCard = (id: InspectorCardId, visible: boolean) => {
    const next = visible ? layout.hiddenCards.filter((c) => c !== id) : [...new Set([...layout.hiddenCards, id])];
    setSettings({ inspector: { ...layout, hiddenCards: next } });
  };

  const toggleField = (field: InspectorFieldId) => {
    const next = hiddenFields.has(field)
      ? layout.hiddenFields.filter((f) => f !== field)
      : [...layout.hiddenFields, field];
    setSettings({ inspector: { ...layout, hiddenFields: next } });
  };

  const moveCardBy = (id: InspectorCardId, delta: -1 | 1) => {
    const idx = layout.order.indexOf(id);
    const nextIdx = idx + delta;
    if (idx === -1 || nextIdx < 0 || nextIdx >= layout.order.length) return;
    const nextOrder = [...layout.order];
    nextOrder.splice(idx, 1);
    nextOrder.splice(nextIdx, 0, id);
    setSettings({ inspector: { ...layout, order: nextOrder } });
  };

  const startDrag = (id: InspectorCardId, e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button:not(.insp-cfg-grip), input, .switch")) return;
    const el = cardElsRef.current.get(id);
    if (!el) return;

    cleanupRef.current?.();
    const rect = el.getBoundingClientRect();
    dragRef.current = {
      id,
      startClientY: e.clientY,
      lastClientY: e.clientY,
      grabOffset: e.clientY - rect.top,
      currentOffsetY: 0,
      active: false,
    };

    const onMove = (ev: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (!drag.active) {
        if (Math.abs(ev.clientY - drag.startClientY) < 4) return;
        drag.active = true;
        document.body.classList.add("insp-dragging");
        setExpanded(null);
      }
      ev.preventDefault();
      drag.lastClientY = ev.clientY;
      const cardEl = cardElsRef.current.get(drag.id);
      if (cardEl) {
        const r = cardEl.getBoundingClientRect();
        const layoutTop = r.top - drag.currentOffsetY;
        const nextOffset = ev.clientY - drag.grabOffset - layoutTop;
        drag.currentOffsetY = nextOffset;
        setDragState({ id: drag.id, offsetY: nextOffset });
      }

      const current = useStore.getState().settings.inspector;
      const fromIdx = current.order.indexOf(drag.id);
      if (fromIdx === -1) return;
      let targetIdx = fromIdx;
      for (let i = 0; i < current.order.length; i++) {
        if (i === fromIdx) continue;
        const sibEl = cardElsRef.current.get(current.order[i]);
        if (!sibEl) continue;
        const sr = sibEl.getBoundingClientRect();
        const mid = sr.top + sr.height / 2;
        if (i < fromIdx && ev.clientY < mid) {
          targetIdx = i;
          break;
        }
        if (i > fromIdx && ev.clientY > mid) {
          targetIdx = i;
        }
      }
      if (targetIdx !== fromIdx) {
        const nextOrder = [...current.order];
        nextOrder.splice(fromIdx, 1);
        nextOrder.splice(targetIdx, 0, drag.id);
        useStore.getState().setSettings({ inspector: { ...current, order: nextOrder } });
      }
    };

    const endDrag = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
      cleanupRef.current = null;
      document.body.classList.remove("insp-dragging");
      dragRef.current = null;
      setDragState(null);
    };

    cleanupRef.current = endDrag;
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
  };

  return (
    <div className="form insp-cfg">
      <div className="insp-cfg-head">
        <p>{t.inspectorSettingsHint}</p>
        <button
          className="link insp-cfg-reset"
          disabled={isDefault}
          onClick={() =>
            setSettings({
              inspector: {
                order: [...DEFAULT_INSPECTOR_LAYOUT.order],
                hiddenCards: [],
                hiddenFields: [],
              },
            })
          }
        >
          {t.inspectorReset}
        </button>
      </div>

      <div className="insp-cfg-list">
        {layout.order.map((id) => {
          const isHidden = hiddenCards.has(id);
          const fields = INSPECTOR_CARD_FIELDS[id];
          const isExpanded = expanded === id && !dragState;
          const isDragging = dragState?.id === id;
          const shownCount = fields ? fields.filter((f) => !hiddenFields.has(f)).length : 0;
          const title = t.inspectorCardNames[id] ?? id;

          return (
            <div
              key={id}
              ref={(node) => {
                if (node) cardElsRef.current.set(id, node);
                else cardElsRef.current.delete(id);
              }}
              data-card-id={id}
              className={`insp-cfg-card ${isHidden ? "is-hidden" : ""} ${isDragging ? "dragging" : ""} ${isExpanded ? "expanded" : ""}`}
              style={isDragging ? { transform: `translate3d(0, ${dragState.offsetY}px, 0)` } : undefined}
            >
              <div className="insp-cfg-row" onPointerDown={(e) => startDrag(id, e)}>
                <button
                  type="button"
                  className="insp-cfg-grip"
                  aria-label={`${title} · ${t.inspectorDragHint}`}
                  {...tipProps(t.inspectorDragHint)}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      moveCardBy(id, -1);
                    } else if (e.key === "ArrowDown") {
                      e.preventDefault();
                      moveCardBy(id, 1);
                    }
                  }}
                >
                  <Icon name="grip" size={14} />
                </button>
                <span className="insp-cfg-icon">
                  <Icon name={INSPECTOR_CARD_ICONS[id]} size={13} />
                </span>
                <span className="insp-cfg-title">{title}</span>
                {isHidden ? (
                  <span className="insp-cfg-status">{t.inspectorHidden}</span>
                ) : (
                  fields && (
                    <button
                      type="button"
                      className={`insp-cfg-expand ${isExpanded ? "open" : ""}`}
                      aria-expanded={isExpanded}
                      onClick={() => setExpanded(isExpanded ? null : id)}
                    >
                      <span className="tabular">{t.inspectorFieldsCount(shownCount, fields.length)}</span>
                      <Icon name="chevronRight" size={12} />
                    </button>
                  )
                )}
                {isHidden && fields && (
                  <button
                    type="button"
                    className={`insp-cfg-expand ${isExpanded ? "open" : ""}`}
                    aria-expanded={isExpanded}
                    onClick={() => setExpanded(isExpanded ? null : id)}
                  >
                    <Icon name="chevronRight" size={12} />
                  </button>
                )}
                <Toggle checked={!isHidden} label={title} onChange={(on) => toggleCard(id, on)} />
              </div>

              {fields && isExpanded && (
                <div className="insp-cfg-fields">
                  {fields.map((fid) => {
                    const on = !hiddenFields.has(fid);
                    return (
                      <button
                        key={fid}
                        type="button"
                        data-field-id={fid}
                        aria-pressed={on}
                        className={`insp-cfg-chip ${on ? "on" : ""}`}
                        onClick={() => toggleField(fid)}
                      >
                        <Icon name={on ? "check" : "plus"} size={11} />
                        <span>{t.inspectorFieldNames[fid] ?? fid}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function SettingsSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const settings = useStore((s) => s.settings);
  const info = useStore((s) => s.info);
  const setSettings = useStore((s) => s.setSettings);
  const initialTab = useStore((s) => s.settingsTab);
  const [tab, setTab] = useState<Tab>(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);
  const [capturing, setCapturing] = useState<Action | null>(null);
  const keyStyle = keyStyleOf(settings.keys);
  const [keyQuery, setKeyQuery] = useState("");
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [workspaceBytes, setWorkspaceBytes] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<"resume" | "ratings" | null>(null);
  const failures = useStore((s) => s.failedRatings);
  const busy = useStore((s) => !!s.pendingRatings);
  const pending = useStore((s) => Object.keys(s.localRatings).length
    ? s.items.filter((it) => it.paths.some((path) => shotKey(it.dir, path) in s.localRatings)).length : 0);
  const [cacheBytes, setCacheBytes] = useState<number | null>(null);
  const mobile = !!info?.mobile;
  const library = useStore((s) => s.library);
  useEffect(() => {
    if (tab !== "about") return;
    let current = true;
    setCacheBytes(null);
    if (info?.apple_photos) api.photoWorkspaceSize().then((n) => {
      if (current) setWorkspaceBytes(n);
    }).catch(() => {});
    api.cacheSize().then((bytes) => {
      if (current) setCacheBytes((value) => value ?? bytes);
    }).catch(() => { if (current) setCacheBytes((value) => value ?? -1); });
    return () => { current = false; };
  }, [tab, info?.apple_photos]);

  // The next key press (with any modifiers) becomes the shortcut. If another
  // action already uses it, the two trade places so nothing is left unbound.
  useEffect(() => {
    if (!capturing) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setCapturing(null);
      const combo = comboOf(e);
      if (!combo) return;
      const keys = { ...settings.keys };
      const clash = ACTIONS.find((a) => a !== capturing && keys[a] === combo);
      if (clash) {
        keys[clash] = keys[capturing];
        useStore.getState().notify(`shortcutClash:${clash}`);
      }
      keys[capturing] = combo;
      setSettings({ keys });
      setCapturing(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [capturing, settings.keys]);

  const wheel = wheelModeOf(settings, info?.platform);
  const reload = () => useStore.getState().reload();
  const tabs: { value: Tab; label: string; icon: string }[] = [
    { value: "general", label: t.general, icon: "gear" },
    { value: "inspector", label: t.inspectorTab, icon: "inspector" },
    ...(mobile ? [] : [{ value: "keys" as const, label: t.shortcuts, icon: "keyboard" }]),
    { value: "looks", label: t.looks, icon: "look" },
    { value: "about", label: t.about, icon: "info" },
  ];

  const q = keyQuery.trim().toLowerCase();
  const filteredGroups = (Object.keys(GROUPS) as Group[])
    .map((g) => ({
      g,
      actions: GROUPS[g].filter((a) => {
        if (!q) return true;
        const label = t.actions[a].toLowerCase();
        const binding = (settings.keys[a] || "").toLowerCase();
        return label.includes(q) || binding.includes(q);
      }),
    }))
    .filter((entry) => entry.actions.length > 0);

  const sidebarNav = !mobile ? (
    <nav className="settings-nav" role="tablist" aria-orientation="vertical">
      {tabs.map((item) => (
        <button
          key={item.value}
          role="tab"
          aria-selected={tab === item.value}
          className={`settings-nav-item ${tab === item.value ? "on" : ""}`}
          onClick={() => (setCapturing(null), setTab(item.value))}
        >
          <span className={`settings-nav-icon tone-${item.value}`}>
            <Icon name={item.icon} size={14} />
          </span>
          <span>{item.label}</span>
        </button>
      ))}
    </nav>
  ) : undefined;

  if (privacyOpen) return <PrivacySheet onClose={() => setPrivacyOpen(false)} />;

  const activeTabLabel = tabs.find((item) => item.value === tab)?.label ?? "";

  return (
    <Sheet
      title={t.settings}
      sectionTitle={activeTabLabel}
      onClose={capturing ? () => setCapturing(null) : onClose}
      sidebar={sidebarNav}
      tabs={mobile ? <Segmented value={tab} options={tabs} onChange={(next) => (setCapturing(null), setTab(next))} /> : undefined}
    >
      {tab === "general" && (
        <div className="form">
          <div className="group">
            <Row label={t.language}>
              <Segmented
                value={settings.lang}
                options={[
                  { value: "auto", label: t.langAuto },
                  { value: "zh", label: "中文" },
                  { value: "en", label: "English" },
                ]}
                onChange={(lang) => setSettings({ lang })}
              />
            </Row>
            <Row label={t.appearance}>
              <Segmented
                value={settings.theme}
                options={[
                  { value: "auto", label: t.themeAuto },
                  { value: "light", label: t.themeLight },
                  { value: "dark", label: t.themeDark },
                ]}
                onChange={(theme) => setSettings({ theme })}
              />
            </Row>
            {!mobile && (
              <Row label={t.gridStyle}>
                <Segmented
                  value={settings.gridAspect}
                  options={[
                    { value: "fit", label: t.gridFit },
                    { value: "square", label: t.gridSquare },
                  ]}
                  onChange={(gridAspect) => setSettings({ gridAspect })}
                />
              </Row>
            )}
          </div>

          <h4>{t.photosGroup}</h4>
          <div className="group">
            <Row label={t.pairRaw}>
              <Toggle checked={settings.pair} onChange={(pair) => (setSettings({ pair }), reload())} />
            </Row>
            <Row label={t.preferRaw} hint={t.preferRawHint}>
              <Toggle checked={settings.preferRaw} onChange={(preferRaw) => (setSettings({ preferRaw }), reload())} />
            </Row>
            <Row label={t.keepSelectionOnFilter} hint={t.keepSelectionOnFilterHint}>
              <Toggle checked={settings.keepSelectionOnFilter} onChange={(keepSelectionOnFilter) => setSettings({ keepSelectionOnFilter })} />
            </Row>
            <Row label={t.autoDevelop} hint={t.autoDevelopHint}>
              <Toggle checked={settings.autoDevelop} onChange={(autoDevelop) => setSettings({ autoDevelop })} />
            </Row>
            {!mobile && (
              <Row label={t.folderView} hint={t.folderViewHint}>
                <Segmented
                  value={settings.folderView}
                  options={[
                    { value: "tree", label: t.folderViewTree },
                    { value: "flat", label: t.folderViewFlat },
                  ]}
                  onChange={(view) => useStore.getState().setFolderView(view)}
                />
              </Row>
            )}
            <Row label={t.localOnly} hint={t.localOnlyHint}>
              <Toggle checked={settings.localOnly} onChange={(on) => {
                if (on) { setConfirm(null); setSettings({ localOnly: true }); }
                else setConfirm("resume");
              }} />
            </Row>
            {confirm === "resume" && settings.localOnly && (
              <Row label={t.resumeSyncHint}>
                <button onClick={() => setConfirm(null)}>{t.cancel}</button>
                <button className="primary" disabled={busy} onClick={() => { setSettings({ localOnly: false }); setConfirm(null); }}>{t.resumeSync}</button>
              </Row>
            )}
            {!settings.localOnly && (
              <>
                {!mobile && (
                  <Row label={t.folderResults} hint={t.folderResultsHint}>
                    <Toggle checked={settings.folderResults} onChange={(folderResults) => setSettings({ folderResults })} />
                  </Row>
                )}
                <Row label={t.xmpSync} hint={t.xmpSyncHint}>
                  <Toggle checked={settings.xmpSync} onChange={(xmpSync) => setSettings({ xmpSync })} />
                </Row>
                {pending > 0 && (
                  <Row label={t.localStars(pending)} hint={t.writeStarsHint}>
                    {confirm === "ratings" && <button onClick={() => setConfirm(null)}>{t.cancel}</button>}
                    <button disabled={busy} onClick={() => {
                      if (confirm !== "ratings") return setConfirm("ratings");
                      setConfirm(null);
                      void useStore.getState().publishRatings();
                    }}>{confirm === "ratings" ? t.start : t.writeStars}</button>
                  </Row>
                )}
                {Object.keys(failures).length > 0 && (
                  <Row label={t.ratingsRetry(Object.keys(failures).length)} hint={Object.keys(failures).slice(0, 5).map((id) => id.split(/[\\/]/).pop()).join(" · ")}>
                    <button disabled={busy} onClick={() => void useStore.getState().retryRatings()}>{t.retry}</button>
                  </Row>
                )}
              </>
            )}
          </div>

          <h4>{t.viewing}</h4>
          <div className="group">
            <Row label={t.autoAdvance}>
              <Toggle checked={settings.autoAdvance} onChange={(autoAdvance) => setSettings({ autoAdvance })} />
            </Row>
            <Row label={t.showHdr} hint={t.showHdrHint}>
              <Toggle checked={settings.showHdr} onChange={(showHdr) => setSettings({ showHdr })} />
            </Row>
            <Row label={t.upscale} hint={t.upscaleHint}>
              <Toggle checked={settings.upscale} onChange={(upscale) => setSettings({ upscale })} />
            </Row>
            {!mobile && (
              <>
                <Row label={t.slideshowSeconds}>
                  <Segmented
                    value={String(settings.slideshowSeconds)}
                    options={SLIDESHOW_SECONDS.map((n) => ({ value: String(n), label: t.seconds(n) }))}
                    onChange={(n) => setSettings({ slideshowSeconds: Number(n) })}
                  />
                </Row>
                <Row label={t.mouseWheel} hint={t.wheelHints[wheel]}>
                  <Segmented value={wheel} options={WHEEL_MODES.map((value) => ({ value, label: t.wheelModes[value] }))} onChange={(wheel) => setSettings({ wheel })} />
                </Row>
                <Row label={t.mouseDouble}>
                  <Segmented
                    value={settings.doubleClick}
                    options={DOUBLE_CLICKS.map((value) => ({ value, label: t.doubleClicks[value] }))}
                    onChange={(doubleClick) => setSettings({ doubleClick })}
                  />
                </Row>
              </>
            )}
          </div>

          {!mobile && (
            <>
              <h4>{t.editing}</h4>
              <div className="group">
                <Row label={t.editorApp} hint={settings.editor ? editorName(settings.editor) : t.notChosen} onClick={() => void chooseEditor()}>
                  <span className="link">{t.editorAdd}</span>
                </Row>
                {editorList(settings).map((app) => (
                  <Row key={app} label={<span title={app}>{editorName(app)}</span>}>
                    {settings.editor === app ? <span className="dim">{t.editorDefault}</span> :
                      <button className="link" onClick={() => setSettings({ editor: app })}>{t.editorUse}</button>}
                    <button className="link" onClick={() => {
                      const editors = editorList(settings).filter((entry) => entry !== app);
                      setSettings({ editors, editor: settings.editor === app ? editors[0] ?? null : settings.editor });
                    }}>{t.remove}</button>
                  </Row>
                ))}
                <Row label={t.editorRaw} hint={t.editorRawHint}>
                  <Toggle checked={settings.editorRaw} onChange={(editorRaw) => setSettings({ editorRaw })} />
                </Row>
              </div>
            </>
          )}
        </div>
      )}

      {tab === "inspector" && <InspectorSettings />}

      {tab === "keys" && (
        <div className="form">
          <div className="keys-search-bar">
            <Icon name="search" size={14} />
            <input
              type="text"
              value={keyQuery}
              placeholder={t.searchShortcuts}
              aria-label={t.searchShortcuts}
              spellCheck={false}
              data-own-escape={keyQuery ? "" : undefined}
              onChange={(e) => setKeyQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && keyQuery) {
                  e.preventDefault();
                  e.stopPropagation();
                  setKeyQuery("");
                }
              }}
            />
            {keyQuery && (
              <button className="lib-search-clear" aria-label={t.clearSearch} onClick={() => setKeyQuery("")}>
                <Icon name="x" size={12} />
              </button>
            )}
          </div>
          {!q && (
            <div className="group">
              <Row label={t.keyStyle} hint={keyStyle === "lightroom" ? t.lrKeysHint : keyStyle === "mechanic" ? t.pmKeysHint : t.ownKeysHint}>
                <select aria-label={t.keyStyle} value={keyStyle} onChange={(e) => {
                  const style = e.target.value as KeyStyle;
                  const customKeys = keyStyle === "custom" ? settings.keys : settings.customKeys;
                  setCapturing(null);
                  setSettings({ customKeys, keys: { ...(style === "custom" ? customKeys ?? DEFAULT_KEYS : KEY_STYLES[style]) } });
                }}>
                  <option value="sift">Sift</option>
                  <option value="lightroom">{t.lrKeys}</option>
                  <option value="mechanic">{t.pmKeys}</option>
                  {(settings.customKeys || keyStyle === "custom") && <option value="custom">{t.ownKeys}</option>}
                </select>
              </Row>
              <Row label={t.shortcutList} onClick={() => useStore.getState().setSheet("keys")}>
                <Binding value={settings.keys.help} />
              </Row>
              <Row label={<span className="dim">{t.shortcutsHint}</span>}>
                <button className="link" onClick={() => setSettings({ keys: { ...DEFAULT_KEYS } })}>
                  {t.resetShortcuts}
                </button>
              </Row>
            </div>
          )}
          {filteredGroups.map(({ g, actions }) => (
            <Fragment key={g}>
              <h4>{t.keyGroups[g]}</h4>
              <div className="group keys">
                {actions.map((a) => (
                  <Row key={a} label={t.actions[a]} onClick={() => setCapturing(a)}>
                    {capturing === a ? <span className="capturing">{t.pressKey}</span> : <Binding value={settings.keys[a]} />}
                  </Row>
                ))}
              </div>
            </Fragment>
          ))}
          {filteredGroups.length === 0 && <p className="note center">{t.noMatchingShortcuts}</p>}
        </div>
      )}

      {tab === "looks" && (
        <div className="form">
          <div className="group">
            <Row label={t.lookLibrary} hint={library.length ? t.lookSummary(library.length, library.filter((l) => settings.lookMeta[l.id]?.starred).length, settings.lookGroups.length) : t.lookEmpty}>
              <button className="button" onClick={() => useStore.getState().setSheet("looks")}>
                {t.lookManage}
              </button>
            </Row>
            <Row label={t.lookImport}>
              <button className="link" onClick={importLooks}>
                {t.lookImportShort}
              </button>
            </Row>
            <Row label={t.presetsAdd} hint={t.presetsHint}>
              <button className="link" disabled={PRESETS.every((k) => library.some((l) => l.preset === k))} onClick={() => void addPresets([...PRESETS])}>
                {t.presetsAll}
              </button>
            </Row>
          </div>

          {info?.nikon_supported ? (
            <>
              <h4>{t.sdkTitle}</h4>
              <div className="group">
                <Row label={t.sdkName} hint={info.nikon_sdk ? t.sdkOn : t.sdkOff}>
                  {info.nikon_sdk && (
                    <button className="link" onClick={() => openLink(NIKON_SDK_TERMS)}>
                      {t.sdkTerms}
                    </button>
                  )}
                </Row>
              </div>
              <p className="note">{info.nikon_sdk ? t.sdkNote : t.sdkMissingNote}</p>
            </>
          ) : (
            library.some((l) => l.nikon) && <p className="note">{t.lookNp3Note}</p>
          )}
        </div>
      )}

      {tab === "about" && (
        <div className="form">
          {info?.updater ? (
            <UpdateSettings />
          ) : (
            <div className="group">
              <Row label="Sift">
                <span className="dim">
                  {t.version} {info?.version}
                </span>
              </Row>
            </div>
          )}
          <div className="group">
            <Row label={t.cache} hint={cacheBytes == null ? "…" : cacheBytes < 0 ? "—" : `${(cacheBytes / 1048576).toFixed(0)} MB`}>
              <button
                className="link"
                onClick={async () => {
                  try {
                    await api.clearCache();
                  } catch {
                    useStore.getState().notify("cacheError");
                  }
                  setCacheBytes(await api.cacheSize().catch(() => -1));
                }}
              >
                {t.clearCache}
              </button>
            </Row>
            {info?.apple_photos && workspaceBytes != null && (
              <Row label={t.workspaceSize} hint={t.cacheSafe}>
                <span className="dim">{(workspaceBytes / 1048576).toFixed(0)} MB</span>
              </Row>
            )}
          </div>
          <div className="group">
            <button className="row tappable privacy-row" onClick={() => setPrivacyOpen(true)}>
              <span>{t.privacy}</span>
              <Icon name="chevronRight" size={15} />
            </button>
            <Row label={t.changelog}>
              <button className="link" onClick={() => useStore.getState().setSheet("changelog")}>
                {t.view}
              </button>
            </Row>
            <Row label={t.sourceCode} hint="GPL-3.0">
              <button className="link" onClick={() => openLink(REPO)}>
                GitHub
              </button>
            </Row>
            <Row label={t.licenses}>
              <button className="link" onClick={() => openLink(`${REPO}/blob/main/THIRD_PARTY_NOTICES.md`)}>
                {t.view}
              </button>
            </Row>
          </div>
        </div>
      )}
    </Sheet>
  );
}

export function HelpSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const keys = useStore((s) => s.settings.keys);
  const onboarded = useStore((s) => s.settings.onboarded);
  const mobile = useStore((s) => !!s.info?.mobile);
  const finish = () => {
    useStore.getState().setSettings({ onboarded: true });
    onClose();
  };
  const cards: [string, string, React.ReactNode][] = [
    [mobile ? t.help1TitleTouch : t.help1Title, mobile ? t.help1BodyTouch : t.help1Body, null],
    [t.help2Title, mobile ? t.help2BodyTouch : t.help2Body, <><Binding value={keys.af} /><Binding value={keys.eye} /><Binding value={keys.zoom} /></>],
    [t.help3Title, t.help3Body, <><Binding value={keys.rate1} />–<Binding value={keys.rate5} /><Binding value={keys.pick} /><Binding value={keys.reject} /></>],
    [t.help4Title, mobile ? t.help4BodyTouch : t.help4Body, null],
  ];
  return (
    <Sheet
      title={t.helpTitle}
      onClose={finish}
      footer={
        <>
          <span className="spacer" />
          <button className="primary" onClick={finish}>
            {onboarded ? t.done : t.getStarted}
          </button>
        </>
      }
    >
      <div className="help">
        <ol className="help-steps">
          {cards.map(([title, body, extra], i) => (
            <li key={i}>
              <span className="step">{i + 1}</span>
              <div>
                <strong>{title}</strong>
                <p>{body}</p>
                {!mobile && extra && <div className="help-keys">{extra}</div>}
              </div>
            </li>
          ))}
        </ol>
        {!mobile && (
          <div className="group">
            <Row label={t.shortcutList} onClick={() => useStore.getState().setSheet("keys")}>
              <Binding value={keys.help} />
            </Row>
          </div>
        )}
      </div>
    </Sheet>
  );
}
