import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCompactPrompt, CacheTimer, ContentApp, currentChatTitle } from "../content/ContentApp";
import type { ChatUsage, Settings } from "../shared/types";

const settings: Settings = {
  showOverlay: true,
  mode: "compact",
  barMetric: "session",
  ringTarget: "context",
  showBar: true,
  showBarLabel: false,
  showWheel: true,
  showWheelLabel: false,
  contextDisplay: "text",
  showPace: true,
  showMessageRail: true,
  paceSurplusFormat: "percent",
  weeklyMetricsEnabled: true,
  weeklyEstimateDisplay: "active_hours",
  weeklyManualWorkDays: [1, 2, 3, 4, 5],
  weeklyManualActiveHoursPerDay: 10,
  weeklyManualStartHour: 9,
  hasSeenTour: true,
  seenThreadViewIntro: true,
  resetBannerScope: "claude",
  threadSidebar: false,
  threadSidebarSort: "edited",
  threadAutoSettle: "1d",
  betaLearnedPace: false,
  betaCompactButton: false,
  legacyPromptClipboard: false,
  legacyCacheTimer: false,
};

const hoverContext = () => {
  const wrap = document.querySelector(".cub-wheel-wrap");
  if (!wrap) throw new Error("context ring not rendered");
  fireEvent.mouseEnter(wrap);
};

const baseChatUsage: ChatUsage = {
  estimatedTokens: 24_000,
  currentContextTokens: 24_000,
  visibleMessageCount: 4,
  updatedAt: 123,
};

afterEach(() => {
  vi.useRealTimers();
});

