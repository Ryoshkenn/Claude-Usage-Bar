const DISCLAIMER_SELECTOR = '[data-disclaimer="true"]';

// Claude keeps the disclaimer in a flex row that survives composer updates.
// The row is the mount point; the disclaimer itself is replaced by our bar.
export const findDisclaimerMount = (): HTMLElement | null =>
  document.querySelector<HTMLElement>(DISCLAIMER_SELECTOR)?.parentElement ?? null;

// Cowork chats (claude.ai/cowork/*) use the same disclaimer mount as regular
// chats, but the disclaimer sits in a right-aligned (`ms-auto`) container while
// Skip/Approve controls live in the same chin-trail row's left group:
//   div[data-size="xs"].flex...justify-between
//     ├─ div.flex.items-center.self-start > ... > button[data-cds="Button"] "Skip"
//     └─ div.ms-auto... > div.group/chin-trail.grid > ... > div[data-disclaimer="true"]
// When such a row is detected, the fixed overlay anchors next to the left
// controls group instead of over the right-side disclaimer rect. Regular chats
// have no Skip/Approve button, so this returns null and their geometry is
// byte-identical.
const COWORK_ROW_SELECTOR = 'div[data-size="xs"]';
const COWORK_CONTROL_SELECTOR = 'button[data-cds="Button"]';

export const findCoworkControlsAnchor = (disclaimerMount: HTMLElement | null): HTMLElement | null => {
  if (!(disclaimerMount instanceof HTMLElement)) {
    return null;
  }
  if (!document.body.contains(disclaimerMount)) {
    return null;
  }
  const row = disclaimerMount.closest(COWORK_ROW_SELECTOR);
  if (!(row instanceof HTMLElement) || !document.body.contains(row)) {
    return null;
  }
  const buttons = row.querySelectorAll<HTMLButtonElement>(COWORK_CONTROL_SELECTOR);
  let controlButton: HTMLButtonElement | null = null;
  for (const button of buttons) {
    const label = (button.textContent ?? "").trim().toLowerCase();
    if (label === "skip" || label === "approve") {
      controlButton = button;
      break;
    }
  }
  if (!controlButton) {
    return null;
  }
  // The left controls group: the row's direct child hosting the Skip/Approve
  // button. Walk up so nested wrappers (and DOM reshuffles) still resolve.
  let group: HTMLElement | null = controlButton;
  while (group && group.parentElement !== row) {
    group = group.parentElement;
    if (group !== null && !(group instanceof HTMLElement)) {
      return null;
    }
  }
  if (!(group instanceof HTMLElement) || group === row) {
    return null;
  }
  // Never anchor to a group that contains the disclaimer itself — the overlay
  // must sit next to the controls, not over its own mount.
  if (group.contains(disclaimerMount)) {
    return null;
  }
  return group;
};

// Claude's composer "chin" is the toolbar row under the input (+ / mic on the
// left, model picker on the right; Project / model on /new). Its disclaimer
// sits absolutely centered between the two groups — and when the column gets
// too narrow (e.g. a doc open in the side panel) Claude turns that copy
// `invisible` and shows a second one in a band above the composer.
// The bar takes the empty middle of the chin, folding to fit when the middle
// gets narrow (see pickFitLevel).
export interface ChinSlot {
  composer: HTMLElement;
  row: HTMLElement;
}

export const findChinSlot = (): ChinSlot | null => {
  const chin = document.querySelector<HTMLElement>('[data-cds="ChatComposerChin"]');
  const composer = chin?.closest<HTMLElement>('[data-cds="ChatComposer"]') ?? null;
  if (!chin || !composer) {
    return null;
  }
  // Descend the single-child wrappers (grid / animation shells) to the row
  // that actually lays out the controls.
  let row: HTMLElement = chin;
  while (row.children.length === 1 && row.firstElementChild instanceof HTMLElement) {
    row = row.firstElementChild;
  }
  return { composer, row };
};

// Claude's newer composer (claude.ai/new since Oct 2026) has no ChatComposer /
// Chin markers. The card is a <fieldset> whose toolbar row holds + on the left
// and the model picker / dictation / send on the right, with a flex-grow spacer
// between them — the same empty middle the chin has, so it's treated as one:
//   fieldset > div.flex-col > … > card
//     ├─ [data-testid="chat-input"] (the editor)
//     └─ row: [data-testid="chat-input-attach"] … [data-testid="model-selector-dropdown"]
// The row is the nearest ancestor of + that also holds the model picker. The
// fieldset is the "composer", whose size changes trigger a re-fit.
const NEW_COMPOSER_EDITOR_SELECTOR = '[data-testid="chat-input"]';
const NEW_COMPOSER_ATTACH_SELECTOR = '[data-testid="chat-input-attach"]';
const NEW_COMPOSER_MODEL_SELECTOR = '[data-testid="model-selector-dropdown"]';

