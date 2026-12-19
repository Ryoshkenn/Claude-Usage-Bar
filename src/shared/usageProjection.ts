import type { UsageLogEntry, UsageProjection, WeeklyProjectionOptions, WeeklyUsageMetrics } from "./types";

// How the forecasts work
// ----------------------
// Both windows forecast from the same idea: usage is a cumulative curve, and the
// question is how fast it will keep rising. Claude's API reports whole percents,
// and we only sample when a message is sent, so the curve is coarse and gappy.
//
// 5-hour window: an exponentially time-decayed burn rate. Every interval between
// two readings spreads its change evenly over its own duration, and the rate is
// (decayed % consumed) / (decayed hours elapsed) — a ratio of sums, not an average
// of per-interval rates. That keeps a 1% tick seen one minute after the previous
// reading from counting as 60%/h, and idle stretches count as hours of zero burn
// instead of being thrown away, so the estimate relaxes while you're away. The
// window's start (0%) and the current reading are both points on the curve, and a
// small prior (your typical pace in earlier windows) steadies the first minutes.
//
// Weekly window: a learned week profile. Each local weekday-hour gets the share of
// your weekly usage that typically lands in it, learned from how much the weekly %
// actually rose (not how often you sent messages), spread over the hours it rose
// in, decayed over a few weeks, smoothed, and blended with the hidden fallback
// schedule while there's too little data. This week's intensity is
// used% / (share of the profile already elapsed), shrunk toward your usual weekly
// total early in the week, and the forecast is that intensity applied to the
// profile share still ahead. Because used% is the real all-surface total (Claude
// Code, desktop, API), the forecast's size is always honest; the profile only
// decides *when* the rest is expected to land.

const FORECAST_WINDOW = 12;
const RESET_TOLERANCE_MS = 60_000;
const HOUR_MS = 3_600_000;

export const getMatchingWindowHistory = (
  history: UsageLogEntry[],
  resetAt: number,
): UsageLogEntry[] =>
  history.filter(
    (e) =>
      typeof e.sessionUsedPercent === "number" &&
      typeof e.sessionResetsAt === "number" &&
      Math.abs(e.sessionResetsAt - resetAt) <= RESET_TOLERANCE_MS,
  );

export const trimForecastEntries = (entries: UsageLogEntry[], maxEntries = FORECAST_WINDOW): UsageLogEntry[] =>
  entries.slice(-maxEntries);

export const formatEta = (etaMs: number, now: number): string => {
  const remaining = Math.max(0, etaMs - now);
  const totalMinutes = Math.ceil(remaining / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours > 0 && minutes > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (hours > 0) {
    return `${hours}h`;
  }
  return `${minutes}m`;
};

export const SESSION_WINDOW_MS = 5 * 60 * 60_000;
export const WEEKLY_WINDOW_MS = 7 * 24 * 60 * 60_000;

/**
 * Where usage would sit right now if the window's allowance were spent evenly:
 * the share of the window that has elapsed, as a percent. Halfway through a
 * 5-hour window (2.5h in) is 50; 3.5 days into the week is 50.
 */
export const computeEvenPacePercent = (
  resetsAt: number | undefined,
  windowMs: number,
  now: number,
): number | null => {
  if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt) || windowMs <= 0) {
    return null;
  }
  const elapsedMs = windowMs - (resetsAt - now);
  return Math.max(0, Math.min(100, (elapsedMs / windowMs) * 100));
};

export const projectUsageDepletion = (
  sessionUsedPercent: number,
  sessionResetsAt: number,
  drainRatePerHour: number,
  now: number,
): UsageProjection => {
  if (drainRatePerHour <= 0) {
    return { status: "insufficient_data", label: "" };
  }

  const remainingPercent = 100 - sessionUsedPercent;
  const etaHours = remainingPercent / drainRatePerHour;
  const etaMs = now + etaHours * HOUR_MS;

  if (etaMs > sessionResetsAt) {
    return {
      status: "lasting_to_reset",
      etaMs,
      drainRatePerHour,
      label: `Lasts ${formatEta(etaMs, now)}`,
    };
  }

  return {
    status: "projected_empty",
    etaMs,
    drainRatePerHour,
    label: `Projected empty in ${formatEta(etaMs, now)}`,
  };
};

