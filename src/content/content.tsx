import React from "react";
import { createRoot } from "react-dom/client";
import { CLAUDE_ORIGIN, MESSAGE_TYPES, STORAGE_KEYS } from "../shared/constants";
import {
  appendDailyModelUsage,
  defaultChatUsage,
  getStorage,
  saveChatUsage,
  saveDailyUsage,
  saveRealUsageSnapshot,
  updateSettings,
  type ModelBucket,
} from "../shared/storage";
import { normalizeModelFamily, getImageTierForModel } from "../shared/modelUsage";
import { setLanguage } from "../shared/i18n";
import type { ConversationContextResponse, RealUsageSnapshot, StorageShape, ThinkingLevel } from "../shared/types";
import { readClaudeDomSnapshot, readThinkingEnabled, resolveEffectiveThinkingLevel } from "./claudeDom";
import { CacheTimer, ContentApp } from "./ContentApp";
import { OnboardingTour } from "./OnboardingTour";
import { threadIntroAction, ThreadViewIntro } from "./ThreadViewIntro";
import {
  findChinDisclaimer,
  findChinSlot,
  findCoworkControlsAnchor,
  findDesignSlot,
  findDisclaimerMount,
  findNewChatInsertionPoint,
  findToolbarSlot,
  FIT_LEVEL_HIDDEN,
  measureCardActionStrip,
  measureChinGap,
  pickControlSize,
  pickFitLevel,
  type ChinSlot,
  type NewChatInsertionPoint,
} from "./composerMount";
import {
  hasMeaningfulChatUsageChange,
  hasMeaningfulDailyUsageChange,
  mutationsContainPageChanges,
} from "./contentLifecycle";
import "./pageOverrides.css";
import { removeMessageRail, syncMessageRailTheme, tickMessageRail } from "./messageRail";
import { initSettingsPage, openUsageBarSettings, tickSettingsPage } from "./settingsPage";
import "./styles.css";
import { initThreadSidebar, syncThreadSidebar, syncThreadSidebarTheme } from "./threadSidebar";
import { buildChatUsage, deriveDailyIncrement, rollDailyUsageForward } from "./usageEstimator";
import { messageToSnapshot } from "./usageProbeBridge";

// Each content-script instance gets a unique ID. When a newer instance starts
// it writes its ID to the page; older instances see they're displaced and stop.
const INSTANCE_ATTR = "data-cub-instance";
const HOST_ATTR = "data-cub-host-instance";
const THEME_SYNC_INTERVAL_MS = 500;
// Gap between cowork's Skip/Approve controls and the anchored usage bar.
const COWORK_ANCHOR_GAP_PX = 8;
const myInstanceId = `${Date.now()}-${Math.random()}`;
const isActiveInstance = () =>
  document.documentElement.getAttribute(INSTANCE_ATTR) === myInstanceId;

let storageState: StorageShape | null = null;
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
let updateTimer: number | undefined;
let mountedDisclaimerMount: HTMLElement | null = null;
let disclaimerResizeObserver: ResizeObserver | null = null;
// Chin placement: the composer we watch for size changes, and the chin
// disclaimer we hid because the bar sits on top of its slot.
let chinObservedComposer: HTMLElement | null = null;
let chinHiddenDisclaimer: HTMLElement | null = null;
let observedBarRoot: Element | null = null;
let lastSentCount = 0;
let lastApiRefreshUrl = "";
let lastConversationContextUrl = "";
// Tracks the URL the overlay was last laid out for, so an SPA route change can be
// caught and the bar repositioned immediately (see handleUrlChange).
let lastNavUrl = "";
let lastSyncedTheme: "light" | "dark" | null = null;
let lastSyncedLanguage = "";
// Sticky thinking on/off state. The effort-menu switch — the only on/off
// authority — is readable solely while the menu is open, so we remember its last
// value across DOM reads. undefined until the switch has ever been seen.
let lastKnownThinkingEnabled: boolean | undefined;

// Cache timer state
let cacheTimerRoot: ReturnType<typeof createRoot> | null = null;
let cacheTimerHost: HTMLElement | null = null;
let cacheTimerParent: HTMLElement | null = null;
let streamingEndedAt: number | null = null;
let wasStreaming = false;

// Onboarding tour state
let tourRoot: ReturnType<typeof createRoot> | null = null;
let tourHost: HTMLDivElement | null = null;

const injectPageProbe = () => {
  if (location.origin !== CLAUDE_ORIGIN) {
    return;
  }

  const script = document.createElement("script");
  script.src = chrome.runtime.getURL("pageProbe.js");
  script.async = false;
  script.onload = () => script.remove();
  (document.documentElement || document.head).appendChild(script);
};

const isColorLight = (value: string): boolean | null => {
  const match = value.match(/rgba?\((\d+),?\s+(\d+),?\s+(\d+)(?:,?\s+([0-9.]+))?\)/i);
  if (!match) {
    return null;
  }

  const alpha = match[4] === undefined ? 1 : Number(match[4]);
  if (!Number.isFinite(alpha) || alpha < 0.2) {
    return null;
  }

  const red = Number(match[1]);
  const green = Number(match[2]);
  const blue = Number(match[3]);
  const luminance = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
  return luminance > 0.62;
};

const readElementLightMode = (element: Element | null): boolean | null => {
  let current = element instanceof HTMLElement ? element : element?.parentElement ?? null;

  while (current) {
    const light = isColorLight(getComputedStyle(current).backgroundColor);
    if (light !== null) return light;
    current = current.parentElement;
  }

  return null;
};

// True for elements that belong to this extension's own overlay (bar, tooltips,
// popups, cache timer, message rail). Their colors are our own theming, not
// Claude's, so they must never feed theme detection — otherwise hovering the bar,
// which pops a dark tooltip over the viewport center, flips us into dark mode.
const isOwnElement = (el: Element | null): boolean =>
  !!el &&
  (Boolean(host?.contains(el)) ||
    Boolean(cacheTimerHost?.contains(el)) ||
    el.closest?.('#claude-usage-bar-root, [class*="cub-"]') != null);

