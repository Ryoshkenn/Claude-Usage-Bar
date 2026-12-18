import { MESSAGE_TYPES, STORAGE_KEYS } from "../shared/constants";
import { t } from "../shared/i18n";
import { updateSettings } from "../shared/storage";
import {
  mergePlaces,
  ROW_KEY_PATTERN,
  sanitizeActivity,
  sanitizePlaces,
  type ThreadActivity,
  type ThreadPlaces,
} from "../shared/threadStore";
import type { ThreadAutoSettle, ThreadSort } from "../shared/types";
import "./threadSidebar.css";

// Thread sidebar: a T3-style view of Claude's sidebar. Under a Search / sort /
// new-chat row and Claude's nav rows (shrunk to a strip of icons) comes a
// Pinned section — pinned threads and pinned projects, at most PINNED_LIMIT of
// them until "Show all" — and then the threads. A thread that has a live status
// (waiting on you, error, finished, unread, working) is a full card, in that
// order; one that has done something lately but is quiet now is a slim row; the
// rest are settled, under date headers (Today, Yesterday, …) that fold.
//
// Everything starts settled apart from the latest few threads. A thread that
// does something — you start it or send to it, Claude works on it, it changes in
// Claude's list — opens, and stays open until you settle it (Undo puts it back)
// or, with auto-settle on, until it has been quiet for a day or three.
//
// claude.ai's sidebar is a React tree we don't own, so this never moves, clones
// or re-parents its nodes. It tags them with data-cub-thread* attributes, sets
// a flex `order` on each row, and adds a few nodes of its own (the top row, the
// date headers, "Show all", the undo toast, and a meta line and Settle button on
// rows). threadSidebar.css does the rest.
// Claude's own handlers (navigation, hover menus, rename, drag, a project's
// expand toggle) keep running on the real rows, and turning the option off
// removes every attribute, style and node this module added, which leaves
// Claude's DOM exactly as it was.
//
// "Done" is tracked here, not by Claude: a thread seen working that stops
// working, while you weren't looking at it, is done until you open it. That
// state, and which threads are open or settled, is shared by every claude.ai
// tab through chrome.storage.local, so it survives reloads and restarts, and is
// forgotten when the view is turned off. Both hold row keys and timestamps only.
//
// Claude's sidebar holds the chat list and the Code session list at once and
// hides the other mode's. The view only works on the chat list: in Code mode it
// takes itself off and leaves Claude's sidebar as it is.
//
// Claude leaves chats in a project out of its recents: they're listed under
// their project's row in the Projects section instead, while that project is
// expanded. The view takes those rows out of the project (by flattening its
// wrappers, as for every other row) so they're threads like the rest; the
// project's own row stays in the Pinned section.

const SIDEBAR_SELECTOR = '[data-testid="sidebar"]';
const RECENTS_SELECTOR = '[data-testid="sidebar-recents"]';
const PINNED_SELECTOR = '[data-testid="sidebar-pinned"]';
const NAV_ROWS_SELECTOR = '[data-testid="nav-pin-rows"]';
const ROW_SELECTOR = "[data-row-key]";
// A project's row: "project:<id>" for a chat project, "epitaxy-project:<id>"
// for a Code project (Dec 2026).
const PROJECT_ROW_SELECTOR = '[data-row-key^="project:"], [data-row-key*="-project:"]';
const isProjectKey = (key: string): boolean => /^(?:[a-z]+-)?project:/.test(key);
// A project's chats, under its row while it's expanded. Their key sits on
// data-select-row-key; the "View all" item after them has none.
const PROJECT_THREAD_SELECTOR = PROJECT_ROW_SELECTOR.split(", ")
  .map((project) => `${project} li[data-select-row-key]`)
  .join(", ");
// A project's name, on the wrapper around its row and its chats.
const PROJECT_NAME_ATTR = "data-group-label";
const MAIN_BUTTON_SELECTOR = "[data-row-main-button]";
const GROUP_LABEL_SELECTOR = "[data-sidebar-group-label]";
// New chat, or New session in Code mode: both advertise Ctrl/⌘+Shift+O.
const NEW_LINK_SELECTOR =
  'a[href="/new"][data-row-main-button], a[data-row-main-button][aria-keyshortcuts$="+shift+o" i]';
// Claude's Search row beside New (Oct 2026 layout): a sidebar row, not a bar,
// advertising Ctrl/⌘+K. Hidden like New; our Search row clicks it.
const SEARCH_ROW_SELECTOR = '[data-row-main-button][aria-keyshortcuts$="+k" i]';
// claude.ai's "unread / read" grouping keys its label rows label:unread-<group>.
const UNREAD_GROUP_KEY = "label:unread-unread";

const ROOT_ATTR = "data-cub-threads";
const THEME_ATTR = "data-cub-threads-theme";
const ROW_ATTR = "data-cub-thread";
const STATUS_ATTR = "data-cub-thread-status";
const CARD_ATTR = "data-cub-thread-card";
// A one-line row of ours: a quiet open thread, or a pinned one.
const SLIM_ATTR = "data-cub-thread-slim";
const CURRENT_ATTR = "data-cub-thread-current";
const FIRST_ATTR = "data-cub-thread-first";
const FLAT_ATTR = "data-cub-thread-flat";
const LABEL_ATTR = "data-cub-thread-label";
const HIDDEN_ATTR = "data-cub-thread-hidden";
const NAV_ATTR = "data-cub-thread-nav";
// A nav row in the icon strip, carrying its label for the hover tooltip.
const TIP_ATTR = "data-cub-thread-tip";
// Anything else in the strip's container, which takes a line of its own: in the
// Dec 2026 layout the nav rows sit straight in the sidebar's scroll column.
const LINE_ATTR = "data-cub-thread-line";
// Folded away: a settled row under a closed date header, or a pinned item past
// the limit while "Show all" is closed.
const FOLD_ATTR = "data-cub-thread-fold";
// Inside a project whose chats are pulled out: everything but those chats and
// its own row ("View all", a duplicate of a pinned chat).
const OFF_ATTR = "data-cub-thread-off";
const OWN_ATTRS = [
  ROOT_ATTR,
  THEME_ATTR,
  ROW_ATTR,
  STATUS_ATTR,
  CARD_ATTR,
  SLIM_ATTR,
  CURRENT_ATTR,
  FIRST_ATTR,
  FLAT_ATTR,
  LABEL_ATTR,
  HIDDEN_ATTR,
  NAV_ATTR,
  TIP_ATTR,
  LINE_ATTR,
  FOLD_ATTR,
  OFF_ATTR,
];
// Our per-row attributes, cleared from an element that stops being one of our
// items (a project's head moves when it's expanded or collapsed).
const ITEM_ATTRS = [ROW_ATTR, STATUS_ATTR, FIRST_ATTR, FOLD_ATTR];

export const TOP_ROW_ID = "cub-thread-top";
export const TOP_ACTIONS_ID = "cub-thread-top-actions";
export const PINNED_MORE_ID = "cub-thread-pinned-more";
export const TOAST_ID = "cub-thread-toast";
const GROUP_ID_PREFIX = "cub-thread-group-";
const GROUP_CLASS = "cub-thread-group";
const META_CLASS = "cub-thread-meta";
const SETTLE_CLASS = "cub-thread-settle";
const OWN_NODE_SELECTOR = `#${TOP_ROW_ID}, #${PINNED_MORE_ID}, #${TOAST_ID}, .${GROUP_CLASS}, .${META_CLASS}, .${SETTLE_CLASS}`;

// Attributes Claude flips when a row's state changes. Ours are deliberately
// absent so writing them never re-triggers the observer.
const WATCHED_ATTRIBUTES = [
  "aria-current",
  "aria-expanded",
  "data-selected",
  "data-kind",
  "data-unread-mark",
  "aria-busy",
  "href",
  // Switching between the chat and Code lists.
  "data-mode",
];

// Relative times ("12m") are refreshed this often while the view is on.
const CLOCK_TICK_MS = 30_000;
const MAX_THREAD_TIMES = 2_000;
// Claude bumps updated_at when a thread is merely opened; only a change this
// long after settling counts as new activity.
const SETTLE_GRACE_MS = 5_000;
// The flex gap between rows (threadSidebar.css).
const ROW_GAP_PX = 2;
// How long the "Settled · Undo" toast stays up.
export const UNDO_TOAST_MS = 5_000;
// Pinned items shown before "Show all".
export const PINNED_LIMIT = 4;
const DAY_MS = 86_400_000;

// How long a quiet open thread stays open without activity, per setting.
export const AUTO_SETTLE_MS: Record<ThreadAutoSettle, number | null> = {
  off: null,
  "1d": DAY_MS,
  "3d": 3 * DAY_MS,
};

// Flex `order` bands. Each row adds its position in the sorted list, so rows
// stay sorted inside their band. Bands are a million apart so no list is long
// enough to push one into the next. Claude's nav strip and its Pinned heading
// keep order 0 and lead; then the pinned items (with "Show all" at 1900000 in
// threadSidebar.css), the Threads heading, the live cards in LIVE_ORDER_BASE's
// bands, the quiet open rows, and the date groups from GROUP_ORDER_BASE on.
const ORDER_BASE = { pinned: 1_000_000, label: 2_000_000, open: 6_000_000 } as const;

// What needs you first: a question or permission (or an error), then finished
// work, then work still running.
const LIVE_ORDER_BASE: Record<ThreadStatus, number> = {
  awaiting: 3_000_000,
  error: 3_000_000,
  done: 4_000_000,
  unread: 4_000_000,
  working: 5_000_000,
};

// Settled threads, newest first, under one header per group: the header takes
// the band's base, its rows the band's base + 1 + their position.
export const THREAD_GROUPS = ["today", "yesterday", "week", "month", "older"] as const;
export type ThreadGroup = (typeof THREAD_GROUPS)[number];
const GROUP_ORDER_BASE = 7_000_000;
const groupOrderBase = (group: ThreadGroup): number => GROUP_ORDER_BASE + THREAD_GROUPS.indexOf(group) * 1_000_000;

export type ThreadStatus = "working" | "awaiting" | "error" | "done" | "unread";
export type ThreadPlacement =
  | "label"
  | "label-hidden"
  | "hidden"
  | "pinned"
  | "live"
  | "open"
  | "settled";

export interface ThreadRowInfo {
  label: boolean;
  status: ThreadStatus | null;
  current: boolean;
  pinned?: boolean;
  hidden?: boolean;
  // Has done something since it was last settled (or since the view started),
  // and hasn't been quiet long enough to settle on its own.
  open?: boolean;
  // Settled by hand and quiet since.
  settled?: boolean;
}