// ---------------------------------------------------------------------------
// Decayed burn rate
// ---------------------------------------------------------------------------

export interface UsagePoint {
  t: number;
  p: number;
}

export interface BurnEvidence {
  /** Decay-weighted percent consumed. */
  percent: number;
  /** Decay-weighted hours observed. percent / hours is the burn rate. */
  hours: number;
}

/**
 * Sums a usage curve's intervals with exponential decay (time constant tauMs,
 * measured back from `now`). Each interval's change is spread evenly over the
 * interval, so its weighted contribution is change × (mean weight over it), and
 * its weighted duration is the integral of the weight. Drops (a reset or a stale
 * reading) contribute nothing.
 */
export const accumulateDecayedBurn = (points: UsagePoint[], now: number, tauMs: number): BurnEvidence => {
  let percent = 0;
  let hours = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const startT = Math.min(a.t, now);
    const endT = Math.min(b.t, now);
    const span = endT - startT;
    const delta = b.p - a.p;
    if (span <= 0 || delta < 0) continue;
    const weightedMs = tauMs * (Math.exp(-(now - endT) / tauMs) - Math.exp(-(now - startT) / tauMs));
    percent += (delta * weightedMs) / span;
    hours += weightedMs / HOUR_MS;
  }
  return { percent, hours };
};

// ---------------------------------------------------------------------------
// 5-hour window
// ---------------------------------------------------------------------------

// ~75 minutes: recent enough to follow a burst, long enough that a single
// integer tick doesn't swing the estimate.
const SESSION_DECAY_MS = 75 * 60_000;
// The prior is worth a quarter hour of observation: it steadies the first few
// minutes of a window and fades quickly after.
const SESSION_PRIOR_HOURS = 0.25;
const DEFAULT_SESSION_PRIOR_RATE = 12;
const MIN_SESSION_PRIOR_RATE = 2;
const MAX_SESSION_PRIOR_RATE = 60;

/**
 * Your typical burn rate (%/h) in earlier 5-hour windows still in history: each
 * window's last reading over the time from its start to that reading, pooled as a
 * ratio of sums. Falls back to a modest default with too little to go on.
 */
export const learnSessionPriorRate = (history: UsageLogEntry[], currentResetsAt: number): number => {
  const latestByWindow = new Map<number, UsageLogEntry>();
  for (const entry of history) {
    if (typeof entry.sessionUsedPercent !== "number" || typeof entry.sessionResetsAt !== "number") continue;
    if (Math.abs(entry.sessionResetsAt - currentResetsAt) <= RESET_TOLERANCE_MS) continue;
    const key = Math.round(entry.sessionResetsAt / RESET_TOLERANCE_MS);
    const existing = latestByWindow.get(key);
    if (!existing || entry.capturedAt > existing.capturedAt) latestByWindow.set(key, entry);
  }
  let percent = 0;
  let hours = 0;
  for (const entry of latestByWindow.values()) {
    const elapsedMs = entry.capturedAt - ((entry.sessionResetsAt as number) - SESSION_WINDOW_MS);
    if (elapsedMs < 10 * 60_000 || elapsedMs > SESSION_WINDOW_MS + RESET_TOLERANCE_MS) continue;
    percent += entry.sessionUsedPercent as number;
    hours += elapsedMs / HOUR_MS;
  }
  if (hours < 0.5) return DEFAULT_SESSION_PRIOR_RATE;
  return Math.max(MIN_SESSION_PRIOR_RATE, Math.min(MAX_SESSION_PRIOR_RATE, percent / hours));
};

