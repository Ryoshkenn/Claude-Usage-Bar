# Changelog

All notable changes since the 1.0.0 Chrome Web Store release are documented here.

## [Unreleased]

### Changed
- New installs show the percentage beside the usage bar, next to the context ring. Existing choices are kept.

### Fixed
- Fixed the tour's card swinging through the middle of the page, and the dimming flickering, on every step. The card now fades from one place to the next while the highlight glides, and the settings steps no longer appear in the wrong spot first.
- Fixed a tour step left early finishing late and moving the next step's highlight.
- Fixed the tour's pace estimates step not opening settings. Claude now ignores its settings shortcut while a dialog is open, and the tour's card counted as one.
- Fixed Usage Bar's settings sometimes opening on Claude's own Account page, or not at all, from the tour, the details panel's arrow and the popup. Claude swaps its settings dialog as it loads, and our panel was dropped with the first one.
- Fixed the usage bar and its details panel disappearing during the tour's steps about them.
- Fixed the tour's card covering the settings it points at.
- Fixed the thread view preview flipping from "Done" back to "Working" as its card is settled.
- The tour's highlight follows its target when the page moves under it, and its motion is off when the system asks for reduced motion.
- The tour's own animations no longer make Usage Bar re-read the page.

## [1.8.0] - 2026-12-18

### Added
- A thin marker on the 5-hour and weekly tracks shows where an even pace would put you by now. It follows the Pacing switch.
- The weekly pace marker follows the hours you usually use Claude instead of a straight line, and moves in step with the weekly estimate: below the marker, the estimate says your usage lasts to the reset. In the first week it starts from a typical schedule and shifts toward your own pattern as it learns.
- The usage bar turns red and breathes slowly once it reaches 80%, so getting close to a limit is noticed without reading the number. The breathing stops at 100%, and with reduced motion on.
- Before you've used the 5-hour window, the usage panel says when it would reset if you started now ("starts when you send · resets ~8:40 PM") instead of "not used yet".
- A Beta section in Usage Bar settings, for features still being tried out. They're off until you turn them on there.

### Fixed
- In chats, Usage Bar could hide Claude's whole composer toolbar (attach, voice, the model picker) when Claude placed its disclaimer directly in that row.
- The usage bar sat 1–4px above Claude's composer buttons, most in chats once you'd typed or in a narrow window. It's now centred on them in every composer.
- The usage bar no longer lags behind for a second when you show or hide Claude's sidebar.
- In a narrow window with a Claude doc or artifact open over the chat, the usage bar and the message navigator no longer float on top of it. They hide until the chat is back.
- People in more than one Claude organization (say, a personal plan and a Team seat) could see another organization's usage, and context counts could fail. Usage Bar now asks about the organization Claude is showing, and follows a switch straight away.
- A message sent while a background refresh was running could go uncounted in the "messages left" estimate.
- The thread view works with Claude's current sidebar. Status lines no longer overlap the titles, threads waiting on you or still running show as cards again, the nav links fold into the icon row, pinned Code projects and the Pinned heading are back, project chats line up with the rest, and the date headers no longer show a lighter band.
- The usage details panel and the context breakdown no longer run off the edge of the screen when the composer sits near it, for example in a narrow window or beside an artifact panel.
- The thread view now lists chats that belong to a project. Claude keeps them out of its recents and shows them only under their project, so they never appeared before. They show for projects that are expanded in Claude's sidebar, labelled with the project's name.

### Changed
- The thread view switch moved from Sidebar to Beta. The tour and the one-time card still offer it.
- The thread view has a new layout:
  - Pinned threads and pinned projects get their own section at the top. It shows four at a time, with Show all for the rest, and anything pinned that's waiting on you or has news comes first. Pinned projects are back, and expanding one still brings its chats into the list.
  - Only threads with something going on (waiting on you, finished, working, unread, or an error) are full cards. Other open threads are slim one-line rows with their age, and a finished thread turns into one once you've opened it. Cards no longer show a Chat / Code label; a chat from a project shows the project's name instead.
  - Settled threads are grouped under Today, Yesterday, Previous 7 days, Previous 30 days and Older instead of one Settled list. Each group folds on its own, and the newest one starts open.
  - Settling a thread shows a short "Settled · Undo" message at the bottom of the sidebar.
  - Projects, Artifacts, Scheduled and the other links sit in one row of icons, each with its name on hover, instead of folding under "Projects & tools".
  - The thread view only changes the chat sidebar. Claude's Code tab already lists sessions this way, so it's left as it is.
  - Open threads with nothing going on settle by themselves after a day. Change it to three days or off under Beta → Thread view → Auto-settle.