describe("ContentApp", () => {
  it("leaves the prompt clipboard out unless it's turned back on under Legacy", () => {
    const { unmount } = render(<ContentApp settings={settings} chatUsage={baseChatUsage} />);
    expect(screen.queryByRole("button", { name: "Prompt clipboard" })).toBeNull();
    unmount();
    render(<ContentApp settings={{ ...settings, legacyPromptClipboard: true }} chatUsage={baseChatUsage} />);
    expect(screen.getByRole("button", { name: "Prompt clipboard" })).toBeInTheDocument();
  });

  it("opens the breakdown panel on hover even before a breakdown exists", () => {
    render(<ContentApp settings={settings} chatUsage={baseChatUsage} />);

    expect(screen.getByLabelText("Context window 12% full")).toBeInTheDocument();
    expect(document.querySelector(".cub-token-tooltip")).toBeNull();
    hoverContext();
    expect(screen.getByRole("dialog")).toHaveTextContent("24k of 200k · 12%");
  });

  it("renders the context window as a filling ring when set to ring", () => {
    const { container } = render(
      <ContentApp settings={{ ...settings, contextDisplay: "ring" }} chatUsage={baseChatUsage} />,
    );

    const button = container.querySelector("button.cub-ctx-percent");
    expect(button).toHaveAttribute("data-display", "ring");
    expect(button?.querySelector(".cub-token-ring")).toHaveStyle({ "--cub-token-percentage": "12%" });
    expect(button?.firstChild).toBe(button?.querySelector(".cub-token-ring"));
  });

  it("scales the context window to the active model", () => {
    const snapshot = (modelLabel: string) => ({
      source: "real" as const,
      capturedAt: Date.now(),
      modelLabel,
    });

    const { unmount } = render(
      <ContentApp settings={settings} chatUsage={baseChatUsage} realUsageSnapshot={snapshot("Opus 5")} />,
    );
    expect(screen.getByLabelText("Context window 2% full")).toBeInTheDocument();
    hoverContext();
    expect(screen.getByRole("dialog")).toHaveTextContent("24k of 1M");
    unmount();

    render(
      <ContentApp settings={settings} chatUsage={baseChatUsage} realUsageSnapshot={snapshot("Opus 4.8")} />,
    );
    expect(screen.getByLabelText("Context window 5% full")).toBeInTheDocument();
    hoverContext();
    expect(screen.getByRole("dialog")).toHaveTextContent("24k of 500k");
  });

  it("reads 0% on an empty chat instead of rounding the overhead up", () => {
    render(
      <ContentApp
        settings={settings}
        chatUsage={{ estimatedTokens: 0, currentContextTokens: 0, visibleMessageCount: 0, updatedAt: 1 }}
      />,
    );

    expect(screen.getByLabelText("Context window 0% full")).toBeInTheDocument();
    hoverContext();
    expect(screen.getByText("Nothing in the context window yet.")).toBeInTheDocument();
  });

  it("shows loading copy and spinner state while context is refreshing", () => {
    render(
      <ContentApp
        settings={settings}
        chatUsage={{
          ...baseChatUsage,
          isRefreshingContext: true,
        }}
      />,
    );

    expect(screen.getByLabelText("Context calculation loading")).toHaveAttribute("data-loading", "true");
    hoverContext();
    expect(screen.getByText("Calculating context usage...")).toBeInTheDocument();
  });

  it("says not used yet when the session is at zero with no session reset", () => {
    render(
      <ContentApp
        settings={settings}
        chatUsage={baseChatUsage}
        realUsageSnapshot={{
          source: "real",
          capturedAt: Date.now(),
          percentageUsed: 0,
          resetText: "resets in 7d",
          weeklyAllModelsPercentageUsed: 8,
          weeklyAllModelsResetText: "resets in 7d",
          weeklyAllModelsResetsAt: Date.now() + 7 * 24 * 60 * 60_000,
        }}
      />,
    );

    const sessionRow = screen.getByText("5-hour limit").closest(".cub-usage-row");
    expect(sessionRow).toHaveTextContent("not used yet");
    expect(sessionRow).not.toHaveTextContent("resets in 7d");
  });

  it("shows a weekly learning notice while smart weekly metrics are new", () => {
    render(
      <ContentApp
        settings={settings}
        chatUsage={baseChatUsage}
        realUsageSnapshot={{
          source: "real",
          capturedAt: Date.now(),
          percentageUsed: 20,
          sessionResetsAt: Date.now() + 2 * 60 * 60_000,
          weeklyAllModelsPercentageUsed: 30,
          weeklyAllModelsResetsAt: Date.now() + 4 * 24 * 60 * 60_000,
        }}
        weeklyUsageMetrics={{
          startedAt: Date.now() - 2 * 24 * 60 * 60_000,
          lastUpdatedAt: Date.now(),
          sampleCount: 4,
          activeDayBuckets: { "1": 2 },
          activeHourBuckets: { "14": 2 },
          activeSlotBuckets: { "1:14": 2 },
          averageActiveHoursPerDay: 2,
          confidence: "learning",
        }}
      />,
    );

    expect(screen.getByLabelText("Weekly usage estimate is still learning")).toBeInTheDocument();
    expect(screen.getByText("Weekly estimates may be inaccurate during the first week while Usage Bar learns your pattern.")).toBeInTheDocument();
  });

  it("renders a per-model weekly row for Max-plan scoped limits", () => {
    render(
      <ContentApp
        settings={settings}
        chatUsage={baseChatUsage}
        realUsageSnapshot={{
          source: "real",
          capturedAt: Date.now(),
          percentageUsed: 8,
          sessionResetsAt: Date.now() + 2 * 60 * 60_000,
          weeklyAllModelsPercentageUsed: 31,
          weeklyAllModelsResetsAt: Date.now() + 4 * 24 * 60 * 60_000,
          weeklyScopedLimits: [
            { modelLabel: "Sonnet", percentageUsed: 3, resetText: "resets in 1d 8h" },
          ],
        }}
      />,
    );

    expect(screen.getByText("Weekly · Sonnet")).toBeInTheDocument();
    expect(screen.getByText("3%")).toBeInTheDocument();
  });

  it("marks even pace on the 5-hour and weekly tracks but not per-model rows", () => {
    const now = Date.now();
    render(
      <ContentApp
        settings={settings}
        chatUsage={baseChatUsage}
        realUsageSnapshot={{
          source: "real",
          capturedAt: now,
          percentageUsed: 12,
          // 2.5h into the 5-hour window, 3.5 days into the week: both halfway.
          sessionResetsAt: now + 150 * 60_000,
          weeklyAllModelsPercentageUsed: 4,
          weeklyAllModelsResetsAt: now + 3.5 * 24 * 60 * 60_000,
          weeklyScopedLimits: [{ modelLabel: "Fable", percentageUsed: 0, resetText: "resets in 6d" }],
        }}
      />,
    );

    const tracks = document.querySelectorAll(".cub-usage-track");
    expect(tracks).toHaveLength(3);
    const lefts = Array.from(tracks, (track) => {
      const marker = track.querySelector<HTMLElement>(".cub-usage-pace");
      return marker ? Math.round(parseFloat(marker.style.left)) : null;
    });
    expect(lefts).toEqual([50, 50, null]);
  });

  it("hides the even-pace markers when pacing is off", () => {
    render(
      <ContentApp
        settings={{ ...settings, showPace: false }}
        chatUsage={baseChatUsage}
        realUsageSnapshot={{
          source: "real",
          capturedAt: Date.now(),
          percentageUsed: 12,
          sessionResetsAt: Date.now() + 2 * 60 * 60_000,
          weeklyAllModelsPercentageUsed: 4,
          weeklyAllModelsResetsAt: Date.now() + 4 * 24 * 60 * 60_000,
        }}
      />,
    );

    expect(document.querySelector(".cub-usage-pace")).toBeNull();
  });

  it("breathes the bar from 80% until the limit is hit", () => {
    const snapshot = (percentageUsed: number) => ({
      source: "real" as const,
      capturedAt: Date.now(),
      percentageUsed,
      sessionResetsAt: Date.now() + 2 * 60 * 60_000,
    });
    const nearLimit = () => document.querySelector(".cub-meter")?.getAttribute("data-near-limit");

    const { rerender } = render(
      <ContentApp settings={settings} chatUsage={baseChatUsage} realUsageSnapshot={snapshot(79)} />,
    );
    expect(nearLimit()).toBeNull();
    rerender(<ContentApp settings={settings} chatUsage={baseChatUsage} realUsageSnapshot={snapshot(80)} />);
    expect(nearLimit()).toBe("true");
    rerender(<ContentApp settings={settings} chatUsage={baseChatUsage} realUsageSnapshot={snapshot(95)} />);
    expect(nearLimit()).toBe("true");
    rerender(<ContentApp settings={settings} chatUsage={baseChatUsage} realUsageSnapshot={snapshot(100)} />);
    expect(nearLimit()).toBeNull();
  });

  it("offers Compact (beta) only past 250K tokens once the cache has expired", () => {
    const bigChat = (cacheExpiresAt: number | undefined, tokens = 300_000): ChatUsage => ({
      ...baseChatUsage,
      estimatedTokens: tokens,
      currentContextTokens: tokens,
      cacheExpiresAt,
    });
    const compact = () => screen.queryByRole("button", { name: /Compact this chat/ });
    const beta = { ...settings, betaCompactButton: true };

    const { rerender } = render(<ContentApp settings={beta} chatUsage={bigChat(Date.now() - 1_000)} />);
    expect(compact()).toBeInTheDocument();

    rerender(<ContentApp settings={beta} chatUsage={bigChat(Date.now() + 60_000)} />);
    expect(compact()).toBeNull();
    rerender(<ContentApp settings={beta} chatUsage={bigChat(Date.now() - 1_000, 200_000)} />);
    expect(compact()).toBeNull();
    rerender(<ContentApp settings={beta} chatUsage={bigChat(undefined)} />);
    expect(compact()).toBeNull();
    rerender(<ContentApp settings={settings} chatUsage={bigChat(Date.now() - 1_000)} />);
    expect(compact()).toBeNull();
  });

  it("asks Claude to update the chat's title for the new chat", () => {
    const original = document.title;
    document.title = "Oaxaca radish festival practice - Claude";
    expect(currentChatTitle()).toBe("Oaxaca radish festival practice");
    expect(buildCompactPrompt(currentChatTitle())).toMatch(
      /Keep it concise\. Begin with a title for the new chat on its own line: this chat is called “Oaxaca radish festival practice”, so update that title/,
    );
    // No chat name (a new chat's tab just says Claude): ask for a fresh title.
    document.title = "Claude";
    expect(currentChatTitle()).toBeNull();
    expect(buildCompactPrompt(null)).toMatch(/Begin with a short title for the new chat/);
    document.title = original;
  });

  it("shows Compact when the cache lapses while the chat is open", () => {
    vi.useFakeTimers();
    const chat: ChatUsage = {
      ...baseChatUsage,
      currentContextTokens: 300_000,
      cacheExpiresAt: Date.now() + 30_000,
    };
    render(<ContentApp settings={{ ...settings, betaCompactButton: true }} chatUsage={chat} />);
    expect(screen.queryByRole("button", { name: /Compact this chat/ })).toBeNull();
    act(() => {
      vi.advanceTimersByTime(31_000);
    });
    expect(screen.getByRole("button", { name: /Compact this chat/ })).toBeInTheDocument();
  });

  it("fills the bar from the Fable weekly-scoped limit when barMetric is weekly_fable", () => {
    render(
      <ContentApp
        settings={{ ...settings, barMetric: "weekly_fable", showBarLabel: true }}
        chatUsage={baseChatUsage}
        realUsageSnapshot={{
          source: "real",
          capturedAt: Date.now(),
          percentageUsed: 8,
          sessionResetsAt: Date.now() + 2 * 60 * 60_000,
          weeklyAllModelsPercentageUsed: 31,
          weeklyAllModelsResetsAt: Date.now() + 4 * 24 * 60 * 60_000,
          weeklyScopedLimits: [
            { modelLabel: "Fable 5", percentageUsed: 42, resetText: "resets in 2d" },
          ],
        }}
      />,
    );

    expect(screen.getByLabelText("Weekly · Fable 42%")).toBeInTheDocument();
  });

  it("shows an empty bar when weekly_fable is selected but the plan has no Fable limit", () => {
    render(
      <ContentApp
        settings={{ ...settings, barMetric: "weekly_fable", showBarLabel: true }}
        chatUsage={baseChatUsage}
        realUsageSnapshot={{
          source: "real",
          capturedAt: Date.now(),
          percentageUsed: 8,
          sessionResetsAt: Date.now() + 2 * 60 * 60_000,
          weeklyAllModelsPercentageUsed: 31,
          weeklyAllModelsResetsAt: Date.now() + 4 * 24 * 60 * 60_000,
        }}
      />,
    );

    expect(screen.getByLabelText("Weekly · Fable —")).toBeInTheDocument();
  });

  it("omits per-model weekly rows when no scoped limits exist (non-Max plans)", () => {
    render(
      <ContentApp
        settings={settings}
        chatUsage={baseChatUsage}
        realUsageSnapshot={{
          source: "real",
          capturedAt: Date.now(),
          percentageUsed: 8,
          sessionResetsAt: Date.now() + 2 * 60 * 60_000,
          weeklyAllModelsPercentageUsed: 31,
          weeklyAllModelsResetsAt: Date.now() + 4 * 24 * 60 * 60_000,
        }}
      />,
    );

    // The all-models row always renders; only the per-model scoped rows are gated.
    expect(screen.getByText("Weekly · all models")).toBeInTheDocument();
    expect(screen.queryByText(/Weekly · Sonnet|Weekly · Opus/)).not.toBeInTheDocument();
  });

  it("uses constant weekly pacing and hides learning UI when weekly learning is disabled", () => {
    render(
      <ContentApp
        settings={{ ...settings, weeklyMetricsEnabled: false }}
        chatUsage={baseChatUsage}
        realUsageSnapshot={{
          source: "real",
          capturedAt: Date.now(),
          percentageUsed: 20,
          sessionResetsAt: Date.now() + 2 * 60 * 60_000,
          weeklyAllModelsPercentageUsed: 30,
          weeklyAllModelsResetsAt: Date.now() + 4 * 24 * 60 * 60_000,
        }}
        weeklyUsageMetrics={{
          startedAt: Date.now() - 2 * 24 * 60 * 60_000,
          lastUpdatedAt: Date.now(),
          sampleCount: 4,
          activeDayBuckets: { "1": 2 },
          activeHourBuckets: { "14": 2 },
          activeSlotBuckets: { "1:14": 2 },
          averageActiveHoursPerDay: 2,
          confidence: "learning",
        }}
      />,
    );

    expect(screen.queryByLabelText("Weekly usage estimate is still learning")).not.toBeInTheDocument();
    expect(screen.getAllByText(/% at reset|active left/).length).toBeGreaterThan(0);
  });

  it("shows the weekly projection as a percent at reset when chosen", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T14:00:00"));

    render(
      <ContentApp
        settings={{ ...settings, weeklyEstimateDisplay: "percent_at_reset", weeklyMetricsEnabled: false }}
        chatUsage={baseChatUsage}
        realUsageSnapshot={{
          source: "real",
          capturedAt: Date.now(),
          percentageUsed: 20,
          sessionResetsAt: Date.now() + 2 * 60 * 60_000,
          weeklyAllModelsPercentageUsed: 50,
          weeklyAllModelsResetsAt: new Date("2026-06-08T00:00:00").getTime(),
        }}
      />,
    );

    // The same 50% that shows as a Monday run-out time in days/time mode.
    expect(screen.getByText("100% at reset")).toHaveAttribute("data-kind", "bad");
    expect(screen.queryByText(/empty |active left/)).not.toBeInTheDocument();
  });

  it("shows a calendar run-out time when weekly display is days and time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T14:00:00"));

    render(
      <ContentApp
        settings={{ ...settings, weeklyEstimateDisplay: "calendar_time", weeklyMetricsEnabled: false }}
        chatUsage={baseChatUsage}
        realUsageSnapshot={{
          source: "real",
          capturedAt: Date.now(),
          percentageUsed: 20,
          sessionResetsAt: Date.now() + 2 * 60 * 60_000,
          weeklyAllModelsPercentageUsed: 50,
          weeklyAllModelsResetsAt: new Date("2026-06-08T00:00:00").getTime(),
        }}
      />,
    );

    // 50% gone by Monday afternoon: runs out within the day or overnight.
    expect(screen.getByText(/^empty (Mon|Tue) \d{1,2}:\d{2}\s?[AP]M$/)).toHaveAttribute("data-kind", "bad");
  });

  it("marks a projected weekly run-out as bad in active-hours mode", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T14:00:00"));

    render(
      <ContentApp
        settings={{ ...settings, weeklyMetricsEnabled: false }}
        chatUsage={baseChatUsage}
        realUsageSnapshot={{
          source: "real",
          capturedAt: Date.now(),
          percentageUsed: 20,
          sessionResetsAt: Date.now() + 2 * 60 * 60_000,
          weeklyAllModelsPercentageUsed: 10,
          weeklyAllModelsResetsAt: new Date("2026-06-08T00:00:00").getTime(),
        }}
      />,
    );

    expect(screen.queryByText("100% at reset")).not.toBeInTheDocument();
    expect(screen.getByText(/^~\d+h active left$/)).toHaveAttribute("data-kind", "bad");
  });

  it("shows a bad percent-at-reset label for a depleted 5-hour session on first render", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T14:00:00"));

    render(
      <ContentApp
        settings={{ ...settings, paceSurplusFormat: "percent" }}
        chatUsage={baseChatUsage}
        realUsageSnapshot={{
          source: "real",
          capturedAt: Date.now(),
          percentageUsed: 100,
          sessionResetsAt: Date.now() + 2 * 60 * 60_000,
        }}
      />,
    );

    expect(screen.getByText("100% at reset")).toHaveAttribute("data-kind", "bad");
  });

  it("recomputes the depleted percent-at-reset label when pace is toggled back on", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T14:00:00"));

    const snapshot = {
      source: "real" as const,
      capturedAt: Date.now(),
      percentageUsed: 100,
      sessionResetsAt: Date.now() + 2 * 60 * 60_000,
    };

    const { rerender } = render(
      <ContentApp
        settings={{ ...settings, showPace: false, paceSurplusFormat: "percent" }}
        chatUsage={baseChatUsage}
        realUsageSnapshot={snapshot}
      />,
    );

    expect(screen.queryByText("100% at reset")).not.toBeInTheDocument();

    rerender(
      <ContentApp
        settings={{ ...settings, showPace: true, paceSurplusFormat: "percent" }}
        chatUsage={baseChatUsage}
        realUsageSnapshot={snapshot}
      />,
    );

    expect(screen.getByText("100% at reset")).toHaveAttribute("data-kind", "bad");
  });
});

describe("CacheTimer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses the exact cache expiry when available", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-25T12:00:00.000Z"));

    render(<CacheTimer cacheExpiresAt={Date.now() + 90_000} fallbackStartedAt={Date.now() - 30_000} />);

    expect(screen.getByRole("timer")).toHaveAttribute("aria-label", "Prompt cache expires in 1:30");
    expect(screen.getByText("1:30")).toBeInTheDocument();
  });

  it("falls back to the stop-button timer when no exact expiry is available", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-25T12:00:00.000Z"));

    render(<CacheTimer fallbackStartedAt={Date.now() - 30_000} />);

    expect(screen.getByRole("timer")).toHaveAttribute("aria-label", "Prompt cache expires in 4:30");
    expect(screen.getByText("4:30")).toBeInTheDocument();
  });

  it("shows a placeholder when no timer source is available", () => {
    render(<CacheTimer />);

    expect(screen.getByRole("status")).toHaveTextContent("cache unknown");
  });
});