const buildSessionCurve = (
  history: UsageLogEntry[],
  sessionUsedPercent: number,
  sessionResetsAt: number,
  now: number,
): UsagePoint[] => {
  const windowStart = sessionResetsAt - SESSION_WINDOW_MS;
  const points: UsagePoint[] = [{ t: windowStart, p: 0 }];
  const entries = getMatchingWindowHistory(history, sessionResetsAt)
    .filter((e) => e.capturedAt > windowStart && e.capturedAt < now)
    .sort((a, b) => a.capturedAt - b.capturedAt);
  for (const entry of entries) {
    const last = points[points.length - 1];
    const p = entry.sessionUsedPercent as number;
    if (entry.capturedAt > last.t && p >= last.p) points.push({ t: entry.capturedAt, p });
  }
  const last = points[points.length - 1];
  points.push({ t: now, p: Math.max(sessionUsedPercent, last.p) });
  return points;
};

/**
 * Expected burn rate (%/h) for the rest of the current 5-hour window, or null
 * when the window hasn't started or has already ended.
 */
export const computeSessionBurnRate = (
  history: UsageLogEntry[],
  sessionUsedPercent: number,
  sessionResetsAt: number,
  now = Date.now(),
): number | null => {
  const windowStart = sessionResetsAt - SESSION_WINDOW_MS;
  if (sessionResetsAt <= now || now <= windowStart) return null;
  const evidence = accumulateDecayedBurn(
    buildSessionCurve(history, sessionUsedPercent, sessionResetsAt, now),
    now,
    SESSION_DECAY_MS,
  );
  const priorRate = learnSessionPriorRate(history, sessionResetsAt);
  return (evidence.percent + priorRate * SESSION_PRIOR_HOURS) / (evidence.hours + SESSION_PRIOR_HOURS);
};

export const computeSessionProjection = (
  history: UsageLogEntry[],
  sessionUsedPercent: number,
  sessionResetsAt: number,
  now = Date.now(),
): UsageProjection => {
  if (typeof sessionUsedPercent !== "number" || typeof sessionResetsAt !== "number") {
    return { status: "insufficient_data", label: "" };
  }
  const rate = computeSessionBurnRate(history, sessionUsedPercent, sessionResetsAt, now);
  if (rate === null) {
    return { status: "insufficient_data", label: "" };
  }
  if (rate <= 0) {
    return { status: "lasting_to_reset", label: "Lasts until reset" };
  }
  return projectUsageDepletion(sessionUsedPercent, sessionResetsAt, rate, now);
};

// ---------------------------------------------------------------------------
// Weekly learner
// ---------------------------------------------------------------------------

const WEEK_MS = WEEKLY_WINDOW_MS;
const SLOTS = 168;
const MIN_WEEKLY_READY_SAMPLES = 6;
// Learned usage halves in weight every three weeks, so the profile follows a
// changing routine without forgetting it after one odd week.
const SLOT_USAGE_HALF_LIFE_MS = 3 * WEEK_MS;
// A gap shorter than this is assumed to have been used throughout; a longer one
// is spread according to when you usually use Claude.
const DIRECT_SPREAD_MAX_MS = 3 * HOUR_MS;
const MAX_WEEK_TOTALS = 6;

const slotIndex = (date: Date): number => date.getDay() * 24 + date.getHours();
const slotKeyOf = (index: number): string => `${Math.floor(index / 24)}:${index % 24}`;
const dayKey = (timestamp: number): string => String(new Date(timestamp).getDay());
const hourKey = (timestamp: number): string => String(new Date(timestamp).getHours());

const incrementBucket = (bucket: Record<string, number>, key: string): void => {
  bucket[key] = (bucket[key] ?? 0) + 1;
};

