import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeCardPos, OnboardingTour } from "../content/OnboardingTour";

const setWindow = (width: number, height: number) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
};

const card = { width: 280, height: 250 };

describe("computeCardPos", () => {
  beforeEach(() => setWindow(1024, 768));

  it("sits above the target when it fits, else below", () => {
    expect(computeCardPos({ top: 400, left: 400, width: 200, height: 20 }, card)).toMatchObject({ top: 131, arrowSide: "bottom" });
    expect(computeCardPos({ top: 100, left: 400, width: 200, height: 20 }, card)).toMatchObject({ top: 139, arrowSide: "top" });
  });

  it("sits beside a target too tall to go above or below, without covering it", () => {
    const rect = { top: 200, left: 320, width: 600, height: 400 };
    const pos = computeCardPos(rect, card);
    expect(pos.arrowSide).toBe("none");
    expect(pos.left + card.width).toBeLessThan(rect.left);
  });

  it("stays in the window when nothing fits", () => {
    setWindow(360, 400);
    const pos = computeCardPos({ top: 100, left: 20, width: 320, height: 200 }, card);
    expect(pos.top).toBeGreaterThanOrEqual(8);
    expect(pos.top + card.height).toBeLessThanOrEqual(392);
    expect(pos.arrowSide).toBe("none");
  });
});

describe("OnboardingTour", () => {
  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const root = () => document.querySelector(".cub-tour-root")!;
  const spotlight = () => document.querySelector<HTMLElement>(".cub-tour-spotlight")!;

  beforeEach(() => {
    vi.useFakeTimers();
    setWindow(1024, 768);
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
    window.history.replaceState(null, "", "/new");
    document.body.insertAdjacentHTML("beforeend", '<div class="cub-bar-cell" id="target"></div>');
    document.getElementById("target")!.getBoundingClientRect = () => new DOMRect(300, 500, 200, 20);
  });

  afterEach(() => {
    cleanup();
    document.getElementById("target")?.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("changes card and spotlight together, once the old card has faded out", async () => {
    render(<OnboardingTour onComplete={vi.fn()} />);
    await advance(200);
    expect(root()).not.toHaveClass("cub-tour-fading");
    expect(spotlight()).toHaveClass("cub-tour-spotlight--closed");

    fireEvent.click(screen.getByRole("button", { name: "Next →" }));
    await advance(100);
    // Fading: still the old step, and the page is still dimmed.
    expect(root()).toHaveClass("cub-tour-fading");
    expect(screen.getByText("1 of 9")).toBeInTheDocument();
    expect(spotlight()).toBeInTheDocument();

    await advance(200);
    expect(root()).not.toHaveClass("cub-tour-fading");
    expect(screen.getByText("2 of 9")).toBeInTheDocument();
    expect(spotlight().style.top).toBe("490px");
    expect(spotlight()).not.toHaveClass("cub-tour-spotlight--closed");
  });

  it("isn't a dialog, which would stop Claude's settings shortcut from working", async () => {
    render(<OnboardingTour onComplete={vi.fn()} />);
    await advance(200);
    expect(screen.getByRole("region", { name: /Welcome to Claude Usage Bar/ })).toBeInTheDocument();
    // What Claude checks before opening settings: any dialog, or focus in one.
    expect(document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')).toBeNull();
  });

  it("moves one step however fast Next is pressed", async () => {
    render(<OnboardingTour onComplete={vi.fn()} />);
    await advance(200);
    const next = screen.getByRole("button", { name: "Next →" });
    fireEvent.click(next);
    fireEvent.click(next);
    fireEvent.click(next);
    await advance(1_000);
    expect(screen.getByText("2 of 9")).toBeInTheDocument();
  });

  it("follows a target that moves", async () => {
    render(<OnboardingTour onComplete={vi.fn()} />);
    await advance(200);
    fireEvent.click(screen.getByRole("button", { name: "Next →" }));
    await advance(300);
    document.getElementById("target")!.getBoundingClientRect = () => new DOMRect(300, 600, 200, 20);
    await advance(800);
    expect(spotlight().style.top).toBe("590px");
    expect(spotlight()).not.toHaveClass("cub-tour-spotlight--glide");
  });

  it("lets go of the details panel when it goes away", () => {
    const { unmount } = render(<OnboardingTour onComplete={vi.fn()} />);
    document.body.classList.add("cub-tour-bar-open");
    unmount();
    expect(document.body).not.toHaveClass("cub-tour-bar-open");
  });
});
