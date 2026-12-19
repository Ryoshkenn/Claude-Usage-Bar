import { isShownOnScreen } from "./onScreen";

const USER_MSG_SELECTORS = [
  '[data-testid="user-message"]',
  '[data-message-author-role="user"]',
  ".font-user-message",
];

const RAIL_ID = "claude-user-message-rail";
const MIN_MESSAGES = 2;
const CLICK_LOCK_MS = 1800;
// Approximate height of Claude's sticky top bar, so a jump to an unmounted
// message lands the message just below it rather than under the header.
const JUMP_TOP_OFFSET = 88;
// Up to this many messages the rail shows every one. Past it, only a window of
// WINDOW_SIZE around the message you're reading is shown, with an arrow at each
// end that has more beyond it; an arrow opens the picker, a short strip holding
// every message that magnifies under the pointer.
const FULL_RAIL_MAX = 15;
const WINDOW_SIZE = 11;
const PICKER_MAX_HEIGHT = 360;
const PICKER_TICK_STEP = 10;
// Below this spacing the picker magnifies around the pointer; above it every
// tick is already easy to hit.
const PICKER_MAGNIFY_BELOW = 9;
const PICKER_CLOSE_DELAY_MS = 450;
// Opened by a click on an arrow, the picker may not be under the pointer yet.
const PICKER_FIRST_CLOSE_DELAY_MS = 1600;
const RAIL_LEAVE_DELAY_MS = 160;
// The rail sits this far inside the right edge of the chat's own scroll area
// (not the window: with an artifact or doc open beside the chat, the window's
// edge is the panel's).
const RAIL_EDGE_GAP = 20;
// Width of the rail in full (line) form. When its left edge would come closer
// than COMPACT_CLEARANCE to the messages, the lines shrink to dots.
const RAIL_FULL_WIDTH = 36;
const COMPACT_CLEARANCE = 8;

// A user message we've seen at least once. claude.ai virtualizes the transcript
// (messages far from the viewport are removed from the DOM), so we can't rely on
// the DOM to hold the whole conversation. Instead we accumulate every message we
// observe and keep it here even after it unmounts. `el` is the live node while
// mounted (null once virtualized away); `top` is its last-known absolute document
// position, used both to order the list and to scroll back to it when unmounted.
interface RailEntry {
  key: string;
  el: HTMLElement | null;
  top: number;
  // The message's opening words, kept (in memory only) for the picker's label
  // once the message is virtualized away.
  label: string;
}

let railEl: HTMLElement | null = null;
let ioObserver: IntersectionObserver | null = null;
let scrollBound = false;
let entries: RailEntry[] = [];
let byKey = new Map<string, RailEntry>();
let markerEls: HTMLElement[] = [];
let renderedKeys = "";
let activeKey: string | null = null;
let clickLockUntil = 0;
let currentThemeIsLight = false;
let lastConversationKey = "";
// Claude changes the URL a moment before it swaps the transcript, so the first
// passes after a switch can still find the previous chat's messages on the
// page. Its nodes, as last seen there (same node, same text), are skipped in
// the new chat rather than taken for its own.
let previousChatEls = new WeakMap<HTMLElement, string>();
let upEl: HTMLButtonElement | null = null;
let downEl: HTMLButtonElement | null = null;
// While the pointer is on the rail the window holds still, so the dash under
// it doesn't slide away; it catches up when the pointer leaves.
let railHovered = false;
let windowStale = false;
let railLeaveTimer = 0;
let anchorScroller: HTMLElement | null = null;
let anchorObserver: ResizeObserver | null = null;
let resizeBound = false;
let picker: {
  el: HTMLElement;
  tip: HTMLElement;
  ticks: HTMLElement[];
  height: number;
  pointerY: number | null;
  focusIndex: number;
  highlight: number;
  closeTimer: number;
  onKey: (e: KeyboardEvent) => void;
  onPointerDown: (e: PointerEvent) => void;
} | null = null;

const SVG_NS = "http://www.w3.org/2000/svg";
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