const hasWeekly = (entry: UsageLogEntry | undefined): entry is UsageLogEntry & {
  weeklyUsedPercent: number;
  weeklyResetsAt: number;
} => typeof entry?.weeklyUsedPercent === "number" && typeof entry?.weeklyResetsAt === "number";

/** Calls fn for each local clock hour overlapping [start, end), with the overlap in ms. */
const forEachHour = (start: number, end: number, fn: (slot: number, overlapMs: number, hourStart: number) => void) => {
  if (end <= start) return;
  const cursor = new Date(start);
  cursor.setMinutes(0, 0, 0);
  while (cursor.getTime() < end) {
    const hourStart = cursor.getTime();
    const slot = slotIndex(cursor);
    cursor.setTime(hourStart + HOUR_MS);
    const overlap = Math.min(end, cursor.getTime()) - Math.max(start, hourStart);
    if (overlap > 0) fn(slot, overlap, hourStart);
  }
};

const slotArrayFrom = (record: Record<string, number> | undefined): Float64Array => {
  const out = new Float64Array(SLOTS);
  if (!record) return out;
  for (const [key, value] of Object.entries(record)) {
    const [day, hour] = key.split(":").map(Number);
    if (Number.isInteger(day) && Number.isInteger(hour) && day >= 0 && day < 7 && hour >= 0 && hour < 24) {
      if (Number.isFinite(value) && value > 0) out[day * 24 + hour] += value;
    }
  }
  return out;
};

const normalize = (values: Float64Array): Float64Array | null => {
  let total = 0;
  for (const v of values) total += v;
  if (!(total > 0)) return null;
  return values.map((v) => v / total);
};

const emptyMetrics = (now: number): WeeklyUsageMetrics => ({
  startedAt: now,
  lastUpdatedAt: now,
  sampleCount: 0,
  activeDayBuckets: {},
  activeHourBuckets: {},
  activeSlotBuckets: {},
  averageActiveHoursPerDay: 0,
  confidence: "learning",
  modelVersion: 2,
  slotUsage: {},
  slotUsageAt: now,
  weekTotals: [],
});

const decaySlotUsage = (usage: Record<string, number>, from: number, to: number): Record<string, number> => {
  if (to <= from) return { ...usage };
  const factor = Math.pow(0.5, (to - from) / SLOT_USAGE_HALF_LIFE_MS);
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(usage)) {
    const next = value * factor;
    if (next > 1e-4) out[key] = next;
  }
  return out;
};

/**
 * Credits `percent` of weekly usage to the hours of [start, end). Short gaps
 * are split by time; long ones (you may have used Claude Code at 2am or not at
 * all) follow the profile learned so far, with a floor so unseen hours can
 * still learn.
 */
const spreadUsage = (usage: Record<string, number>, percent: number, start: number, end: number): void => {
  if (!(percent > 0)) return;
  const from = Math.max(start, end - WEEK_MS);
  if (end <= from) {
    const key = slotKeyOf(slotIndex(new Date(end)));
    usage[key] = (usage[key] ?? 0) + percent;
    return;
  }
  const learned = end - from > DIRECT_SPREAD_MAX_MS ? normalize(slotArrayFrom(usage)) : null;
  const weights = new Map<number, number>();
  let total = 0;
  forEachHour(from, end, (slot, overlapMs) => {
    const density = learned ? learned[slot] * SLOTS + 0.25 : 1;
    const w = (overlapMs / HOUR_MS) * density;
    weights.set(slot, (weights.get(slot) ?? 0) + w);
    total += w;
  });
  if (!(total > 0)) return;
  for (const [slot, w] of weights) {
    const key = slotKeyOf(slot);
    usage[key] = (usage[key] ?? 0) + (percent * w) / total;
  }
};

/**
 * Folds one new sample into the weekly learner. `prev` is the sample before it
 * (from history), so learning keeps going past the history cap instead of
 * being rebuilt from whatever 100 entries happen to remain.
 */
