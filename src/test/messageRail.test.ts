import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeMessageRail, tickMessageRail } from "../content/messageRail";

// jsdom lacks IntersectionObserver / rAF; the rail only needs them to exist.
class NoopIO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const RAIL = "#claude-user-message-rail";
let nextTop = 0;
let convoSeq = 0;

// The rail holds module-level state across ticks (by design). Each test gets a
// unique conversation path so the conversation-change reset gives it a clean list.
const newConversation = (): void => {
  window.history.pushState({}, "", `/chat/conversation-${++convoSeq}`);
};

// Append a user message whose vertical position increases with insertion order,
// so the rail's position-based ordering is deterministic under jsdom (which
// otherwise reports every rect as zero).
const addUserMessage = (text: string): HTMLElement => {
  const el = document.createElement("div");
  el.setAttribute("data-testid", "user-message");
  el.textContent = text;
  const top = (nextTop += 100);
  el.getBoundingClientRect = () =>
    ({ top, height: 50, bottom: top + 50, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  document.body.appendChild(el);
  return el;
};

const markerCount = (): number => document.querySelectorAll(`${RAIL} .cub-message-rail-marker`).length;

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", NoopIO);
  vi.stubGlobal("requestAnimationFrame", () => 0);
  newConversation();
  document.body.innerHTML = "";
  nextTop = 0;
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("message rail", () => {
  it("keeps a marker for every message seen, even after it is virtualized out of the DOM", () => {
    const a = addUserMessage("first");
    const b = addUserMessage("second");
    const c = addUserMessage("third");
    const d = addUserMessage("fourth");
    tickMessageRail();
    expect(markerCount()).toBe(4);

    // Simulate claude.ai unmounting the middle messages as the user scrolls.
    b.remove();
    c.remove();
    tickMessageRail();

    // They must NOT be dropped from the rail — this is the bug being fixed.
    expect(markerCount()).toBe(4);

    // The still-mounted messages keep working; the list stays complete.
    a.remove();
    d.remove();
    addUserMessage("fifth");
    tickMessageRail();
    expect(markerCount()).toBe(5);
  });

  it("does not show a rail below the minimum message count", () => {
    addUserMessage("only one");
    tickMessageRail();
    expect(document.querySelector(RAIL)).toBeNull();
  });

  it("resets the accumulated list when the conversation changes", () => {
    addUserMessage("a");
    addUserMessage("b");
    addUserMessage("c");
    tickMessageRail();
    expect(markerCount()).toBe(3);

    // Navigate to a different chat and render a fresh, shorter transcript.
    newConversation();
    document.body.innerHTML = "";
    nextTop = 0;
    addUserMessage("x");
    addUserMessage("y");
    tickMessageRail();

    // Old conversation's markers must be gone, not carried over.
    expect(markerCount()).toBe(2);
  });

  it("doesn't take the previous chat's messages, still on the page after the URL changes, for the new chat's", () => {
    const old = [addUserMessage("a"), addUserMessage("b")];
    tickMessageRail();
    expect(markerCount()).toBe(2);

    // The URL changes first; the old transcript is swapped out a moment later.
    newConversation();
    tickMessageRail();
    expect(document.querySelector(RAIL)).toBeNull();
    old.forEach((el) => el.remove());
    addUserMessage("x");
    addUserMessage("y");
    addUserMessage("z");
    tickMessageRail();
    expect(markerCount()).toBe(3);
    expect([...document.querySelectorAll<HTMLElement>(`${RAIL} .cub-message-rail-marker`)].map((m) => m.title)).toEqual([
      "x",
      "y",
      "z",
    ]);
  });

  const shownMarkers = (): HTMLElement[] =>
    [...document.querySelectorAll<HTMLElement>(`${RAIL} .cub-message-rail-marker`)].filter(
      (m) => !m.classList.contains("cub-message-rail-marker--out"),
    );
  const arrow = (dir: "up" | "down"): HTMLElement =>
    document.querySelector<HTMLElement>(`${RAIL} .cub-message-rail-more--${dir}`)!;
  const arrowShown = (dir: "up" | "down"): boolean =>
    document.querySelector(RAIL)!.classList.contains("cub-message-rail--windowed") &&
    !arrow(dir).classList.contains("cub-message-rail-more--none");

  it("shows every dash and no arrows in a short thread", () => {
    for (let i = 0; i < 15; i++) addUserMessage(`m${i}`);
    tickMessageRail();
    expect(shownMarkers()).toHaveLength(15);
    expect(arrowShown("up")).toBe(false);
    expect(arrowShown("down")).toBe(false);
  });

  it("shows only a window of dashes around the active one in a long thread, with arrows where there's more", () => {
    for (let i = 0; i < 40; i++) addUserMessage(`m${i}`);
    tickMessageRail();
    // Every message still has a marker; only 11 are shown.
    expect(markerCount()).toBe(40);
    const shown = shownMarkers();
    expect(shown).toHaveLength(11);
    // jsdom puts message 4 nearest the middle of the viewport, so the window
    // starts at the top: nothing above, more below.
    expect(shown[0].title).toBe("m0");
    expect(arrowShown("up")).toBe(false);
    expect(arrowShown("down")).toBe(true);
    // Arrows say only that there's more; no counts.
    expect(arrow("down").textContent).toBe("");
  });

  it("opens a picker with every message from an arrow, and picks one from the keyboard", () => {
    const els: HTMLElement[] = [];
    for (let i = 0; i < 40; i++) els.push(addUserMessage(`m${i}`));
    const scrolled: string[] = [];
    els.forEach((el) => (el.scrollIntoView = () => scrolled.push(el.textContent ?? "")));
    tickMessageRail();

    arrow("down").click();
    const ticks = document.querySelectorAll(`${RAIL} .cub-message-rail-tick`);
    expect(ticks).toHaveLength(40);
    expect(document.querySelector(RAIL)!.classList.contains("cub-message-rail--picking")).toBe(true);

    // Starts on the message being read (m3); one down and Enter jumps to m4.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    expect(document.querySelector(`${RAIL} .cub-message-rail-tip`)!.textContent).toBe("m4");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(scrolled).toEqual(["m4"]);
    expect(document.querySelector(`${RAIL} .cub-message-rail-picker`)).toBeNull();
  });

  it("closes the picker on Escape and goes back to the window", () => {
    for (let i = 0; i < 40; i++) addUserMessage(`m${i}`);
    tickMessageRail();
    arrow("down").click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.querySelector(`${RAIL} .cub-message-rail-picker`)).toBeNull();
    expect(shownMarkers()).toHaveLength(11);
  });

  it("keeps a virtualized message's words for its label", () => {
    const els: HTMLElement[] = [];
    for (let i = 0; i < 20; i++) els.push(addUserMessage(`message number ${i}`));
    tickMessageRail();
    els[1].remove();
    addUserMessage("a new one");
    tickMessageRail();
    expect(document.querySelectorAll<HTMLElement>(`${RAIL} .cub-message-rail-marker`)[1].title).toBe("message number 1");
  });

  // A chat scroller that ends at x=800 (an artifact panel fills the rest of a
  // 1024px window), holding messages whose right edge is `messageRight`.
  const chatBesidePanel = (messageRight: number): HTMLElement => {
    const scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    Object.defineProperty(scroller, "scrollHeight", { value: 4000 });
    Object.defineProperty(scroller, "clientHeight", { value: 600 });
    scroller.getBoundingClientRect = () =>
      ({ top: 60, bottom: 660, left: 0, right: 800, width: 800, height: 600, x: 0, y: 60, toJSON: () => ({}) }) as DOMRect;
    document.body.appendChild(scroller);
    for (let i = 0; i < 4; i++) {
      const el = addUserMessage(`m${i}`);
      const rect = el.getBoundingClientRect();
      el.getBoundingClientRect = () =>
        ({ ...rect.toJSON(), top: rect.top, height: 50, bottom: rect.bottom, left: messageRight - 300, right: messageRight, width: 300 }) as DOMRect;
      scroller.appendChild(el);
    }
    return scroller;
  };
  const rail = (): HTMLElement => document.querySelector<HTMLElement>(RAIL)!;

  it("sits over the chat, not the panel beside it", () => {
    vi.stubGlobal("innerWidth", 1024);
    vi.stubGlobal("innerHeight", 768);
    chatBesidePanel(600);
    tickMessageRail();
    // 1024 − 800 to the chat's edge, plus the usual 20px inset.
    expect(rail().style.right).toBe("244px");
    expect(rail().style.top).toBe("360px");
    expect(rail().classList.contains("cub-message-rail--compact")).toBe(false);
  });

  it("turns the dashes into dots when they'd overlap the messages", () => {
    vi.stubGlobal("innerWidth", 1024);
    vi.stubGlobal("innerHeight", 768);
    // The rail's left edge would be at 1024 − 244 − 36 = 744; messages reach 760.
    chatBesidePanel(760);
    tickMessageRail();
    expect(rail().classList.contains("cub-message-rail--compact")).toBe(true);
  });

  it("hides while a panel covers the chat, and comes back when it's gone", () => {
    vi.stubGlobal("innerWidth", 1024);
    vi.stubGlobal("innerHeight", 768);
    const scroller = chatBesidePanel(600);
    const doc = document.createElement("iframe");
    document.body.appendChild(doc);
    const original = document.elementsFromPoint;
    try {
      // A doc drawn over the whole chat column (narrow window): the scroller
      // keeps its box, but what's on top is the doc.
      let covered = true;
      document.elementsFromPoint = () => {
        const stack = [...document.querySelectorAll<HTMLElement>(`${RAIL}, ${RAIL} *`)];
        return covered ? [...stack, doc, scroller] : [...stack, scroller.firstElementChild as Element, scroller];
      };
      tickMessageRail();
      expect(rail().style.display).toBe("none");

      // The doc closes: the rail's own nodes over the scroller don't count.
      covered = false;
      tickMessageRail();
      expect(rail().style.display).toBe("");
      expect(rail().style.right).toBe("244px");
    } finally {
      document.elementsFromPoint = original;
    }
  });

  it("goes away when switched off", () => {
    addUserMessage("a");
    addUserMessage("b");
    tickMessageRail();
    removeMessageRail();
    expect(document.querySelector(RAIL)).toBeNull();
  });
});
