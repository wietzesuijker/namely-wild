/** A finger that stays longer than this is not a tap. */
const TAP_MS = 1_000;
/** Safari sent the click of a tap 75 to 250 ms after the finger left. */
const CLICK_MS = 350;

let until = 0;
const hold = (ms: number) => () => { until = performance.now() + ms; };
const listen = { capture: true, passive: true };
window.addEventListener('touchstart', hold(TAP_MS), listen);
window.addEventListener('touchend', hold(CLICK_MS), listen);
window.addEventListener('touchcancel', hold(0), listen);
window.addEventListener('click', hold(0), listen);

/**
 * Resolves when no tap is under way. Show what arrives by itself only then:
 * if a new button appears during a tap, iPhone Safari takes the tap for a hover and sends no click, whatever was tapped.
 */
export async function untouched() {
  // One touch after another must not keep content away.
  const latest = performance.now() + TAP_MS;
  while (performance.now() < Math.min(until, latest)) await new Promise((done) => setTimeout(done, 50));
}