- Pace estimates are rebuilt on a new forecasting model and are much more accurate in testing against simulated usage.
  - 5-hour window: the pace now counts the time you spend away (it used to skip it), so the estimate settles down while you're idle instead of warning that you'll run out. Readings in whole percents no longer get treated as sudden spikes, and the first minutes of a window lean on your usual pace from earlier windows.
  - Messages left and the model-aware estimate no longer price every message as if it cost a full percent, so they stop undercounting cheap messages. Switching models rescales the current pace right away.
  - Weekly window: the estimate learns how much of your weekly usage typically lands in each hour of the week, not just how often you send messages, and early in the week it leans on how your past weeks ended. It no longer takes the higher of two estimates, which made it consistently pessimistic.
  - Weekly learning now builds up over time instead of being recalculated from the last 100 readings, which for frequent users never covered a full week, so learning never finished.
- The context chip in the composer now matches the height and corner rounding of Claude's own buttons beside them, instead of sitting smaller.
- The message navigator stays short in long chats. Past 15 messages it shows the 11 around the one you're reading, with an arrow at each end that has more. Clicking an arrow opens a compact strip of every message that magnifies under the pointer and previews each one's opening words, so you can jump anywhere in the chat.
- The message navigator stays over the chat when an artifact or document is open beside it, and follows the chat's edge as that panel is opened, closed or resized. Where the chat is too narrow for the dashes to clear the text, they shrink to dots that open back into dashes when you point at them.

### Removed
- The Prompt Clipboard and the prompt-cache timer. Prompts you saved stay in the extension's storage in your browser, but Usage Bar no longer opens them.

## [1.7.0] - 2026-10-31

### Added
- The onboarding tour now covers the usage bar, the message navigator, the cache timer, the thread view and pace estimates. For the cache timer and the thread view it shows a preview in the card and asks whether to turn them on; the thread view preview plays a thread being started, working, finishing and being settled, beside Claude's own sidebar.
- The message navigator is back, with a switch under Display.
- The thread view now works in Claude's Code tab too, on the Code session list.
- People who already use Usage Bar see a one-time card announcing the thread view, with the same preview as the tour and a choice to turn it on. It shows once and never again, in any tab.

### Changed
- The usage bar is on by default, and stays on after the tour.
- Thread view cards that need you come first: a question or permission request (or an error), then finished work, then work still running, then pinned threads and the rest.
- Turning the thread view on starts with your 3 latest chats (and, the first time you open Code, your 3 latest sessions) as cards instead of an empty list.
- The thread view keeps its state across reloads and browser restarts: a thread Claude marked keeps its card after the mark is gone, and done marks are stored with the rest instead of only for the browser session. Turning the view off still forgets all of it.
- The tour is translated into all of Claude's languages (machine-generated).

### Fixed
- Fixed the tour's settings-arrow step hiding its highlight under the usage details panel.
- Clicking the details panel's settings arrow now closes the panel instead of leaving it over the settings.
- Fixed the message navigator showing a stray mark carried over from the previous chat.
- Fixed the tour using dark colours while Claude is in light mode with a dark OS theme.

## [1.6.0] - 2026-10-31

### Added
- Added an optional thread view for Claude's sidebar (Settings → Usage Bar → Sidebar). Threads with new activity become cards, and the rest fold under "Settled". Search, sort, and new chat sit at the top. It's off by default.
- Usage Bar now follows Claude's own language and supports all 35 of Claude's languages. Twenty-four of them are new, and their translations were machine-generated. The separate language picker is gone.

### Changed
- Prompt Clipboard is being retired. Its panel now says so and suggests skills instead. A "Convert my prompts to skills" button opens a new chat with your saved prompts and a request for Claude to turn them into skills and explain how to add and use them. The message isn't sent until you send it.

### Fixed
- Fixed the usage bar not appearing on the new-chat page with Claude's updated composer.
- Fixed "Usage Bar" missing from Claude's redesigned settings. It now sits right after Claude's own Usage, and only one item looks selected while it's open.
- Fixed the onboarding tour pointing at nothing on its usage bar steps, and removed the step about the message navigator, which is currently turned off.
- Fixed the usage bar missing on Claude Design.
- Fixed Insert in the prompt clipboard adding the prompt twice.
- Fixed the cache timer overlapping the header's buttons in a narrow window.
- Reset times ("resets in 3h 12m") are now translated.

## [1.5.0] - 2026-10-06