const getUserMessages = (): HTMLElement[] => {
  const seen = new Set<HTMLElement>();
  for (const sel of USER_MSG_SELECTORS) {
    document.querySelectorAll<HTMLElement>(sel).forEach((el) => seen.add(el));
  }
  const all = [...seen];
  return all.filter((el) => !all.some((other) => other !== el && other.contains(el)));
};

// Content-based identity so a message keeps the same marker across unmount /
// remount cycles. Two byte-identical user messages collapse to one marker — rare
// and harmless for a navigator.
const keyOf = (el: HTMLElement): string => {
  const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
  return `${text.length}:${text.slice(0, 160)}`;
};

const snippetOf = (el: HTMLElement): string => {
  const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
  return text.length > 80 ? `${text.slice(0, 80)}…` : text || "User message";
};

// The element the transcript actually scrolls inside — usually an inner
// overflow container, sometimes the window. Detected fresh from a live message
// each pass so we stay correct across layout changes.
const findScroller = (el: HTMLElement): HTMLElement | null => {
  let cur: HTMLElement | null = el.parentElement;
  while (cur) {
    const oy = getComputedStyle(cur).overflowY;
    if ((oy === "auto" || oy === "scroll") && cur.scrollHeight > cur.clientHeight + 4) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
};

const scrollTopOf = (scroller: HTMLElement | null): number =>
  scroller ? scroller.scrollTop : window.scrollY || document.documentElement.scrollTop;

const clearChildren = (el: HTMLElement): void => {
  while (el.firstChild) el.removeChild(el.firstChild);
};

const resetState = (): void => {
  closePicker();
  anchorObserver?.disconnect();
  anchorObserver = null;
  anchorScroller = null;
  window.clearTimeout(railLeaveTimer);
  railHovered = false;
  windowStale = false;
  upEl = null;
  downEl = null;
  entries = [];
  byKey = new Map();
  markerEls = [];
  renderedKeys = "";
  activeKey = null;
  ioObserver?.disconnect();
  if (railEl) {
    railEl.remove();
    railEl = null;
  }
};

const conversationKey = (): string => location.pathname;

const setActiveKey = (key: string | null, override = false): void => {
  if (!railEl || activeKey === key) return;
  if (!override && Date.now() < clickLockUntil) return;
  activeKey = key;
  const activeIdx = key === null ? -1 : entries.findIndex((e) => e.key === key);
  markerEls.forEach((m, i) => {
    m.classList.toggle("cub-message-rail-marker--active", i === activeIdx);
  });
  if (railHovered) windowStale = true;
  else layoutWindow();
  if (picker) layoutPicker();
};

const activeIndex = (): number => {
  const idx = activeKey === null ? -1 : entries.findIndex((e) => e.key === activeKey);
  return idx >= 0 ? idx : entries.length - 1;
};

// Shows every dash in a short thread, or the WINDOW_SIZE around the active one
// in a long thread, fading the two at each end that have more beyond them.
const layoutWindow = (): void => {
  if (!railEl) return;
  windowStale = false;
  const n = markerEls.length;
  const windowed = n > FULL_RAIL_MAX;
  railEl.classList.toggle("cub-message-rail--windowed", windowed);
  let start = 0;
  let end = n;
  if (windowed) {
    start = clamp(activeIndex() - Math.floor(WINDOW_SIZE / 2), 0, n - WINDOW_SIZE);
    end = start + WINDOW_SIZE;
  }
  const moreAbove = start > 0;
  const moreBelow = end < n;
  markerEls.forEach((m, i) => {
    const inside = i >= start && i < end;
    const edge = Math.min(moreAbove ? i - start : Infinity, moreBelow ? end - 1 - i : Infinity);
    m.classList.toggle("cub-message-rail-marker--out", !inside);
    m.classList.toggle("cub-message-rail-marker--fade1", inside && edge === 0);
    m.classList.toggle("cub-message-rail-marker--fade2", inside && edge === 1);
  });
  upEl?.classList.toggle("cub-message-rail-more--none", !moreAbove);
  downEl?.classList.toggle("cub-message-rail-more--none", !moreBelow);
};

const makeArrow = (direction: "up" | "down"): HTMLButtonElement => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `cub-message-rail-more cub-message-rail-more--${direction}`;
  btn.setAttribute("aria-label", direction === "up" ? "Earlier messages" : "Later messages");
  btn.setAttribute("aria-haspopup", "listbox");
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", direction === "up" ? "M2.5 7.5 6 4l3.5 3.5" : "M2.5 4.5 6 8l3.5-3.5");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.6");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);
  btn.appendChild(svg);
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    openPicker();
  });
  return btn;
};

