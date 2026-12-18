// Popovers open centred on their trigger. When the trigger sits near a screen
// edge (a narrow window, a chat squeezed left by an artifact panel) the panel
// would hang off the screen, so nudge it sideways with a margin until it fits.
// Margin rather than translate/transform: those carry the centring and the
// show animation, and the margin composes with both.
export const VIEWPORT_GAP = 8;

export function keepInViewport(el: HTMLElement | null | undefined, gap = VIEWPORT_GAP): void {
  if (!el) return;
  el.style.marginLeft = "";
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;
  const viewport = document.documentElement.clientWidth || window.innerWidth;
  let shift = 0;
  if (rect.width + gap * 2 >= viewport || rect.left < gap) {
    shift = gap - rect.left;
  } else if (rect.right > viewport - gap) {
    shift = viewport - gap - rect.right;
  }
  if (Math.abs(shift) >= 0.5) el.style.marginLeft = `${Math.round(shift)}px`;
}