export interface ThreadSidebarOptions {
  threadSidebar?: boolean;
  threadSidebarSort?: ThreadSort;
  threadAutoSettle?: ThreadAutoSettle;
}

interface ThreadTimes {
  createdAt?: number;
  updatedAt?: number;
}

// Claude's row status dots (.status-dot[data-kind]) mapped onto our states.
// "clay" is the breathing Claude mark shown while a reply is being written;
// "ready" is Claude's own finished-but-unseen marker.
const STATUS_DOT_KINDS: Record<string, ThreadStatus> = {
  running: "working",
  clay: "working",
  awaiting: "awaiting",
  error: "error",
  ready: "done",
  unread: "unread",
};

// When a row shows several signals (e.g. a cowork parent with children), the one
// that most needs the user wins.
const STATUS_PRIORITY: ThreadStatus[] = ["awaiting", "error", "working", "done", "unread"];

// Sections of the threads area above the date groups, top to bottom. A divider
// separates the quiet rows from the cards above them.
const OPEN_SECTIONS: ThreadPlacement[] = ["live", "open"];

// Turning the view on opens this many of the latest threads in each list, so
// it doesn't start out empty.
export const SEED_OPEN_COUNT = 3;

// The id Claude's APIs use for a row: "chat:<uuid>" → "<uuid>".
const threadIdOf = (rowKey: string): string => rowKey.slice(rowKey.indexOf(":") + 1);

export const readRowStatus = (row: Element): ThreadStatus | null => {
  const found = new Set<ThreadStatus>();
  row.querySelectorAll(".status-dot[data-kind]").forEach((dot) => {
    const status = STATUS_DOT_KINDS[dot.getAttribute("data-kind") ?? ""];
    if (status) found.add(status);
  });
  // Dec 2026 layout: the state is on the row itself (data-state="running" /
  // "awaiting" / "ready" …), with a plain dot inside. Only Claude's rows count:
  // our own status line carries a data-state too.
  const stateRows = [...row.querySelectorAll("[data-row][data-state]")];
  if (row.matches("[data-row][data-state]")) stateRows.push(row);
  stateRows.forEach((el) => {
    const status = STATUS_DOT_KINDS[el.getAttribute("data-state") ?? ""];
    if (status) found.add(status);
  });
  if (row.querySelector("[data-unread-mark]")) found.add("unread");
  if (row.querySelector('[aria-busy="true"]')) found.add("working");
  return STATUS_PRIORITY.find((status) => found.has(status)) ?? null;
};

const isCurrentRow = (row: Element): boolean => {
  const main = row.querySelector(MAIN_BUTTON_SELECTOR);
  if (!main) return false;
  if (main.getAttribute("aria-current") === "page") return true;
  const href = main.getAttribute("href");
  return Boolean(href) && href === location.pathname;
};

// Rows arrive in display order. Pinned threads go to the Pinned section, live
// or not. Live threads (waiting on you, done but unseen, working) are cards;
// open ones without a status are slim rows — no cap on either. Threads settled
// by hand stay settled, and so does everything else.
// With `liftCurrent`, the thread you're on is lifted out of the settled ones
// so it can be seen; the caller only asks for that while its date group is
// folded, never while it's open, where the row would jump away from under the
// click that opened it. Only the first group label survives (it carries
// Claude's Search / Filter / View all buttons); later ones would split the
// re-sectioned list in odd places.
export const placeThreadRows = (rows: ThreadRowInfo[], liftCurrent = true): ThreadPlacement[] => {
  let seenLabel = false;
  return rows.map((row) => {
    if (row.hidden) return "hidden";
    if (row.label) {
      const placement = seenLabel ? "label-hidden" : "label";
      seenLabel = true;
      return placement;
    }
    if (row.pinned) return "pinned";
    if (row.settled) return "settled";
    if (row.status) return "live";
    if (row.open || (row.current && liftCurrent)) return "open";
    return "settled";
  });
};

export interface ThreadOrderEntry {
  createdAt?: number;
  updatedAt?: number;
  // Local activity — when we saw it start working or finish — which bumps a
  // thread up under "newest edited" even before Claude's list refetches.
  activityAt?: number;
}

// The time a thread sorts (and is dated) by: its creation, or its latest edit
// or activity.
export const threadSortTime = (entry: ThreadOrderEntry, sort: ThreadSort): number | undefined =>
  sort === "created"
    ? entry.createdAt
    : [entry.updatedAt, entry.activityAt].reduce<number | undefined>(
        (max, value) => (value === undefined ? max : max === undefined ? value : Math.max(max, value)),
        undefined,
      );

// Display order (as indices) for rows given in Claude's DOM order. Rows without
// a timestamp inherit the one above them in Claude's order, so they stay next
// to the neighbours Claude put them by; with no timestamps at all, Claude's
// order is kept as is.
export const threadDisplayOrder = (entries: ThreadOrderEntry[], sort: ThreadSort): number[] => {
  let inherited = Number.POSITIVE_INFINITY;
  const keys = entries.map((entry) => {
    const own = threadSortTime(entry, sort);
    if (own !== undefined) inherited = own;
    return own ?? inherited;
  });
  return entries.map((_, index) => index).sort((a, b) => keys[b] - keys[a] || a - b);
};

// The date header a settled thread files under, by local calendar day. A
// thread whose time isn't known yet goes under Older.
export const threadDateGroup = (at: number | undefined, now: number): ThreadGroup => {
  if (at === undefined || !Number.isFinite(at)) return "older";
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const daysBack = (days: number): number => {
    const day = new Date(midnight);
    day.setDate(day.getDate() - days);
    return day.getTime();
  };
  if (at >= midnight.getTime()) return "today";
  if (at >= daysBack(1)) return "yesterday";
  if (at >= daysBack(7)) return "week";
  if (at >= daysBack(30)) return "month";
  return "older";
};

const groupLabel = (group: ThreadGroup): string => {
  switch (group) {
    case "today":
      return t("threadGroupToday", "Today");
    case "yesterday":
      return t("threadGroupYesterday", "Yesterday");
    case "week":
      return t("threadGroupWeek", "Previous 7 days");
    case "month":
      return t("threadGroupMonth", "Previous 30 days");
    default:
      return t("threadGroupOlder", "Older");
  }
};

export const formatThreadAgo = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1_000));
  if (seconds < 60) return t("threadAgoSeconds", "$1s", seconds);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return t("threadAgoMinutes", "$1m", minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("threadAgoHours", "$1h", hours);
  const days = Math.floor(hours / 24);
  if (days < 7) return t("threadAgoDays", "$1d", days);
  return t("threadAgoWeeks", "$1w", Math.floor(days / 7));
};

// The status line of a card, or the right-hand side of a slim row: the live
// state, or how long ago the thread last changed.
export const threadWhenText = (
  status: ThreadStatus | null,
  activity: ThreadActivity | undefined,
  times: ThreadTimes | undefined,
  now: number,
): string => {
  switch (status) {
    case "working":
      return activity?.workingSince
        ? t("threadWorkingFor", "Working $1", formatThreadAgo(now - activity.workingSince))
        : t("threadStatusWorking", "Working");
    case "awaiting":
      return activity?.awaitingSince
        ? t("threadWaitingFor", "Waiting $1", formatThreadAgo(now - activity.awaitingSince))
        : t("threadStatusAwaiting", "Waiting");
    case "error":
      return t("threadStatusError", "Error");
    case "done":
      return activity?.doneAt
        ? t("threadDoneAgo", "Done $1", formatThreadAgo(now - activity.doneAt))
        : t("threadStatusDone", "Done");
    case "unread":
      return t("threadStatusUnread", "Unread");
    default:
      return times?.updatedAt ? formatThreadAgo(now - times.updatedAt) : "";
  }
};

// ── State ────────────────────────────────────────────────────────────────────

let enabled = false;
let sort: ThreadSort = "edited";
let autoSettle: ThreadAutoSettle = "1d";
let lightTheme = false;
// Date headers opened or closed by hand, for the life of the tab. A header not
// in here is open if it's the newest one with threads in it (`newestGroup`, as
// of the last pass), closed otherwise.
const groupOpen = new Map<ThreadGroup, boolean>();
let newestGroup: ThreadGroup | null = null;
// "Show all" on the Pinned section; remembered for the life of the tab.
let pinnedAll = false;
let isActive: () => boolean = () => true;
let sidebarObserver: MutationObserver | null = null;
let documentObserver: MutationObserver | null = null;
let observedSidebar: Element | null = null;
let attachFrame: number | undefined;
let clockTimer: number | undefined;
let claudeSearchBar: HTMLElement | null = null;
// The sidebar's painted background, for the date headers that stick over the
// list. Read lazily, again after a theme change or a new sidebar.
let sidebarBackground: string | null = null;
let sortMenuOpen = false;
// When no bar was found, the scan (every button in the aside) is skipped for a
// few seconds rather than repeated on every sidebar mutation.
let searchScanAt = 0;
const SEARCH_RESCAN_MS = 3_000;

// The thread just settled by hand, while its Undo toast is up: what it takes to
// put it back (the done mark settling cleared), and when the toast goes.
interface UndoState {
  key: string;
  settledAt: number;
  activity?: ThreadActivity;
}
let undo: UndoState | null = null;
let undoTimer: number | undefined;


// Thread id → created / updated times, fed by the page probe from Claude's own
// list responses. Memory only.
const threadTimes = new Map<string, ThreadTimes>();
// Row key → working / done timestamps, mirrored to chrome.storage.local.
let activity: Record<string, ThreadActivity> = {};
// The live state this tab's own sidebar last showed for each row. The shared
// marks are only written when that local state changes: rewriting them to match
// this tab whenever two sidebars briefly disagree (working here, waiting or idle
// there) had each tab overwrite the other's entry in session storage, back and
// forth, until they caught up.
const localStatus = new Map<string, "working" | "awaiting">();
// Where each thread sits, mirrored to chrome.storage.local. Every thread counts
// as settled as of `viewSince` (when the view was turned on); `opened` holds
// row key → when it opened, `settled` row key → when it was settled by hand. A
// key is in one of the two at most. Nothing opens until they've loaded, so a
// page load can't open threads against a made-up baseline.
let viewSince: number | undefined;
let opened: Record<string, number> = {};
let settled: Record<string, number> = {};
// Lists ("chat", "code") whose latest threads have been opened already.
let seededLists: string[] = [];
// Seeding opens threads once per list for good, so it needs storage to record it.
let canSeed = false;
let placesLoaded = false;
let placesLoad = 0;
let startedAt = 0;