// ── Picker ─────────────────────────────────────────────────────────────────
// Every message as a hairline in a strip at most PICKER_MAX_HEIGHT tall. Lines
// near the pointer (or the message you're reading, before the pointer arrives)
// spread apart, lengthen and brighten like the macOS Dock; the rest stay faint
// so a long thread reads as a light texture rather than a solid block.

const pickerBaseY = (i: number, n: number, height: number): number => {
  if (n <= 1) return height / 2;
  const pad = 4;
  const step = Math.min(PICKER_TICK_STEP + 4, (height - 2 * pad) / (n - 1));
  return (height - step * (n - 1)) / 2 + i * step;
};

const layoutPicker = (): void => {
  if (!picker) return;
  const n = picker.ticks.length;
  const height = picker.height;
  const step = n > 1 ? (height - 8) / (n - 1) : height;
  const magnify = step < PICKER_MAGNIFY_BELOW;
  const focus = picker.pointerY ?? pickerBaseY(picker.focusIndex, n, height);
  const distort = (x: number): number => (5 * x) / (4 * x + 1);
  // When lines sit closer than ~3px, only every few is drawn at rest; the
  // magnified ones near the pointer always are.
  const thin = step < 3 ? Math.ceil(3 / step) : 1;
  const active = activeKey === null ? -1 : entries.findIndex((e) => e.key === activeKey);
  let nearest = -1;
  let nearestDist = Infinity;
  const ys: number[] = [];
  for (let i = 0; i < n; i++) {
    let y = pickerBaseY(i, n, height);
    if (magnify) {
      y =
        y < focus
          ? focus - focus * distort((focus - y) / Math.max(1, focus))
          : focus + (height - focus) * distort((y - focus) / Math.max(1, height - focus));
    }
    ys.push(y);
    const dist = Math.abs(y - focus);
    if (dist < nearestDist) {
      nearestDist = dist;
      nearest = i;
    }
  }
  if (picker.pointerY !== null) picker.highlight = nearest;
  for (let i = 0; i < n; i++) {
    const tick = picker.ticks[i];
    const near = Math.exp(-(((ys[i] - focus) / 18) ** 2));
    const shown = i % thin === 0 || near > 0.15 || i === active || i === picker.highlight;
    tick.style.transform = `translateY(${ys[i].toFixed(1)}px)`;
    tick.style.width = `${(8 + 16 * near).toFixed(1)}px`;
    tick.style.opacity = shown ? (0.3 + 0.7 * near).toFixed(2) : "0";
    tick.classList.toggle("cub-message-rail-tick--active", i === active);
    tick.classList.toggle("cub-message-rail-tick--hover", i === picker.highlight);
  }
  const h = picker.highlight;
  if (h >= 0 && h < n) {
    picker.tip.textContent = entries[h]?.label || `User message ${h + 1}`;
    picker.tip.style.top = `${ys[h].toFixed(1)}px`;
    picker.tip.classList.add("cub-message-rail-tip--show");
    picker.el.setAttribute("aria-activedescendant", picker.ticks[h].id);
  } else {
    picker.tip.classList.remove("cub-message-rail-tip--show");
  }
};

const schedulePickerClose = (delay: number): void => {
  if (!picker) return;
  window.clearTimeout(picker.closeTimer);
  picker.closeTimer = window.setTimeout(closePicker, delay);
};

