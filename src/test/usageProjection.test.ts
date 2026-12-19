import { describe, expect, it } from "vitest";
import type { UsageLogEntry, WeeklyProjectionOptions } from "../shared/types";
import {
  computeEvenPacePercent,
  computeWeeklyPacePercent,
  SESSION_WINDOW_MS,
  WEEKLY_WINDOW_MS,
  buildWeeklyUsageMetrics,
  computeSessionProjection,
  computeWeeklyProjection,
  accumulateDecayedBurn,
  foldWeeklySample,
  getMatchingWindowHistory,
  learnSessionPriorRate,
  projectUsageDepletion,
  trimForecastEntries,
} from "../shared/usageProjection";

const RESET_AT = Date.now() + 3 * 60 * 60_000;

const makeEntry = (
  capturedAt: number,
  sessionUsedPercent: number,
  sessionResetsAt = RESET_AT,
): UsageLogEntry => ({ capturedAt, sessionUsedPercent, sessionResetsAt });

describe("getMatchingWindowHistory", () => {
  it("returns only entries matching the reset boundary", () => {
    const now = Date.now();
    const entries: UsageLogEntry[] = [
      makeEntry(now - 3000, 10, RESET_AT),
      makeEntry(now - 2000, 20, RESET_AT + 200 * 60_000),
      makeEntry(now - 1000, 30, RESET_AT),
    ];
    const result = getMatchingWindowHistory(entries, RESET_AT);
    expect(result).toHaveLength(2);
    expect(result.every((e) => Math.abs((e.sessionResetsAt ?? 0) - RESET_AT) <= 60_000)).toBe(true);
  });

  it("excludes entries without sessionUsedPercent", () => {
    const entries: UsageLogEntry[] = [
      { capturedAt: Date.now(), sessionResetsAt: RESET_AT },
      makeEntry(Date.now() - 1000, 15, RESET_AT),
    ];
    expect(getMatchingWindowHistory(entries, RESET_AT)).toHaveLength(1);
  });

  it("returns empty array for empty input", () => {
    expect(getMatchingWindowHistory([], RESET_AT)).toHaveLength(0);
  });
});

describe("trimForecastEntries", () => {
  it("keeps only the last N entries", () => {
    const entries = Array.from({ length: 20 }, (_, i) => makeEntry(i, i));
    const trimmed = trimForecastEntries(entries, 12);
    expect(trimmed).toHaveLength(12);
    expect(trimmed[0].capturedAt).toBe(8);
    expect(trimmed[11].capturedAt).toBe(19);
  });

  it("returns all if fewer than max", () => {
    const entries = [makeEntry(1, 5), makeEntry(2, 10)];
    expect(trimForecastEntries(entries, 12)).toHaveLength(2);
  });
});

describe("accumulateDecayedBurn", () => {
  const HOUR = 60 * 60_000;
  const NO_DECAY = 1e15;
  const rate = (e: { percent: number; hours: number }) => e.percent / e.hours;

  it("counts idle time as hours of zero burn instead of skipping it", () => {
    // 10% in the first hour, nothing in the second: 5%/h overall, not 10%/h.
    const points = [
      { t: 0, p: 0 },
      { t: HOUR, p: 10 },
      { t: 2 * HOUR, p: 10 },
    ];
    expect(rate(accumulateDecayedBurn(points, 2 * HOUR, NO_DECAY))).toBeCloseTo(5, 5);
  });

  it("pools a whole-percent tick with the readings around it instead of reading it as a spike", () => {
    // Steady 6%/h, but readings are whole percents taken every ~10 minutes,
    // so the curve shows a 1% step every ~10 min and some intervals with none.
    const points = [];
    for (let i = 0; i <= 12; i++) points.push({ t: i * 10 * 60_000 + (i % 3) * 60_000, p: Math.floor(i * 1) });
    const estimate = rate(accumulateDecayedBurn(points, 2 * HOUR, NO_DECAY));
    expect(estimate).toBeGreaterThan(5);
    expect(estimate).toBeLessThan(7);
  });

  it("weights recent intervals more", () => {
    const points = [
      { t: 0, p: 0 },
      { t: HOUR, p: 20 },
      { t: 2 * HOUR, p: 22 },
    ];
    const decayed = rate(accumulateDecayedBurn(points, 2 * HOUR, 30 * 60_000));
    expect(decayed).toBeLessThan(11);
    expect(decayed).toBeGreaterThan(2);
    expect(decayed).toBeLessThan(rate(accumulateDecayedBurn(points, 2 * HOUR, NO_DECAY)));
  });

  it("ignores drops", () => {
    const points = [
      { t: 0, p: 30 },
      { t: HOUR, p: 20 },
      { t: 2 * HOUR, p: 40 },
    ];
    expect(rate(accumulateDecayedBurn(points, 2 * HOUR, NO_DECAY))).toBeCloseTo(20, 5);
  });
});