const readComputedLightMode = (): boolean | null => {
  const selectors = [
    "main",
    'form textarea:not(#conversation-preferences), form [contenteditable="true"][role="textbox"], form [role="textbox"]',
    "body",
    "html",
  ];
  const centerElement = document.elementFromPoint(
    Math.max(0, Math.floor(window.innerWidth / 2)),
    Math.max(0, Math.floor(window.innerHeight / 2)),
  );
  const candidates = [
    isOwnElement(centerElement) ? null : centerElement,
    ...selectors.map((selector) => document.querySelector<HTMLElement>(selector)),
  ];

  for (const element of candidates) {
    const light = readElementLightMode(element);
    if (light !== null) return light;
  }

  return null;
};

// Detect whether Claude's UI is currently in light mode.
// Checks Claude's explicit theme signal first, then actual UI colors, then OS preference.
export const isLightMode = (): boolean => {
  const el = document.documentElement;
  const mode = el.getAttribute("data-mode");
  if (mode === "dark" || el.classList.contains("dark") || el.getAttribute("data-theme") === "dark" || el.getAttribute("data-color-scheme") === "dark") {
    return false;
  }
  if (mode === "light" || el.classList.contains("light") || el.getAttribute("data-theme") === "light" || el.getAttribute("data-color-scheme") === "light") {
    return true;
  }
  const computed = readComputedLightMode();
  if (computed !== null) {
    return computed;
  }
  return !window.matchMedia("(prefers-color-scheme: dark)").matches;
};

const isDesignPage = (): boolean =>
  location.pathname === "/design" ||
  location.pathname.startsWith("/design/") ||
  location.pathname === "/designs" ||
  location.pathname.startsWith("/designs/");
const isNewChatPage = (): boolean => location.pathname === "/new" || location.pathname === "/new/";

// After the extension is reloaded/updated, this content script is orphaned but its
// timers and observers keep firing; any chrome.* call then throws "Extension context
// invalidated". chrome.runtime.id goes undefined on invalidation, so this gates the
// recurring chrome callers and lets the orphan idle harmlessly until the page unloads.
const extensionAlive = (): boolean => Boolean(chrome.runtime?.id);

const syncTheme = () => {
  const light = isLightMode();
  const theme = light ? "light" : "dark";
  host?.classList.toggle("cub-theme-light", light);
  cacheTimerHost?.classList.toggle("cub-theme-light", light);
  syncMessageRailTheme(light);
  syncThreadSidebarTheme(light);
  if (theme !== lastSyncedTheme && extensionAlive()) {
    lastSyncedTheme = theme;
    void chrome.storage.local.set({ [STORAGE_KEYS.detectedTheme]: light ? "light" : "dark" });
  }
};

// Our UI follows Claude's language (<html lang>, e.g. "fr-FR"). Mirrored to storage
// for the popup, grant page and worker, which can't read the page. Returns whether
// it changed, so the caller knows to re-render.
const syncLanguage = (): boolean => {
  const tag = document.documentElement.lang.trim();
  if (!tag || tag === lastSyncedLanguage) {
    return false;
  }
  lastSyncedLanguage = tag;
  setLanguage(tag);
  if (extensionAlive()) {
    void chrome.storage.local.set({ [STORAGE_KEYS.claudeLanguage]: tag });
  }
  return true;
};

const applyFixedHostStyles = () => {
  if (!host) {
    return;
  }
  host.style.setProperty("position", "fixed", "important");
  host.style.setProperty("pointer-events", "auto", "important");
};

const ensureHost = () => {
  if (host && root) {
    return;
  }

  host = document.createElement("div");
  host.id = "claude-usage-bar-root";
  host.setAttribute(HOST_ATTR, myInstanceId);
  applyFixedHostStyles();
  // Apply theme class before first render so there is no flash
  syncTheme();
  root = createRoot(host);
};

const removeStaleHosts = () => {
  document.querySelectorAll<HTMLElement>("#claude-usage-bar-root").forEach((element) => {
    if (element !== host) {
      element.remove();
    }
  });
  // Older builds reserved a row under the composer; drop any left behind.
  document.querySelectorAll<HTMLElement>("#claude-usage-bar-spacer").forEach((element) => element.remove());
};

const removeUsageBarHost = () => {
  root?.render(null);
  releaseChin();
  if (mountedDisclaimerMount) {
    disclaimerResizeObserver?.unobserve(mountedDisclaimerMount);
  }
  if (host?.classList.contains("cub-new-chat-inline")) {
    host.classList.remove("cub-new-chat-inline");
    host.style.removeProperty("display");
    applyFixedHostStyles();
  }
  host?.remove();
  mountedDisclaimerMount = null;
  removeStaleHosts();
};

const hasVisibleBackground = (color: string): boolean => {
  if (!color || color === "transparent") {
    return false;
  }
  const alpha = color.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\)/i)?.[1];
  return alpha === undefined || Number(alpha) > 0.01;
};

const findCoverBackground = (element: HTMLElement): string => {
  let current: HTMLElement | null = element;
  while (current) {
    const background = getComputedStyle(current).backgroundColor;
    if (hasVisibleBackground(background)) {
      return background;
    }
    current = current.parentElement;
  }
  return isLightMode() ? "rgb(250 250 248)" : "rgb(38 38 36)";
};