function closePicker(): void {
  if (!picker) return;
  window.clearTimeout(picker.closeTimer);
  document.removeEventListener("keydown", picker.onKey, true);
  document.removeEventListener("pointerdown", picker.onPointerDown, true);
  picker.el.remove();
  picker.tip.remove();
  picker = null;
  railEl?.classList.remove("cub-message-rail--picking");
  layoutWindow();
}

const pickFromPicker = (index: number): void => {
  const entry = entries[index];
  closePicker();
  if (entry) jumpTo(entry);
};

function openPicker(): void {
  if (!railEl || picker || entries.length === 0) return;
  const n = entries.length;
  const height = Math.round(
    clamp(n * PICKER_TICK_STEP, 120, Math.min(PICKER_MAX_HEIGHT, window.innerHeight - 64)),
  );
  const el = document.createElement("div");
  el.className = "cub-message-rail-picker";
  el.setAttribute("role", "listbox");
  el.setAttribute("aria-label", "All messages");
  el.tabIndex = -1;
  el.style.height = `${height}px`;
  const ticks = entries.map((entry, i) => {
    const tick = document.createElement("span");
    tick.className = "cub-message-rail-tick";
    tick.id = `cub-rail-tick-${i}`;
    tick.setAttribute("role", "option");
    tick.setAttribute("aria-label", entry.label || `User message ${i + 1}`);
    el.appendChild(tick);
    return tick;
  });
  const tip = document.createElement("div");
  tip.className = "cub-message-rail-tip";
  tip.setAttribute("aria-hidden", "true");

  const start = activeIndex();
  picker = {
    el,
    tip,
    ticks,
    height,
    pointerY: null,
    focusIndex: start,
    highlight: start,
    closeTimer: 0,
    onKey: (e) => {
      if (!picker) return;
      if (e.key === "Escape") {
        e.preventDefault();
        closePicker();
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        window.clearTimeout(picker.closeTimer);
        picker.pointerY = null;
        picker.focusIndex = clamp(picker.highlight + (e.key === "ArrowUp" ? -1 : 1), 0, n - 1);
        picker.highlight = picker.focusIndex;
        layoutPicker();
      } else if (e.key === "Enter") {
        e.preventDefault();
        pickFromPicker(picker.highlight);
      }
    },
    onPointerDown: (e) => {
      if (picker && !picker.el.contains(e.target as Node)) closePicker();
    },
  };

  el.addEventListener("pointermove", (e) => {
    if (!picker) return;
    window.clearTimeout(picker.closeTimer);
    picker.pointerY = e.clientY - el.getBoundingClientRect().top;
    layoutPicker();
  });
  el.addEventListener("pointerleave", () => schedulePickerClose(PICKER_CLOSE_DELAY_MS));
  el.addEventListener("click", (e) => {
    e.preventDefault();
    if (picker) pickFromPicker(picker.highlight);
  });
  document.addEventListener("keydown", picker.onKey, true);
  document.addEventListener("pointerdown", picker.onPointerDown, true);

  railEl.classList.add("cub-message-rail--picking");
  railEl.append(el, tip);
  layoutPicker();
  el.focus({ preventScroll: true });
  schedulePickerClose(PICKER_FIRST_CLOSE_DELAY_MS);
}

// The mounted message closest to the vertical middle of the viewport is "active".
const updateActiveFromViewport = (): void => {
  const mid = window.innerHeight / 2;
  let closestDist = Infinity;
  let closestKey: string | null = null;
  for (const entry of entries) {
    if (!entry.el || !entry.el.isConnected) continue;
    const rect = entry.el.getBoundingClientRect();
    const dist = Math.abs(rect.top + rect.height / 2 - mid);
    if (dist < closestDist) {
      closestDist = dist;
      closestKey = entry.key;
    }
  }
  if (closestKey !== null) setActiveKey(closestKey);
};

