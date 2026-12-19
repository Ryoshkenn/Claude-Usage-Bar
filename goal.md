# Claude Usage Bar — Goals & Feature Loop

## How this file works (read first)
You are an autonomous dev agent working on this project on a schedule. Each run:
1. Read this whole file.
2. Pick the single highest-value unchecked item from Backlog.
3. Implement it. Run `npm test` / build it. Fix anything you break.
4. Move the finished item to Done with a one-line note and today's date.
5. Add 1-3 new feature or improvement ideas to Backlog for the next run.
Keep each run's diff small and shippable. Never leave the build broken.

## Vision
A Chrome (MV3) extension that shows compact Claude usage, reset timing, context,
cache, and pacing indicators inside claude.ai, fully local, no telemetry.

## Backlog

## Done
- [x] Localize the remaining UI surfaces (OnboardingTour.tsx, PromptClipboard.tsx) —
      both use `t()`, every catalog carries their keys.
- [x] Toggle which indicators are visible — the injected settings panel's Display
      section (bar, label, context wheel, navigator).
- [x] Live reset countdown — dropped: not worth a re-render loop; the panel refreshes
      with each usage fetch.
- [x] Compact vs expanded view — dropped: the overlay folds itself to fit the
      composer row (`data-cub-fit`) instead of offering a manual mode.
- [x] Use the organization the page is using, not the first one on the account
      (page probe → content script → worker). 2026-12-18.
- [x] Queue forced / sampled usage refreshes behind a running fetch instead of
      folding them in (`usageRequestQueue.ts`). 2026-12-18.
- [x] Weekly pace marker always follows the learned week, on the forecast's own
      profile (`computeWeeklyPacePercent`). 2026-12-18.