const positionUsageBarHost = () => {
  if (!host || host.classList.contains("cub-new-chat-inline")) {
    return;
  }
  if (!mountedDisclaimerMount || !document.body.contains(mountedDisclaimerMount)) {
    return;
  }

  const rect = mountedDisclaimerMount.getBoundingClientRect();
  const visible = rect.width > 0 && rect.height > 0;
  host.style.setProperty("display", visible ? "flex" : "none", "important");
  if (!visible) {
    return;
  }

  // Cowork rows keep the same disclaimer mount and theming as regular chats —
  // only the overlay coordinates change. The disclaimer lives in a
  // right-aligned container there, so when a Skip/Approve left group is
  // detected, start the bar just right of those controls (same size as the
  // regular bar) instead of over the right-side disclaimer rect. No such
  // controls → regular-chat geometry, untouched.
  const coworkAnchor = findCoworkControlsAnchor(mountedDisclaimerMount);
  const anchorRect = coworkAnchor?.getBoundingClientRect() ?? null;
  const useCoworkAnchor =
    coworkAnchor instanceof HTMLElement &&
    document.body.contains(coworkAnchor) &&
    anchorRect !== null &&
    anchorRect.width > 0 &&
    anchorRect.height > 0;
  const left = useCoworkAnchor ? anchorRect.right + COWORK_ANCHOR_GAP_PX : rect.left;
  // Line up with the model select, not just the disclaimer text: the mount is
  // the disclaimer's own (shorter) wrapper, while the model selector lives in
  // a taller ms-auto sibling in the same row (measured 17px vs 24px). Take the
  // row's top/height so the bar sits level with the selector; keep the mount's
  // width so the solid cover background never paints over the selector itself.
  // Fall back to the mount rect if the row looks wrong (DOM reshuffle).
  const rowEl = mountedDisclaimerMount.parentElement;
  const rowRect =
    rowEl instanceof HTMLElement && document.body.contains(rowEl) ? rowEl.getBoundingClientRect() : null;
  const useRowRect =
    !useCoworkAnchor &&
    rowRect !== null &&
    rowRect.width >= rect.width &&
    rowRect.height >= rect.height &&
    rowRect.height <= 48;
  const top = useCoworkAnchor ? anchorRect.top : useRowRect && rowRect ? rowRect.top : rect.top;
  const height = useCoworkAnchor
    ? anchorRect.height
    : useRowRect && rowRect
      ? rowRect.height
      : rect.height;

  host.style.setProperty("left", `${Math.round(left)}px`, "important");
  host.style.setProperty("top", `${Math.round(top)}px`, "important");
  host.style.setProperty("width", `${Math.round(rect.width)}px`, "important");
  host.style.setProperty("height", `${Math.max(24, Math.round(height))}px`, "important");
  host.style.setProperty("background-color", findCoverBackground(mountedDisclaimerMount), "important");
};

// Selector for Claude's stop-generation button (appears while streaming)
const STOP_BTN_SELECTOR = 'button[aria-label*="Stop"]';

const getConversationId = (): string | null => location.pathname.match(/\/chat\/([^/?]+)/)?.[1] ?? null;

const findCacheTimerParent = (): HTMLElement | null => {
  // Mount inside the header's flexible spacer so the timer sits left-aligned
  // right after the title area. The spacer is a plain div Claude never puts
  // children in, so React won't reconcile our host away. It exists on every
  // page (not just conversations), so gate on a conversation URL ourselves.
  // (Was chat-title-split's parent before Claude dropped that testid.)
  if (!getConversationId()) {
    return null;
  }
  return document.querySelector<HTMLElement>("[data-header-spacer]");
};

const mountCacheTimerInHeader = (): boolean => {
  const parent = findCacheTimerParent();
  if (!parent) {
    return false;
  }

  if (parent !== cacheTimerParent || (cacheTimerHost && !parent.contains(cacheTimerHost))) {
    cacheTimerHost?.remove();
    cacheTimerHost = null;
    cacheTimerRoot = null;
    cacheTimerParent = parent;
  }

  if (!cacheTimerHost) {
    cacheTimerHost = document.createElement("span");
    cacheTimerHost.id = "claude-cache-timer-host";
    cacheTimerHost.classList.toggle("cub-theme-light", isLightMode());
    parent.appendChild(cacheTimerHost);
    cacheTimerRoot = createRoot(cacheTimerHost);
  }

  return true;
};

const removeCacheTimer = () => {
  cacheTimerRoot?.render(null);
  cacheTimerHost?.remove();
  cacheTimerHost = null;
  cacheTimerRoot = null;
  cacheTimerParent = null;
};

const renderCacheTimer = () => {
  if (storageState && storageState.settings.showCacheTimer === false) {
    removeCacheTimer();
    return;
  }
  if (!mountCacheTimerInHeader()) {
    // The spacer outlives navigation to non-conversation pages; drop the host.
    removeCacheTimer();
    return;
  }
  cacheTimerRoot?.render(
    <React.StrictMode>
      <CacheTimer cacheExpiresAt={storageState?.chatUsage.cacheExpiresAt} fallbackStartedAt={streamingEndedAt} />
    </React.StrictMode>,
  );
};

// The message navigator follows its setting; it only shows in chats with a few
// of your messages.
const syncMessageRail = () => {
  if (storageState?.settings.showMessageRail === false) removeMessageRail();
  else tickMessageRail();
};

const ensureTourHost = () => {
  if (tourHost && document.body.contains(tourHost)) return;
  tourHost = document.createElement("div");
  tourHost.id = "claude-usage-bar-tour";
  document.body.appendChild(tourHost);
  tourRoot = createRoot(tourHost);
};

const isTourRunning = (): boolean => storageState?.settings.hasSeenTour === false && isNewChatPage();

// The one-time thread view card, for people who had Usage Bar before it. It's
// recorded as seen the moment it shows, so it never comes back — not after a
// reload, not in another tab — and stays up here until it's answered.
let threadIntroOpen = false;

const closeThreadIntro = (useIt?: boolean) => {
  threadIntroOpen = false;
  if (useIt !== undefined) void updateSettings({ threadSidebar: useIt }).catch(() => undefined);
  renderTour();
};

const renderTour = () => {
  if (!storageState || !isActiveInstance()) return;
  ensureTourHost();
  const showTour = isTourRunning();
  const introAction = showTour ? "none" : threadIntroAction(storageState.settings, document.visibilityState === "visible");
  if (introAction !== "none" && !threadIntroOpen) {
    threadIntroOpen = introAction === "show";
    storageState = { ...storageState, settings: { ...storageState.settings, seenThreadViewIntro: true } };
    void updateSettings({ seenThreadViewIntro: true }).catch(() => undefined);
  }
  tourRoot?.render(
    <React.StrictMode>
      {showTour ? (
        <OnboardingTour
          onComplete={() => {
            // The tour shows the bar off as the heart of the extension; it stays
            // on afterwards (it can be turned off under Display). It covers the
            // thread view too, so the card announcing it isn't needed.
            void updateSettings({ hasSeenTour: true, showBar: true, seenThreadViewIntro: true });
          }}
        />
      ) : threadIntroOpen ? (
        <ThreadViewIntro onClose={closeThreadIntro} />
      ) : null}
    </React.StrictMode>,
  );
};