const extensionAlive = (): boolean => typeof chrome !== "undefined" && Boolean(chrome.runtime?.id);

const localArea = (): chrome.storage.StorageArea | null =>
  extensionAlive() && chrome.storage?.local ? chrome.storage.local : null;

// This tab's changes not yet confirmed in storage: row key → entry, or
// null for a removal. They go to the worker as a patch (it's the only writer, so
// writes from several tabs can't overwrite each other); one that fails stays
// pending and is retried on the next pass.
const pendingActivity = new Map<string, ThreadActivity | null>();
let activityWriting = false;
// Activity isn't tracked until the shared marks have loaded: a row already
// working at page load would otherwise get a fresh workingSince that, as this
// tab's change, wins over the stored one and restarts its "Working" time.
let activityLoaded = false;

// Resolves whether the worker applied the message.
const sendToWorker = (message: Record<string, unknown>): Promise<boolean> =>
  new Promise((resolve) => {
    if (!extensionAlive()) {
      resolve(false);
      return;
    }
    try {
      chrome.runtime.sendMessage(message, (response?: { ok?: boolean }) => {
        // Reading lastError marks a failed send as handled; the extension can
        // have been unloaded by the time the reply comes back.
        if (extensionAlive()) void chrome.runtime.lastError;
        resolve(response?.ok === true);
      });
    } catch {
      resolve(false);
    }
  });

const setActivity = (key: string, entry: ThreadActivity | undefined): void => {
  if (entry) activity[key] = entry;
  else delete activity[key];
  pendingActivity.set(key, entry ?? null);
};

const withPendingActivity = (stored: Record<string, ThreadActivity>): Record<string, ThreadActivity> => {
  const merged = { ...stored };
  pendingActivity.forEach((entry, key) => {
    if (entry) merged[key] = entry;
    else delete merged[key];
  });
  return sanitizeActivity(merged);
};

const saveActivity = (): void => {
  if (activityWriting || pendingActivity.size === 0 || !extensionAlive()) return;
  activityWriting = true;
  const writing = new Map(pendingActivity);
  void sendToWorker({ type: MESSAGE_TYPES.threadActivityPatch, patch: Object.fromEntries(writing) }).then((ok) => {
    activityWriting = false;
    if (!ok) return;
    writing.forEach((entry, key) => {
      if (pendingActivity.get(key) === entry) pendingActivity.delete(key);
    });
    // Changes made while this write was in flight go out now.
    saveActivity();
  });
};

const loadActivity = (): void => {
  const area = localArea();
  if (!area) {
    // Nothing shared to wait for: track in memory only.
    activityLoaded = true;
    return;
  }
  void area
    .get(STORAGE_KEYS.threadActivity)
    .then((data) => {
      activity = withPendingActivity(sanitizeActivity(data[STORAGE_KEYS.threadActivity]));
    })
    .catch(() => undefined)
    .finally(() => {
      activityLoaded = true;
      if (enabled) applyThreadSidebar();
    });
};

// Placement changes count up; the worker has confirmed everything up to
// placesSaved. Anything newer (a write that failed, or one made while another
// was in flight) is resent on the next pass, as the whole current state: the
// worker merges newest-time-per-key, so resending is harmless.
let placesVersion = 0;
let placesSaved = 0;
let placesWriting = false;

// The worker merges these into what's stored (newest time per key), one tab at
// a time, so a settle or open from another tab this one hasn't adopted yet
// survives. Its storage event brings the merged result back here.
const currentPlaces = (): ThreadPlaces => sanitizePlaces({ since: viewSince, open: opened, settled, seeded: seededLists });

const savePlaces = (): void => {
  const places = currentPlaces();
  opened = places.open;
  settled = places.settled;
  placesVersion += 1;
  flushPlaces();
};

const flushPlaces = (): void => {
  if (placesWriting || placesSaved >= placesVersion || !placesLoaded || !enabled) return;
  placesWriting = true;
  const version = placesVersion;
  const places = currentPlaces();
  void sendToWorker({ type: MESSAGE_TYPES.threadPlacesPatch, places }).then((ok) => {
    placesWriting = false;
    if (!ok) return;
    placesSaved = Math.max(placesSaved, version);
    flushPlaces();
  });
};

const adoptPlaces = (places: ThreadPlaces): void => {
  viewSince = places.since ?? startedAt;
  opened = places.open;
  settled = places.settled;
  // Places stored before lists were seeded already had the chat list in use.
  seededLists = places.seeded ?? (places.since === undefined ? [] : ["chat"]);
  placesLoaded = true;
};

// A view turned on for the first time (or again after being off) has nothing
// stored, and starts its baseline at the moment it was turned on.
const loadPlaces = (): void => {
  const area = localArea();
  const load = ++placesLoad;
  if (!area) {
    canSeed = false;
    adoptPlaces({ open: {}, settled: {} });
    return;
  }
  void area
    .get(STORAGE_KEYS.threadPlaces)
    .then((data) => {
      if (load !== placesLoad || !enabled) return;
      const stored = sanitizePlaces(data[STORAGE_KEYS.threadPlaces]);
      canSeed = true;
      adoptPlaces(stored);
      if (stored.since === undefined) savePlaces();
      applyThreadSidebar();
    })
    .catch(() => {
      if (load === placesLoad && !placesLoaded) {
        canSeed = false;
        adoptPlaces({ open: {}, settled: {} });
        applyThreadSidebar();
      }
    });
};

const forgetPlaces = (): void => {
  placesLoad += 1;
  placesLoaded = false;
  // Nothing unsaved survives the view being turned off.
  placesSaved = placesVersion;
  viewSince = undefined;
  opened = {};
  settled = {};
  seededLists = [];
  // Activity isn't tracked while the view is off, so its marks go too.
  activity = {};
  localStatus.clear();
  pendingActivity.clear();
  activityLoaded = false;
  // Through the worker's queue, after any patch already sent; without one, here.
  void sendToWorker({ type: MESSAGE_TYPES.threadPlacesForget }).then((ok) => {
    if (!ok) void localArea()?.remove([STORAGE_KEYS.threadPlaces, STORAGE_KEYS.threadActivity]).catch(() => undefined);
  });
};

// Both shared stores: done marks from other claude.ai tabs, and threads opened
// or settled in another tab.
const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
  if (area !== "local") return;
  if (changes[STORAGE_KEYS.threadActivity]) {
    activity = withPendingActivity(sanitizeActivity(changes[STORAGE_KEYS.threadActivity].newValue));
    applyThreadSidebar();
  }
  if (changes[STORAGE_KEYS.threadPlaces] && placesLoaded) {
    // Gone means another tab turned the view off; this one is about to follow.
    const next = changes[STORAGE_KEYS.threadPlaces].newValue;
    if (next === undefined) adoptPlaces({ since: Date.now(), open: {}, settled: {} });
    // A change of ours the worker hasn't confirmed yet must survive the other
    // tab's update, or the retry would resend that instead.
    else if (placesSaved < placesVersion) adoptPlaces(mergePlaces(next, currentPlaces()));
    else adoptPlaces(sanitizePlaces(next));
    applyThreadSidebar();
  }
};

const THREAD_ID_PATTERN =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-z]{2,12}_[A-Za-z0-9]{8,64})$/;

const saneTime = (value: unknown, now: number): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 1_500_000_000_000 && value < now + 86_400_000
    ? value
    : undefined;

// Page probe → thread times. Registered at import so the sidebar's first list
// fetch, which lands before settings load, isn't missed.
export const handleThreadTimesMessage = (event: MessageEvent): void => {
  if (event.source !== window) return;
  const data = event.data as { type?: unknown; items?: unknown } | undefined;
  if (!data || data.type !== MESSAGE_TYPES.threadTimes || !Array.isArray(data.items)) return;
  const now = Date.now();
  let changed = false;
  for (const item of data.items.slice(0, 500)) {
    if (!item || typeof item !== "object") continue;
    const { id, createdAt, updatedAt } = item as { id?: unknown; createdAt?: unknown; updatedAt?: unknown };
    if (typeof id !== "string" || !THREAD_ID_PATTERN.test(id)) continue;
    const previous = threadTimes.get(id);
    const next: ThreadTimes = {
      createdAt: saneTime(createdAt, now) ?? previous?.createdAt,
      updatedAt: Math.max(saneTime(updatedAt, now) ?? 0, previous?.updatedAt ?? 0) || undefined,
    };
    if (next.createdAt !== previous?.createdAt || next.updatedAt !== previous?.updatedAt) {
      threadTimes.delete(id);
      threadTimes.set(id, next);
      changed = true;
    }
  }
  while (threadTimes.size > MAX_THREAD_TIMES) {
    const oldest = threadTimes.keys().next().value;
    if (oldest === undefined) break;
    threadTimes.delete(oldest);
  }
  if (changed) applyThreadSidebar();
};

if (typeof window !== "undefined") {
  window.addEventListener("message", handleThreadTimesMessage);
}

// ── DOM helpers ──────────────────────────────────────────────────────────────

const setAttr = (el: Element, name: string, value: string | null): void => {
  if (value === null) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) {
    el.setAttribute(name, value);
  }
};

const setText = (el: Element, text: string): void => {
  if (el.textContent !== text) el.textContent = text;
};

// The only style this module writes on Claude's nodes. Removing it drops the
// attribute again when nothing else is left, so turning off restores the DOM.
const setOrder = (el: HTMLElement, order: number | null): void => {
  const value = order === null ? "" : String(order);
  if (el.style.order === value) return;
  if (order === null) {
    el.style.removeProperty("order");
    if (!el.getAttribute("style")) el.removeAttribute("style");
  } else {
    el.style.order = value;
  }
};

const rowKeyOf = (row: Element): string =>
  row.getAttribute("data-row-key") ?? row.getAttribute("data-select-row-key") ?? "";

// Rows nested inside another row (a cowork session's children) travel with
// their parent rather than being sectioned on their own.
const topLevelRows = (container: Element): HTMLElement[] =>
  [...container.querySelectorAll<HTMLElement>(ROW_SELECTOR)].filter((row) => {
    const parentRow = row.parentElement?.closest(ROW_SELECTOR);
    return !parentRow || !container.contains(parentRow);
  });

// Pinned and recent rows live in separate containers, but every wrapper above
// the recents list is display:contents, so its nearest real box — the sidebar's
// scroll column — holds both. That column becomes the flex container `order`
// sections the threads in. The walk only climbs above the recents list, never
// through boxes this module flattens itself, so it lands on the same element
// on every pass.
const flexRootOf = (recents: Element): Element => {
  let el = recents.parentElement;
  while (el && el !== document.body && getComputedStyle(el).display === "contents") el = el.parentElement;
  return el && el !== document.body ? el : recents;
};