export const findToolbarSlot = (): ChinSlot | null => {
  const composer =
    document.querySelector<HTMLElement>(NEW_COMPOSER_EDITOR_SELECTOR)?.closest<HTMLElement>("fieldset") ?? null;
  const attach = composer?.querySelector<HTMLElement>(NEW_COMPOSER_ATTACH_SELECTOR) ?? null;
  const model = composer?.querySelector<HTMLElement>(NEW_COMPOSER_MODEL_SELECTOR) ?? null;
  if (!composer || !attach || !model) {
    return null;
  }
  let row: HTMLElement | null = attach.parentElement;
  while (row && row !== composer && !row.contains(model)) {
    row = row.parentElement;
  }
  if (!row || row === composer) {
    return null;
  }
  return { composer, row };
};

// How far the bar folds to fit the free space in the composer row. Each level
// drops one more thing, and the bar never leaves the row for a line of its own
// (that pushed the composer up and ate the transcript):
//   0 everything
//   1 the meter shrinks to its percentage
//   2 …and the context wheel goes
//   3 nothing: not even the percentage fits
export const FIT_LEVEL_HIDDEN = 3;

export const pickFitLevel = (available: number, widthAt: (level: number) => number): number => {
  for (let level = 0; level < FIT_LEVEL_HIDDEN; level += 1) {
    if (widthAt(level) <= available) {
      return level;
    }
  }
  return FIT_LEVEL_HIDDEN;
};

// The chin's own disclaimer (not the band copy above the composer): its wrapper,
// or the disclaimer itself when it sits straight in the row. Hiding the parent
// then would hide the whole row, Claude's controls with it (issue #7).
export const findChinDisclaimer = (row: HTMLElement): HTMLElement | null => {
  const disclaimer = row.querySelector<HTMLElement>('[data-disclaimer="true"]');
  if (!disclaimer) {
    return null;
  }
  return disclaimer.parentElement === row ? disclaimer : disclaimer.parentElement;
};

const CHIN_CONTROL_SELECTOR = 'button, [role="button"], a, input, select';

export interface HorizontalGap {
  left: number;
  right: number;
}

// Largest empty horizontal stretch in [left, right] not covered by any of the
// given spans (spans may overlap or be unsorted).
export const findLargestGap = (
  left: number,
  right: number,
  spans: Array<{ left: number; right: number }>,
): HorizontalGap | null => {
  const sorted = [...spans].sort((a, b) => a.left - b.left);
  let best: HorizontalGap | null = null;
  let cursor = left;
  const consider = (gapLeft: number, gapRight: number) => {
    if (gapRight - gapLeft > 0 && (!best || gapRight - gapLeft > best.right - best.left)) {
      best = { left: gapLeft, right: gapRight };
    }
  };
  for (const span of sorted) {
    consider(cursor, Math.min(span.left, right));
    cursor = Math.max(cursor, span.right);
  }
  consider(cursor, right);
  return best;
};

const MIN_CONTROL_PX = 16;
const MAX_CONTROL_PX = 48;

// The line Claude's own controls in a row are centred on (the median of their
// centres, so a stray link or chip can't pull it), or null with none to go by.
// The bar is centred on this line, not on the box of the row or strip it sits
// in: those boxes carry space the controls don't fill (the /new strip reserves
// the control height plus 0.125rem, a chat's in-card strip 8px more, both with
// the buttons pinned to the bottom), so centring on the box put the bar 1–4px
// above Claude's buttons.
export const controlsCenterY = (rects: Iterable<{ top: number; height: number }>): number | null => {
  const centres = [...rects]
    .filter((rect) => rect.height >= MIN_CONTROL_PX && rect.height <= MAX_CONTROL_PX)
    .map((rect) => rect.top + rect.height / 2)
    .sort((a, b) => a - b);
  if (centres.length === 0) {
    return null;
  }
  const mid = Math.floor(centres.length / 2);
  return centres.length % 2 === 1 ? centres[mid] : (centres[mid - 1] + centres[mid]) / 2;
};

// Free space between the chin's controls, ignoring the disclaimer (we replace
// it) and anything inside our own host, plus the line those controls are
// centred on.
export interface ChinGap extends HorizontalGap {
  centerY: number | null;
}

