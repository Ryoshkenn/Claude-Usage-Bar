import { useState, useEffect, useCallback, useLayoutEffect, useRef } from "react";
import { t } from "../shared/i18n";
import { updateSettings } from "../shared/storage";
import { closeSettingsOverlay, isSettingsOverlayOpen, openUsageBarSettings } from "./settingsPage";
import { CacheTimerPreview, prefersReducedMotion, ThreadViewPreview } from "./tourPreviews";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface TargetRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

type StepId =
  | "welcome"
  | "usageBar"
  | "usageDetails"
  | "messageRail"
  | "cacheTimer"
  | "threadView"
  | "settings"
  | "pacing"
  | "done";

// A step that offers its feature: "No thanks" and a "Use it" button in place
// of Next, each saving the choice and moving on.
interface TourChoice {
  setting: "showCacheTimer" | "threadSidebar";
  question: () => string;
  accept: () => string;
}

interface TourStep {
  id: StepId;
  navigateTo?: string;
  // Open the settings overlay (a modal, opened via Claude's shortcut) and make
  // our panel its active section, instead of navigating to a page route.
  openSettings?: boolean;
  selector: string | null;
  fallbackRect?: () => TargetRect;
  title: () => string;
  body: () => string;
  forceShowBar?: boolean;
  scrollIntoView?: boolean;
  allowInteraction?: boolean;
  // Card width; steps with a preview in the card need more room.
  width?: number;
  choice?: TourChoice;
}

const THEME_SYNC_INTERVAL_MS = 500;

// Where the real message rail sits (styles.css: 20px from the right edge,
// centred, 36×18 markers 5px apart), for the demo one.
const DEMO_RAIL_MARKERS = 5;
const DEMO_RAIL_HEIGHT = DEMO_RAIL_MARKERS * 18 + (DEMO_RAIL_MARKERS - 1) * 5;
const getDemoRailRect = (): TargetRect => ({
  top: Math.round(window.innerHeight / 2 - DEMO_RAIL_HEIGHT / 2),
  left: window.innerWidth - 56,
  width: 36,
  height: DEMO_RAIL_HEIGHT,
});