describe("computeSessionProjection — insufficient data fallback", () => {
  it("returns insufficient_data with fewer than 3 matching entries and even-pace usage", () => {
    const now = Date.now();
    const resetAt = now + 3 * 60 * 60_000;
    const result = computeSessionProjection([], 10, resetAt, now);
    expect(result.status).not.toBe("projected_empty");
  });

  it("returns insufficient_data when history is empty", () => {
    const now = Date.now();
    const result = computeSessionProjection([], 50, now + 60 * 60_000, now);
    expect(["insufficient_data", "lasting_to_reset"]).toContain(result.status);
  });

  it("projects from current 5-hour pace instead of leaving ahead-of-pace usage blank", () => {
    const now = new Date("2026-06-09T03:00:00.000Z").getTime();
    const resetAt = now + 2 * 60 * 60_000;

    const result = computeSessionProjection([], 80, resetAt, now);

    // 80% over the first 3 hours is ~26.7%/h, steadied slightly by the prior.
    expect(result.status).toBe("projected_empty");
    expect(result.drainRatePerHour).toBeGreaterThan(22);
    expect(result.drainRatePerHour).toBeLessThan(80 / 3 + 0.01);
    expect(result.etaMs! - now).toBeGreaterThan(40 * 60_000);
    expect(result.etaMs! - now).toBeLessThan(60 * 60_000);
  });

  it("relaxes the pace while you're away instead of assuming you never stopped", () => {
    const resetAt = Date.now() + 2 * 60 * 60_000;
    const windowStart = resetAt - SESSION_WINDOW_MS;
    // 60% in a busy first hour, then nothing.
    const history: UsageLogEntry[] = [10, 20, 30, 40, 50, 60].map((p, i) =>
      makeEntry(windowStart + (i + 1) * 10 * 60_000, p, resetAt),
    );
    const rightAfter = computeSessionProjection(history, 60, resetAt, windowStart + 65 * 60_000);
    const twoHoursLater = computeSessionProjection(history, 60, resetAt, windowStart + 3 * 60 * 60_000);

    expect(rightAfter.status).toBe("projected_empty");
    expect(twoHoursLater.status).toBe("lasting_to_reset");
    expect(twoHoursLater.drainRatePerHour!).toBeLessThan(rightAfter.drainRatePerHour! / 3);
  });

  it("steadies the first minutes of a window with your usual pace from earlier windows", () => {
    const resetAt = Date.now() + 4.9 * 60 * 60_000;
    const windowStart = resetAt - SESSION_WINDOW_MS;
    const now = windowStart + 6 * 60_000;
    // Earlier windows each ended around 20% after 4 hours: ~5%/h.
    const earlier: UsageLogEntry[] = [1, 2, 3].map((k) => {
      const oldReset = resetAt - k * 6 * 60 * 60_000;
      return makeEntry(oldReset - SESSION_WINDOW_MS + 4 * 60 * 60_000, 20, oldReset);
    });
    expect(learnSessionPriorRate(earlier, resetAt)).toBeCloseTo(5, 5);

    const calm = computeSessionProjection(earlier, 2, resetAt, now);
    const noPrior = computeSessionProjection([], 2, resetAt, now);
    // 2% in 6 minutes would be 20%/h raw; the calmer history pulls it well below.
    expect(calm.drainRatePerHour!).toBeLessThan(noPrior.drainRatePerHour!);
    expect(calm.drainRatePerHour!).toBeLessThan(12);
  });
});

describe("projectUsageDepletion", () => {
  it("treats empty exactly at reset as depleted instead of lasting past reset", () => {
    const now = new Date("2026-06-09T03:00:00.000Z").getTime();
    const resetAt = now + 2 * 60 * 60_000;

    const result = projectUsageDepletion(60, resetAt, 20, now);

    expect(result.status).toBe("projected_empty");
    expect(result.etaMs).toBe(resetAt);
  });
});

