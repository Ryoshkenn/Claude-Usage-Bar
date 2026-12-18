import { afterEach, describe, expect, it, vi } from "vitest";
import { keepInViewport } from "../content/viewportClamp";

function panelAt(left: number, width: number): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  // Reports where it would be with the current margin applied.
  el.getBoundingClientRect = () => {
    const shift = Number.parseFloat(el.style.marginLeft || "0");
    const l = left + shift;
    return { left: l, right: l + width, width, height: 100, top: 0, bottom: 100, x: l, y: 0, toJSON() {} } as DOMRect;
  };
  return el;
}

describe("keepInViewport", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  function viewport(width: number) {
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(width);
  }

  it("leaves a panel that fits alone", () => {
    viewport(1000);
    const el = panelAt(100, 330);
    keepInViewport(el);
    expect(el.style.marginLeft).toBe("");
  });

  it("pushes a panel off the left edge back in", () => {
    viewport(1000);
    const el = panelAt(-60, 330);
    keepInViewport(el);
    expect(el.style.marginLeft).toBe("68px");
  });

  it("pulls a panel off the right edge back in", () => {
    viewport(1000);
    const el = panelAt(800, 330);
    keepInViewport(el);
    expect(el.style.marginLeft).toBe("-138px");
  });

  it("pins a panel wider than the screen to the left gap", () => {
    viewport(300);
    const el = panelAt(-20, 330);
    keepInViewport(el);
    expect(el.style.marginLeft).toBe("28px");
  });

  it("re-measures from scratch so an old nudge doesn't stack", () => {
    viewport(1000);
    const el = panelAt(-60, 330);
    keepInViewport(el);
    keepInViewport(el);
    expect(el.style.marginLeft).toBe("68px");
  });
});