export const foldWeeklySample = (
  metrics: WeeklyUsageMetrics,
  prev: UsageLogEntry | undefined,
  curr: UsageLogEntry,
): WeeklyUsageMetrics => {
  if (!hasWeekly(curr)) return metrics;
  const isFirst = metrics.sampleCount <= 0;
  const next: WeeklyUsageMetrics = {
    ...metrics,
    activeDayBuckets: { ...metrics.activeDayBuckets },
    activeHourBuckets: { ...metrics.activeHourBuckets },
    activeSlotBuckets: { ...metrics.activeSlotBuckets },
    modelVersion: 2,
    weekTotals: [...(metrics.weekTotals ?? [])],
    startedAt: isFirst ? curr.capturedAt : Math.min(metrics.startedAt, curr.capturedAt),
    lastUpdatedAt: Math.max(isFirst ? curr.capturedAt : metrics.lastUpdatedAt, curr.capturedAt),
    sampleCount: Math.max(0, metrics.sampleCount) + 1,
  };
  const usageAt = metrics.slotUsageAt ?? curr.capturedAt;
  const usage = decaySlotUsage(metrics.slotUsage ?? {}, usageAt, curr.capturedAt);

  if (hasWeekly(prev) && curr.capturedAt > prev.capturedAt) {
    const sameReset = Math.abs(prev.weeklyResetsAt - curr.weeklyResetsAt) <= RESET_TOLERANCE_MS;
    if (sameReset) {
      const delta = curr.weeklyUsedPercent - prev.weeklyUsedPercent;
      if (delta > 0) {
        spreadUsage(usage, delta, prev.capturedAt, curr.capturedAt);
        incrementBucket(next.activeDayBuckets, dayKey(curr.capturedAt));
        incrementBucket(next.activeHourBuckets, hourKey(curr.capturedAt));
        incrementBucket(next.activeSlotBuckets, slotKeyOf(slotIndex(new Date(curr.capturedAt))));
      }
    } else if (curr.weeklyResetsAt > prev.weeklyResetsAt) {
      // The week rolled over between the two samples: the old window closed at
      // (at least) its last reading, and the new one's usage so far landed
      // after it opened.
      if (prev.weeklyUsedPercent > 0) {
        next.weekTotals = [...(next.weekTotals ?? []), prev.weeklyUsedPercent].slice(-MAX_WEEK_TOTALS);
      }
      const newStart = curr.weeklyResetsAt - WEEK_MS;
      spreadUsage(usage, curr.weeklyUsedPercent, Math.max(prev.capturedAt, newStart), curr.capturedAt);
    }
  }

  next.slotUsage = usage;
  next.slotUsageAt = Math.max(usageAt, curr.capturedAt);
  const activeDays = Object.keys(next.activeDayBuckets).length;
  next.averageActiveHoursPerDay = activeDays > 0 ? Object.keys(next.activeSlotBuckets).length / activeDays : 0;
  next.confidence =
    next.sampleCount >= MIN_WEEKLY_READY_SAMPLES && next.lastUpdatedAt - next.startedAt >= WEEK_MS
      ? "ready"
      : "learning";
  return next;
};

export const buildWeeklyUsageMetrics = (history: UsageLogEntry[], now = Date.now()): WeeklyUsageMetrics => {
  const weeklyEntries = history.filter(hasWeekly).sort((a, b) => a.capturedAt - b.capturedAt);
  let metrics = emptyMetrics(weeklyEntries[0]?.capturedAt ?? now);
  let prev: UsageLogEntry | undefined;
  for (const entry of weeklyEntries) {
    metrics = foldWeeklySample(metrics, prev, entry);
    prev = entry;
  }
  return metrics;
};

// ---------------------------------------------------------------------------
// Weekly profile
// ---------------------------------------------------------------------------