const checkStreamingState = () => {
  const isStreaming = !!document.querySelector(STOP_BTN_SELECTOR);
  if (wasStreaming && !isStreaming) {
    streamingEndedAt = Date.now();
    renderCacheTimer();
  }
  wasStreaming = isStreaming;
};

const mountHostInline = (insertion: NewChatInsertionPoint | null): boolean => {
  ensureHost();
  if (!host) {
    return false;
  }

  if (!insertion || !document.body.contains(insertion.parent)) {
    return false;
  }
  const { parent, anchor } = insertion;

  if (mountedDisclaimerMount) {
    disclaimerResizeObserver?.unobserve(mountedDisclaimerMount);
    mountedDisclaimerMount = null;
  }

  host.classList.add("cub-new-chat-inline");
  // Drop the fixed-overlay styles from disclaimer mode; layout below the card
  // comes from CSS. (Inline `!important` beats stylesheet `!important`, so the
  // fixed position/z-index must be removed here, not just overridden.)
  host.style.removeProperty("position");
  host.style.removeProperty("z-index");
  host.style.removeProperty("pointer-events");
  host.style.removeProperty("left");
  host.style.removeProperty("top");
  host.style.removeProperty("width");
  host.style.removeProperty("height");
  host.style.removeProperty("background-color");
  host.style.removeProperty("display");
  host.style.setProperty("display", "flex", "important");

  // (Re)insert directly below the whole composer card. Claude rebuilds the
  // composer on keystrokes, which can detach our host, so re-insert whenever
  // it drifted out of place.
  if (host.parentElement !== parent || (anchor && host.nextElementSibling !== anchor)) {
    parent.insertBefore(host, anchor);
  } else if (!parent.contains(host)) {
    parent.insertBefore(host, anchor);
  }

  removeStaleHosts();

  return true;
};

// Breathing room between the bar and the chin controls on each side.
const CHIN_GAP_PADDING_PX = 12;

const setChinDisclaimerHidden = (disclaimer: HTMLElement | null) => {
  if (chinHiddenDisclaimer && chinHiddenDisclaimer !== disclaimer) {
    chinHiddenDisclaimer.style.removeProperty("visibility");
  }
  chinHiddenDisclaimer = disclaimer;
  disclaimer?.style.setProperty("visibility", "hidden", "important");
};

const observeChinComposer = (composer: HTMLElement | null) => {
  if (chinObservedComposer === composer) {
    return;
  }
  if (chinObservedComposer) {
    disclaimerResizeObserver?.unobserve(chinObservedComposer);
  }
  chinObservedComposer = composer;
  if (composer) {
    disclaimerResizeObserver?.observe(composer);
  }
};

const setFitLevel = (level: number) => {
  if (!host) {
    return;
  }
  if (level > 0) {
    host.setAttribute("data-cub-fit", String(Math.min(level, FIT_LEVEL_HIDDEN - 1)));
  } else {
    host.removeAttribute("data-cub-fit");
  }
};

const releaseChin = () => {
  setChinDisclaimerHidden(null);
  observeChinComposer(null);
  setFitLevel(0);
  host?.classList.remove("cub-chin-overlay");
  host?.style.removeProperty("--cub-control-height");
  host?.style.removeProperty("--cub-control-radius");
};

// Width the bar's in-flow pieces take side by side (0 before the first render).
// Summed per child rather than read off the root: the root's scrollWidth also
// counts the hidden details panel hanging off the meter, which once folded is
// far wider than the meter itself.
const measureBarWidth = (): number => {
  const barRoot = host?.querySelector(".cub-root");
  if (!barRoot) {
    return 0;
  }
  if (barRoot !== observedBarRoot) {
    if (observedBarRoot) {
      disclaimerResizeObserver?.unobserve(observedBarRoot);
    }
    observedBarRoot = barRoot;
    disclaimerResizeObserver?.observe(barRoot);
  }
  let width = 0;
  let count = 0;
  for (const child of barRoot.children) {
    const style = getComputedStyle(child);
    if (style.display === "none" || style.position === "absolute" || style.position === "fixed") {
      continue;
    }
    const childWidth = child.getBoundingClientRect().width;
    if (childWidth > 0) {
      width += childWidth;
      count += 1;
    }
  }
  const gap = parseFloat(getComputedStyle(barRoot).columnGap) || 0;
  return Math.ceil(width + gap * Math.max(0, count - 1));
};

// Fold the bar until it fits the gap (see pickFitLevel); the result is left
// applied. Measuring needs the host laid out, so the caller shows it first.
const fitLevelFor = (gap: { left: number; right: number } | null): number => {
  if (!gap) {
    return FIT_LEVEL_HIDDEN;
  }
  return pickFitLevel(gap.right - gap.left - CHIN_GAP_PADDING_PX * 2, (level) => {
    setFitLevel(level);
    return measureBarWidth();
  });
};

