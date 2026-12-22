// A mouse wheel scrolls in jumps, and everything that follows the scroll (the hero's card, the quotes
// that fall, the dollar that is cut) jumps with it. Glide to where the wheel points instead.
// Trackpads, touch, keys and the scrollbar keep the browser's own scrolling, and so does anything that
// scrolls inside the page, such as the wallet dialog.

const STEP = 80; // px a notch moves at least. A Mac sends 4px for a slow notch, so the page barely moved
const PACE = 14; // how fast the glide closes in, per second: lower is heavier, higher is snappier

export interface Wheel {
  deltaY: number;
  deltaMode: number;
  wheelDeltaY?: number;
}

/**
 * True when the event can only be a notched wheel. A trackpad's wheelDelta is always -3 times its
 * delta, give or take the rounding browser zoom adds. A wheel counts notches of 120 there, apart from
 * its delta. Safari gives both the same ratio, but only a wheel has fractions of a pixel in it.
 */
export const isNotch = (e: Wheel, safari = false): boolean =>
  e.deltaMode !== 0 ||
  (e.wheelDeltaY !== undefined && (Math.abs(e.wheelDeltaY + 3 * e.deltaY) >= 1 || (safari && e.deltaY % 1 !== 0)));

/** How far a wheel event moves the page: what the system asks for, but at least STEP for a full notch. */
export const stepOf = (e: Wheel, safari = false): number => {
  const px = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? innerHeight : 1);
  // A high-resolution wheel sends parts of a notch.
  const part = safari || !e.wheelDeltaY ? 1 : Math.min(1, Math.abs(e.wheelDeltaY) / 120);
  return Math.sign(px) * Math.max(Math.abs(px), STEP * part);
};

export function glideWheel() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const safari = "GestureEvent" in window;
  const root = document.documentElement;
  let at = 0; // where the glide is, kept in fractions of a pixel
  let to = 0; // where the wheel has pointed it
  let speed = 0; // px per second, carried from notch to notch so that none of them jerks
  let set = 0; // where the last frame left the page
  let last = 0;
  let frame = 0;
  let wheelAt = -Infinity;

  const stop = () => {
    cancelAnimationFrame(frame);
    frame = speed = 0;
  };

  const glide = (now: number) => {
    // By the clock, so a 120 Hz screen does not scroll twice as fast. A long frame does not leap.
    const dt = Math.min(40, last ? now - last : 16) / 1000;
    last = now;
    // Something else moved the page too (content arrived above, a trackpad): go along with it.
    const drift = scrollY - set;
    if (Math.abs(drift) > 1) {
      at += drift;
      to += drift;
    }
    // A critically damped spring: it leaves gently, never swings past, and has no long tail.
    const x = at - to;
    const pull = (speed + PACE * x) * dt;
    const fade = Math.exp(-PACE * dt);
    at = to + (x + pull) * fade;
    speed = (speed - PACE * pull) * fade;
    const done = Math.abs(to - at) < 0.5 && Math.abs(speed) < 20;
    if (done) at = to;
    scrollTo({ top: at, behavior: "instant" });
    set = scrollY;
    if (done || Math.abs(set - at) > 1) stop(); // arrived, or at an end of the page
    else frame = requestAnimationFrame(glide);
  };

  const scrollsItself = (el: EventTarget) =>
    el instanceof Element &&
    el !== root &&
    el !== document.body &&
    el.scrollHeight > el.clientHeight &&
    /auto|scroll/.test(getComputedStyle(el).overflowY);

  addEventListener(
    "wheel",
    (e) => {
      if (!e.deltaY || e.deltaX || e.ctrlKey || e.shiftKey || e.defaultPrevented) return;
      // One turn of the wheel can hold a notch that looks like a trackpad's. It belongs to the turn.
      // ponytail: a wheel whose every notch looks like that keeps the browser's scrolling.
      if (isNotch(e, safari)) wheelAt = e.timeStamp;
      else if (e.timeStamp - wheelAt > 300) return;
      // Leave it to the browser where the page is locked or something under the pointer scrolls itself.
      if ([root, document.body].some((el) => getComputedStyle(el).overflowY === "hidden")) return;
      if (e.composedPath().some(scrollsItself)) return;
      e.preventDefault();
      const px = stepOf(e, safari);
      if (!frame) {
        at = to = set = scrollY;
        last = 0;
      }
      if (px * (to - at) < 0) to = at; // turned back: from here, not from where it was going
      to = Math.round(Math.max(0, Math.min(to + px, root.scrollHeight - innerHeight)));
      frame ||= requestAnimationFrame(glide);
    },
    { passive: false },
  );
  // Anything else that moves the page (a nav link, a key, the scrollbar) takes over at once.
  addEventListener("pointerdown", stop);
  addEventListener("keydown", stop);
}
