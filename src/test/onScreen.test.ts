import { afterEach, describe, expect, it, vi } from "vitest";
import { isShownOnScreen } from "../content/onScreen";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("isShownOnScreen", () => {
  const box = (el: Element, left: number, top: number, width: number, height: number) =>
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
      left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}),
    } as DOMRect);

  const setup = () => {
    document.body.innerHTML = `
      <div data-testid="composer"><div data-testid="card"><button>+</button></div></div>
      <iframe data-testid="doc"></iframe>
      <div id="claude-usage-bar-root"><div class="cub-root"></div></div>
    `;
    const composer = document.querySelector('[data-testid="composer"]') as HTMLElement;
    box(composer, 16, 600, 408, 120);
    return {
      composer,
      card: document.querySelector('[data-testid="card"]') as HTMLElement,
      doc: document.querySelector('[data-testid="doc"]') as HTMLElement,
      bar: document.querySelector(".cub-root") as HTMLElement,
    };
  };

  const original = document.elementsFromPoint;
  afterEach(() => {
    document.elementsFromPoint = original;
  });

  it("is shown when the composer is what's on top", () => {
    const { composer, card } = setup();
    document.elementsFromPoint = () => [card, composer, document.body];
    expect(isShownOnScreen(composer)).toBe(true);
  });

  it("is still shown while the tour marks <body> with a class of ours", () => {
    const { composer, card, bar } = setup();
    document.body.classList.add("cub-tour-bar-open");
    document.elementsFromPoint = () => [bar, card, composer, document.body];
    expect(isShownOnScreen(composer)).toBe(true);
    document.body.classList.remove("cub-tour-bar-open");
  });

  it("is hidden under a doc panel drawn over it, though it keeps its box", () => {
    const { composer, card, doc } = setup();
    document.elementsFromPoint = () => [doc, card, composer, document.body];
    expect(isShownOnScreen(composer)).toBe(false);
  });

  it("tests only the part inside the viewport", () => {
    const { composer, card } = setup();
    // A transcript taller than the window: its middle is below the fold.
    box(composer, 0, 60, 800, 4000);
    const ys: number[] = [];
    document.elementsFromPoint = (_x: number, y: number) => {
      ys.push(y);
      return [card];
    };
    expect(isShownOnScreen(composer)).toBe(true);
    expect(ys.every((y) => y === (60 + window.innerHeight) / 2)).toBe(true);
  });

  it("looks past our own bar and message rail sitting over it", () => {
    const { composer, card, bar } = setup();
    const rail = document.createElement("nav");
    rail.className = "cub-message-rail";
    document.body.appendChild(rail);
    document.elementsFromPoint = () => [rail, bar, card, composer];
    expect(isShownOnScreen(composer)).toBe(true);
  });

  it("stays shown when only part of it is covered (e.g. a menu)", () => {
    const { composer, card, doc } = setup();
    document.elementsFromPoint = (x: number) => (x < 200 ? [doc, card] : [card]);
    expect(isShownOnScreen(composer)).toBe(true);
  });

  it("is hidden without a box or when off screen", () => {
    const { composer } = setup();
    document.elementsFromPoint = () => [];
    expect(isShownOnScreen(composer)).toBe(false);
    box(composer, 16, 2000, 408, 120);
    document.elementsFromPoint = () => [composer];
    expect(isShownOnScreen(composer)).toBe(false);
    box(composer, 0, 0, 0, 0);
    document.elementsFromPoint = () => [composer];
    expect(isShownOnScreen(composer)).toBe(false);
  });
});