// Sit in the empty middle of the chin (between + / mic and the model picker),
// folding to fit as the composer narrows. The bar never takes a row of its own
// under the composer: that pushed the composer up and ate into the transcript.
const mountHostInChin = ({ composer, row }: ChinSlot): boolean => {
  if (!host) {
    return false;
  }
  if (mountedDisclaimerMount) {
    disclaimerResizeObserver?.unobserve(mountedDisclaimerMount);
    mountedDisclaimerMount = null;
  }
  observeChinComposer(composer);

  // A closed composer (e.g. a Claude doc opened full screen) stays in the DOM
  // with no layout box. Every rect below would be zeros and pin the bar to the
  // top-left corner, so hide it until the composer has a box again. The resize
  // observer on the composer fires when it reappears.
  const composerRect = composer.getBoundingClientRect();
  if (composerRect.width <= 0 || composerRect.height <= 0) {
    setChinDisclaimerHidden(null);
    host.style.setProperty("display", "none", "important");
    return true;
  }

  if (host.classList.contains("cub-new-chat-inline")) {
    host.classList.remove("cub-new-chat-inline");
    applyFixedHostStyles();
  }
  host.classList.add("cub-chin-overlay");
  if (host.parentElement !== document.body) {
    document.body.appendChild(host);
  }
  removeStaleHosts();
  host.style.setProperty("display", "flex", "important");

  // Our buttons take the size of Claude's own in the composer, before measuring
  // how much room the bar needs (a taller square button is also wider).
  const controlSize = pickControlSize(composer.querySelectorAll<HTMLElement>("button"));
  if (controlSize) {
    host.style.setProperty("--cub-control-height", `${controlSize.height}px`);
    if (controlSize.radius !== null) {
      host.style.setProperty("--cub-control-radius", `${controlSize.radius}px`);
    } else {
      host.style.removeProperty("--cub-control-radius");
    }
  } else {
    host.style.removeProperty("--cub-control-height");
    host.style.removeProperty("--cub-control-radius");
  }

  // Preferred on /new: the strip inside the card between + and dictate/voice.
  // The chin's gap wins only when the bar has to fold less there.
  const strip = measureCardActionStrip(composer);
  const stripLevel = strip ? fitLevelFor(strip.gap) : FIT_LEVEL_HIDDEN;
  const rowRect = row.getBoundingClientRect();
  const gap = stripLevel > 0 && rowRect.height > 0 ? measureChinGap(row) : null;
  const chinLevel = gap ? fitLevelFor(gap) : FIT_LEVEL_HIDDEN;
  const useStrip = stripLevel <= chinLevel;
  const level = Math.min(stripLevel, chinLevel);
  setFitLevel(level);

  if (level >= FIT_LEVEL_HIDDEN) {
    setChinDisclaimerHidden(null);
    host.style.setProperty("display", "none", "important");
    return true;
  }

  let left: number;
  let top: number;
  let height: number;
  if (useStrip && strip?.gap) {
    setChinDisclaimerHidden(null);
    left = strip.gap.left + CHIN_GAP_PADDING_PX;
    top = strip.top;
    height = strip.height;
  } else {
    // Left-aligned in the free middle of the chin, just past + / mic.
    setChinDisclaimerHidden(findChinDisclaimer(row));
    left = (gap?.left ?? rowRect.left) + CHIN_GAP_PADDING_PX;
    top = rowRect.top;
    height = rowRect.height;
  }

  host.style.setProperty("left", `${Math.round(left)}px`, "important");
  host.style.setProperty("top", `${Math.round(top)}px`, "important");
  host.style.removeProperty("width");
  host.style.setProperty("height", `${Math.max(24, Math.round(height))}px`, "important");
  host.style.removeProperty("background-color");
  return true;
};

// Window resize / scroll / observed size changes, coalesced per frame.
let repositionFrame: number | undefined;

const repositionHost = () => {
  if (repositionFrame !== undefined) {
    return;
  }
  repositionFrame = requestAnimationFrame(() => {
    repositionFrame = undefined;
    if (!isActiveInstance()) {
      return;
    }
    if (chinObservedComposer) {
      if (storageState?.settings.showOverlay) {
        mountHostOverDisclaimer();
      }
      return;
    }
    positionUsageBarHost();
  });
};

const mountHostOverDisclaimer = (): boolean => {
  ensureHost();
  if (!host) {
    return false;
  }

  const disclaimerMount = findDisclaimerMount();
  const chin = isDesignPage() ? findDesignSlot() : (findChinSlot() ?? findToolbarSlot());
  // Cowork rows keep their own anchoring next to Skip/Approve.
  if (chin && !findCoworkControlsAnchor(disclaimerMount)) {
    return mountHostInChin(chin);
  }
  releaseChin();
  if (!disclaimerMount) {
    // No disclaimer row (e.g. claude.ai/new): fall back to a row directly
    // below the whole composer card, scoped to /new.
    if (isNewChatPage() && mountHostInline(findNewChatInsertionPoint())) {
      return true;
    }
    removeUsageBarHost();
    return false;
  }

  // Leaving inline /new mode: restore fixed-overlay styling.
  if (host.classList.contains("cub-new-chat-inline")) {
    host.classList.remove("cub-new-chat-inline");
    host.style.removeProperty("display");
    applyFixedHostStyles();
  }

  if (mountedDisclaimerMount !== disclaimerMount) {
    if (mountedDisclaimerMount) {
      disclaimerResizeObserver?.unobserve(mountedDisclaimerMount);
    }
    mountedDisclaimerMount = disclaimerMount;
    disclaimerResizeObserver?.observe(disclaimerMount);
  }

  removeStaleHosts();

  if (host.parentElement !== document.body) {
    document.body.appendChild(host);
  }
  positionUsageBarHost();

  return true;
};

const render = () => {
  if (!storageState || !isActiveInstance()) {
    return;
  }
  // Independent of showOverlay: the sidebar view is its own option.
  syncThreadSidebar(storageState.settings);
  renderCacheTimer();
  syncMessageRail();
  if (!storageState.settings.showOverlay) {
    removeUsageBarHost();
    renderTour();
    return;
  }
  if (!mountHostOverDisclaimer()) {
    renderTour();
    return;
  }
  const effectiveSettings = isDesignPage()
    ? {
        ...storageState.settings,
        barMetric: "session" as const,
        // No conversation on /design, so context can't be estimated — hide the wheel.
        showWheel: false,
        showClipboard: false,
        ringTarget: "hidden" as const,
      }
    : isTourRunning()
      ? // The tour's first steps point at the bar and its details panel — show
        // it even if it was turned off, until the tour is done or skipped.
        { ...storageState.settings, showBar: true }
      : storageState.settings;
  root?.render(
    <React.StrictMode>
      <ContentApp
        settings={effectiveSettings}
        chatUsage={storageState.chatUsage}
        realUsageSnapshot={storageState.realUsageSnapshot}
        usageHistory={storageState.usageHistory}
        weeklyUsageMetrics={storageState.weeklyUsageMetrics}
        onHoverBar={handleBarHoverRefresh}
        onHoverWheel={handleWheelHoverRefresh}
      />
    </React.StrictMode>,
  );
  renderTour();
  syncTheme();
  // Chin placement depends on the rendered bar width; re-check once it's laid out.
  repositionHost();
};