export const measureChinGap = (row: HTMLElement): ChinGap | null => {
  const rowRect = row.getBoundingClientRect();
  if (rowRect.width <= 0) {
    return null;
  }
  const spans = [...row.querySelectorAll<HTMLElement>(CHIN_CONTROL_SELECTOR)]
    .filter((el) => !el.closest('[data-disclaimer="true"], #claude-usage-bar-root'))
    .map((el) => el.getBoundingClientRect())
    .filter((rect) => rect.width > 0 && rect.height > 0);
  const gap = findLargestGap(rowRect.left, rowRect.right, spans);
  return gap ? { ...gap, centerY: controlsCenterY(spans) } : null;
};

// The size of Claude's own buttons in the row the bar sits in, so ours can
// match them: the most common rounded height among them (most share
// --cds-h-control; a tie goes to the taller), and that button's corner radius.
export interface ControlSize {
  height: number;
  radius: number | null;
}

export const pickControlSize = (controls: Iterable<HTMLElement>): ControlSize | null => {
  const byHeight = new Map<number, { count: number; el: HTMLElement }>();
  for (const el of controls) {
    if (el.closest('[data-disclaimer="true"], #claude-usage-bar-root')) continue;
    const rect = el.getBoundingClientRect();
    const height = Math.round(rect.height);
    if (rect.width <= 0 || height < MIN_CONTROL_PX || height > MAX_CONTROL_PX) continue;
    const seen = byHeight.get(height);
    if (seen) seen.count += 1;
    else byHeight.set(height, { count: 1, el });
  }
  let best: { height: number; count: number; el: HTMLElement } | null = null;
  for (const [height, { count, el }] of byHeight) {
    if (!best || count > best.count || (count === best.count && height > best.height)) {
      best = { height, count, el };
    }
  }
  if (!best) return null;
  const radius = parseFloat(getComputedStyle(best.el).borderTopLeftRadius);
  return {
    height: best.height,
    // Pill-shaped buttons report huge radii; cap at half the height.
    radius: Number.isFinite(radius) && radius > 0 ? Math.min(radius, best.height / 2) : null,
  };
};

// On /new the + / dictate / voice buttons sit *inside* the card, absolutely
// positioned over a bottom padding strip the editor wrapper reserves for them
// (pb-[calc(var(--cds-h-control)+0.125rem)]). In-chat composers don't reserve
// one (their actions live in the chin), so a strip is only reported when that
// padding is actually there.
export interface CardActionStrip {
  top: number;
  height: number;
  gap: HorizontalGap | null;
  // The line the strip's buttons are centred on (see controlsCenterY); they sit
  // at the strip's bottom, not its middle.
  centerY: number | null;
}

const MIN_ACTION_STRIP_PX = 20;

export const measureCardActionStrip = (composer: HTMLElement): CardActionStrip | null => {
  let wrapper = composer.querySelector<HTMLElement>('[data-cds="ChatComposerEditor"]');
  while (wrapper && wrapper !== composer) {
    const paddingBottom = parseFloat(getComputedStyle(wrapper).paddingBottom) || 0;
    if (paddingBottom >= MIN_ACTION_STRIP_PX) {
      const rect = wrapper.getBoundingClientRect();
      if (rect.width <= 0) {
        return null;
      }
      const top = rect.bottom - paddingBottom;
      const spans = [...composer.querySelectorAll<HTMLElement>(CHIN_CONTROL_SELECTOR)]
        .filter((el) => !el.closest('[data-cds="ChatComposerChin"], #claude-usage-bar-root'))
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0 && r.bottom > top && r.top < rect.bottom);
      return {
        top,
        height: paddingBottom,
        gap: findLargestGap(rect.left, rect.right, spans),
        centerY: controlsCenterY(spans),
      };
    }
    wrapper = wrapper.parentElement;
  }
  return null;
};

// Claude Design's home composer (claude.ai/design): a chip row with + /
// Design system / code on the left and the model picker on the right, the send
// button absolutely placed beside it. The row is the model picker's nearest
// ancestor holding other controls too; the card is the one holding the editor.
const DESIGN_EDITOR_SELECTOR = '[data-testid="home-composer-input"]';
const DESIGN_MODEL_SELECTOR = '[data-cds="ModelSelector"]';

export const findDesignSlot = (): ChinSlot | null => {
  const editor = document.querySelector<HTMLElement>(DESIGN_EDITOR_SELECTOR);
  const model = document.querySelector<HTMLElement>(DESIGN_MODEL_SELECTOR);
  if (!editor || !model) {
    return null;
  }
  let row: HTMLElement | null = model.parentElement;
  while (row && row.querySelectorAll("button").length < 2) {
    row = row.parentElement;
  }
  let composer: HTMLElement | null = row?.parentElement ?? null;
  while (composer && !composer.contains(editor)) {
    composer = composer.parentElement;
  }
  if (!row || !composer || row.contains(editor) || composer === document.body) {
    return null;
  }
  return { composer, row };
};