const STEPS: TourStep[] = [
  {
    id: "welcome",
    navigateTo: "/new",
    selector: null,
    title: () => t("tourWelcomeTitle", "Welcome to Claude Usage Bar!"),
    body: () => t("tourWelcomeBody", "A quick look at what it adds to Claude. It only takes a minute."),
  },
  {
    id: "usageBar",
    navigateTo: "/new",
    // The whole cell, so the percentage beside the bar is lit too.
    selector: ".cub-bar-cell",
    title: () => t("tourBarTitle", "Usage bar"),
    body: () =>
      t(
        "tourBarBody",
        "Your 5-hour plan usage, right in the composer. It fills up as you use Claude and turns orange near the limit.",
      ),
  },
  {
    id: "usageDetails",
    navigateTo: "/new",
    selector: ".cub-usage-tooltip",
    title: () => t("tourDetailsTitle", "Usage details"),
    body: () => t("tourDetailsBody", "Hover the bar for the details: your pace, weekly usage, and when each limit resets."),
    forceShowBar: true,
  },
  {
    id: "messageRail",
    navigateTo: "/new",
    selector: null,
    fallbackRect: getDemoRailRect,
    title: () => t("tourRailTitle", "Message navigator"),
    body: () =>
      t(
        "tourRailBody",
        "In a chat, these marks on the right edge stand for your messages, and the bright one is where you are. Click any mark to jump to it.",
      ),
  },
  {
    id: "cacheTimer",
    navigateTo: "/new",
    selector: null,
    title: () => t("tourCacheTitle", "Cache timer"),
    body: () =>
      t(
        "tourCacheBody",
        "After Claude replies, your prompt cache stays warm for a few minutes, so a follow-up costs less of your limit. The cache timer counts that down in the chat header.",
      ),
    width: 340,
    choice: {
      setting: "showCacheTimer",
      question: () => t("tourCacheAsk", "Show the cache timer?"),
      accept: () => t("tourUseIt", "Use it"),
    },
  },
  {
    id: "threadView",
    navigateTo: "/new",
    selector: null,
    title: () => t("tourThreadTitle", "Thread view"),
    body: () =>
      t(
        "tourThreadBody",
        "Turns your sidebar into cards. Threads that need you come first, then finished work, then work still running. Settle a card once you're done with it.",
      ),
    width: 540,
    choice: {
      setting: "threadSidebar",
      question: () => t("tourThreadAsk", "Use the thread view?"),
      accept: () => t("tourUseThis", "Use this"),
    },
  },
  {
    id: "settings",
    navigateTo: "/new",
    selector: ".cub-usage-link",
    title: () => t("tourSettingsTitle", "Settings"),
    body: () =>
      t("tourSettingsBody", "This arrow opens Usage Bar's settings, where you can change any of this. Let's go there now."),
    forceShowBar: true,
  },
  {
    id: "pacing",
    openSettings: true,
    selector: "#cub-section-pacing",
    title: () => t("tourPacingTitle", "Pace estimates"),
    body: () =>
      t(
        "tourPacingBody",
        "Usage Bar learns your 5-hour and weekly usage patterns to estimate your pace. Samples stay in this browser, and no prompts, responses or raw data are stored. Turn pacing off here if you'd rather not.",
      ),
    scrollIntoView: true,
    allowInteraction: true,
  },
  {
    id: "done",
    navigateTo: "/new",
    selector: null,
    title: () => t("tourDoneTitle", "All set!"),
    body: () =>
      t(
        "tourDoneBody",
        "Everything else is in Settings under Usage Bar, and you can replay this tour from there under General.",
      ),
  },
];

const PAD = 10;
const ARROW_H = 9; // height of the CSS arrow pointer
const EDGE = 8; // least gap between the card and the window's edge
const CARD_WIDTH = 280;
const CARD_HEIGHT_APPROX = 210;

// Kept in step with styles.css: the card's fade, and the spotlight's glide.
const CARD_FADE_MS = 140;
const GLIDE_MS = 340;
const NAV_SETTLE_MS = 700;
const OVERLAY_CLOSE_MS = 240;
const TARGET_POLL_MS = 50;
const TARGET_TIMEOUT_MS = 1_500;
const TRACK_INTERVAL_MS = 250;

const measureTarget = (selector: string | null): TargetRect | null => {
  const el = selector ? document.querySelector<HTMLElement>(selector) : null;
  if (!el) return null;
  const { top, left, width, height } = el.getBoundingClientRect();
  return width > 0 || height > 0 ? { top, left, width, height } : null;
};

const sameRect = (a: TargetRect | null, b: TargetRect | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5);

// The target's rect once it's on the page and has stopped moving (panels slide
// in, the bar settles into the composer), or its last one when time runs out.
async function waitForTarget(selector: string | null, cancelled: () => boolean): Promise<TargetRect | null> {
  if (!selector) return null;
  const deadline = Date.now() + TARGET_TIMEOUT_MS;
  let previous = measureTarget(selector);
  while (Date.now() < deadline) {
    await sleep(TARGET_POLL_MS);
    if (cancelled()) return null;
    const rect = measureTarget(selector);
    if (rect && sameRect(rect, previous)) return rect;
    previous = rect;
  }
  return previous;
}

interface CardPos {
  top: number;
  left: number;
  arrowSide: "top" | "bottom" | "none";
  arrowLeft: number;
}

