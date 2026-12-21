import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { fileName } from "../lib/api";
import { useT } from "../lib/i18n";
import { firstRound, forgetReview, readReview, remainingReview, type Review } from "../lib/reviewProgress";
import { useStore } from "../lib/store";
import { IconButton } from "../ui/controls";

type AtFolder = Review & { folder: string };
export const useReviewNotice = create<{ finished: AtFolder | null; resume: AtFolder | null }>(() => ({ finished: null, resume: null }));

/** Only mounting a review through the explicit Continue action restores prior choices.
 * Pressing C in the grid is still an independent comparison. */
export function useStartingReview(folder: string | null, ids: string[]) {
  const [initial] = useState(() => {
    const resume = useReviewNotice.getState().resume;
    return resume?.folder === folder && resume.ids.length === ids.length && ids.every((id, i) => id === resume.ids[i]) ? resume.round : null;
  });
  useEffect(() => {
    const { finished } = useReviewNotice.getState();
    const returning = finished?.folder === folder && ids.length === 1 && ids[0] === finished.ids[finished.round.best];
    useReviewNotice.setState({ finished: returning ? finished : null, resume: null });
  }, []);
  return initial;
}

export function ResumeReview() {
  const folder = useStore((s) => s.folder);
  const byId = useStore((s) => s.itemById);
  const viewing = useStore((s) => !!s.viewer);
  const busy = useStore((s) => !!(s.sheet || s.paletteOpen || s.loading || s.reading));
  const finished = useReviewNotice((s) => s.finished);
  const [later, setLater] = useState(false);
  const t = useT();
  useEffect(() => {
    setLater(false);
    if (useReviewNotice.getState().finished?.folder !== folder) useReviewNotice.setState({ finished: null });
  }, [folder, viewing]);
  const result = finished?.folder === folder ? finished : null;
  const record = useMemo(() => folder && !viewing ? result || readReview(folder) : null, [folder, viewing, result]);
  const remaining = useMemo(() => record && remainingReview(record, byId), [record, byId]);
  if (!folder || viewing || busy || later || !record || !remaining) return null;

  const { ids, missing, round, restart } = remaining;
  const winner = result?.ids[result.round.best];
  const hide = () => setLater(true);
  const discard = () => {
    if (!result && !forgetReview(folder)) return useStore.getState().notify(t.reviewStorageFailed);
    useReviewNotice.setState({ finished: null });
    hide();
  };
  const resume = () => {
    const next = result ? firstRound : round;
    useReviewNotice.setState({ resume: { folder, ids, round: next } });
    useStore.getState().resumeReview(ids, next.best);
  };
  const inspect = (exportIt: boolean) => {
    const st = useStore.getState();
    if (!winner || !st.itemById.has(winner)) return;
    st.resumeReview([winner], 0);
    if (exportIt) st.setSheet("exportWinner");
  };
  return (
    <section className="review-notice solid" aria-label={result ? t.compareFinish : t.reviewResume}>
      <div className="review-caption" role="status">
        <strong>{winner ? t.reviewWinner(fileName(winner)) : t.reviewPaused(record.round.next, record.ids.length)}</strong>
        {missing > 0 && <span>{t.reviewMissing(missing)}</span>}
      </div>
      <div className="review-actions">
        {winner && byId.has(winner) && (
          <>
            <button className="button primary review-export" onClick={() => inspect(true)}>{t.reviewExport}</button>
            <button className="button review-edit" onClick={() => inspect(false)}>{t.reviewEdit}</button>
          </>
        )}
        {ids.length >= 2 && (
          <button className={`button review-resume ${winner ? "" : "primary"}`} onClick={resume}>
            {result ? t.reviewAgain : restart ? t.reviewRestart(ids.length) : t.reviewResume}
          </button>
        )}
        {!result && <button className="button review-discard" onClick={discard}>{t.reviewDiscard}</button>}
      </div>
      <IconButton icon="x" size={15} label={result ? t.done : t.reviewLater} onClick={result ? discard : hide} />
    </section>
  );
}