// Claude is an SPA: a route change swaps out the composer/disclaimer DOM, which
// detaches the old mount. positionUsageBarHost bails on a detached mount, so
// without this the bar stays parked at its previous-route coordinates until the
// debounced mutation observer re-mounts it (~1s of visible lag). On a URL change
// we hide the stale bar and re-render across a short settle window so it snaps to
// the new mount the instant that mount exists.
const NAV_SETTLE_DELAYS_MS = [0, 80, 200, 400, 700, 1000];

const handleUrlChange = () => {
  if (location.href === lastNavUrl) {
    return;
  }
  lastNavUrl = location.href;
  if (!isActiveInstance()) {
    return;
  }
  if (mountedDisclaimerMount && !document.body.contains(mountedDisclaimerMount)) {
    host?.style.setProperty("display", "none", "important");
  }
  for (const delay of NAV_SETTLE_DELAYS_MS) {
    window.setTimeout(() => {
      if (isActiveInstance()) {
        render();
      }
    }, delay);
  }
};

interface UsageRefreshSample {
  modelLabel?: string;
  thinkingLevel?: ThinkingLevel;
  messageCount?: number;
}

const requestApiUsageRefresh = (force = false, sample?: UsageRefreshSample, skipHistory = false) => {
  if (!extensionAlive()) return;
  chrome.runtime.sendMessage(
    {
      type: MESSAGE_TYPES.fetchApiUsage,
      force,
      skipHistory,
      modelLabel: sample?.modelLabel,
      thinkingLevel: sample?.thinkingLevel,
      messageCount: sample?.messageCount,
    },
    () => {
      void chrome.runtime.lastError;
    },
  );
};

// The API snapshot is otherwise only refreshed on message-send / navigation, so a
// snapshot captured before a limit window rolls over stays stale — commonly
// showing a maxed-out percentage long after the window actually reset (the user
// then "fixes" it by navigating to settings, which forces a refresh). Self-heal:
// when any tracked reset time has passed, force a fresh fetch; otherwise issue a
// gentle refresh the background's freshness cooldown collapses to a no-op when
// recent. Either way skipHistory=true — these aren't user-attributable samples.
const USAGE_POLL_INTERVAL_MS = 120_000;

const maybeRefreshUsage = () => {
  if (!storageState || document.visibilityState !== "visible") {
    return;
  }
  const snapshot = storageState.realUsageSnapshot;
  const now = Date.now();
  const resetTimes = [
    snapshot?.sessionResetsAt,
    snapshot?.weeklyAllModelsResetsAt,
    ...(snapshot?.weeklyScopedLimits?.map((limit) => limit.resetsAt) ?? []),
  ];
  const resetPassed = Boolean(
    snapshot && resetTimes.some((t) => typeof t === "number" && now > t && snapshot.capturedAt <= t),
  );
  requestApiUsageRefresh(resetPassed, undefined, true);
};

const requestConversationContextRefresh = (conversationId: string) => {
  if (!extensionAlive()) return;
  chrome.runtime.sendMessage(
    { type: MESSAGE_TYPES.fetchConversationContext, conversationId },
    (response: ConversationContextResponse | undefined) => {
      void chrome.runtime.lastError;
      if (!storageState) {
        return;
      }
      // A late reply for a chat we've since left (e.g. moved to /new) must not
      // paint that chat's token count onto the current page.
      if (getConversationId() !== conversationId) {
        return;
      }

      if (!response?.ok || !response.chatUsage) {
        storageState = {
          ...storageState,
          chatUsage: {
            ...storageState.chatUsage,
            isRefreshingContext: false,
          },
        };
        void saveChatUsage(storageState.chatUsage);
        render();
        return;
      }

      storageState = {
        ...storageState,
        chatUsage: response.chatUsage,
      };

      render();
    },
  );
};

// Hovering the bar or the context wheel nudges a fresh read of whatever it shows
// (usage percentages / context tokens), so a glance gets current numbers instead
// of the last message-send/navigation snapshot. Throttled per surface so repeated
// hovers don't spam; the usage fetch is further collapsed by the background's own
// 60s freshness cooldown.
const HOVER_REFRESH_THROTTLE_MS = 15_000;
let lastBarHoverRefreshAt = 0;
let lastWheelHoverRefreshAt = 0;

const handleBarHoverRefresh = () => {
  if (!storageState || document.visibilityState !== "visible") {
    return;
  }
  const now = Date.now();
  if (now - lastBarHoverRefreshAt < HOVER_REFRESH_THROTTLE_MS) {
    return;
  }
  lastBarHoverRefreshAt = now;
  // skipHistory: a hover isn't a user-attributable usage sample.
  requestApiUsageRefresh(false, undefined, true);
};

const handleWheelHoverRefresh = () => {
  if (!storageState || document.visibilityState !== "visible") {
    return;
  }
  const now = Date.now();
  if (now - lastWheelHoverRefreshAt < HOVER_REFRESH_THROTTLE_MS) {
    return;
  }
  lastWheelHoverRefreshAt = now;
  const conversationId = getConversationId();
  if (conversationId) {
    requestConversationContextRefresh(conversationId);
  }
};