### Added
- Added a "Percentage at reset" option for the weekly estimate. It projects where your weekly usage will land at reset, using the days and hours you usually use Claude once those are learned.
- Added a percentage display for the context window indicator, as an alternative to the ring.
- Reset banners can now be swiped away to the right with a two-finger trackpad swipe.

### Changed
- Reorganized settings from seven sections into four (Display, Pacing, Reset alerts, General) with fewer, shorter rows. Existing choices carry over.
- The usage bar and context window each use a single picker that includes "Off", instead of a separate on/off switch.
- Pacing has a single switch that turns pace estimates on or off. Turning it off also stops collecting local usage samples.
- Removed the manual weekly schedule. Weekly estimates always learn from local usage, and fall back to a default schedule while learning or when pacing is off.
- Reset alerts now always cover both the 5-hour and weekly limits. If you had turned off both, alerts are now off.
- Review, privacy policy, and GitHub links moved to a compact row of icon links under General.
- The reset banner is simpler: a title and a shorter, thicker bar with a percentage that counts up from 0% to 100%. Clicking anywhere on the banner opens a new Claude chat.
- The usage bar now sits in the empty space of the composer toolbar, or on its own row below it when the chat column is too narrow.

### Fixed
- Fixed the reset banner's bar appearing already full instead of filling up, and the green celebration firing before the bar finished.

## [1.2.0] - 2026-06-06

### Added
- Added model-aware 5-hour estimates that account for the active Claude model family, thinking level, and learned per-message usage from recent real API samples.
- Added a "Messages left" pace display option for the 5-hour bar, with conservative estimates that update when the selected model or thinking level changes.
- Added a redesigned toolbar popup with live 5-hour and weekly usage, refresh and settings shortcuts, 14-day and monthly message charts, model split legend, all-time total, and active-day streak.
- Added daily per-model message history for Opus, Sonnet, Haiku, and undetected/other usage so the popup can show usage trends over time.
- Added toolbar-popup light/dark matching based on the browser theme.
- Added Claude Design route support with a simplified 5-hour-only usage bar that hides unsupported chat-specific controls.

### Changed
- The popup settings button now opens the in-page Usage Bar settings panel on the active Claude tab, or opens Claude and surfaces the settings panel after load.
- The onboarding tour now auto-starts only on Claude's new-chat route.
- Reset time labels now include more precise hour/minute and day/hour text when the API provides reset timestamps.
- Usage projections now show depletion when current pace will run out exactly at reset, and ahead-of-pace fallback estimates no longer go blank.
- Storage writes tolerate Chrome extension context invalidation during extension reloads instead of throwing noisy errors.

### Fixed
- Fixed model detection so the active model switcher wins over open model-picker menu items.
- Fixed thinking-level detection by combining the effort menu switch with the composer-visible effort label.
- Fixed 5-hour and weekly reset metadata parsing so the two windows stay separate.
- Fixed usage tooltip hover and tour behavior so details remain visible while interacting with the panel or walkthrough.
- Fixed popup theme behavior so it follows the browser rather than Claude's page theme.

### Tests
- Added coverage for model/thinking usage math, daily usage charts, page-probe reset parsing, Claude DOM thinking detection, popup browser themes, storage reload handling, and projection edge cases.

## [1.0.1] - 2026-06-01

### Changed
- Reworked the settings integration for Claude's redesigned settings, which is now a **modal overlay** rather than a page. The extension injects a "Usage Bar" item into the overlay's nav and renders its panel inside the overlay, driven by click state — it no longer navigates to a `/settings/usage-bar` route, which had been exposing Claude's legacy settings page in the background.
- The in-bar settings shortcut and the onboarding tour now open the settings overlay via Claude's settings shortcut (and dismiss it with Escape), so they land on the current UI instead of the old one.
- The "Usage Bar" settings item now appears instantly when the settings overlay opens (previously took ~2 seconds).

### Removed
- The **"Claude Design"** usage metric. Claude folded that usage into normal weekly usage, so it's removed from the bar/wheel metric options, the usage hover panel, and the underlying `/usage` parsing. Existing installs that had "Claude Design" selected are migrated to "Weekly".

### Fixed
- Clicking away from the Usage Bar settings — or closing the overlay — no longer reveals Claude's old settings UI.
- "Replay Tour" now closes the settings overlay before (re)starting the tour.
- Onboarding tour spotlight steps no longer overflow the settings overlay, and the step card is clamped on-screen so the metrics/privacy step is always visible.

### Added
- Onboarding tooltip tour for first-time users: an animated walkthrough with navigation controls, a demo cache timer, and a replay option from the Usage Bar settings.