// Compute card position in viewport space, from the card's measured size: above
// the target if it fits there, else below, else beside it. Only when nothing
// fits does the card overlap the target.
export function computeCardPos(rect: TargetRect | null, card: { width: number; height: number }): CardPos {
  const maxTop = Math.max(EDGE, window.innerHeight - card.height - EDGE);
  const maxLeft = Math.max(EDGE, window.innerWidth - card.width - EDGE);
  const clampTop = (top: number) => Math.min(Math.max(EDGE, top), maxTop);
  const clampLeft = (left: number) => Math.min(Math.max(EDGE, left), maxLeft);

  if (!rect) {
    return {
      top: clampTop((window.innerHeight - card.height) / 2),
      left: clampLeft((window.innerWidth - card.width) / 2),
      arrowSide: "none",
      arrowLeft: card.width / 2,
    };
  }

  const left = clampLeft(rect.left + rect.width / 2 - card.width / 2);
  const arrowLeft = Math.max(16, Math.min(rect.left + rect.width / 2 - left, card.width - 16));

  const above = rect.top - PAD - ARROW_H - card.height;
  if (above >= EDGE) return { top: above, left, arrowSide: "bottom", arrowLeft };
  const below = rect.top + rect.height + PAD + ARROW_H;
  if (below <= maxTop) return { top: below, left, arrowSide: "top", arrowLeft };

  const besideTop = clampTop(rect.top + rect.height / 2 - card.height / 2);
  const toRight = rect.left + rect.width + PAD + ARROW_H;
  if (toRight <= maxLeft) return { top: besideTop, left: toRight, arrowSide: "none", arrowLeft };
  const toLeft = rect.left - PAD - ARROW_H - card.width;
  if (toLeft >= EDGE) return { top: besideTop, left: toLeft, arrowSide: "none", arrowLeft };

  const roomierAbove = rect.top > window.innerHeight - rect.top - rect.height;
  return { top: roomierAbove ? EDGE : maxTop, left, arrowSide: "none", arrowLeft };
}

// Claude marks its theme with data-mode on <html> (older builds: a class,
// data-theme or data-color-scheme); without one, the OS setting decides.
const isLightTheme = (): boolean => {
  const el = document.documentElement;
  if (
    el.classList.contains("dark") ||
    el.getAttribute("data-mode") === "dark" ||
    el.getAttribute("data-theme") === "dark" ||
    el.getAttribute("data-color-scheme") === "dark"
  ) return false;
  if (
    el.classList.contains("light") ||
    el.getAttribute("data-mode") === "light" ||
    el.getAttribute("data-theme") === "light" ||
    el.getAttribute("data-color-scheme") === "light"
  ) return true;
  return !window.matchMedia("(prefers-color-scheme: dark)").matches;
};

// Follows Claude's theme while the tour (or another card drawn in its layer)
// is up.
export const useLightTheme = (): boolean => {
  const [light, setLight] = useState(isLightTheme);
  useEffect(() => {
    const syncLight = () => setLight(isLightTheme());
    const obs = new MutationObserver(syncLight);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-mode", "data-theme", "data-color-scheme", "style"],
    });
    obs.observe(document.body, {
      attributes: true,
      attributeFilter: ["class", "data-theme", "data-color-scheme", "style"],
    });
    const interval = window.setInterval(() => setLight(isLightTheme()), THEME_SYNC_INTERVAL_MS);
    return () => {
      obs.disconnect();
      window.clearInterval(interval);
    };
  }, []);
  return light;
};

// Get the offset of our tour host from the viewport top-left.
// Non-zero when a parent has a CSS transform, which changes the containing block for fixed children.
function getHostOffset(): { top: number; left: number } {
  const host = document.getElementById("claude-usage-bar-tour");
  if (!host) return { top: 0, left: 0 };
  const r = host.getBoundingClientRect();
  return { top: r.top, left: r.left };
}

interface OnboardingTourProps {
  onComplete: () => void;
}