// Claude keeps the chat list and the Code session list in the sidebar at once,
// each under its own mode wrapper, and hides the other mode's with an inline
// display:none. The list to work on is the one on screen.
const isDisplayed = (el: Element): boolean => {
  for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
    if (getComputedStyle(node).display === "none") return false;
  }
  return true;
};

const shownList = (selector: string): Element | null => {
  const lists = document.querySelectorAll(selector);
  for (const list of lists) if (isDisplayed(list)) return list;
  return lists[0] ?? null;
};

// "code" for the Code session list, "chat" for the chat list.
const listIdOf = (recents: Element): string =>
  recents.closest("[data-kind]")?.getAttribute("data-kind") === "code" ? "code" : "chat";

// Which mode the sidebar is in: the checked Chat / Code switch where the
// layout has one, else whichever list is on screen.
const inCodeMode = (): boolean => {
  const tab = document.querySelector('[data-testid="mode-tab"][data-checked]');
  if (tab) return tab.getAttribute("data-mode") === "code";
  const recents = shownList(RECENTS_SELECTOR);
  return recents !== null && listIdOf(recents) === "code";
};

// The first time the view shows a list, its latest few threads open as cards
// (as read), so it doesn't start out empty. Claude lists them newest first.
const seedList = (listId: string, rows: HTMLElement[], infos: ThreadRowInfo[], now: number): boolean => {
  if (!canSeed || !placesLoaded || seededLists.includes(listId)) return false;
  const candidates = rows
    .map((row, index) => ({ key: rowKeyOf(row), info: infos[index] }))
    .filter(({ key, info }) => !info.label && !info.hidden && !info.pinned && ROW_KEY_PATTERN.test(key));
  // Claude hasn't loaded this list yet.
  if (candidates.length === 0) return false;
  for (const { key } of candidates.slice(0, SEED_OPEN_COUNT)) {
    if (opened[key] === undefined && settled[key] === undefined) opened[key] = now;
  }
  seededLists = [...seededLists, listId];
  return true;
};

const orderBaseOf = (placement: ThreadPlacement, status: ThreadStatus | null): number | undefined =>
  placement === "live" && status ? LIVE_ORDER_BASE[status] : ORDER_BASE[placement as keyof typeof ORDER_BASE];

const readRowInfos = (
  pinnedRows: HTMLElement[],
  recentRows: HTMLElement[],
  projectRows: HTMLElement[],
): ThreadRowInfo[] => {
  // Projects (and the section holding them) aren't threads: their own rows join
  // the Pinned section on their own, and the chats listed under them come in as
  // threads.
  const pinned = pinnedRows.map((row): ThreadRowInfo => {
    const key = row.getAttribute("data-row-key") ?? "";
    const hidden = isProjectKey(key) || key.startsWith("section:");
    return { label: false, pinned: !hidden, hidden, status: hidden ? null : readRowStatus(row), current: isCurrentRow(row) };
  });
  let inUnreadGroup = false;
  const recent = recentRows.map((row): ThreadRowInfo => {
    const key = row.getAttribute("data-row-key") ?? "";
    if (key.startsWith("label:")) {
      inUnreadGroup = key === UNREAD_GROUP_KEY;
      return { label: true, status: null, current: false };
    }
    const status = readRowStatus(row) ?? (inUnreadGroup ? "unread" : null);
    return { label: false, status, current: isCurrentRow(row) };
  });
  const project = projectRows.map(
    (row): ThreadRowInfo => ({ label: false, status: readRowStatus(row), current: isCurrentRow(row) }),
  );
  return [...pinned, ...recent, ...project];
};

// A project's own row, without the chats listed under it: the outermost box
// around its row that holds nothing else. Collapsed, that's just below the
// project's wrapper; expanded, it's the row beside the list of chats.
const projectHeadOf = (project: HTMLElement): HTMLElement | null => {
  const main = project.querySelector<HTMLElement>(MAIN_BUTTON_SELECTOR);
  const box = main?.closest<HTMLElement>("[data-row]");
  let head = box && project.contains(box) && box !== project ? box : main;
  if (!head) return null;
  while (head.parentElement && head.parentElement !== project && head.parentElement.childElementCount === 1) {
    head = head.parentElement;
  }
  return head;
};

const svg = (body: string, size = 16, stroke = 1.75): string =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const ICONS = {
  caret: '<polyline points="6 9 12 15 18 9"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><line x1="20" y1="20" x2="16" y2="16"/>',
  sort: '<line x1="4" y1="7" x2="20" y2="7"/><line x1="7" y1="12" x2="17" y2="12"/><line x1="10" y1="17" x2="14" y2="17"/>',
  compose: '<path d="M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/><path d="M17.5 3.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z"/>',
  check: '<polyline points="5 12.5 10 17 19 7.5"/>',
  alert: '<circle cx="12" cy="12" r="8.5"/><line x1="12" y1="8" x2="12" y2="12.5"/><line x1="12" y1="16" x2="12" y2="16"/>',
  dot: '<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>',
  spinner: '<circle cx="12" cy="12" r="8.5" stroke-dasharray="3.2 3.2"/>',
} as const;

const STATUS_ICONS: Record<ThreadStatus, string> = {
  working: ICONS.spinner,
  awaiting: ICONS.spinner,
  error: ICONS.alert,
  done: ICONS.check,
  unread: ICONS.dot,
};

// ── Our nodes ────────────────────────────────────────────────────────────────

const buildButton = (id: string | null, className: string, onClick: () => void): HTMLButtonElement => {
  const button = document.createElement("button");
  button.type = "button";
  if (id) button.id = id;
  button.className = className;
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    onClick();
  });
  return button;
};

const isMac = (): boolean => /Mac|iPhone|iPad|iPod/.test(navigator.platform) || /Mac OS X/.test(navigator.userAgent);

const isShown = (el: Element): boolean => el.getClientRects().length > 0;

// Claude's own search, from our Search row: its search button in the Threads
// heading where that layout has one; else its top search bar, which this view
// hides in favour of our row; else the shortcut both advertise (Claude's
// keydown handler doesn't check isTrusted — the route the settings panel uses).
const openClaudeSearch = (): void => {
  const scope = document.querySelector(SIDEBAR_SELECTOR)?.closest("aside") ?? document;
  const headingButton = scope.querySelector<HTMLElement>(
    `${GROUP_LABEL_SELECTOR} [aria-keyshortcuts$="+k" i], ${GROUP_LABEL_SELECTOR} [aria-label="Search"]`,
  );
  if (headingButton && isShown(headingButton)) {
    headingButton.click();
    return;
  }
  const searchRow = scope.querySelector<HTMLElement>(SEARCH_ROW_SELECTOR);
  if (searchRow) {
    searchRow.click();
    return;
  }
  const barTrigger = claudeSearchBar?.isConnected
    ? claudeSearchBar.matches('button, [role="button"]')
      ? claudeSearchBar
      : claudeSearchBar.querySelector<HTMLElement>('button, [role="button"]')
    : null;
  if (barTrigger) {
    barTrigger.click();
    return;
  }
  const mac = isMac();
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "k",
      code: "KeyK",
      keyCode: 75,
      which: 75,
      shiftKey: true,
      metaKey: mac,
      ctrlKey: !mac,
      bubbles: true,
      cancelable: true,
    }),
  );
};

// Claude's New row is hidden in this view; its link still does the navigating
// so it stays an in-app route change rather than a page load.
const startNewChat = (): void => {
  const link = document.querySelector<HTMLElement>(NEW_LINK_SELECTOR);
  if (link) link.click();
  else location.assign("/new");
};

const sortOptions = (): { value: ThreadSort; label: string }[] => [
  { value: "edited", label: t("threadSortEdited", "Newest edited") },
  { value: "created", label: t("threadSortCreated", "Newest created") },
];

const sortItems = (menu: Element): HTMLElement[] => [...menu.querySelectorAll<HTMLElement>("[role=menuitemradio]")];

const closeSortMenu = (focusButton = false): void => {
  if (!sortMenuOpen) return;
  sortMenuOpen = false;
  document.removeEventListener("pointerdown", onSortMenuOutside, true);
  const menu = document.querySelector<HTMLElement>(`#${TOP_ROW_ID} .cub-thread-menu`);
  if (menu) menu.hidden = true;
  const button = document.querySelector<HTMLElement>(`#${TOP_ROW_ID} .cub-thread-sort-btn`);
  button?.setAttribute("aria-expanded", "false");
  if (focusButton) button?.focus();
};

const onSortMenuOutside = (event: PointerEvent): void => {
  const wrap = document.querySelector(`#${TOP_ROW_ID} .cub-thread-sort`);
  if (wrap && event.target instanceof Node && wrap.contains(event.target)) return;
  closeSortMenu();
};

const openSortMenu = (): void => {
  const menu = document.querySelector<HTMLElement>(`#${TOP_ROW_ID} .cub-thread-menu`);
  if (!menu) return;
  sortMenuOpen = true;
  menu.hidden = false;
  document.querySelector(`#${TOP_ROW_ID} .cub-thread-sort-btn`)?.setAttribute("aria-expanded", "true");
  document.addEventListener("pointerdown", onSortMenuOutside, true);
  (sortItems(menu).find((item) => item.getAttribute("aria-checked") === "true") ?? sortItems(menu)[0])?.focus();
};

const chooseSort = (next: ThreadSort): void => {
  closeSortMenu(true);
  if (next === sort) return;
  sort = next;
  applyThreadSidebar();
  void updateSettings({ threadSidebarSort: next }).catch(() => undefined);
};

// Sort picker: an icon button with a small menu of our own, so it matches the
// sidebar instead of opening the OS menu.
const buildSortPicker = (): HTMLElement => {
  const wrap = document.createElement("span");
  wrap.className = "cub-thread-sort";
  const button = buildButton(null, "cub-thread-icon-btn cub-thread-sort-btn", () =>
    sortMenuOpen ? closeSortMenu(true) : openSortMenu(),
  );
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  button.innerHTML = svg(ICONS.sort);
  const menu = document.createElement("div");
  menu.className = "cub-thread-menu";
  menu.setAttribute("role", "menu");
  menu.hidden = true;
  wrap.append(button, menu);
  wrap.addEventListener("keydown", (event) => {
    if (!sortMenuOpen) return;
    const items = sortItems(menu);
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") {
      // Ours to handle; Claude would otherwise act on it too.
      event.preventDefault();
      event.stopPropagation();
      closeSortMenu(true);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      items[(index + step + items.length) % items.length]?.focus();
    } else if (event.key === "Tab") {
      closeSortMenu();
    }
  });
  return wrap;
};