const refreshUsage = async () => {
  if (!storageState || !document.body) {
    return;
  }

  const snapshot = readClaudeDomSnapshot();
  // Resolve the effective thinking level from the always-visible composer level
  // and the (intermittently visible) effort-menu switch, carrying the last-seen
  // on/off state forward. undefined means "no fresh reading" — keep the stored value.
  const { level: detectedThinkingLevel, enabled: nextThinkingEnabled } = resolveEffectiveThinkingLevel(
    snapshot.thinkingLevel,
    snapshot.composerThinkingLevel,
    lastKnownThinkingEnabled,
  );
  lastKnownThinkingEnabled = nextThinkingEnabled;
  const now = new Date();
  const dailyUsage = rollDailyUsageForward(storageState.dailyUsage, snapshot.visibleSentCount, now);
  const chatUsage = buildChatUsage(
    snapshot.visibleMessageTexts,
    now.getTime(),
    snapshot.attachments,
    getImageTierForModel(snapshot.modelLabel ?? storageState.realUsageSnapshot?.modelLabel),
  );

  checkStreamingState();

  // Trigger a forced API refresh when a new message is sent or the URL changes (new chat).
  const currentUrl = location.href;
  const conversationId = getConversationId();
  const messageSent = snapshot.visibleSentCount > lastSentCount;
  const urlChanged = currentUrl !== lastApiRefreshUrl;

  if (urlChanged) {
    streamingEndedAt = null;
    renderCacheTimer();
  }

  if (messageSent || urlChanged) {
    lastSentCount = snapshot.visibleSentCount;
    lastApiRefreshUrl = currentUrl;
    // Attach the active model + cumulative message count so the background can
    // record a per-message usage sample alongside the fresh percentage.
    const sample: UsageRefreshSample = {
      modelLabel: snapshot.modelLabel ?? storageState.realUsageSnapshot?.modelLabel,
      thinkingLevel: detectedThinkingLevel ?? storageState.realUsageSnapshot?.thinkingLevel,
      messageCount: dailyUsage.messagesUsed,
    };
    // Delay after a message send so the server usage counter has time to update.
    window.setTimeout(() => requestApiUsageRefresh(true, sample), messageSent ? 2000 : 0);
  }

  if (conversationId && (currentUrl !== lastConversationContextUrl || messageSent)) {
    const enteredConversation = currentUrl !== lastConversationContextUrl;
    lastConversationContextUrl = currentUrl;
    storageState = {
      ...storageState,
      chatUsage: {
        // On entering a chat, start from this page's DOM estimate: the stored
        // value belongs to whichever chat was counted last. After a send, keep
        // the current breakdown on screen while the recount runs.
        ...(enteredConversation ? chatUsage : storageState.chatUsage),
        source: "conversation_api",
        isRefreshingContext: true,
      },
    };
    await saveChatUsage(storageState.chatUsage);
    render();
    window.setTimeout(() => requestConversationContextRefresh(conversationId), messageSent ? 2500 : 500);
  }

  const shouldSaveDailyUsage = hasMeaningfulDailyUsageChange(storageState.dailyUsage, dailyUsage);
  const shouldSaveChatUsage = !conversationId && hasMeaningfulChatUsageChange(storageState.chatUsage, chatUsage);

  // Attribute newly sent messages for the popup chart. We only bucket a message
  // under a model when it's confidently detected from the claude.ai chat UI;
  // anything else (Claude Code, cowork, undetectable) falls into "unknown".
  // Failures here never block the usage snapshot.
  const dailyIncrement = deriveDailyIncrement(storageState.dailyUsage, dailyUsage);
  if (dailyIncrement > 0) {
    const modelLabel = snapshot.modelLabel ?? storageState.realUsageSnapshot?.modelLabel;
    // The popup history chart only breaks out Opus/Sonnet/Haiku; Fable (and any
    // undetected model) folds into "unknown" so the daily total still reconciles.
    // The drain-speed estimate DOES price Fable separately — see modelUsage.ts.
    const family = normalizeModelFamily(modelLabel);
    const bucket: ModelBucket =
      family === "opus" || family === "sonnet" || family === "haiku" ? family : "unknown";
    void appendDailyModelUsage(bucket, dailyIncrement, undefined, now.getTime());
  }

  // Propagate the DOM-detected model + thinking level into the live snapshot so
  // model-aware estimates (messages left, projections) update in real time when
  // the user switches model or thinking level. The network probe only reports the
  // model sporadically, and the background API fetch carries neither, so the DOM
  // is the timely source. Preserve capturedAt so the background's freshness
  // cooldown is unaffected.
  const detectedModel = snapshot.modelLabel;
  const existingSnapshot = storageState.realUsageSnapshot;
  const modelChanged =
    Boolean(detectedModel) && existingSnapshot !== undefined && detectedModel !== existingSnapshot.modelLabel;
  // detectedThinkingLevel is undefined only when neither signal could be read —
  // keep the stored value rather than wiping it. Only a concrete, different level
  // counts as a change.
  const thinkingChanged =
    detectedThinkingLevel !== undefined &&
    existingSnapshot !== undefined &&
    detectedThinkingLevel !== existingSnapshot.thinkingLevel;
  const snapshotChanged = modelChanged || thinkingChanged;
  const nextRealUsageSnapshot =
    snapshotChanged && existingSnapshot
      ? {
          ...existingSnapshot,
          ...(modelChanged ? { modelLabel: detectedModel } : {}),
          ...(thinkingChanged ? { thinkingLevel: detectedThinkingLevel } : {}),
        }
      : existingSnapshot;

  storageState = {
    ...storageState,
    dailyUsage: shouldSaveDailyUsage ? dailyUsage : storageState.dailyUsage,
    chatUsage: shouldSaveChatUsage ? chatUsage : storageState.chatUsage,
    realUsageSnapshot: nextRealUsageSnapshot,
  };

  await Promise.all([
    snapshotChanged && nextRealUsageSnapshot ? saveRealUsageSnapshot(nextRealUsageSnapshot) : Promise.resolve(),
    shouldSaveDailyUsage ? saveDailyUsage(dailyUsage) : Promise.resolve(),
    shouldSaveChatUsage ? saveChatUsage(chatUsage) : Promise.resolve(),
  ]);
  render();
};

const scheduleRefresh = (records?: MutationRecord[]) => {
  if (!mutationsContainPageChanges(records)) return;
  if (!isActiveInstance()) return;
  // A route change lands as page mutations, so catch it here — before the 350ms
  // debounce below — and reposition the overlay immediately.
  handleUrlChange();
  // The Thinking switch unmounts when the effort menu closes, and flipping it can
  // close the menu before the debounced refreshUsage runs — so the toggle's new
  // state would never be read and we'd fall back to a stale value. Capture the
  // on/off state synchronously here (the mutation fires while the switch is still
  // in the DOM mid-toggle) so resolveEffectiveThinkingLevel sees the fresh state.
  const eagerThinkingEnabled = readThinkingEnabled();
  if (eagerThinkingEnabled !== undefined) {
    lastKnownThinkingEnabled = eagerThinkingEnabled;
  }
  window.clearTimeout(updateTimer);
  updateTimer = window.setTimeout(() => {
    if (!isActiveInstance()) return;
    tickSettingsPage();
    syncMessageRail();
    syncTheme();
    void refreshUsage();
  }, 350);
};

