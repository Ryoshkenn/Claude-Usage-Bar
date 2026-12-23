// Whether an element of Claude's page is actually on screen for the user, not
// just laid out. Claude keeps the chat in the DOM, with its full boxes, under
// panels drawn over it: at narrow widths an open doc or artifact covers the
// whole chat column, composer and transcript included. A box alone then put our
// bar on top of the doc (floating over its toolbar) and the message rail over
// its right edge. So hit-test a few points across the element's middle (within
// the viewport) and count it as shown when any lands inside it; a menu over one
// side doesn't hide it. Our own overlays (the bar and its panels, the tour, the
// message rail, anything else `cub-`) can sit over it and don't count as
// covering it. Not <body>, though: the tour puts a `cub-` class on it, which
// would make the whole page ours and nothing on it ever shown.
const OWN_OVERLAY_SELECTOR =
  '#claude-usage-bar-root, #claude-usage-bar-tour, [id^="cub-"], [class*="cub-"]:not(body)';

export const isShownOnScreen = (el: HTMLElement): boolean => {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }
  if (typeof document.elementsFromPoint !== "function") {
    return true;
  }
  // The part of it inside the viewport: a transcript taller than the window
  // still counts by what's showing of it.
  const top = Math.max(rect.top, 0);
  const bottom = Math.min(rect.bottom, window.innerHeight);
  const left = Math.max(rect.left, 0);
  const right = Math.min(rect.right, window.innerWidth);
  if (bottom <= top || right <= left) {
    return false;
  }
  const y = (top + bottom) / 2;
  return [0.25, 0.5, 0.75].some((at) => {
    const topmost = document
      .elementsFromPoint(left + (right - left) * at, y)
      .find((hit) => !hit.closest(OWN_OVERLAY_SELECTOR));
    return topmost !== undefined && el.contains(topmost);
  });
};