// Hours outside the fallback schedule still get this much weight relative to
// scheduled ones: people use Claude off-hours, and Claude Code runs whenever.
const OFF_SCHEDULE_WEIGHT = 0.2;
// Always-on uniform share, so no hour of the week is ever impossible.
const UNIFORM_FLOOR = 0.05;
// While learning, the learned profile's weight grows with the span observed,
// up to this cap; once ready it takes over completely.
const MAX_LEARNING_BLEND = 0.8;
// How much each hour borrows from the same hour on other days.
const HOUR_OF_DAY_POOLING = 0.2;

const scheduleProfile = (options: WeeklyProjectionOptions): Float64Array => {
  const out = new Float64Array(SLOTS).fill(OFF_SCHEDULE_WEIGHT);
  const days = new Set(options.manualWorkDays);
  const start = Math.max(0, Math.min(23, Math.floor(options.manualStartHour ?? 9)));
  const length = Math.max(0, Math.min(24, options.manualActiveHoursPerDay));
  for (let day = 0; day < 7; day++) {
    if (!days.has(day)) continue;
    for (let hour = start; hour < Math.min(24, start + length); hour++) {
      // A fractional last hour (e.g. 7.5 hours a day) counts partially.
      const share = Math.min(1, start + length - hour);
      out[day * 24 + hour] = OFF_SCHEDULE_WEIGHT + (1 - OFF_SCHEDULE_WEIGHT) * share;
    }
  }
  return normalize(out) ?? new Float64Array(SLOTS).fill(1 / SLOTS);
};

/** The learned share per slot (smoothed), or null with nothing learned yet. */
const learnedProfile = (metrics: WeeklyUsageMetrics | undefined): Float64Array | null => {
  if (!metrics) return null;
  const hasUsage = metrics.slotUsage && Object.keys(metrics.slotUsage).length > 0;
  const raw = normalize(slotArrayFrom(hasUsage ? metrics.slotUsage : metrics.activeSlotBuckets));
  if (!raw) return null;
  // Neighbouring hours share a little: one session at 14:50 says something about 15:00.
  const smooth = new Float64Array(SLOTS);
  for (let i = 0; i < SLOTS; i++) {
    smooth[i] = 0.6 * raw[i] + 0.2 * raw[(i + SLOTS - 1) % SLOTS] + 0.2 * raw[(i + 1) % SLOTS];
  }
  const byHour = new Float64Array(24);
  for (let i = 0; i < SLOTS; i++) byHour[i % 24] += smooth[i] / 7;
  const pooled = smooth.map((v, i) => (1 - HOUR_OF_DAY_POOLING) * v + HOUR_OF_DAY_POOLING * byHour[i % 24]);
  return normalize(pooled);
};

/**
 * The expected share of a week's usage in each local weekday-hour (sums to 1).
 * No options: flat, which makes the weekly forecast plain calendar pacing.
 */
export const buildWeeklyProfile = (options?: WeeklyProjectionOptions): Float64Array => {
  const uniform = 1 / SLOTS;
  if (!options) return new Float64Array(SLOTS).fill(uniform);
  const schedule = scheduleProfile(options);
  const learned = options.mode === "smart" ? learnedProfile(options.metrics) : null;
  let blend = 0;
  if (learned && options.metrics) {
    blend =
      options.metrics.confidence === "ready"
        ? 1
        : MAX_LEARNING_BLEND *
          Math.max(0, Math.min(1, (options.metrics.lastUpdatedAt - options.metrics.startedAt) / WEEK_MS));
  }
  const out = new Float64Array(SLOTS);
  for (let i = 0; i < SLOTS; i++) {
    const shaped = blend * (learned?.[i] ?? 0) + (1 - blend) * schedule[i];
    out[i] = (1 - UNIFORM_FLOOR) * shaped + UNIFORM_FLOOR * uniform;
  }
  return out;
};

