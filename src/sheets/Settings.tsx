import { openUrl } from "@tauri-apps/plugin-opener";
import { Fragment, useEffect, useState } from "react";
import { api } from "../lib/api";
import { chooseEditor, editorName } from "../lib/editor";
import { importLooks } from "../lib/looks";
import { useT } from "../lib/i18n";
import { ACTIONS, DEFAULT_KEYS, comboOf, keyCaps, type Action } from "../lib/shortcuts";
import { useStore, wheelModeOf, type Settings, type WheelMode } from "../lib/store";
import { Row, Segmented, Sheet, Toggle } from "../ui/controls";
import { GROUPS, type Group } from "./Keys";
import { UpdateSettings } from "./Update";

const REPO = "https://github.com/kinyokun/sift";
/** What Nikon asks of everyone using the engine that official builds include. */
const NIKON_SDK_TERMS = `${REPO}/blob/main/NIKON_SDK_TERMS.md`;

const WHEEL_MODES: WheelMode[] = ["zoom", "turn", "pan"];
const DOUBLE_CLICKS: Settings["doubleClick"][] = ["zoom", "back"];
const SLIDESHOW_SECONDS = [2, 3, 5, 10];

function openLink(url: string) {
  openUrl(url).catch((e) => useStore.getState().notify(String(e)));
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

type Tab = "general" | "keys" | "looks" | "about";

export function SettingsSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const settings = useStore((s) => s.settings);
  const info = useStore((s) => s.info);
  const setSettings = useStore((s) => s.setSettings);
  const [tab, setTab] = useState<Tab>("general");
  const [capturing, setCapturing] = useState<Action | null>(null);
  const [cacheBytes, setCacheBytes] = useState(info?.cache_bytes ?? 0);
  const mobile = !!info?.mobile;
  const library = useStore((s) => s.library);
  useEffect(() => {
    api.appInfo().then((i) => setCacheBytes(i.cache_bytes));
  }, []);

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
  const tabs: { value: Tab; label: string }[] = [
    { value: "general", label: t.general },
    ...(mobile ? [] : [{ value: "keys" as const, label: t.shortcuts }]),
    { value: "looks", label: t.looks },
    { value: "about", label: t.about },
  ];

  return (
    <Sheet
      title={t.settings}
      onClose={capturing ? () => setCapturing(null) : onClose}
      tabs={<Segmented value={tab} options={tabs} onChange={(next) => (setCapturing(null), setTab(next))} />}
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
          </div>

          <h4>{t.photosGroup}</h4>
          <div className="group">
            <Row label={t.pairRaw}>
              <Toggle checked={settings.pair} onChange={(pair) => (setSettings({ pair }), reload())} />
            </Row>
            <Row label={t.preferRaw} hint={t.preferRawHint}>
              <Toggle checked={settings.preferRaw} onChange={(preferRaw) => (setSettings({ preferRaw }), reload())} />
            </Row>
            <Row label={t.autoDevelop} hint={t.autoDevelopHint}>
              <Toggle checked={settings.autoDevelop} onChange={(autoDevelop) => setSettings({ autoDevelop })} />
            </Row>
            {!mobile && (
              <Row label={t.folderResults} hint={t.folderResultsHint}>
                <Toggle checked={settings.folderResults} onChange={(folderResults) => setSettings({ folderResults })} />
              </Row>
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
                  {settings.editor ? (
                    <button
                      className="link"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSettings({ editor: null });
                      }}
                    >
                      {t.remove}
                    </button>
                  ) : (
                    <span className="link">{t.choose}</span>
                  )}
                </Row>
                <Row label={t.editorRaw} hint={t.editorRawHint}>
                  <Toggle checked={settings.editorRaw} onChange={(editorRaw) => setSettings({ editorRaw })} />
                </Row>
              </div>
            </>
          )}
        </div>
      )}

      {tab === "keys" && (
        <div className="form">
          <div className="group">
            <Row label={t.shortcutList} onClick={() => useStore.getState().setSheet("keys")}>
              <Binding value={settings.keys.help} />
            </Row>
            <Row label={<span className="dim">{t.shortcutsHint}</span>}>
              <button className="link" onClick={() => setSettings({ keys: { ...DEFAULT_KEYS } })}>
                {t.resetShortcuts}
              </button>
            </Row>
          </div>
          {(Object.keys(GROUPS) as Group[]).map((g) => (
            <Fragment key={g}>
              <h4>{t.keyGroups[g]}</h4>
              <div className="group keys">
                {GROUPS[g].map((a) => (
                  <Row key={a} label={t.actions[a]} onClick={() => setCapturing(a)}>
                    {capturing === a ? <span className="capturing">{t.pressKey}</span> : <Binding value={settings.keys[a]} />}
                  </Row>
                ))}
              </div>
            </Fragment>
          ))}
        </div>
      )}

      {tab === "looks" && (
        <div className="form">
          <h4>
            {t.lookManage}
            <button className="link" onClick={importLooks}>
              {t.lookImport}
            </button>
          </h4>
          <div className="group">
            {library.map((l) => (
              <Row key={l.id} label={l.name} hint={l.id}>
                <button className="link" onClick={async () => useStore.getState().setLibrary(await api.removeLook(l.id))}>
                  {t.remove}
                </button>
              </Row>
            ))}
            {!library.length && <Row label={<span className="dim">{t.lookEmpty}</span>} />}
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
            <Row label={t.cache} hint={`${(cacheBytes / 1048576).toFixed(0)} MB`}>
              <button
                className="link"
                onClick={async () => {
                  await api.clearCache();
                  setCacheBytes(0);
                }}
              >
                {t.clearCache}
              </button>
            </Row>
          </div>
          <div className="group">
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