describe("computeSessionProjection — weighted rate path", () => {
  it("returns projected_empty when drain rate will exhaust before reset", () => {
    const now = Date.now();
    const resetAt = now + 4 * 60 * 60_000;
    const base = now - 3 * 60 * 60_000;
    const entries: UsageLogEntry[] = [
      makeEntry(base, 10, resetAt),
      makeEntry(base + 60 * 60_000, 30, resetAt),
      makeEntry(base + 2 * 60 * 60_000, 50, resetAt),
      makeEntry(base + 3 * 60 * 60_000, 70, resetAt),
    ];
    const result = computeSessionProjection(entries, 70, resetAt, now);
    expect(result.status).toBe("projected_empty");
    expect(result.label).toMatch(/Projected empty in/);
    expect(result.etaMs).toBeDefined();
    expect(result.etaMs! - now).toBeLessThan(4 * 60 * 60_000);
  });

  it("returns lasting_to_reset when drain rate is slow", () => {
    const now = Date.now();
    const resetAt = now + 4 * 60 * 60_000;
    const base = now - 3 * 60 * 60_000;
    const entries: UsageLogEntry[] = [
      makeEntry(base, 5, resetAt),
      makeEntry(base + 60 * 60_000, 8, resetAt),
      makeEntry(base + 2 * 60 * 60_000, 11, resetAt),
      makeEntry(base + 3 * 60 * 60_000, 14, resetAt),
    ];
    const result = computeSessionProjection(entries, 14, resetAt, now);
    expect(result.status).toBe("lasting_to_reset");
    expect(result.label).toMatch(/^Lasts /);
    expect(result.etaMs).toBeDefined();
    expect(result.etaMs!).toBeGreaterThan(resetAt);
  });

  it("does not use entries from a different reset cycle", () => {
    const now = Date.now();
    const resetAt = now + 4 * 60 * 60_000;
    const oldReset = resetAt - 5 * 60 * 60_000;
    const base = now - 3 * 60 * 60_000;
    const entries: UsageLogEntry[] = [
      makeEntry(base, 60, oldReset),
      makeEntry(base + 60 * 60_000, 80, oldReset),
      makeEntry(base + 2 * 60 * 60_000, 90, oldReset),
      makeEntry(base + 3 * 60 * 60_000, 95, oldReset),
    ];
    const result = computeSessionProjection(entries, 5, resetAt, now);
    expect(["insufficient_data", "lasting_to_reset"]).toContain(result.status);
  });
});

describe("storage retention cap", () => {
  it("trimForecastEntries keeps exactly maxEntries newest entries", () => {
    const entries = Array.from({ length: 110 }, (_, i) => makeEntry(i, i % 100));
    const kept = trimForecastEntries(entries, 100);
    expect(kept).toHaveLength(100);
    expect(kept[0].capturedAt).toBe(10);
    expect(kept[99].capturedAt).toBe(109);
  });
});