const syncSortPicker = (wrap: Element): void => {
  const menu = wrap.querySelector(".cub-thread-menu");
  if (!menu) return;
  const options = sortOptions();
  if (sortItems(menu).length !== options.length) {
    menu.replaceChildren(
      ...options.map(({ value }) => {
        const item = buildButton(null, "cub-thread-menu-item", () => chooseSort(value));
        item.setAttribute("role", "menuitemradio");
        item.dataset.value = value;
        item.innerHTML = `<span class="cub-thread-menu-label"></span>${svg(ICONS.check, 14, 2.5)}`;
        return item;
      }),
    );
  }
  sortItems(menu).forEach((item, index) => {
    const label = item.querySelector(".cub-thread-menu-label");
    if (label) setText(label, options[index].label);
    setAttr(item, "aria-checked", options[index].value === sort ? "true" : "false");
  });
  const button = wrap.querySelector(".cub-thread-sort-btn");
  if (button) {
    const label = t("threadSort", "Sort threads");
    setAttr(button, "aria-label", label);
    setAttr(button, "title", label);
  }
};

// Search, sort and new chat at the top, as in T3.
const buildTopRow = (): HTMLElement => {
  const row = document.createElement("div");
  row.id = TOP_ROW_ID;
  const search = buildButton(null, "cub-thread-search", openClaudeSearch);
  search.innerHTML = `${svg(ICONS.search, 17)}<span class="cub-thread-search-label"></span>`;
  const actions = document.createElement("div");
  actions.id = TOP_ACTIONS_ID;
  const newButton = buildButton(null, "cub-thread-icon-btn cub-thread-new", startNewChat);
  newButton.innerHTML = svg(ICONS.compose);
  actions.append(buildSortPicker(), newButton);
  row.append(search, actions);
  return row;
};

const syncTopRowContent = (row: Element): void => {
  const searchLabel = row.querySelector(".cub-thread-search-label");
  if (searchLabel) setText(searchLabel, t("threadSearch", "Search"));
  const search = row.querySelector(".cub-thread-search");
  if (search) setAttr(search, "aria-label", t("threadSearch", "Search"));
  const sortPicker = row.querySelector(".cub-thread-sort");
  if (sortPicker) syncSortPicker(sortPicker);
  const newButton = row.querySelector(".cub-thread-new");
  if (newButton) {
    const label = t("threadNewChat", "New chat");
    setAttr(newButton, "aria-label", label);
    setAttr(newButton, "title", label);
  }
};

// Claude's own top search bar, in layouts that have one: a *visible*, bar-wide
// control matched by the Ctrl/⌘+Shift+K shortcut it advertises or its
// "Search" label (the icon-only search in the Threads heading and any hidden
// variant for other layouts don't count). Climbs to the outermost wrapper that
// is just the bar, so hiding it leaves no gap. A bar with a text field in it
// filters in place, so it's left alone rather than hidden.
const findClaudeSearchBar = (scope: Element, sidebar: Element): HTMLElement | null => {
  if (claudeSearchBar?.isConnected) return claudeSearchBar;
  claudeSearchBar = null;
  const now = Date.now();
  if (now - searchScanAt < SEARCH_RESCAN_MS) return null;
  searchScanAt = now;
  const scopeWidth = scope.getBoundingClientRect().width;
  const candidates = scope.querySelectorAll<HTMLElement>('[aria-keyshortcuts], [role="search"], button, [role="button"]');
  for (const el of candidates) {
    if (el.hasAttribute("data-cds-icon-only") || el.hasAttribute("data-row-main-button")) continue;
    if (el.closest(`${GROUP_LABEL_SELECTOR}, ${RECENTS_SELECTOR}, ${PINNED_SELECTOR}, ${NAV_ROWS_SELECTOR}, ${OWN_NODE_SELECTOR}`)) {
      continue;
    }
    const shortcut = el.getAttribute("aria-keyshortcuts") ?? "";
    const label = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
    if (!/shift\+k$/i.test(shortcut) && !/^search\b/i.test(label)) continue;
    if (!isShown(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < Math.max(120, scopeWidth * 0.45)) continue;
    if (el.querySelector('input, textarea, [contenteditable="true"], [role="searchbox"]')) continue;
    let bar: HTMLElement = el;
    for (let parent = bar.parentElement; parent; parent = bar.parentElement) {
      if (parent === sidebar || parent === scope || parent.childElementCount !== 1) break;
      const parentRect = parent.getBoundingClientRect();
      if (parentRect.width > rect.width + 24 || parentRect.height > rect.height + 20) break;
      bar = parent;
    }
    claudeSearchBar = bar;
    return bar;
  }
  return null;
};

// Our row takes the place of Claude's top search bar when the layout has one,
// otherwise of Claude's New row. Claude's New, search bar and Search row are
// all hidden: our row drives them.
const syncTopRow = (scope: Element, sidebar: Element): void => {
  const newLink = scope.querySelector<HTMLElement>(NEW_LINK_SELECTOR);
  if (newLink) setAttr(newLink, HIDDEN_ATTR, "");
  const searchRow = scope.querySelector<HTMLElement>(SEARCH_ROW_SELECTOR);
  if (searchRow) setAttr(searchRow, HIDDEN_ATTR, "");
  const bar = findClaudeSearchBar(scope, sidebar);

  let row = document.getElementById(TOP_ROW_ID);
  if (bar?.parentElement) {
    setAttr(bar, HIDDEN_ATTR, "");
    if (!row || row.nextElementSibling !== bar) {
      row ??= buildTopRow();
      bar.before(row);
    }
  } else {
    // From the link's parent: the link itself is .shrink-0 in newer markup, and
    // the row must never end up inside the (hidden) link.
    const host = newLink?.parentElement?.closest(".shrink-0") ?? newLink?.parentElement ?? sidebar.firstElementChild;
    if (!host) return;
    if (!row || row.parentElement !== host) {
      row ??= buildTopRow();
      host.insertBefore(row, host.firstChild);
    }
  }
  syncTopRowContent(row);
};

const scrollParentOf = (el: Element): HTMLElement | null => {
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (/^(auto|scroll|overlay)$/.test(overflowY) && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
};

// ── Date headers ─────────────────────────────────────────────────────────────

const isGroupOpen = (group: ThreadGroup): boolean => groupOpen.get(group) ?? group === newestGroup;

const buildGroupHeader = (group: ThreadGroup): HTMLButtonElement => {
  const header = buildButton(`${GROUP_ID_PREFIX}${group}`, GROUP_CLASS, () => {
    const open = !isGroupOpen(group);
    groupOpen.set(group, open);
    applyThreadSidebar();
    if (open) revealGroup(header, group);
  });
  header.dataset.group = group;
  header.innerHTML =
    '<span class="cub-thread-group-label"></span><span class="cub-thread-group-count"></span>' +
    `<span class="cub-thread-group-rule" aria-hidden="true"></span>${svg(ICONS.caret, 12, 2.25).replace("<svg", '<svg class="cub-thread-caret"')}`;
  return header;
};

// A header opened near the bottom of a long list would leave its rows out of
// sight below it: scroll it up to the top of the column, where it sticks.
const revealGroup = (header: HTMLElement, group: ThreadGroup): void => {
  const base = groupOrderBase(group);
  let first: HTMLElement | null = null;
  for (const row of document.querySelectorAll<HTMLElement>(`[${ROW_ATTR}="settled"]`)) {
    const order = Number(row.style.order);
    if (order <= base || order >= base + 1_000_000) continue;
    if (!first || order < Number(first.style.order)) first = row;
  }
  const scroller = scrollParentOf(header);
  if (!first || !scroller) return;
  const view = scroller.getBoundingClientRect();
  const row = first.getBoundingClientRect();
  if (row.bottom <= view.bottom) return;
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  scroller.scrollBy?.({
    top: row.top - view.top - header.offsetHeight - ROW_GAP_PX,
    behavior: reduceMotion ? "auto" : "smooth",
  });
};

// Our own nodes are the only ones this module adds outside a row. Any copy
// outside its host — left behind when Claude re-rendered the host — is
// dropped, then the host gets one if it needs it.
const ensureNode = <T extends HTMLElement>(id: string, host: Element | null, wanted: boolean, build: () => T): T | null => {
  document.querySelectorAll(`#${id}`).forEach((el) => {
    if (!wanted || el.parentElement !== host) el.remove();
  });
  if (!wanted || !host) return null;
  let node = host.querySelector<T>(`:scope > #${id}`);
  if (!node) {
    node = build();
    host.appendChild(node);
  }
  return node;
};

// One header per date group with settled threads in it, in the recents list
// (flattened, so the headers are flex items of the scroll column too). Opaque,
// in the sidebar's own colour, since rows scroll under them while they stick.
const syncGroupHeaders = (recents: Element, counts: Map<ThreadGroup, number>): void => {
  // Read on every pass: read once, a value taken while the sidebar was still
  // fading in (or peeking over the page) stuck as a lighter band.
  sidebarBackground = paintedBackground(recents);
  let previous: Element | null = null;
  for (const group of THREAD_GROUPS) {
    const count = counts.get(group) ?? 0;
    const header = ensureNode(`${GROUP_ID_PREFIX}${group}`, recents, count > 0, () => buildGroupHeader(group));
    if (!header) continue;
    // Kept in date order in the DOM too, so Tab reaches them top to bottom.
    if (previous && header.compareDocumentPosition(previous) & Node.DOCUMENT_POSITION_FOLLOWING) {
      previous.after(header);
    }
    previous = header;
    const label = header.querySelector(".cub-thread-group-label");
    if (label) setText(label, groupLabel(group));
    const countEl = header.querySelector(".cub-thread-group-count");
    if (countEl) setText(countEl, String(count));
    setAttr(header, "aria-expanded", isGroupOpen(group) ? "true" : "false");
    const order = String(groupOrderBase(group));
    if (header.style.order !== order) header.style.order = order;
    if (header.style.getPropertyValue("--cub-thread-bar-bg") !== sidebarBackground) {
      if (sidebarBackground) header.style.setProperty("--cub-thread-bar-bg", sidebarBackground);
      else header.style.removeProperty("--cub-thread-bar-bg");
    }
  }
};

// Alpha of a computed colour: rgb() / rgba() or a modern "… / a" form.
const colorAlpha = (color: string): number => {
  if (!color || color === "transparent") return 0;
  const slash = /\/\s*([\d.]+)(%?)\s*\)$/.exec(color);
  if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1);
  const rgba = /^rgba\((?:[^,]+,){3}\s*([\d.]+)\s*\)$/.exec(color);
  return rgba ? Number(rgba[1]) : 1;
};

