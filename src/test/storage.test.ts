import { describe, expect, it } from "vitest";
import {
  appendDailyModelUsage,
  appendUsageHistoryEntry,
  clearWeeklyUsageMetrics,
  containsUnsafeConversationFields,
  getClaudeLanguage,
  getDailyModelHistory,
  getStorage,
  getUsageHistory,
  isExtensionContextInvalidatedError,
  resetUsage,
  saveChatUsage,
  saveRealUsageSnapshot,
  updateSettings,
  type StorageAdapter,
} from "../shared/storage";

const createAdapter = (initial: Record<string, unknown> = {}): StorageAdapter & { data: Record<string, unknown> } => {
  const adapter = {
    data: { ...initial },
    async get(keys?: string[] | string | Record<string, unknown> | null) {
      if (!keys) {
        return { ...this.data };
      }
      if (Array.isArray(keys)) {
        return Object.fromEntries(keys.map((key) => [key, this.data[key]]));
      }
      if (typeof keys === "string") {
        return { [keys]: this.data[keys] };
      }
      return Object.fromEntries(Object.keys(keys).map((key) => [key, this.data[key] ?? keys[key]]));
    },
    async set(items: Record<string, unknown>) {
      this.data = { ...this.data, ...items };
    },
    async remove(keys: string[] | string) {
      const list = Array.isArray(keys) ? keys : [keys];
      list.forEach((key) => {
        delete this.data[key];
      });
    },
  };
  return adapter;
};