/** Profile mass over [start, end): the share of a typical week's usage expected in that span. */
const profileMass = (profile: Float64Array, start: number, end: number): number => {
  let mass = 0;
  forEachHour(start, end, (slot, overlapMs) => {
    mass += profile[slot] * (overlapMs / HOUR_MS);
  });
  return mass;
};

/** When cumulative `level × profile` from `start` reaches `target`, or null by `limit`. */
const walkProfileUntil = (
  profile: Float64Array,
  level: number,
  start: number,
  limit: number,
  target: number,
): number | null => {
  if (target <= 0) return start;
  if (!(level > 0)) return null;
  let remaining = target;
  let found: number | null = null;
  const cursor = new Date(start);
  cursor.setMinutes(0, 0, 0);
  while (found === null && cursor.getTime() < limit) {
    const hourStart = cursor.getTime();
    const slot = slotIndex(cursor);
    cursor.setTime(hourStart + HOUR_MS);
    const segStart = Math.max(start, hourStart);
    const segEnd = Math.min(limit, cursor.getTime());
    if (segEnd <= segStart) continue;
    const perMs = (level * profile[slot]) / HOUR_MS;
    const segUse = perMs * (segEnd - segStart);
    if (perMs > 0 && segUse >= remaining) {
      found = segStart + remaining / perMs;
    } else {
      remaining -= segUse;
    }
  }
  return found;
};

/**
 * The number of hours a profile is effectively spread over (its participation
 * ratio, 1 / Σ share²): 168 for a flat week, ~10 for someone who uses Claude two
 * hours a day on weekdays. "Active hours" in the weekly estimate are these.
 */
const effectiveActiveHours = (profile: Float64Array): number => {
  let sumSq = 0;
  for (const v of profile) sumSq += v * v;
  return sumSq > 0 ? 1 / sumSq : SLOTS;
};

const MIN_ACTIVE_HOURS = 10;
// Pseudo-mass of the prior weekly total, as a share of a typical week (~a day
// of it): early in the week, when little of the usual week has gone by, it
// outweighs a noisy first reading; by midweek this week's own pace dominates.
// Simulated users scored slightly better at 0.15 than at 0.04 or 0.08.
const WEEKLY_PRIOR_MASS = 0.15;

/**
 * The weekly pace marker: the share of this window's expected usage that has
 * already passed, on the same profile computeWeeklyProjection forecasts with
 * (pass it the same options). Hours you're usually away count for little, so the
 * marker holds nearly still overnight instead of drifting ahead. While learning,
 * the profile is the forecast's blend of what's learned and the fallback schedule;
 * with no options it's flat, which is plain calendar pacing.
 *
 * Sharing the profile keeps the marker and the forecast in step: the forecast's
 * pace is used ÷ (share elapsed), so being under the marker means a forecast
 * under 100% at reset. Only the forecast's early-week lean toward your usual
 * weekly total (WEEKLY_PRIOR_MASS) can pull them slightly apart.
 */
export const computeWeeklyPacePercent = (
  resetsAt: number | undefined,
  now: number,
  options?: WeeklyProjectionOptions,
): number | null => {
  if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt)) return null;
  const profile = buildWeeklyProfile(options);
  const windowStart = resetsAt - WEEKLY_WINDOW_MS;
  const total = profileMass(profile, windowStart, resetsAt);
  if (!(total > 0)) return null;
  const elapsed = profileMass(profile, windowStart, Math.min(Math.max(now, windowStart), resetsAt));
  return Math.max(0, Math.min(100, (elapsed / total) * 100));
};

const typicalWeeklyTotal = (options?: WeeklyProjectionOptions): number | null => {
  if (options?.mode !== "smart") return null;
  const totals = (options.metrics?.weekTotals ?? []).filter((v) => Number.isFinite(v) && v > 0);
  if (totals.length === 0) return null;
  // Recent weeks count more.
  let weighted = 0;
  let weights = 0;
  totals.forEach((value, index) => {
    const w = index + 1;
    weighted += value * w;
    weights += w;
  });
  return weighted / weights;
};

