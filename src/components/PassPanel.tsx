import { type Dict, useT } from "../lib/i18n";
import { useStore, type Pass, type FlagFilter } from "../lib/store";
import { Icon } from "../ui/Icon";
import { tipProps } from "../ui/controls";

export function useSaveStatus(t: Dict) {
  const state = useStore((s) => s.syncState);
  const shared = useStore((s) => !s.settings.localOnly && s.settings.folderResults && !s.info?.mobile);
  const failed = state === "resultsPending" || state === "sessionFailed";
  const text = state === "sessionFailed" ? t.progressFailed : state === "resultsPending" ? t.progressPending :
    state === "saving" ? t.progressSaving : shared ? t.progressSaved : t.progressLocal;
  const hint = state === "sessionFailed" ? t.sessionFailed : state === "resultsPending" ? t.resultsPending : t.progressSyncHint;
  return { text, failed, hint };
}

export function SaveStatus({ status }: { status: ReturnType<typeof useSaveStatus> }) {
  const t = useT();
  const { text, hint, failed } = status;
  const st = useStore.getState();
  return (
    <button className={`pass-status ${failed ? "has-error" : ""}`} {...tipProps(hint)}
      onClick={failed ? st.retrySession : () => st.openSettings("storage")}>
      <Icon name={failed ? "refresh" : "save"} size={14} /><span>{text}</span>{failed && <b>{t.retry}</b>}
    </button>
  );
}

export function PassPanel({ counts, filter }: {
  counts: Record<Pass, number>;
  filter: FlagFilter;
}) {
  const t = useT();
  const st = useStore.getState();
  const row = (stage: Pass, label: string, title: string) => (
    <div className="pass-row">
      <button className={`sb-item ${filter === stage ? "on" : ""}`} onClick={() => st.setFilter(filter === stage ? "all" : stage)}>
        <Icon name={stage === "unseen" ? "eye" : "pause"} size={15} /><span>{label}</span><b>{counts[stage]}</b>
      </button>
      <button className="icon-button pass-play" disabled={!counts[stage]} aria-label={title} {...tipProps(title)} onClick={() => st.startPass(stage)}>
        <Icon name="play" size={14} />
      </button>
    </div>
  );
  return <section className="sb-section pass-panel">
    <header {...tipProps(t.passHint)}>{t.passTitle}</header>
    {row("unseen", t.passUnseen, t.passFirst)}
    {row("later", t.passLater, t.passSecond)}
  </section>;
}

export function PassStatus() {
  const t = useT();
  const v = useStore((s) => s.viewer);
  const key = useStore((s) => s.settings.keys.defer);
  if (!v?.pass) return null;
  return <div className="pass-badge glass">
    <span>{v.pass === "unseen" ? t.passFirst : t.passSecond}　{v.index + 1} / {v.ids.length}</span>
    <button {...tipProps(t.actions.defer, [key])} onClick={() => useStore.getState().defer([v.ids[v.index]])}>
      <Icon name="pause" size={13} />{t.passLater}
    </button>
  </div>;
}