// What the sidebar paints behind its rows, as a background value: each
// translucent layer up to the first opaque one, so a date header can cover the
// rows scrolling under it with exactly the colour around it.
const paintedBackground = (from: Element): string => {
  const layers: string[] = [];
  for (let el: Element | null = from; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    const alpha = colorAlpha(style.backgroundColor);
    if (alpha <= 0 || style.display === "contents") continue;
    layers.push(style.backgroundColor);
    if (alpha >= 1) break;
  }
  if (!layers.length) return "";
  // Translucent layers stack as flat gradients over the opaque base (or over
  // the menu surface if nothing up the tree was opaque).
  const base = colorAlpha(layers[layers.length - 1]) >= 1 ? (layers.pop() as string) : "var(--cub-thread-menu-bg)";
  return [...layers.map((color) => `linear-gradient(${color}, ${color})`), base].join(", ");
};

// ── Pinned section ───────────────────────────────────────────────────────────

const buildPinnedMore = (): HTMLButtonElement => {
  const button = buildButton(PINNED_MORE_ID, "", () => {
    pinnedAll = !pinnedAll;
    applyThreadSidebar();
  });
  button.innerHTML = `<span class="cub-thread-pinned-more-label"></span>${svg(ICONS.caret, 12, 2.25).replace("<svg", '<svg class="cub-thread-caret"')}`;
  return button;
};

const syncPinnedMore = (pinned: Element | null, total: number): void => {
  const button = ensureNode(PINNED_MORE_ID, pinned, total > PINNED_LIMIT, buildPinnedMore);
  if (!button) return;
  const label = button.querySelector(".cub-thread-pinned-more-label");
  if (label) setText(label, pinnedAll ? t("threadShowLess", "Show less") : t("threadShowAll", "Show all ($1)", total));
  setAttr(button, "aria-expanded", pinnedAll ? "true" : "false");
};

// ── Nav strip ────────────────────────────────────────────────────────────────

// Projects, Artifacts, Scheduled, Design, Customize and More become one row of
// icons under the top row. Their labels stay in the DOM (visually hidden, so
// they still name the links) and come back as a tooltip on hover. A status dot
// Claude shows on one of them stays, on the icon's corner.
const navItemsOf = (sidebar: Element): HTMLElement[] => {
  const items = new Set<HTMLElement>();
  sidebar.querySelectorAll<HTMLElement>("[data-nav-item]").forEach((el) => {
    if (el.closest(OWN_NODE_SELECTOR)) return;
    items.add(el.closest<HTMLElement>("[data-row]") ?? el);
  });
  if (items.size === 0) {
    sidebar.querySelectorAll<HTMLElement>(`${NAV_ROWS_SELECTOR} [data-row]`).forEach((el) => items.add(el));
  }
  return [...items];
};

// The boxes laid out by a container: its children, looking through
// display:contents wrappers.
const laidOutChildren = (container: Element): Element[] =>
  [...container.children].flatMap((child) =>
    getComputedStyle(child).display === "contents" ? laidOutChildren(child) : [child],
  );

const syncNavStrip = (sidebar: Element): void => {
  const items = navItemsOf(sidebar);
  const nav = items[0]?.parentElement ?? null;
  document.querySelectorAll(`[${NAV_ATTR}]`).forEach((el) => {
    if (el !== nav) el.removeAttribute(NAV_ATTR);
  });
  const lines = new Set<Element>();
  if (nav) {
    setAttr(nav, NAV_ATTR, "strip");
    const inStrip = new Set<Element>(items.filter((item) => item.parentElement === nav));
    for (const child of laidOutChildren(nav)) if (!inStrip.has(child)) lines.add(child);
  }
  document.querySelectorAll(`[${LINE_ATTR}]`).forEach((el) => {
    if (!lines.has(el)) el.removeAttribute(LINE_ATTR);
  });
  lines.forEach((el) => setAttr(el, LINE_ATTR, ""));
  items.forEach((item) => {
    const main = item.matches(MAIN_BUTTON_SELECTOR) ? item : item.querySelector(MAIN_BUTTON_SELECTOR);
    if (!main) return;
    // The visible label ("More", not "More navigation items").
    const label =
      (main.querySelector("[data-row-label]")?.textContent ?? main.textContent ?? "").trim() ||
      (main.getAttribute("aria-label") ?? "").trim();
    setAttr(item, TIP_ATTR, label || null);
  });
};

// ── Rows ─────────────────────────────────────────────────────────────────────

// A card's top line — the live state, and the project a project chat belongs
// to on the right — or a slim row's right-hand side, the live state or age. It
// lives inside Claude's row link so the whole row stays one click target.
// Rebuilt only when its shape changes; the clock tick just rewrites the time,
// so a running spinner never restarts.
const syncRowMeta = (
  main: Element,
  density: "card" | "slim",
  status: ThreadStatus | null,
  when: string,
  project: string | null,
): void => {
  let meta = main.querySelector<HTMLElement>(`:scope > .${META_CLASS}`);
  if (!status && !when && !project) {
    meta?.remove();
    return;
  }
  const shape = [density, status ?? "", project ?? ""].join("|");
  if (meta?.dataset.shape === shape) {
    const whenText = meta.querySelector(".cub-thread-when-text");
    if (whenText) setText(whenText, when);
    return;
  }
  if (!meta) {
    meta = document.createElement("span");
    meta.className = META_CLASS;
    if (density === "card") main.insertBefore(meta, main.firstChild);
    else main.appendChild(meta);
  } else if (density === "card" ? meta !== main.firstChild : meta !== main.lastChild) {
    if (density === "card") main.insertBefore(meta, main.firstChild);
    else main.appendChild(meta);
  }
  meta.dataset.shape = shape;
  meta.dataset.density = density;
  const whenEl = document.createElement("span");
  whenEl.className = "cub-thread-when";
  whenEl.dataset.state = status ?? "time";
  if (status) whenEl.innerHTML = svg(STATUS_ICONS[status], 13, status === "done" ? 2.5 : 2);
  const whenText = document.createElement("span");
  whenText.className = "cub-thread-when-text";
  whenText.textContent = when;
  whenEl.append(whenText);
  meta.replaceChildren(whenEl);
  if (project) {
    const name = document.createElement("span");
    name.className = "cub-thread-project";
    name.textContent = project;
    meta.append(name);
  }
};

const removeRowMeta = (main: Element): void => {
  main.querySelector(`:scope > .${META_CLASS}`)?.remove();
};

// T3's Settle, next to Claude's ⋮ on a row's hover: files the thread under its
// date until it next has activity. Sits on Claude's row box rather than in its
// link, so it's its own button; placed just left of Claude's actions, whose
// width is measured since rows can carry more than one.
const syncSettleButton = (box: HTMLElement, key: string, wanted: boolean): void => {
  let button = box.querySelector<HTMLElement>(`:scope > .${SETTLE_CLASS}`);
  if (!wanted) {
    button?.remove();
    return;
  }
  if (!button) {
    button = buildButton(null, SETTLE_CLASS, () => settleThread(button?.dataset.key ?? ""));
    button.innerHTML = `${svg(ICONS.check, 13, 2.5)}<span class="cub-thread-settle-label"></span>`;
    box.appendChild(button);
  }
  button.dataset.key = key;
  const label = button.querySelector(".cub-thread-settle-label");
  if (label) setText(label, t("threadSettle", "Settle"));
  const actions = box.querySelector<HTMLElement>(
    ":scope > [data-row-action], :scope > div:not([data-row-main-button]):not([data-lead]):not([data-end])",
  );
  const offset = actions?.offsetWidth ? box.clientWidth - actions.offsetLeft + 2 : 34;
  const inset = `${Math.max(0, Math.round(offset))}px`;
  if (button.style.insetInlineEnd !== inset) button.style.insetInlineEnd = inset;
};

// ── Settle and undo ──────────────────────────────────────────────────────────

const clearUndoTimer = (): void => {
  if (undoTimer !== undefined) {
    window.clearTimeout(undoTimer);
    undoTimer = undefined;
  }
};

const dismissUndo = (): void => {
  clearUndoTimer();
  if (!undo) return;
  undo = null;
  applyThreadSidebar();
};

const settleThread = (key: string): void => {
  if (!ROW_KEY_PATTERN.test(key) || !placesLoaded) return;
  const settledAt = Date.now();
  // Settling a finished thread also clears its done mark; Undo brings it back.
  const cleared = activity[key]?.doneAt ? activity[key] : undefined;
  settled[key] = settledAt;
  delete opened[key];
  if (cleared) {
    setActivity(key, undefined);
    saveActivity();
  }
  savePlaces();
  // One toast at a time: a newer settle replaces the last one's.
  clearUndoTimer();
  undo = { key, settledAt, activity: cleared };
  undoTimer = window.setTimeout(dismissUndo, UNDO_TOAST_MS);
  applyThreadSidebar();
};

// Opens the thread again, through the same places patch as any other open: its
// open time is newer than the settle, so it wins in every tab.
const undoSettle = (): void => {
  const last = undo;
  clearUndoTimer();
  undo = null;
  if (last && placesLoaded) {
    delete settled[last.key];
    opened[last.key] = Math.max(Date.now(), last.settledAt + 1);
    if (last.activity && !activity[last.key]) {
      setActivity(last.key, last.activity);
      saveActivity();
    }
    savePlaces();
  }
  applyThreadSidebar();
};

const buildToast = (): HTMLElement => {
  const toast = document.createElement("div");
  toast.id = TOAST_ID;
  toast.setAttribute("role", "status");
  const text = document.createElement("span");
  text.className = "cub-thread-toast-text";
  const button = buildButton(null, "cub-thread-toast-undo", undoSettle);
  toast.append(text, button);
  return toast;
};

// "Settled · Undo", stuck to the bottom of the sidebar's list.
const syncToast = (recents: Element): void => {
  const toast = ensureNode(TOAST_ID, recents, undo !== null, buildToast);
  if (!toast) return;
  const text = toast.querySelector(".cub-thread-toast-text");
  if (text) setText(text, t("threadSettledToast", "Settled"));
  const button = toast.querySelector(".cub-thread-toast-undo");
  if (button) setText(button, t("threadUndo", "Undo"));
};

// ── Activity ─────────────────────────────────────────────────────────────────

