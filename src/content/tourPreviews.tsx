import { useEffect, useState } from "react";
import { t } from "../shared/i18n";

// Mock-ups shown inside the onboarding tour's card, so a feature can be judged
// before it's switched on. They draw nothing from the page: titles and times
// are made up.

export const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);


// One loop of the thread view's story: a thread is started, works, finishes,
// and is settled away. Each phase holds for its duration (ms).
type ThreadPhase = "idle" | "started" | "working" | "done" | "settled";
const THREAD_PHASES: [ThreadPhase, number][] = [
  ["idle", 1_400],
  ["started", 900],
  ["working", 2_600],
  ["done", 2_200],
  ["settled", 2_400],
];

const Spinner = () => (
  <svg className="cub-tour-thread-spinner" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" aria-hidden="true">
    <circle cx="12" cy="12" r="8.5" strokeDasharray="3.2 3.2" />
  </svg>
);

const Check = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="5 12.5 10 17 19 7.5" />
  </svg>
);

const Caret = () => (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

// Claude's sidebar beside the thread view, playing the same thread through
// both: in Claude's list it's one more row; in the thread view it's a card that
// shows it working, then done, and is settled under its date (with Undo on
// offer). Around it sit a pinned row, a quiet open thread as a slim row, and a
// folded date group.
export const ThreadViewPreview = () => {
  const [phaseIndex, setPhaseIndex] = useState(0);
  const [workingFor, setWorkingFor] = useState(1);
  const phase = THREAD_PHASES[phaseIndex][0];

  useEffect(() => {
    const id = window.setTimeout(
      () => setPhaseIndex((index) => (index + 1) % THREAD_PHASES.length),
      THREAD_PHASES[phaseIndex][1],
    );
    return () => window.clearTimeout(id);
  }, [phaseIndex]);

  useEffect(() => {
    if (phase !== "started" && phase !== "working") {
      setWorkingFor(1);
      return;
    }
    const id = window.setInterval(() => setWorkingFor((seconds) => seconds + 1), 1_000);
    return () => window.clearInterval(id);
  }, [phase]);

  const fresh = t("tourMockThread1", "Fix the login bug");
  const others = [
    t("tourMockThread2", "Weekly report draft"),
    t("tourMockThread3", "Trip to Lisbon"),
    t("tourMockThread4", "Recipe ideas"),
    t("tourMockThread5", "Gift ideas"),
  ];
  const showFresh = phase !== "idle";
  const freshCard = phase === "started" || phase === "working" || phase === "done";
  const todayCount = 2 + (phase === "settled" ? 1 : 0);
  // A settled card keeps its done look while it folds away.
  const finished = phase === "done" || phase === "settled";
  const steps: [ThreadPhase, string][] = [
    ["started", t("tourThreadStepStart", "Started")],
    ["working", t("threadStatusWorking", "Working")],
    ["done", t("threadStatusDone", "Done")],
    ["settled", t("threadSettle", "Settle")],
  ];
  const motion = prefersReducedMotion() ? " cub-tour-preview--still" : "";

  return (
    <div className={`cub-tour-preview cub-tour-thread-preview${motion}`} aria-hidden="true">
      <div className="cub-tour-thread-cols">
        <div className="cub-tour-thread-col">
          <div className="cub-tour-thread-heading">{t("tourThreadClaude", "Claude's sidebar")}</div>
          <div className="cub-tour-thread-list">
            <div className={`cub-tour-thread-row${showFresh ? " cub-tour-thread-row--in" : " cub-tour-thread-row--out"}`}>
              {fresh}
            </div>
            {others.map((title) => (
              <div className="cub-tour-thread-row cub-tour-thread-row--in" key={title}>
                {title}
              </div>
            ))}
          </div>
        </div>
        <div className="cub-tour-thread-col cub-tour-thread-col--ours">
          <div className="cub-tour-thread-heading">{t("tourThreadOurs", "Thread view")}</div>
          <div className="cub-tour-thread-list">
            <div className="cub-tour-thread-section">{t("threadStatusPinned", "Pinned")}</div>
            <div className="cub-tour-thread-slim">
              <span className="cub-tour-thread-title">{others[3]}</span>
              <span className="cub-tour-thread-age">{t("threadAgoDays", "$1d", 2)}</span>
            </div>
            <div className="cub-tour-thread-divider" />
            <div
              className={`cub-tour-thread-card${freshCard ? " cub-tour-thread-card--in" : " cub-tour-thread-card--out"}`}
              data-state={phase}
            >
              <span className="cub-tour-thread-meta">
                <span className="cub-tour-thread-when" data-state={finished ? "done" : "working"}>
                  {finished ? <Check /> : <Spinner />}
                  {finished
                    ? t("threadStatusDone", "Done")
                    : t("threadWorkingFor", "Working $1", t("threadAgoSeconds", "$1s", workingFor))}
                </span>
              </span>
              <span className="cub-tour-thread-title">{fresh}</span>
              {finished && (
                <span className="cub-tour-thread-settle">
                  <Check />
                  {t("threadSettle", "Settle")}
                </span>
              )}
            </div>
            <div className="cub-tour-thread-slim">
              <span className="cub-tour-thread-title">{others[0]}</span>
              <span className="cub-tour-thread-age">{t("threadAgoMinutes", "$1m", 12)}</span>
            </div>
            <div className={`cub-tour-thread-group${phase === "settled" ? " cub-tour-thread-group--bump" : ""}`}>
              <span>{t("threadGroupToday", "Today")}</span>
              <span className="cub-tour-thread-count">{todayCount}</span>
              <span className="cub-tour-thread-rule" />
              <Caret />
            </div>
            {phase === "settled" && (
              <div className="cub-tour-thread-toast">
                <span>{t("threadSettledToast", "Settled")}</span>
                <span className="cub-tour-thread-undo">{t("threadUndo", "Undo")}</span>
              </div>
            )}
          </div>
        </div>
      </div>
      <ol className="cub-tour-thread-steps">
        {steps.map(([id, label]) => (
          <li key={id} data-active={String(id === phase)}>
            {label}
          </li>
        ))}
      </ol>
    </div>
  );
};