const jumpTo = (entry: RailEntry): void => {
  clickLockUntil = Date.now() + CLICK_LOCK_MS;
  setActiveKey(entry.key, true);

  if (entry.el && entry.el.isConnected) {
    entry.el.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  // Message has been virtualized away — scroll its container to the last-known
  // absolute position so claude.ai re-renders it, then it settles into view.
  const anchor = entries.find((e) => e.el && e.el.isConnected)?.el ?? null;
  const scroller = anchor ? findScroller(anchor) : null;
  const target = Math.max(0, entry.top - JUMP_TOP_OFFSET);
  if (scroller) {
    scroller.scrollTo({ top: target, behavior: "smooth" });
  } else {
    window.scrollTo({ top: target, behavior: "smooth" });
  }
};

const rebuildMarkers = (): void => {
  if (!railEl) return;
  closePicker();
  clearChildren(railEl);
  upEl = makeArrow("up");
  downEl = makeArrow("down");
  railEl.appendChild(upEl);
  markerEls = entries.map((entry, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cub-message-rail-marker";
    btn.setAttribute("aria-label", `Jump to user message ${i + 1}`);
    btn.title = entry.label || `User message ${i + 1}`;
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      jumpTo(entry);
    });
    railEl!.appendChild(btn);
    return btn;
  });
  railEl.appendChild(downEl);
  const keepKey = activeKey;
  activeKey = null;
  if (keepKey !== null) setActiveKey(keepKey, true);
  else layoutWindow();
};

// Merge the currently-mounted messages into the persistent list without losing
// anything already seen, then order everything by absolute document position.
const reconcile = (domMsgs: HTMLElement[], scroller: HTMLElement | null): void => {
  const baseScrollTop = scrollTopOf(scroller);

  // Any entry whose element has been virtualized away loses its live ref but
  // keeps its place (via `top`).
  for (const entry of entries) {
    if (entry.el && !entry.el.isConnected) entry.el = null;
  }

  for (const msg of domMsgs) {
    const key = keyOf(msg);
    const top = msg.getBoundingClientRect().top + baseScrollTop;
    const existing = byKey.get(key);
    if (existing) {
      existing.el = msg;
      existing.top = top;
      existing.label = snippetOf(msg);
    } else {
      const entry: RailEntry = { key, el: msg, top, label: snippetOf(msg) };
      byKey.set(key, entry);
      entries.push(entry);
    }
  }

  entries.sort((a, b) => a.top - b.top);
};

// Switched off in settings: drop the rail and everything it remembered.
export const removeMessageRail = (): void => {
  resetState();
  lastConversationKey = "";
  previousChatEls = new WeakMap();
};

export const syncMessageRailTheme = (isLight: boolean): void => {
  currentThemeIsLight = isLight;
  railEl?.classList.toggle("cub-message-rail--light", isLight);
};

const viewportWidth = (): number => document.documentElement.clientWidth || window.innerWidth;

// Keeps the rail over the chat: inside the right edge of the transcript's
// scroller and centred on its height, so an artifact panel (or anything else
// pulled in beside the chat) never ends up under it. Where it would run into
// the messages (a narrow chat), the dashes become dots that open back into
// lines while the rail is hovered.
// It hides while the transcript is covered: at narrow widths an open doc or
// artifact is drawn over the whole chat column, which keeps its box underneath.
const placeRail = (): void => {
  if (!railEl) return;
  const vw = viewportWidth();
  const rect = anchorScroller?.isConnected ? anchorScroller.getBoundingClientRect() : null;
  if (anchorScroller?.isConnected && !isShownOnScreen(anchorScroller)) {
    railEl.style.setProperty("display", "none");
    return;
  }
  railEl.style.removeProperty("display");
  let right = RAIL_EDGE_GAP;
  if (rect && rect.width > 0 && rect.height > 0) {
    right = Math.max(0, vw - rect.right) + RAIL_EDGE_GAP;
    const top = Math.max(0, rect.top);
    const bottom = Math.min(window.innerHeight, rect.bottom);
    railEl.style.setProperty("right", `${Math.round(right)}px`);
    railEl.style.setProperty("top", `${Math.round((top + bottom) / 2)}px`);
    railEl.style.setProperty("max-height", `${Math.max(120, Math.round(bottom - top - 32))}px`);
  } else {
    railEl.style.removeProperty("right");
    railEl.style.removeProperty("top");
    railEl.style.removeProperty("max-height");
  }

  let contentRight = 0;
  for (const entry of entries) {
    if (!entry.el?.isConnected) continue;
    const r = entry.el.getBoundingClientRect();
    if (r.width > 0) contentRight = Math.max(contentRight, r.right);
  }
  const railLeft = vw - right - RAIL_FULL_WIDTH;
  railEl.classList.toggle(
    "cub-message-rail--compact",
    contentRight > 0 && railLeft < contentRight + COMPACT_CLEARANCE,
  );
};