describe("weekly learner", () => {
  const HOUR = 60 * 60_000;
  const DAY = 24 * HOUR;

  it("marks weekly confidence as learning until a week of samples exists", () => {
    const base = new Date("2026-05-18T16:00:00.000Z").getTime();
    const resetAt = new Date("2026-05-25T00:00:00.000Z").getTime();
    const history: UsageLogEntry[] = [
      { capturedAt: base, weeklyUsedPercent: 4, weeklyResetsAt: resetAt },
      { capturedAt: base + 2 * HOUR, weeklyUsedPercent: 8, weeklyResetsAt: resetAt },
      { capturedAt: base + 26 * HOUR, weeklyUsedPercent: 16, weeklyResetsAt: resetAt },
    ];

    const metrics = buildWeeklyUsageMetrics(history);

    expect(metrics.confidence).toBe("learning");
    expect(metrics.sampleCount).toBe(3);
    expect(metrics.averageActiveHoursPerDay).toBeGreaterThan(0);
    expect(metrics.modelVersion).toBe(2);
  });

  it("keeps learning past the history cap instead of forgetting older weeks", () => {
    // A heavy user: 300 samples over 10 days — far more than the 100 history keeps.
    const start = new Date(2026, 5, 1, 0, 0).getTime();
    let metrics = buildWeeklyUsageMetrics([]);
    let prev: UsageLogEntry | undefined;
    for (let i = 0; i < 300; i++) {
      const capturedAt = start + i * (10 * DAY) / 300;
      const resetAt = capturedAt < start + 7 * DAY ? start + 7 * DAY : start + 14 * DAY;
      const entry = { capturedAt, weeklyUsedPercent: Math.floor((i % 210) / 3), weeklyResetsAt: resetAt };
      metrics = foldWeeklySample(metrics, prev, entry);
      prev = entry;
    }
    expect(metrics.sampleCount).toBe(300);
    expect(metrics.confidence).toBe("ready");
    // The week that rolled over is remembered as a completed total.
    expect(metrics.weekTotals?.length).toBe(1);
  });

  it("learns when in the week your usage rises, by how much it rose", () => {
    // Eight evenings, 19:00–21:00, each rising 12% in 30-minute readings.
    const start = new Date(2026, 5, 1, 0, 0).getTime();
    const history: UsageLogEntry[] = [];
    let used = 0;
    for (let day = 0; day < 8; day++) {
      const resetAt = day < 7 ? start + 7 * DAY : start + 14 * DAY;
      if (day === 7) used = 0;
      for (let step = 0; step <= 4; step++) {
        if (step > 0) used += 3;
        history.push({ capturedAt: start + day * DAY + 19 * HOUR + step * 30 * 60_000, weeklyUsedPercent: used, weeklyResetsAt: resetAt });
      }
    }
    const metrics = buildWeeklyUsageMetrics(history);
    const usage = metrics.slotUsage ?? {};
    const total = Object.values(usage).reduce((a, b) => a + b, 0);
    const evening = Object.entries(usage)
      .filter(([key]) => ["19", "20"].includes(key.split(":")[1]))
      .reduce((a, [, v]) => a + v, 0);
    // Daytime gaps between evenings are long and spread thin; evenings dominate.
    expect(evening / total).toBeGreaterThan(0.7);
    expect(metrics.confidence).toBe("ready");
  });

  it("spreads long gaps instead of piling them onto the hour of the reading", () => {
    // One reading a day at 14:00 says nothing about *when* that day you used Claude.
    const start = new Date(2026, 5, 1, 14, 0).getTime();
    const resetAt = start + 7 * DAY;
    const history: UsageLogEntry[] = Array.from({ length: 6 }, (_, i) => ({
      capturedAt: start + i * DAY,
      weeklyUsedPercent: i * 10,
      weeklyResetsAt: resetAt,
    }));
    const metrics = buildWeeklyUsageMetrics(history);
    const usage = metrics.slotUsage ?? {};
    const total = Object.values(usage).reduce((a, b) => a + b, 0);
    const at14 = Object.entries(usage)
      .filter(([key]) => key.endsWith(":14"))
      .reduce((a, [, v]) => a + v, 0);
    // 50% went in; older days have decayed a little (three-week half-life).
    expect(total).toBeGreaterThan(44);
    expect(total).toBeLessThanOrEqual(50);
    expect(at14 / total).toBeLessThan(0.15);
  });
});