export const OnboardingTour = ({ onComplete }: OnboardingTourProps) => {
  // The step asked for, and the one on screen. They differ while the page is
  // being got ready for the next step; the card is faded out meanwhile, then its
  // content, its place and the spotlight all change at once.
  const [step, setStep] = useState(0);
  const [shownStep, setShownStep] = useState(0);
  const [targetRect, setTargetRect] = useState<TargetRect | null>(null);
  const [cardVisible, setCardVisible] = useState(false);
  // The spotlight glides from step to step, but sticks to a target that moves.
  const [gliding, setGliding] = useState(false);
  const glideUntilRef = useRef(0);
  const light = useLightTheme();
  const [hostOffset, setHostOffset] = useState({ top: 0, left: 0 });
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const [demoRailDots, setDemoRailDots] = useState(0);
  const [demoRailActive, setDemoRailActive] = useState(0);
  const [cardSize, setCardSize] = useState({ width: CARD_WIDTH, height: CARD_HEIGHT_APPROX });
  const cardRef = useRef<HTMLDivElement>(null);

  const totalSteps = STEPS.length;
  const current = STEPS[shownStep];
  const isLast = shownStep === totalSteps - 1;
  const cardWidth = Math.min(current.width ?? CARD_WIDTH, viewport.width - EDGE * 2);

  // Recompute host offset (handles CSS transforms on ancestor elements)
  const syncHostOffset = useCallback(() => {
    const next = getHostOffset();
    setHostOffset((previous) => (previous.top === next.top && previous.left === next.left ? previous : next));
  }, []);

  // The card's real size places it; previews make some steps much taller.
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const measure = () =>
      setCardSize((previous) =>
        previous.width === el.offsetWidth && previous.height === el.offsetHeight
          ? previous
          : { width: el.offsetWidth, height: el.offsetHeight },
      );
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [shownStep]);

  // Get the page ready for the step, then show it.
  useEffect(() => {
    // Each run has its own flag, so a step that was left can't finish late and
    // move the spotlight of the one after it.
    let stale = false;
    const cancelled = () => stale;

    const moveSpotlight = (rect: TargetRect | null) => {
      syncHostOffset();
      setGliding(true);
      glideUntilRef.current = Date.now() + GLIDE_MS;
      setTargetRect(rect);
    };

    const runStep = async () => {
      const s = STEPS[step];

      setCardVisible(false);
      await sleep(CARD_FADE_MS);
      if (cancelled()) return;

      document.body.classList.toggle("cub-tour-bar-open", Boolean(s.forceShowBar));

      if (s.openSettings) {
        // Settings is a modal overlay opened via Claude's shortcut — not a
        // route. Open it and activate our panel as the visible section.
        moveSpotlight(null);
        await openUsageBarSettings();
        if (cancelled()) return;
      } else {
        // Page step — make sure the settings overlay is dismissed first, so it
        // doesn't sit on top of the page we're about to highlight.
        if (isSettingsOverlayOpen()) {
          moveSpotlight(null);
          closeSettingsOverlay();
          await sleep(OVERLAY_CLOSE_MS);
          if (cancelled()) return;
        }

        if (s.navigateTo && window.location.pathname !== s.navigateTo) {
          moveSpotlight(null);
          history.pushState(null, "", s.navigateTo);
          window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
          await sleep(NAV_SETTLE_MS);
          if (cancelled()) return;
        }
      }

      let rect = await waitForTarget(s.selector, cancelled);
      if (cancelled()) return;
      if (rect && s.scrollIntoView && s.selector) {
        // Nothing is lit yet, so there's no scroll to watch: jump straight there.
        document.querySelector<HTMLElement>(s.selector)?.scrollIntoView({ behavior: "auto", block: "center" });
        rect = await waitForTarget(s.selector, cancelled);
        if (cancelled()) return;
      }

      setShownStep(step);
      moveSpotlight(rect ?? s.fallbackRect?.() ?? null);
      setCardVisible(true);
    };

    void runStep();

    return () => {
      stale = true;
    };
  }, [step, syncHostOffset]);

  // However the tour ends, the details panel doesn't stay held open.
  useEffect(() => () => document.body.classList.remove("cub-tour-bar-open"), []);

  // Demo message rail: the markers come in one by one, then the bright one
  // moves down them the way it follows you through a chat.
  useEffect(() => {
    if (current.id !== "messageRail") {
      setDemoRailDots(0);
      setDemoRailActive(0);
      return;
    }
    if (prefersReducedMotion()) {
      setDemoRailDots(DEMO_RAIL_MARKERS);
      setDemoRailActive(DEMO_RAIL_MARKERS - 1);
      return;
    }
    let dots = 0;
    let active = 0;
    setDemoRailDots(0);
    const id = window.setInterval(() => {
      if (dots < DEMO_RAIL_MARKERS) {
        dots += 1;
        active = dots - 1;
        setDemoRailDots(dots);
      } else {
        active = (active + 1) % DEMO_RAIL_MARKERS;
      }
      setDemoRailActive(active);
    }, 450);
    return () => window.clearInterval(id);
  }, [current.id]);

  // Keep to the target when the window changes, something scrolls, or Claude
  // moves the composer under us. A glide in progress is left to land first.
  useEffect(() => {
    if (step !== shownStep) return;
    const s = STEPS[shownStep];
    const find = () => (s.selector ? document.querySelector<HTMLElement>(s.selector) : null);
    let target = find();
    const track = () => {
      if (Date.now() < glideUntilRef.current) return;
      syncHostOffset();
      // Claude rebuilt what the target sits in, so it's back where it started.
      const found = find();
      if (found && found !== target) {
        target = found;
        if (s.scrollIntoView) found.scrollIntoView({ behavior: "auto", block: "center" });
      }
      const rect = measureTarget(s.selector) ?? s.fallbackRect?.();
      if (!rect) return;
      setGliding(false);
      setTargetRect((previous) => (sameRect(previous, rect) ? previous : rect));
    };
    const onResize = () => {
      // Centred cards have no target to follow, but still need placing again.
      setViewport({ width: window.innerWidth, height: window.innerHeight });
      track();
    };
    const id = window.setInterval(track, TRACK_INTERVAL_MS);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", track, true);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", track, true);
    };
  }, [step, shownStep, syncHostOffset]);

  const go = (delta: 1 | -1) => {
    // Still changing steps: a repeated key press would act on the old card.
    if (step !== shownStep) return;
    if (step + delta >= totalSteps) onComplete();
    else setStep(Math.max(0, step + delta));
  };

  const choose = (choice: TourChoice, value: boolean) => {
    if (step !== shownStep) return;
    void updateSettings({ [choice.setting]: value }).catch(() => undefined);
    go(1);
  };

  const railRect = getDemoRailRect();
  const demoRailStyle = {
    position: "absolute" as const,
    top: railRect.top - hostOffset.top,
    left: railRect.left - hostOffset.left,
    width: railRect.width,
    height: railRect.height,
    display: "flex",
    flexDirection: "column" as const,
    alignItems: "flex-end",
    gap: 5,
    pointerEvents: "none" as const,
  };

  const cardVp = computeCardPos(targetRect, { width: cardWidth, height: cardSize.height });
  // Adjust for host offset so positioning works even when a parent has CSS transforms
  // With nothing to point at, the spotlight closes to a point behind the card and
  // goes on dimming the page, so the dimming never blinks between steps.
  const spotlightStyle = targetRect
    ? {
        top: targetRect.top - PAD - hostOffset.top,
        left: targetRect.left - PAD - hostOffset.left,
        width: targetRect.width + PAD * 2,
        height: targetRect.height + PAD * 2,
      }
    : {
        top: viewport.height / 2 - hostOffset.top,
        left: viewport.width / 2 - hostOffset.left,
        width: 0,
        height: 0,
      };
  const spotlightClass = [
    "cub-tour-spotlight",
    gliding ? "cub-tour-spotlight--glide" : "",
    targetRect ? "" : "cub-tour-spotlight--closed",
  ]
    .filter(Boolean)
    .join(" ");
  const cardStyle = {
    top: cardVp.top - hostOffset.top,
    left: cardVp.left - hostOffset.left,
    width: cardWidth,
  };

  const rootClass = [
    "cub-tour-root",
    light ? "cub-tour-light" : "",
    cardVisible ? "" : "cub-tour-fading",
    current.allowInteraction ? "cub-tour-interactive" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const demoRailClass = light ? "cub-tour-demo-rail cub-message-rail--light" : "cub-tour-demo-rail";
  const title = current.title();

  return (
    <div className={rootClass}>
      {/* Blocks clicks on the page; the spotlight does the dimming. */}
      <div className="cub-tour-backdrop" />
      <div className={spotlightClass} style={spotlightStyle} />
      {current.id === "messageRail" && demoRailDots > 0 && (
        <div className={demoRailClass} style={demoRailStyle}>
          {Array.from({ length: demoRailDots }, (_, i) => (
            <div
              key={i}
              className={`cub-message-rail-marker${i === demoRailActive ? " cub-message-rail-marker--active" : ""}`}
              style={{ pointerEvents: "none" }}
            />
          ))}
        </div>
      )}
      {/* A region, not a dialog: Claude ignores its settings shortcut while a
          dialog is up or holds the focus, and the tour opens settings with it. */}
      <div
        ref={cardRef}
        className={`cub-tour-card${current.choice ? " cub-tour-card--choice" : ""}`}
        style={cardStyle}
        role="region"
        aria-label={t("tourAria", "Feature tour: $1", title)}
      >
        {cardVp.arrowSide === "bottom" && (
          <div
            className="cub-tour-arrow cub-tour-arrow--bottom"
            style={{ left: cardVp.arrowLeft }}
          />
        )}
        {/* Scrolls when the card is taller than the window (a short window, or
            zoomed in), so its buttons stay reachable; the arrows stay outside. */}
        <div className="cub-tour-card-scroll">
          <div className="cub-tour-step-count">{t("tourStepCount", "$1 of $2", [shownStep + 1, totalSteps])}</div>
          <div className="cub-tour-title">{title}</div>
          <p className="cub-tour-body">{current.body()}</p>
          {current.id === "cacheTimer" && <CacheTimerPreview />}
          {current.id === "threadView" && <ThreadViewPreview />}
          {current.choice && <p className="cub-tour-question">{current.choice.question()}</p>}
          <div className="cub-tour-buttons">
            <button className="cub-tour-btn-skip" type="button" onClick={onComplete}>
              {t("tourSkip", "Skip")}
            </button>
            <div className="cub-tour-nav">
              {shownStep > 0 && (
                <button
                  className="cub-tour-btn-back"
                  type="button"
                  onClick={() => go(-1)}
                  aria-label={t("tourBack", "Previous step")}
                >
                  ←
                </button>
              )}
              {current.choice ? (
                <>
                  <button className="cub-tour-btn-decline" type="button" onClick={() => choose(current.choice!, false)}>
                    {t("tourNoThanks", "No thanks")}
                  </button>
                  <button className="cub-tour-btn-next" type="button" onClick={() => choose(current.choice!, true)}>
                    {current.choice.accept()}
                  </button>
                </>
              ) : (
                <button className="cub-tour-btn-next" type="button" onClick={() => go(1)}>
                  {isLast ? t("tourDone", "Done") : t("tourNext", "Next →")}
                </button>
              )}
            </div>
          </div>
        </div>
        {cardVp.arrowSide === "top" && (
          <div
            className="cub-tour-arrow cub-tour-arrow--top"
            style={{ left: cardVp.arrowLeft }}
          />
        )}
      </div>
    </div>
  );
};