const anchorTo = (scroller: HTMLElement | null): void => {
  if (scroller && scroller !== anchorScroller) {
    anchorScroller = scroller;
    anchorObserver?.disconnect();
    if (typeof ResizeObserver !== "undefined") {
      // Fires as a side panel opens, closes or is dragged wider.
      anchorObserver = new ResizeObserver(() => placeRail());
      anchorObserver.observe(scroller);
    }
  }
  if (!resizeBound) {
    resizeBound = true;
    window.addEventListener("resize", () => placeRail(), { passive: true });
  }
  placeRail();
};

export const tickMessageRail = (): void => {
  // Switching conversations must start the list over — otherwise markers from
  // the previous chat linger.
  const convo = conversationKey();
  if (convo !== lastConversationKey) {
    lastConversationKey = convo;
    previousChatEls = new WeakMap();
    for (const entry of entries) if (entry.el?.isConnected) previousChatEls.set(entry.el, entry.key);
    resetState();
  }

  const domMsgs = getUserMessages().filter((el) => previousChatEls.get(el) !== keyOf(el));
  const scroller = domMsgs.length > 0 ? findScroller(domMsgs[0]) : null;
  reconcile(domMsgs, scroller);

  if (entries.length < MIN_MESSAGES) {
    if (railEl) {
      railEl.remove();
      railEl = null;
      ioObserver?.disconnect();
      renderedKeys = "";
    }
    return;
  }

  if (!railEl) {
    railEl = document.createElement("nav");
    railEl.id = RAIL_ID;
    railEl.className = "cub-message-rail";
    railEl.classList.toggle("cub-message-rail--light", currentThemeIsLight);
    railEl.setAttribute("aria-label", "User message navigation");
    railEl.addEventListener("mouseenter", () => {
      window.clearTimeout(railLeaveTimer);
      railHovered = true;
      railEl?.classList.add("cub-message-rail--hovered");
    });
    // Moving between dashes crosses the gaps, where the rail itself doesn't
    // take the pointer; a short delay keeps that from counting as leaving.
    railEl.addEventListener("mouseleave", () => {
      window.clearTimeout(railLeaveTimer);
      railLeaveTimer = window.setTimeout(() => {
        railHovered = false;
        railEl?.classList.remove("cub-message-rail--hovered");
        if (windowStale) layoutWindow();
      }, RAIL_LEAVE_DELAY_MS);
    });
    document.body.appendChild(railEl);
    renderedKeys = "";
  }

  const orderKeys = entries.map((e) => e.key).join("");
  if (orderKeys !== renderedKeys) {
    renderedKeys = orderKeys;
    rebuildMarkers();
  }
  anchorTo(scroller);

  // Re-observe only the mounted messages so active tracking follows the viewport
  // as claude.ai swaps nodes in and out during scroll.
  ioObserver?.disconnect();
  ioObserver = new IntersectionObserver(() => updateActiveFromViewport(), { threshold: 0 });
  for (const entry of entries) {
    if (entry.el && entry.el.isConnected) ioObserver.observe(entry.el);
  }

  if (!scrollBound) {
    scrollBound = true;
    let raf = 0;
    window.addEventListener(
      "scroll",
      () => {
        if (raf) return;
        raf = window.requestAnimationFrame(() => {
          raf = 0;
          updateActiveFromViewport();
        });
      },
      { capture: true, passive: true },
    );
  }

  updateActiveFromViewport();
};
