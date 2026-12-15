import { useEffect, useRef } from "react";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { Sheet } from "../ui/controls";

/** Asks before locked photos are unlocked: after that they can be changed and deleted. */
export function UnlockSheet() {
  const t = useT();
  const asked = useStore((s) => s.unlocking);
  const only = useStore((s) => (s.unlocking?.ids.length === 1 ? s.itemById.get(s.unlocking.ids[0])?.name : undefined));
  const act = useStore.getState();
  const yes = useRef<HTMLButtonElement>(null);
  const busy = !!asked?.busy;
  useEffect(() => {
    if (!busy) yes.current?.focus();
  }, [busy]);
  if (!asked) return null;
  return (
    <Sheet
      title={t.unlockTitle}
      onClose={busy ? undefined : act.cancelUnlock}
      footer={
        <>
          {busy && <span className="spinner small" />}
          <span className="spacer" />
          <button disabled={busy} onClick={act.cancelUnlock}>
            {t.cancel}
          </button>
          <button ref={yes} className="primary" disabled={busy} onClick={() => void act.confirmUnlock()}>
            {busy ? t.unlocking : t.unlock}
          </button>
        </>
      }
    >
      <div className="delete-ask">
        <p className="note lead">{t.unlockAsk(t.deleteWhat(asked.ids.length, only))}</p>
        <p className="note">{t.unlockHint}</p>
      </div>
    </Sheet>
  );
}