const handleRealUsageMessage = async (event: MessageEvent) => {
  const snapshot: RealUsageSnapshot | null = messageToSnapshot(event);
  if (!snapshot || !storageState) {
    return;
  }

  // Merge with existing snapshot so a partial probe result (e.g. only modelLabel)
  // doesn't wipe percentage data that came from the background API fetch.
  const merged: RealUsageSnapshot = {
    ...storageState.realUsageSnapshot,
    ...snapshot,
  };

  storageState = {
    ...storageState,
    realUsageSnapshot: merged,
  };
  await saveRealUsageSnapshot(merged);
  render();
};

const init = async () => {
  // Claim this instance as the active one. Any older content-script instances
  // will see their ID no longer matches and stop rendering/re-inserting.
  document.documentElement.setAttribute(INSTANCE_ATTR, myInstanceId);

  // Remove bars left by the now-displaced instance.
  removeStaleHosts();
  document.querySelectorAll("#claude-cache-timer-host").forEach((el) => el.remove());

  injectPageProbe();
  // Don't paint the stored chatUsage: it's whichever chat any tab counted last.
  // refreshUsage fills in this page's own value moments later.
  storageState = { ...(await getStorage()), chatUsage: defaultChatUsage() };
  syncLanguage();
  initSettingsPage();
  initThreadSidebar(isActiveInstance);
  if (typeof ResizeObserver !== "undefined") {
    disclaimerResizeObserver = new ResizeObserver(repositionHost);
  }
  window.addEventListener("resize", repositionHost, { passive: true });
  window.addEventListener("scroll", repositionHost, { capture: true, passive: true });
  // A rail left by the displaced instance; this one builds its own.
  document.querySelectorAll("#claude-user-message-rail").forEach((el) => el.remove());
  render();
  syncTheme();

  // Capture initial state so the first refreshUsage call doesn't spuriously trigger a refresh.
  const initialSnapshot = readClaudeDomSnapshot();
  lastSentCount = initialSnapshot.visibleSentCount;
  lastApiRefreshUrl = location.href;
  lastNavUrl = location.href;

  // Back/forward navigations don't always produce the mutations scheduleRefresh
  // keys off, so reposition on popstate too.
  window.addEventListener("popstate", handleUrlChange);

  requestApiUsageRefresh(isDesignPage());

  window.addEventListener("message", (event) => {
    void handleRealUsageMessage(event);
  });

  // The toolbar popup can't dispatch Claude's settings shortcut itself (wrong
  // context), so it asks the active content script to open our settings panel —
  // the same path the in-bar "→" shortcut uses.
  chrome.runtime.onMessage.addListener((message: { type?: string } | undefined) => {
    if (!isActiveInstance()) {
      return;
    }
    if (message?.type === MESSAGE_TYPES.openSettings) {
      void openUsageBarSettings();
    }
  });

  // Opened from the popup on a tab that wasn't already showing claude.ai: surface
  // the panel once the page is ready. Retry a few times because the keyboard
  // handler the shortcut relies on mounts a beat after the content script.
  void chrome.storage.local.get(STORAGE_KEYS.openSettingsOnLoad).then((data) => {
    const requestedAt = data[STORAGE_KEYS.openSettingsOnLoad];
    if (typeof requestedAt === "number" && Date.now() - requestedAt < 30_000) {
      void chrome.storage.local.remove(STORAGE_KEYS.openSettingsOnLoad);
      [1200, 2600, 4200].forEach((delay) =>
        window.setTimeout(() => void openUsageBarSettings(), delay),
      );
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !storageState) {
      return;
    }

    // Prompt clipboard and the thread view's marks and open / settled lists
    // manage their own storage; skip their changes to avoid flicker.
    const changeKeys = Object.keys(changes);
    const selfManaged: string[] = [STORAGE_KEYS.prompts, STORAGE_KEYS.threadPlaces, STORAGE_KEYS.threadActivity];
    if (changeKeys.every((key) => selfManaged.includes(key))) {
      return;
    }

    storageState = {
      ...storageState,
      settings: (changes.settings?.newValue ?? storageState.settings) as StorageShape["settings"],
      dailyUsage: (changes.dailyUsage?.newValue ?? storageState.dailyUsage) as StorageShape["dailyUsage"],
      // chatUsage is per-page: this tab sets it from its own DOM read or its own
      // context fetch. The stored copy is whatever any tab counted last, so
      // adopting it would show another chat's context here.
      chatUsage: storageState.chatUsage,
      realUsageSnapshot: (changes.realUsageSnapshot?.newValue ?? storageState.realUsageSnapshot) as RealUsageSnapshot | undefined,
      usageHistory: Array.isArray(changes.usageHistory?.newValue)
        ? (changes.usageHistory.newValue as StorageShape["usageHistory"])
        : storageState.usageHistory,
      weeklyUsageMetrics:
        (changes.weeklyUsageMetrics?.newValue as StorageShape["weeklyUsageMetrics"] | undefined) ??
        storageState.weeklyUsageMetrics,
    };
    render();
  });

  // Claude can switch languages without a reload.
  new MutationObserver(() => {
    if (syncLanguage()) {
      render();
    }
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });

  // Watch Claude's theme attributes and style changes wherever the live switch applies them.
  const themeObserver = new MutationObserver(syncTheme);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme", "data-color-scheme", "style"],
  });
  themeObserver.observe(document.body, {
    attributes: true,
    attributeFilter: ["class", "data-theme", "data-color-scheme", "style"],
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", syncTheme);
  window.setInterval(syncTheme, THEME_SYNC_INTERVAL_MS);

  // Keep the usage snapshot self-healing without a navigation: poll gently while
  // the tab is visible, and refresh immediately when the user returns to the tab.
  window.setInterval(maybeRefreshUsage, USAGE_POLL_INTERVAL_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      maybeRefreshUsage();
      // A tab opened in the background shows the thread view card once looked at.
      renderTour();
    }
  });

  const observer = new MutationObserver(scheduleRefresh);
  // aria-checked is included so flipping the Thinking switch fires the observer
  // (and the eager capture in scheduleRefresh) while the effort menu is still open.
  observer.observe(document.documentElement, { attributes: true, childList: true, subtree: true, characterData: true, attributeFilter: ["class", "data-theme", "data-color-scheme", "style", "aria-checked"] });
  scheduleRefresh();
};

void init();