describe("storage helpers", () => {
  it("detects Chrome extension context invalidation errors", () => {
    expect(isExtensionContextInvalidatedError(new Error("Extension context invalidated."))).toBe(true);
    expect(isExtensionContextInvalidatedError(new Error("other storage failure"))).toBe(false);
  });

  it("falls back to defaults when Chrome storage is unavailable after extension reload", async () => {
    const adapter: StorageAdapter = {
      async get() {
        throw new Error("Extension context invalidated.");
      },
      async set() {
        throw new Error("Extension context invalidated.");
      },
      async remove() {
        throw new Error("Extension context invalidated.");
      },
    };

    const state = await getStorage(adapter);

    expect(state.settings.showOverlay).toBe(true);
    expect(state.dailyUsage.messagesUsed).toBe(0);
    await expect(saveChatUsage({ estimatedTokens: 1, visibleMessageCount: 1, updatedAt: 1 }, adapter)).resolves.toBeUndefined();
    await expect(resetUsage(adapter)).resolves.toBeUndefined();
  });

  it("reads defaults", async () => {
    const state = await getStorage(createAdapter());
    expect(state.settings).toEqual({
      showOverlay: true,
      barMetric: "session",
      showBar: true,
      showBarLabel: true,
      showWheel: true,
      contextDisplay: "ring",
      showPace: true,
      showMessageRail: true,
      paceSurplusFormat: "percent",
      weeklyMetricsEnabled: true,
      weeklyEstimateDisplay: "active_hours",
      weeklyManualWorkDays: [1, 2, 3, 4, 5],
      weeklyManualActiveHoursPerDay: 5,
      weeklyManualStartHour: 9,
      hasSeenTour: false,
      seenThreadViewIntro: false,
      resetBannerScope: "claude",
      threadSidebar: false,
      threadSidebarSort: "edited",
      threadAutoSettle: "1d",
    });
    expect(state.dailyUsage.messagesUsed).toBe(0);
    expect(state.chatUsage.estimatedTokens).toBe(0);
    expect(state.weeklyUsageMetrics.confidence).toBe("learning");
  });

  it("keeps the bar's percentage off for someone who had turned it off", async () => {
    const state = await getStorage(createAdapter({ settings: { showBarLabel: false } }));
    expect(state.settings.showBarLabel).toBe(false);
  });

  it("migrates the removed \"design\" metric to weekly", async () => {
    const adapter = createAdapter({ settings: { barMetric: "design" } });
    const state = await getStorage(adapter);
    expect(state.settings.barMetric).toBe("weekly");
  });

  it("drops the removed clipboard, cache timer and Compact switches, leaving saved prompts alone", async () => {
    const saved = [{ id: "a", title: "Review", content: "Review this", createdAt: 1 }];
    const adapter = createAdapter({
      settings: {
        showClipboard: true,
        showCacheTimer: true,
        legacyPromptClipboard: true,
        legacyCacheTimer: true,
        betaCompactButton: true,
      },
      prompts: saved,
    });
    const { settings } = await getStorage(adapter);
    for (const key of ["showClipboard", "showCacheTimer", "legacyPromptClipboard", "legacyCacheTimer", "betaCompactButton"]) {
      expect(settings).not.toHaveProperty(key);
    }
    await updateSettings({ showBar: true }, adapter);
    expect(adapter.data.settings).not.toHaveProperty("legacyPromptClipboard");
    expect(adapter.data.prompts).toEqual(saved);
  });

  it("drops the beta learned pace switch; the weekly marker always follows the learned week", async () => {
    const adapter = createAdapter({ settings: { betaLearnedPace: true } });
    const { settings } = await getStorage(adapter);
    expect(settings).not.toHaveProperty("betaLearnedPace");

    await updateSettings({ showPace: true }, adapter);
    expect(adapter.data.settings).not.toHaveProperty("betaLearnedPace");
  });

  it("drops the unused overlay mode and the wheel's metric and label", async () => {
    const adapter = createAdapter({ settings: { mode: "expanded", ringTarget: "session", showWheelLabel: true } });
    const { settings } = await getStorage(adapter);
    expect(settings).not.toHaveProperty("mode");
    expect(settings).not.toHaveProperty("ringTarget");
    expect(settings).not.toHaveProperty("showWheelLabel");

    await updateSettings({ showPace: true }, adapter);
    expect(adapter.data.settings).not.toHaveProperty("mode");
    expect(adapter.data.settings).not.toHaveProperty("ringTarget");
  });

  it("honors stored bar and navigator toggles instead of forcing defaults", async () => {
    const adapter = createAdapter({ settings: { showBar: false, showMessageRail: false } });
    const state = await getStorage(adapter);
    expect(state.settings.showBar).toBe(false);
    expect(state.settings.showMessageRail).toBe(false);

    const updated = await updateSettings({ showBar: false }, createAdapter());
    expect(updated.showBar).toBe(false);
    const reread = await getStorage(createAdapter({ settings: updated }));
    expect(reread.settings.showBar).toBe(false);
  });

  it("defaults weekly learning on", async () => {
    const state = await getStorage(createAdapter());

    expect(state.settings.weeklyMetricsEnabled).toBe(true);
  });

  it("drops settings removed in the settings rework", async () => {
    const adapter = createAdapter({
      settings: { weeklyPaceMode: "manual", weeklyManualWorkDays: [1, 3], resetBannerSession: false, resetBannerWeekly: true },
    });
    const state = await getStorage(adapter);
    expect(state.settings).not.toHaveProperty("weeklyPaceMode");
    expect(state.settings).not.toHaveProperty("resetBannerSession");
    expect(state.settings).not.toHaveProperty("resetBannerWeekly");
    // A schedule from the old manual mode is kept as the learning fallback.
    expect(state.settings.weeklyManualWorkDays).toEqual([1, 3]);
    // Muting only one window used to leave the other on; banners now cover both.
    expect(state.settings.resetBannerScope).toBe("claude");

    // The next write persists the cleaned-up object.
    await updateSettings({ showPace: true }, adapter);
    expect(adapter.data.settings).not.toHaveProperty("weeklyPaceMode");
  });

  it("turns reset banners off for anyone who had muted both windows", async () => {
    const adapter = createAdapter({
      settings: { resetBannerScope: "everywhere", resetBannerSession: false, resetBannerWeekly: false },
    });
    expect((await getStorage(adapter)).settings.resetBannerScope).toBe("off");

    // Picking a scope again sticks: the legacy flags are gone after the write.
    await updateSettings({ resetBannerScope: "claude" }, adapter);
    expect((await getStorage(adapter)).settings.resetBannerScope).toBe("claude");
  });

  it("drops the thread view's removed task-alert and recent-count settings", async () => {
    const adapter = createAdapter({
      settings: { threadSidebar: true, threadDoneAlerts: "everywhere", threadSidebarRecentCount: 8 },
    });
    const { settings } = await getStorage(adapter);
    expect(settings).not.toHaveProperty("threadDoneAlerts");
    expect(settings).not.toHaveProperty("threadSidebarRecentCount");
    expect(settings.threadSidebar).toBe(true);
  });

  it("drops the removed language picker setting; the UI follows Claude's language", async () => {
    const adapter = createAdapter({ settings: { language: "ja", showOverlay: false } });
    const { settings } = await getStorage(adapter);
    expect(settings).not.toHaveProperty("language");
    expect(settings.showOverlay).toBe(false);

    await updateSettings({ showPace: true }, adapter);
    expect(adapter.data.settings).not.toHaveProperty("language");
  });

  it("reads Claude's language tag mirrored by the content script", async () => {
    expect(await getClaudeLanguage(createAdapter())).toBeUndefined();
    expect(await getClaudeLanguage(createAdapter({ claudeLanguage: 42 }))).toBeUndefined();
    expect(await getClaudeLanguage(createAdapter({ claudeLanguage: "fr-FR" }))).toBe("fr-FR");
  });

  it("merges settings", async () => {
    const adapter = createAdapter({ settings: { showOverlay: false, showBar: true } });
    const settings = await updateSettings({ showBar: false }, adapter);
    expect(settings).toEqual({
      showOverlay: false,
      barMetric: "session",
      showBar: false,
      showBarLabel: true,
      showWheel: true,
      contextDisplay: "ring",
      showPace: true,
      showMessageRail: true,
      paceSurplusFormat: "percent",
      weeklyMetricsEnabled: true,
      weeklyEstimateDisplay: "active_hours",
      weeklyManualWorkDays: [1, 2, 3, 4, 5],
      weeklyManualActiveHoursPerDay: 5,
      weeklyManualStartHour: 9,
      hasSeenTour: false,
      seenThreadViewIntro: false,
      resetBannerScope: "claude",
      threadSidebar: false,
      threadSidebarSort: "edited",
      threadAutoSettle: "1d",
    });
    expect(adapter.data.settings).toEqual(settings);
  });

  it("resets usage without clearing settings", async () => {
    const adapter = createAdapter({
      settings: { showOverlay: false, mode: "expanded" },
      dailyUsage: { messagesUsed: 5 },
      realUsageSnapshot: { remainingText: "1 left" },
      usageHistory: [{ capturedAt: 1, weeklyUsedPercent: 50 }],
      dailyMessageHistory: [{ date: "2026-06-18", opus: 2, sonnet: 0, haiku: 0, unknown: 0 }],
      weeklyUsageMetrics: {
        startedAt: 1,
        lastUpdatedAt: 1,
        sampleCount: 1,
        activeDayBuckets: { "1": 1 },
        activeHourBuckets: { "14": 1 },
        activeSlotBuckets: { "1:14": 1 },
        averageActiveHoursPerDay: 1,
        confidence: "learning",
      },
    });
    await resetUsage(adapter);
    expect(adapter.data.settings).toEqual({ showOverlay: false, mode: "expanded" });
    expect(adapter.data.realUsageSnapshot).toBeUndefined();
    expect(adapter.data.usageHistory).toBeUndefined();
    expect(adapter.data.dailyMessageHistory).toBeUndefined();
    expect((adapter.data.dailyUsage as { messagesUsed: number }).messagesUsed).toBe(0);
    expect((adapter.data.weeklyUsageMetrics as { sampleCount: number }).sampleCount).toBe(0);
  });

  it("clears learned weekly patterns without clearing settings", async () => {
    const adapter = createAdapter({
      settings: { showPace: true },
      usageHistory: [{ capturedAt: 1, weeklyUsedPercent: 50 }],
      weeklyUsageMetrics: {
        startedAt: 1,
        lastUpdatedAt: 1,
        sampleCount: 1,
        activeDayBuckets: { "1": 1 },
        activeHourBuckets: { "14": 1 },
        activeSlotBuckets: { "1:14": 1 },
        averageActiveHoursPerDay: 1,
        confidence: "ready",
      },
    });

    const metrics = await clearWeeklyUsageMetrics(adapter);

    expect(adapter.data.settings).toEqual({ showPace: true });
    expect(adapter.data.usageHistory).toBeUndefined();
    expect(metrics.sampleCount).toBe(0);
    expect((adapter.data.weeklyUsageMetrics as { sampleCount: number }).sampleCount).toBe(0);
  });

  it("detects unsafe private fields", () => {
    expect(containsUnsafeConversationFields({ nested: { prompt: "hello" } })).toBe(true);
    expect(containsUnsafeConversationFields({ remainingText: "10 messages left" })).toBe(false);
  });

  it("appends history and caps at 100 entries", async () => {
    const adapter = createAdapter();
    for (let i = 0; i < 102; i++) {
      await appendUsageHistoryEntry({ capturedAt: i, sessionUsedPercent: i }, adapter);
    }
    const history = await getUsageHistory(adapter);
    expect(history).toHaveLength(100);
    expect(history[0].capturedAt).toBe(2);
    expect(history[99].capturedAt).toBe(101);
  });

  it("keeps weekly learning going past the 100-entry history cap", async () => {
    const adapter = createAdapter();
    const start = new Date(2026, 5, 1, 9, 0).getTime();
    const resetAt = start + 14 * 24 * 60 * 60_000;
    // 250 samples over 9 days: the history only ever holds the last 100 (~3.6 days).
    for (let i = 0; i < 250; i++) {
      await appendUsageHistoryEntry(
        { capturedAt: start + i * 52 * 60_000, weeklyUsedPercent: Math.floor(i / 4), weeklyResetsAt: resetAt },
        adapter,
      );
    }
    const metrics = (await getStorage(adapter)).weeklyUsageMetrics;
    expect(await getUsageHistory(adapter)).toHaveLength(100);
    expect(metrics.sampleCount).toBe(250);
    expect(metrics.startedAt).toBe(start);
    expect(metrics.confidence).toBe("ready");
  });

  it("rebuilds metrics from before the current learner once, from history", async () => {
    const t = new Date(2026, 5, 1, 9, 0).getTime();
    const resetAt = t + 7 * 24 * 60 * 60_000;
    const adapter = createAdapter({
      usageHistory: [
        { capturedAt: t, weeklyUsedPercent: 10, weeklyResetsAt: resetAt },
        { capturedAt: t + 30 * 60_000, weeklyUsedPercent: 12, weeklyResetsAt: resetAt },
      ],
      weeklyUsageMetrics: {
        startedAt: 1,
        lastUpdatedAt: 1,
        sampleCount: 2,
        activeDayBuckets: {},
        activeHourBuckets: {},
        activeSlotBuckets: { "1:9": 1 },
        averageActiveHoursPerDay: 1,
        confidence: "learning",
      },
    });
    await appendUsageHistoryEntry(
      { capturedAt: t + 60 * 60_000, weeklyUsedPercent: 15, weeklyResetsAt: resetAt },
      adapter,
    );
    const metrics = (await getStorage(adapter)).weeklyUsageMetrics;
    expect(metrics.modelVersion).toBe(2);
    expect(metrics.sampleCount).toBe(3);
    expect(Object.values(metrics.slotUsage ?? {}).reduce((a, b) => a + b, 0)).toBeCloseTo(5, 1);
  });

  it("accumulates daily per-model usage into one entry per day", async () => {
    const adapter = createAdapter();
    const t = new Date("2026-06-18T10:00:00").getTime();
    await appendDailyModelUsage("opus", 2, adapter, t);
    await appendDailyModelUsage("sonnet", 1, adapter, t + 1000);
    await appendDailyModelUsage("opus", 3, adapter, t + 2000);
    const history = await getDailyModelHistory(adapter);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ date: "2026-06-18", opus: 5, sonnet: 1, haiku: 0, unknown: 0 });
  });

  it("ignores non-positive daily increments", async () => {
    const adapter = createAdapter();
    await appendDailyModelUsage("opus", 0, adapter, Date.now());
    await appendDailyModelUsage("haiku", -3, adapter, Date.now());
    expect(await getDailyModelHistory(adapter)).toHaveLength(0);
  });

  it("skips duplicate capturedAt entries", async () => {
    const adapter = createAdapter();
    await appendUsageHistoryEntry({ capturedAt: 1000, sessionUsedPercent: 10 }, adapter);
    await appendUsageHistoryEntry({ capturedAt: 1000, sessionUsedPercent: 10 }, adapter);
    const history = await getUsageHistory(adapter);
    expect(history).toHaveLength(1);
  });

  it("refuses unsafe real usage snapshots", async () => {
    const adapter = createAdapter();
    await expect(
      saveRealUsageSnapshot(
        {
          source: "real",
          capturedAt: Date.now(),
          remainingText: "10 left",
          prompt: "private",
        } as never,
        adapter,
      ),
    ).rejects.toThrow("unsafe");
  });
});