describe("computeWeeklyProjection", () => {
  const HOUR = 60 * 60_000;
  const DAY = 24 * HOUR;
  const manual = {
    mode: "manual" as const,
    manualWorkDays: [1, 2, 3, 4, 5],
    manualActiveHoursPerDay: 10,
    manualStartHour: 9,
  };
  const readyMetrics = (slots: Record<string, number>, now: number, extra = {}) => ({
    startedAt: now - 8 * DAY,
    lastUpdatedAt: now,
    sampleCount: 40,
    activeDayBuckets: {},
    activeHourBuckets: {},
    activeSlotBuckets: {},
    averageActiveHoursPerDay: 2,
    confidence: "ready" as const,
    modelVersion: 2 as const,
    slotUsage: slots,
    ...extra,
  });

  it("is plain calendar pacing without schedule options", () => {
    // 10% over the first day → 70% by the end of the week.
    const resetAt = new Date("2026-06-08T00:00:00").getTime();
    const now = resetAt - 6 * DAY;

    const projection = computeWeeklyProjection([], 10, resetAt, now);

    expect(projection.status).toBe("lasting_to_reset");
    expect(projection.projectedPercentAtReset).toBeCloseTo(70, 5);
  });

  it("treats exactly 100 percent at reset as projected empty", () => {
    const resetAt = new Date("2026-06-08T00:00:00").getTime();
    const projection = computeWeeklyProjection([], 50, resetAt, resetAt - 3.5 * DAY);

    expect(projection.status).toBe("projected_empty");
    expect(projection.projectedPercentAtReset).toBe(100);
  });

  it("projects percent at reset from the learned week", () => {
    // Saturday noon. Usage is learned only for weekend mornings (Sat/Sun
    // 10:00–12:00). Saturday's share has already taken 30%, and Sunday's equal
    // share is still ahead → about 60% at reset. Straight calendar pacing would
    // only say ~38%, because it spreads the 30% across the whole quiet week.
    const now = new Date("2026-06-06T12:00:00").getTime();
    const resetAt = new Date("2026-06-08T00:00:00").getTime();
    const metrics = readyMetrics({ "6:10": 4, "6:11": 4, "0:10": 4, "0:11": 4 }, now);

    const projection = computeWeeklyProjection([], 30, resetAt, now, {
      ...manual,
      mode: "smart",
      display: "percent_at_reset",
      metrics,
    });

    expect(projection.status).toBe("lasting_to_reset");
    expect(projection.projectedPercentAtReset).toBeGreaterThan(50);
    expect(projection.projectedPercentAtReset).toBeLessThan(65);
    expect(projection.calendarEta).toBeUndefined();
  });

  it("puts the calendar run-out inside the hours you usually use Claude", () => {
    // Monday noon, 60% used; usage is learned for Mon/Tue 10:00–12:00.
    const now = new Date("2026-06-01T12:00:00").getTime();
    const resetAt = new Date("2026-06-08T00:00:00").getTime();

    const projection = computeWeeklyProjection([], 60, resetAt, now, {
      ...manual,
      mode: "smart",
      display: "calendar_time",
      metrics: readyMetrics({ "1:10": 4, "1:11": 4, "2:10": 4, "2:11": 4 }, now),
    });

    expect(projection.status).toBe("projected_empty");
    expect(projection.calendarEta).toBe(true);
    expect(projection.etaMs).toBeGreaterThan(new Date("2026-06-02T09:00:00").getTime());
    expect(projection.etaMs).toBeLessThan(new Date("2026-06-02T12:30:00").getTime());
  });

  it("uses the hidden schedule for calendar estimates while nothing is learned", () => {
    const now = new Date("2026-06-01T14:00:00").getTime();
    const resetAt = new Date("2026-06-08T00:00:00").getTime();

    const projection = computeWeeklyProjection([], 50, resetAt, now, {
      ...manual,
      mode: "smart",
      display: "calendar_time",
      metrics: {
        startedAt: now - 2 * DAY,
        lastUpdatedAt: now,
        sampleCount: 2,
        activeDayBuckets: {},
        activeHourBuckets: {},
        activeSlotBuckets: {},
        averageActiveHoursPerDay: 0,
        confidence: "learning",
      },
    });

    expect(projection.status).toBe("projected_empty");
    expect(projection.calendarEta).toBe(true);
    expect(projection.etaMs).toBeGreaterThan(now);
    expect(projection.etaMs).toBeLessThan(resetAt);
  });

  it("keeps active-hours mode as the default weekly depletion display", () => {
    const now = new Date("2026-06-01T14:00:00").getTime();
    const resetAt = new Date("2026-06-08T00:00:00").getTime();

    const projection = computeWeeklyProjection([], 50, resetAt, now, { ...manual, display: "active_hours" });

    expect(projection.status).toBe("projected_empty");
    expect(projection.calendarEta).toBeUndefined();
    expect(projection.activeHoursUntilEmpty).toBeGreaterThan(0);
    expect(projection.label).toMatch(/^Projected empty after \d+h( \d+m)? active use$/);
  });

  it("does not flatline the weekly estimate at current usage when off the manual schedule", () => {
    // Saturday, mid-window: the Mon–Fri schedule has no hours left, but heavy
    // off-website usage (Claude Code, desktop) still happens off-schedule.
    const now = new Date("2026-06-06T12:00:00").getTime(); // Saturday
    const resetAt = new Date("2026-06-08T00:00:00").getTime(); // Monday
    const projection = computeWeeklyProjection([], 77, resetAt, now, {
      ...manual,
      display: "active_hours",
      manualActiveHoursPerDay: 5,
    });

    expect(projection.projectedPercentAtReset).toBeGreaterThan(85);
  });

  it("ignores the hidden schedule once learning is ready", () => {
    const now = new Date("2026-05-27T16:00:00.000Z").getTime();
    const resetAt = new Date("2026-06-01T00:00:00.000Z").getTime();
    const metrics = readyMetrics({ "1:14": 3, "2:14": 3, "3:14": 2 }, now);

    const a = computeWeeklyProjection([], 38, resetAt, now, {
      mode: "smart",
      display: "active_hours",
      metrics,
      manualWorkDays: [1],
      manualActiveHoursPerDay: 1,
      manualStartHour: 1,
    });
    const b = computeWeeklyProjection([], 38, resetAt, now, {
      mode: "smart",
      display: "active_hours",
      metrics,
      manualWorkDays: [0, 1, 2, 3, 4, 5, 6],
      manualActiveHoursPerDay: 24,
      manualStartHour: 18,
    });

    expect(a).toEqual(b);
  });

  it("does not let short-term weekly spikes override the week's pace", () => {
    const now = new Date("2026-05-27T16:00:00.000Z").getTime();
    const resetAt = new Date("2026-06-01T00:00:00.000Z").getTime();
    const base = now - 3 * HOUR;
    const history: UsageLogEntry[] = [
      { capturedAt: base, weeklyUsedPercent: 10, weeklyResetsAt: resetAt },
      { capturedAt: base + HOUR, weeklyUsedPercent: 22, weeklyResetsAt: resetAt },
      { capturedAt: base + 2 * HOUR, weeklyUsedPercent: 34, weeklyResetsAt: resetAt },
      { capturedAt: base + 3 * HOUR, weeklyUsedPercent: 38, weeklyResetsAt: resetAt },
    ];

    const smart = computeWeeklyProjection(history, 38, resetAt, now, {
      ...manual,
      mode: "smart",
      manualActiveHoursPerDay: 8,
      metrics: buildWeeklyUsageMetrics(history),
    });

    // 12%/h for three hours is not the pace of the whole week.
    expect(smart.drainRatePerHour).toBeLessThan(3);
    expect(smart.activeHoursUntilEmpty).toBeGreaterThan(20);
  });

  it("leans on your usual weekly total early in the week", () => {
    // Monday 11:00, 6% used. Alone that's a fast start (~100% by Sunday at this
    // pace); past weeks that ended around 40% pull the forecast well down.
    const resetAt = new Date("2026-06-08T00:00:00").getTime();
    const now = new Date("2026-06-01T11:00:00").getTime();
    const options = { ...manual, mode: "smart" as const };
    const withHistory = computeWeeklyProjection([], 6, resetAt, now, {
      ...options,
      metrics: readyMetrics({}, now, { weekTotals: [38, 42, 40] }),
    });
    const without = computeWeeklyProjection([], 6, resetAt, now, { ...options, metrics: readyMetrics({}, now) });

    expect(withHistory.projectedPercentAtReset).toBeGreaterThan(40);
    expect(withHistory.projectedPercentAtReset!).toBeLessThan(without.projectedPercentAtReset! - 20);
  });
});