// Working → done bookkeeping for one row. Returns the status to show, which
// adds "done" for threads that finished while you weren't looking.
const trackActivity = (
  key: string,
  info: ThreadRowInfo,
  now: number,
  looking: boolean,
): { status: ThreadStatus | null; changed: boolean } => {
  const previous = activity[key];
  const seen = localStatus.get(key);
  const live = info.status === "working" || info.status === "awaiting" ? info.status : undefined;
  // Until the shared marks load, show only what the sidebar itself says.
  if (!activityLoaded) return { status: info.status, changed: false };
  let next: ThreadActivity | undefined = previous;

  if (live) {
    localStatus.set(key, live);
    // No change here: whatever another tab recorded stands.
    if (seen === live) return { status: live, changed: false };
    next = { workingSince: previous?.workingSince ?? now };
    if (live === "awaiting") next.awaitingSince = previous?.awaitingSince ?? now;
  } else if (seen) {
    localStatus.delete(key);
    next = looking ? undefined : { doneAt: now };
  } else if (previous?.workingSince) {
    // Seen working by another tab — or before a reload or restart — and idle
    // here: it finished. Opening it clears the mark, once the page has been up
    // long enough for its sidebar to show a working dot. Otherwise it shows
    // done here, and the mark is left to the tab that saw it working.
    if (!looking || now - startedAt < SETTLE_GRACE_MS) {
      return { status: info.status ?? (looking ? null : "done"), changed: false };
    }
    next = undefined;
  } else if (previous?.doneAt && looking) {
    next = undefined;
  }

  const changed =
    next?.workingSince !== previous?.workingSince ||
    next?.awaitingSince !== previous?.awaitingSince ||
    next?.doneAt !== previous?.doneAt;
  if (changed) setActivity(key, next);
  return { status: info.status ?? (next?.doneAt ? "done" : null), changed };
};

// Whether a thread did something after it was settled (by hand, or by the view
// starting): started working or finished, as seen by any tab, or changed in
// Claude's list — which also catches chats made or answered elsewhere.
const activeSince = (key: string, since: number | undefined): boolean => {
  if (since === undefined) return false;
  const local = activity[key];
  const updatedAt = threadTimes.get(threadIdOf(key))?.updatedAt ?? 0;
  return (
    (local?.workingSince ?? 0) >= since ||
    // Stopping to wait on you counts too: a task settled while it ran comes
    // back once it needs input.
    (local?.awaitingSince ?? 0) >= since ||
    (local?.doneAt ?? 0) >= since ||
    updatedAt > since + SETTLE_GRACE_MS
  );
};

// The last sign of life of an open thread: when it opened, when Claude last
// changed it, or when any tab saw it work, wait or finish.
const lastActivityOf = (key: string): number => {
  const local = activity[key];
  return Math.max(
    opened[key] ?? 0,
    threadTimes.get(threadIdOf(key))?.updatedAt ?? 0,
    local?.workingSince ?? 0,
    local?.awaitingSince ?? 0,
    local?.doneAt ?? 0,
  );
};

// Auto-settle: an open thread that's been quiet longer than the setting allows
// is placed with the settled ones. Nothing is written — the next sign of life
// makes it open again — and the thread you're on is never settled this way.
const quietTooLong = (key: string, info: ThreadRowInfo, now: number): boolean => {
  const limit = AUTO_SETTLE_MS[autoSettle];
  if (limit === null || info.status || info.current) return false;
  return now - lastActivityOf(key) > limit;
};

// ── Apply ────────────────────────────────────────────────────────────────────

interface PinnedItem {
  el: HTMLElement;
  status: ThreadStatus | null;
}

export const applyThreadSidebar = (): void => {
  if (!enabled) return;
  // Chats only: Claude's Code sidebar already lists sessions this way, so in
  // Code mode it's left exactly as Claude draws it.
  if (inCodeMode()) {
    if (document.querySelector(`[${ROOT_ATTR}], #${TOP_ROW_ID}, [${NAV_ATTR}]`)) clearThreadSidebar();
    return;
  }
  const sidebar = document.querySelector(SIDEBAR_SELECTOR);
  if (sidebar) {
    // On the whole aside: Claude's search bar, and so our row, can sit above
    // the sidebar body.
    const scope = sidebar.closest("aside") ?? sidebar;
    setAttr(scope, THEME_ATTR, lightTheme ? "light" : "dark");
    syncTopRow(scope, sidebar);
    syncNavStrip(sidebar);
  }

  const recents = shownList(RECENTS_SELECTOR);
  if (!recents) return;
  const root = flexRootOf(recents);
  document.querySelectorAll(`[${ROOT_ATTR}]`).forEach((el) => {
    if (el !== root) el.removeAttribute(ROOT_ATTR);
  });
  setAttr(root, ROOT_ATTR, "on");

  const pinnedEl = shownList(PINNED_SELECTOR);
  const pinned = pinnedEl && root.contains(pinnedEl) && isDisplayed(pinnedEl) ? pinnedEl : null;
  // Claude's Pinned heading is a keyed row in the Dec 2026 layout; it stays as
  // Claude draws it, leading the section (order 0).
  const pinnedRows = pinned
    ? topLevelRows(pinned).filter((row) => !rowKeyOf(row).startsWith("label:"))
    : [];
  const recentRows = topLevelRows(recents);
  const projectRows = pinned
    ? [...pinned.querySelectorAll<HTMLElement>(PROJECT_THREAD_SELECTOR)].filter((row) =>
        row.querySelector(MAIN_BUTTON_SELECTOR),
      )
    : [];
  // Pinned projects: their own rows, apart from the chats under them.
  const projectHeads = pinned
    ? [...pinned.querySelectorAll<HTMLElement>(PROJECT_ROW_SELECTOR)]
        .map(projectHeadOf)
        .filter((head): head is HTMLElement => head !== null)
    : [];
  const rows = [...pinnedRows, ...recentRows, ...projectRows];
  const infos = readRowInfos(pinnedRows, recentRows, projectRows);
  const keys = rows.map(rowKeyOf);
  const projectStart = pinnedRows.length + recentRows.length;
  // A project chat that's also pinned shows once, as the pinned row.
  const seenKeys = new Set(keys.slice(0, projectStart));
  for (let index = projectStart; index < rows.length; index += 1) {
    if (seenKeys.has(keys[index]) || !ROW_KEY_PATTERN.test(keys[index])) infos[index].hidden = true;
    seenKeys.add(keys[index]);
  }

  // Live state, including our own "done". Marks past their lifetime go first:
  // a tab left open sees no storage event to expire them.
  const now = Date.now();
  activity = sanitizeActivity(activity, now);
  const visible = document.visibilityState === "visible";
  let activityChanged = false;
  let placesChanged = seedList(listIdOf(recents), rows, infos, now);
  rows.forEach((_row, index) => {
    const info = infos[index];
    const key = keys[index];
    if (info.label || info.hidden || !key) return;
    const tracked = trackActivity(key, info, now, info.current && visible);
    info.status = tracked.status;
    activityChanged ||= tracked.changed;
    if (info.pinned || !placesLoaded) return;
    // A live thread opens for good (unless settled by hand), so it stays open
    // after Claude drops its mark — on a reload, say.
    const live = info.status !== null && settled[key] === undefined;
    if (opened[key] === undefined && (live || activeSince(key, settled[key] ?? viewSince))) {
      opened[key] = now;
      delete settled[key];
      placesChanged = true;
    }
    info.open = opened[key] !== undefined && !quietTooLong(key, info, now);
    info.settled = settled[key] !== undefined;
  });
  // Also retries changes a failed write left pending.
  if (activityChanged || pendingActivity.size > 0) saveActivity();
  if (placesChanged) savePlaces();
  // Also resends a placement change a failed write left unconfirmed.
  else flushPlaces();

  // Display order: labels and pinned rows keep Claude's order; everything else
  // is sorted by the chosen rule, then sectioned.
  const fixed: number[] = [];
  const sortable: number[] = [];
  infos.forEach((info, index) => (info.label || info.hidden || info.pinned ? fixed : sortable).push(index));
  const entries: ThreadOrderEntry[] = infos.map((_info, index) => {
    const times = threadTimes.get(threadIdOf(keys[index]));
    const local = activity[keys[index]];
    const activityAt = Math.max(local?.workingSince ?? 0, local?.doneAt ?? 0) || undefined;
    return { createdAt: times?.createdAt, updatedAt: times?.updatedAt, activityAt };
  });
  const sortedSortable = threadDisplayOrder(
    sortable.map((index) => entries[index]),
    sort,
  ).map((position) => sortable[position]);
  const ordered = [...fixed, ...sortedSortable];
  const orderedPlacements = placeThreadRows(
    ordered.map((index) => infos[index]),
    false,
  );
  const placements: ThreadPlacement[] = [];
  const rank: number[] = [];
  ordered.forEach((index, position) => {
    placements[index] = orderedPlacements[position];
    rank[index] = position;
  });

  // Settled threads by date. The newest group with threads in it starts open;
  // the thread you're on is lifted out of a group that's folded.
  const groupOf: ThreadGroup[] = infos.map((_info, index) => threadDateGroup(threadSortTime(entries[index], sort), now));
  const countGroups = (): Map<ThreadGroup, number> => {
    const counts = new Map<ThreadGroup, number>();
    placements.forEach((placement, index) => {
      if (placement === "settled") counts.set(groupOf[index], (counts.get(groupOf[index]) ?? 0) + 1);
    });
    return counts;
  };
  newestGroup = THREAD_GROUPS.find((group) => countGroups().has(group)) ?? null;
  placements.forEach((placement, index) => {
    if (placement === "settled" && infos[index].current && !infos[index].settled && !isGroupOpen(groupOf[index])) {
      placements[index] = "open";
    }
  });
  const groupCounts = countGroups();

  const firstOfSection = new Set<number>();
  let earlierSection = false;
  for (const section of OPEN_SECTIONS) {
    const position = ordered.findIndex((index) => placements[index] === section);
    if (position === -1) continue;
    if (earlierSection) firstOfSection.add(ordered[position]);
    earlierSection = true;
  }

  // The Pinned section: anything with a live status first, so the limit never
  // hides it, then Claude's own order (projects, then threads, as it lists them).
  const pinnedItems: PinnedItem[] = [
    ...projectHeads.map((el) => ({ el, status: readRowStatus(el) })),
    ...rows.flatMap((el, index) => (placements[index] === "pinned" ? [{ el, status: infos[index].status }] : [])),
  ]
    .sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
    .sort((a, b) => Number(b.status !== null) - Number(a.status !== null));
  const pinnedPosition = new Map<Element, number>(pinnedItems.map((item, position) => [item.el, position]));

  const flat = new Set<Element>();
  const items = new Set<Element>();
  const flattenAbove = (el: Element): void => {
    for (let parent = el.parentElement; parent && parent !== root; parent = parent.parentElement) flat.add(parent);
  };
  // Our date headers and toast live in the recents list.
  flat.add(recents);
  flattenAbove(recents);

  pinnedItems.forEach(({ el, status }, position) => {
    if (!projectHeads.includes(el)) return;
    // A project's own row: Claude's, left as it draws it, expand toggle and all.
    items.add(el);
    setAttr(el, ROW_ATTR, "pinned");
    setAttr(el, STATUS_ATTR, status);
    setAttr(el, FIRST_ATTR, null);
    setAttr(el, FOLD_ATTR, position >= PINNED_LIMIT && !pinnedAll ? "" : null);
    setOrder(el, ORDER_BASE.pinned + position);
    flattenAbove(el);
  });

  rows.forEach((row, index) => {
    const placement = placements[index];
    const info = infos[index];
    const key = keys[index];
    items.add(row);
    setAttr(row, ROW_ATTR, placement);
    setAttr(row, STATUS_ATTR, info.status);
    setAttr(row, FIRST_ATTR, firstOfSection.has(index) ? "" : null);
    let order: number | null;
    let folded = false;
    if (placement === "pinned") {
      const position = pinnedPosition.get(row) ?? 0;
      order = ORDER_BASE.pinned + position;
      folded = position >= PINNED_LIMIT && !pinnedAll;
    } else if (placement === "settled") {
      order = groupOrderBase(groupOf[index]) + 1 + rank[index];
      folded = !isGroupOpen(groupOf[index]);
    } else {
      const base = orderBaseOf(placement, info.status);
      order = base === undefined ? null : base + (placement === "label" ? 0 : rank[index]);
    }
    setOrder(row, order);
    setAttr(row, FOLD_ATTR, folded ? "" : null);

    // Every wrapper between the flex root and a row is flattened, so all rows
    // are flex items of one container and `order` can section them even though
    // Claude splits them across pinned, group and recents containers.
    if (placement !== "hidden") flattenAbove(row);

    // Live threads are cards; quiet open threads and pinned ones slim rows.
    const density = placement === "live" ? "card" : placement === "open" || placement === "pinned" ? "slim" : null;
    const main = row.querySelector(MAIN_BUTTON_SELECTOR);
    const box = main?.closest("[data-row]") ?? null;
    if (box instanceof HTMLElement) {
      setAttr(box, CARD_ATTR, density === "card" ? "" : null);
      setAttr(box, SLIM_ATTR, density === "slim" ? "" : null);
      setAttr(box, CURRENT_ATTR, density && info.current ? "" : null);
      syncSettleButton(box, key, density !== null && placement !== "pinned");
    }
    if (main) {
      if (density) {
        const when = threadWhenText(info.status, activity[key], threadTimes.get(threadIdOf(key)), now);
        const project =
          density === "card" && index >= projectStart
            ? row.closest(`[${PROJECT_NAME_ATTR}]`)?.getAttribute(PROJECT_NAME_ATTR)?.trim() ||
              t("threadKindProject", "Project")
            : null;
        syncRowMeta(main, density, info.status, when, project);
      } else {
        removeRowMeta(main);
      }
    }

    if (placement === "label") {
      const name = row.querySelector("[data-group-name]");
      if (name) setAttr(name, LABEL_ATTR, t("threadsLabel", "Threads"));
    }
  });

  // Elements that were one of our items on an earlier pass and aren't now — a
  // project's head moves when it's expanded or collapsed.
  root.querySelectorAll<HTMLElement>(`[${ROW_ATTR}]`).forEach((el) => {
    if (items.has(el)) return;
    for (const name of ITEM_ATTRS) el.removeAttribute(name);
    setOrder(el, null);
  });

  // Inside a project (or the section of projects) everything flattened keeps
  // only what's shown: the project's own row and the chats lifted out of it.
  // The rest — "View all", a chat shown as a pinned row instead — stays out of
  // sight (the flat rule outranks the section's hidden placement).
  const hiddenRows = rows.filter((_row, index) => placements[index] === "hidden");
  const shown = new Set<Element>([...projectHeads, ...rows.filter((_row, index) => placements[index] !== "hidden")]);
  const off = new Set<Element>();
  flat.forEach((el) => {
    if (!hiddenRows.some((hidden) => hidden.contains(el)) && !el.closest(PROJECT_ROW_SELECTOR)) return;
    for (const child of el.children) {
      if (!flat.has(child) && !shown.has(child)) off.add(child);
    }
  });

  root.querySelectorAll(`[${FLAT_ATTR}]`).forEach((el) => {
    if (!flat.has(el)) el.removeAttribute(FLAT_ATTR);
  });
  flat.forEach((el) => setAttr(el, FLAT_ATTR, ""));
  root.querySelectorAll(`[${OFF_ATTR}]`).forEach((el) => {
    if (!off.has(el)) el.removeAttribute(OFF_ATTR);
  });
  off.forEach((el) => setAttr(el, OFF_ATTR, ""));

  syncPinnedMore(pinned, pinnedItems.length);
  syncGroupHeaders(recents, groupCounts);
  syncToast(recents);
};