export const computeWeeklyProjection = (
  _history: UsageLogEntry[],
  weeklyUsedPercent: number,
  weeklyResetsAt: number,
  now = Date.now(),
  options?: WeeklyProjectionOptions,
): UsageProjection => {
  if (typeof weeklyUsedPercent !== "number" || typeof weeklyResetsAt !== "number") {
    return { status: "insufficient_data", label: "" };
  }
  if (weeklyResetsAt <= now) {
    return { status: "insufficient_data", label: "" };
  }
  const windowStart = weeklyResetsAt - WEEKLY_WINDOW_MS;
  if (now <= windowStart) {
    return { status: "insufficient_data", label: "" };
  }

  const used = Math.max(0, weeklyUsedPercent);
  const profile = buildWeeklyProfile(options);
  const elapsedMass = profileMass(profile, windowStart, now);
  const remainingMass = profileMass(profile, now, weeklyResetsAt);
  const totalMass = elapsedMass + remainingMass;
  if (!(totalMass > 0)) {
    return { status: "insufficient_data", label: "" };
  }

  // This week's intensity: percent per unit of typical-week mass. Shrunk toward
  // the usual weekly total (or plain calendar pacing, before any week has been
  // seen end to end) so the first hours of a week can't swing it wildly.
  const calendarFraction = Math.min(1, (now - windowStart) / WEEKLY_WINDOW_MS);
  const priorTotal = typicalWeeklyTotal(options) ?? used / calendarFraction;
  const level = (used + priorTotal * WEEKLY_PRIOR_MASS) / (elapsedMass + WEEKLY_PRIOR_MASS * totalMass);
  const projectedRaw = used + level * remainingMass;
  const projectedPercentAtReset = Math.min(100, projectedRaw);

  if (!(level > 0)) {
    return {
      status: "lasting_to_reset",
      projectedPercentAtReset: used,
      label: "Lasts until reset",
    };
  }

  const activeHours = Math.max(MIN_ACTIVE_HOURS, effectiveActiveHours(profile) * totalMass);
  const drainRatePerHour = (level * totalMass) / activeHours;
  const activeHoursUntilEmpty = Math.max(0, 100 - used) / drainRatePerHour;
  const display = options?.display ?? "active_hours";

  if (projectedRaw < 100 - 1e-9) {
    // Lasts: carry the walk on past the reset with the same intensity, so
    // "time" format can say how much slack there is.
    const etaMs = walkProfileUntil(profile, level, now, weeklyResetsAt + WEEKLY_WINDOW_MS, 100 - used);
    return {
      status: "lasting_to_reset",
      ...(etaMs !== null ? { etaMs } : {}),
      drainRatePerHour,
      activeHoursUntilEmpty,
      projectedPercentAtReset,
      label: `Lasts ${formatEta(etaMs ?? weeklyResetsAt, now)}`,
    };
  }

  const etaMs = walkProfileUntil(profile, level, now, weeklyResetsAt, 100 - used) ?? weeklyResetsAt;
  if (display === "calendar_time") {
    return {
      status: "projected_empty",
      etaMs,
      drainRatePerHour,
      projectedPercentAtReset: 100,
      calendarEta: true,
      label: `Projected empty in ${formatEta(etaMs, now)}`,
    };
  }
  if (display === "active_hours") {
    return {
      status: "projected_empty",
      etaMs,
      drainRatePerHour,
      activeHoursUntilEmpty,
      projectedPercentAtReset: 100,
      label: `Projected empty after ${formatEta(activeHoursUntilEmpty * HOUR_MS, 0)} active use`,
    };
  }
  return {
    status: "projected_empty",
    etaMs,
    drainRatePerHour,
    projectedPercentAtReset: 100,
    label: `Projected empty in ${formatEta(etaMs, now)}`,
  };
};