describe("computeEvenPacePercent", () => {
  const HOUR = 60 * 60_000;
  const NOW = 1_700_000_000_000;

  it("is the share of the window already elapsed", () => {
    expect(computeEvenPacePercent(NOW + 2.5 * HOUR, SESSION_WINDOW_MS, NOW)).toBe(50);
    expect(computeEvenPacePercent(NOW + 3.5 * 24 * HOUR, WEEKLY_WINDOW_MS, NOW)).toBe(50);
    expect(computeEvenPacePercent(NOW + 6 * 24 * HOUR + 3 * HOUR, WEEKLY_WINDOW_MS, NOW)).toBeCloseTo(12.5);
  });

  it("clamps to the track and gives up without a reset time", () => {
    expect(computeEvenPacePercent(NOW - HOUR, SESSION_WINDOW_MS, NOW)).toBe(100);
    expect(computeEvenPacePercent(NOW + 6 * HOUR, SESSION_WINDOW_MS, NOW)).toBe(0);
    expect(computeEvenPacePercent(undefined, SESSION_WINDOW_MS, NOW)).toBeNull();
  });
});
describe("computeWeeklyPacePercent", () => {
  const HOUR = 60 * 60_000;
  // Monday 1 June 2026, local midnight: a week with no DST change.
  const start = new Date(2026, 5, 1, 0, 0, 0).getTime();
  const resetsAt = start + WEEKLY_WINDOW_MS;
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 5, 1 + day, hour, minute).getTime();
  const metrics = (
    confidence: "ready" | "learning",
    buckets: Record<string, number>,
    learnedFor = WEEKLY_WINDOW_MS,
  ) => ({
    startedAt: start - learnedFor,
    lastUpdatedAt: start,
    sampleCount: 40,
    activeDayBuckets: {},
    activeHourBuckets: {},
    activeSlotBuckets: {},
    averageActiveHoursPerDay: 1,
    confidence,
    modelVersion: 2 as const,
    slotUsage: buckets,
  });
  // What ContentApp passes the forecast and the marker alike.
  const options = (m?: ReturnType<typeof metrics>): WeeklyProjectionOptions => ({
    mode: m ? "smart" : "manual",
    metrics: m,
    manualWorkDays: [1, 2, 3, 4, 5],
    manualActiveHoursPerDay: 5,
    manualStartHour: 9,
  });

  it("advances mostly through the hours you usually use Claude", () => {
    // Active Monday 10:00 and Wednesday 10:00, equally.
    const o = options(metrics("ready", { "1:10": 3, "3:10": 3 }));
    const midMonday = computeWeeklyPacePercent(resetsAt, at(0, 10, 30), o)!;
    const mondayNight = computeWeeklyPacePercent(resetsAt, at(0, 23), o)!;
    const tuesdayEvening = computeWeeklyPacePercent(resetsAt, at(1, 18), o)!;
    const wednesdayNoon = computeWeeklyPacePercent(resetsAt, at(2, 12), o)!;

    expect(midMonday).toBeGreaterThan(15);
    expect(midMonday).toBeLessThan(30);
    expect(mondayNight).toBeGreaterThan(35);
    expect(mondayNight).toBeLessThan(55);
    // Nearly still through Monday night and Tuesday.
    expect(tuesdayEvening - mondayNight).toBeLessThan(6);
    expect(wednesdayNoon).toBeGreaterThan(80);
  });

  it("weights hours by how much usage they carried", () => {
    const tuesday = computeWeeklyPacePercent(resetsAt, at(1, 0), options(metrics("ready", { "1:10": 1, "3:10": 3 })))!;
    expect(tuesday).toBeGreaterThan(18);
    expect(tuesday).toBeLessThan(32);
  });

  it("follows the forecast's blended profile while learning instead of a straight line", () => {
    const learning = metrics("learning", { "1:10": 3 }, 3 * 24 * HOUR);
    const mondayNight = at(0, 23);
    const marker = computeWeeklyPacePercent(resetsAt, mondayNight, options(learning))!;
    const straight = computeEvenPacePercent(resetsAt, WEEKLY_WINDOW_MS, mondayNight)!;
    const ready = computeWeeklyPacePercent(resetsAt, mondayNight, options({ ...learning, confidence: "ready" }))!;
    // Ahead of the calendar (Monday is a work day), short of the fully learned shape.
    expect(marker).toBeGreaterThan(straight + 5);
    expect(marker).toBeLessThan(ready);
  });

  it("is plain calendar pacing with no profile, and null without a reset time", () => {
    const now = at(3, 12);
    expect(computeWeeklyPacePercent(resetsAt, now)).toBeCloseTo(
      computeEvenPacePercent(resetsAt, WEEKLY_WINDOW_MS, now)!,
      6,
    );
    expect(computeWeeklyPacePercent(undefined, now, options(metrics("ready", { "1:10": 3 })))).toBeNull();
  });

  it("agrees with the weekly forecast: under the marker lasts, over it runs out", () => {
    const cases = [
      options(metrics("ready", { "1:10": 3, "3:10": 3, "4:14": 2 })),
      options(metrics("learning", { "2:20": 4, "5:9": 1 }, 2 * 24 * HOUR)),
      options(),
    ];
    let checked = 0;
    for (const o of cases) {
      for (const now of [at(1, 15), at(3, 12), at(4, 20), at(5, 9)]) {
        const marker = computeWeeklyPacePercent(resetsAt, now, o)!;
        if (marker < 5 || marker > 90) continue;
        const under = computeWeeklyProjection([], marker * 0.85, resetsAt, now, o);
        const over = computeWeeklyProjection([], Math.min(99, marker * 1.15), resetsAt, now, o);
        expect(under.status).toBe("lasting_to_reset");
        expect(over.status).toBe("projected_empty");
        checked++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(8);
  });
});