const clearThreadSidebar = (): void => {
  closeSortMenu();
  clearUndoTimer();
  undo = null;
  document.querySelectorAll<HTMLElement>(`[${ROW_ATTR}]`).forEach((row) => setOrder(row, null));
  document.querySelectorAll(OWN_NODE_SELECTOR).forEach((el) => el.remove());
  const selector = OWN_ATTRS.map((name) => `[${name}]`).join(",");
  document.querySelectorAll(selector).forEach((el) => {
    for (const name of OWN_ATTRS) el.removeAttribute(name);
  });
  claudeSearchBar = null;
  searchScanAt = 0;
  sidebarBackground = null;
};

// ── Lifecycle ────────────────────────────────────────────────────────────────

// Claude swaps its sidebar subtree when switching chat / code modes; re-point
// the scoped observer at whichever sidebar is current.
const attach = (): void => {
  const sidebar = document.querySelector(SIDEBAR_SELECTOR);
  if (sidebar !== observedSidebar) {
    sidebarObserver?.disconnect();
    observedSidebar = sidebar;
    claudeSearchBar = null;
    searchScanAt = 0;
    sidebarBackground = null;
    // Observe the whole aside when there is one: Claude's top search bar can
    // sit outside the sidebar body.
    const target = sidebar?.closest("aside") ?? sidebar;
    if (target) {
      sidebarObserver?.observe(target, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: WATCHED_ATTRIBUTES,
      });
    }
  }
  applyThreadSidebar();
};

const onVisibilityChange = (): void => {
  if (enabled && stillActive()) applyThreadSidebar();
};

const stopObserving = (): void => {
  sidebarObserver?.disconnect();
  documentObserver?.disconnect();
  sidebarObserver = null;
  documentObserver = null;
  observedSidebar = null;
  if (attachFrame !== undefined) {
    cancelAnimationFrame(attachFrame);
    attachFrame = undefined;
  }
  if (clockTimer !== undefined) {
    window.clearInterval(clockTimer);
    clockTimer = undefined;
  }
  document.removeEventListener("visibilitychange", onVisibilityChange);
  if (extensionAlive()) chrome.storage.onChanged?.removeListener(onStorageChanged);
};

// A displaced content-script instance (after an extension reload) must stop
// touching the sidebar, but leaves the attributes for the live instance to own.
const stillActive = (): boolean => {
  if (isActive()) return true;
  enabled = false;
  stopObserving();
  return false;
};

const start = (): void => {
  enabled = true;
  // Sidebar mutations are handled synchronously: observer callbacks run before
  // the next paint, so a row Claude re-renders never flashes unstyled.
  sidebarObserver = new MutationObserver(() => {
    if (stillActive()) applyThreadSidebar();
  });
  // The document-wide observer only notices the sidebar itself being replaced,
  // checked at most once per frame since it fires for every streamed token.
  documentObserver = new MutationObserver(() => {
    if (attachFrame !== undefined) return;
    attachFrame = requestAnimationFrame(() => {
      attachFrame = undefined;
      if (!stillActive()) return;
      const sidebar = document.querySelector(SIDEBAR_SELECTOR);
      const recents = shownList(RECENTS_SELECTOR);
      if (sidebar !== observedSidebar || (recents && !recents.closest(`[${ROOT_ATTR}]`))) attach();
    });
  });
  documentObserver.observe(document.body, { childList: true, subtree: true });
  clockTimer = window.setInterval(() => {
    if (stillActive()) applyThreadSidebar();
  }, CLOCK_TICK_MS);
  document.addEventListener("visibilitychange", onVisibilityChange);
  if (extensionAlive()) chrome.storage.onChanged?.addListener(onStorageChanged);
  startedAt = Date.now();
  loadActivity();
  loadPlaces();
  attach();
};

// Turning the view off forgets which threads were open, so turning it back on
// starts from everything settled again.
const stop = (): void => {
  enabled = false;
  stopObserving();
  clearThreadSidebar();
  forgetPlaces();
};

export const initThreadSidebar = (activeInstance: () => boolean): void => {
  isActive = activeInstance;
};

export const syncThreadSidebarTheme = (light: boolean): void => {
  if (lightTheme === light) return;
  lightTheme = light;
  sidebarBackground = null;
  applyThreadSidebar();
};

// Called on every render: cheap when nothing changed, and it re-applies so the
// open-thread highlight follows SPA navigation.
export const syncThreadSidebar = (settings: ThreadSidebarOptions): void => {
  sort = settings.threadSidebarSort === "created" ? "created" : "edited";
  autoSettle =
    settings.threadAutoSettle === "off" || settings.threadAutoSettle === "3d" ? settings.threadAutoSettle : "1d";
  if (settings.threadSidebar === true) {
    if (enabled) applyThreadSidebar();
    else start();
  } else if (enabled) {
    stop();
  }
};

// Test hook: drop all module state between cases.
export const resetThreadSidebarForTests = (): void => {
  stop();
  groupOpen.clear();
  newestGroup = null;
  pinnedAll = false;
  sort = "edited";
  autoSettle = "1d";
  lightTheme = false;
  isActive = () => true;
  threadTimes.clear();
  activity = {};
  localStatus.clear();
  pendingActivity.clear();
  activityWriting = false;
  activityLoaded = false;
  placesVersion = 0;
  placesSaved = 0;
  placesWriting = false;
  sortMenuOpen = false;
  canSeed = false;
};
