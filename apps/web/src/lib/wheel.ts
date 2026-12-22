// One turn of the mouse wheel is one screen of the page: it glides to the next [data-stop] and never
// rests between two. Trackpads, touch, keys and the scrollbar keep the browser's own scrolling, and so
// does anything that scrolls inside the page, such as the wallet dialog.

const TURN = 800; // ms to cross one screen: higher is calmer, lower is snappier
const PAUSE = 180; // ms without a notch that end a turn. The next notch asks for the next screen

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

/**
 * Where the page stops for a panel: at its top, then on through it when the window is too low to show
 * it whole, from one [data-break] inside it to the next where it has them.
 */
export const stopsIn = (top: number, bottom: number, view: number, breaks: number[] = []): number[] => {
  const end = bottom - view;
  const reach = view * 0.85; // less than a window, which the nav covers part of
  const stops = [top];
  if (end - top <= 40) return stops; // no more than the panel's own padding
  for (let y = top; y < end; stops.push(y)) {
    const from = y;
    y = end - from <= reach ? end : (breaks.findLast((b) => b > from + 40 && b <= from + reach) ?? from + reach);
  }
  return stops;
};

/** The stop after (1) or before (-1) a place on the page. */
export const nextStop = (stops: number[], here: number, way: number): number | undefined =>
  way > 0 ? stops.find((y) => y > here + 4) : stops.findLast((y) => y < here - 4);

/** Leaves at once, lands softly. */
const ease = (t: number) => {
  const u = 1 - (1 - t) ** 1.5;
  return u * u * (3 - 2 * u);
};

export function turnPages() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const safari = "GestureEvent" in window;
  const root = document.documentElement;
  let from = 0;
  let to = 0;
  let way = 0;
  let gone = 0; // ms of the glide so far
  let span = 0; // ms it takes
  let set = 0; // where the last frame left the page
  let last = 0;
  let frame = 0;
  let endedAt = -Infinity;
  let wheelAt = -Infinity;
  let padAt = -Infinity;
  let notchAt = -Infinity;
  let home: Element | undefined; // the panel the wheel last brought the page to

  /** Every stop on the page and the panel it belongs to: the same places the menu's links jump to. */
  const stops = () => {
    const nav = parseFloat(getComputedStyle(root).scrollPaddingTop) || 0;
    const end = root.scrollHeight - innerHeight;
    const found = [...document.querySelectorAll("[data-stop]")].flatMap((panel) => {
      const { top, bottom, height } = panel.getBoundingClientRect();
      if (!height) return [];
      const lead = nav + (parseFloat(getComputedStyle(panel).scrollMarginTop) || 0);
      const breaks = [...panel.querySelectorAll("[data-break]")].map((b) => b.getBoundingClientRect().top + scrollY - nav - 24);
      return stopsIn(top + scrollY - lead, bottom + scrollY, innerHeight, breaks).map((y) => ({ y: Math.min(y, end), panel }));
    });
    return [{ y: 0, panel: root as Element }, ...found];
  };

  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    home = undefined;
  };

  const glide = (now: number) => {
    // By the clock, so every screen turns at the same speed. A long frame does not leap.
    gone += Math.min(40, last ? now - last : 16);
    last = now;
    // Something else moved the page too (content arrived above): go along with it.
    const drift = scrollY - set;
    if (Math.abs(drift) > 1) {
      from += drift;
      to += drift;
    }
    const t = Math.min(1, gone / span);
    scrollTo({ top: from + (to - from) * ease(t), behavior: "instant" });
    set = scrollY;
    if (t < 1) frame = requestAnimationFrame(glide);
    else {
      frame = 0;
      endedAt = now;
    }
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
      // A notch now and then has a trackpad's ratio by chance. It is still a whole notch, and a
      // trackpad does not send one of those out of nowhere.
      const whole = (e as unknown as Wheel).wheelDeltaY! % 120 === 0 && e.timeStamp - padAt > 300;
      if (isNotch(e, safari) || whole) wheelAt = e.timeStamp;
      else if (e.timeStamp - wheelAt > 300) {
        padAt = e.timeStamp;
        return stop();
      }
      // Leave it to the browser where the page is locked or something under the pointer scrolls itself.
      if ([root, document.body].some((el) => getComputedStyle(el).overflowY === "hidden")) return;
      if (e.composedPath().some(scrollsItself)) return;
      e.preventDefault();

      // A turn is many notches and moves the page once. The next turn counts when the page has all but
      // arrived, or at once if it goes back. A wheel that never pauses moves on after a moment's rest.
      const fresh = e.timeStamp - notchAt > PAUSE;
      notchAt = e.timeStamp;
      const dir = Math.sign(e.deltaY);
      if (fresh ? frame && dir === way && gone < span * 0.8 : frame || e.timeStamp - endedAt < 350) return;

      const all = stops();
      const y = nextStop(all.map((s) => s.y), frame ? to : scrollY, dir);
      if (y === undefined) return;
      cancelAnimationFrame(frame);
      from = set = scrollY;
      to = y;
      way = dir;
      home = all.find((s) => s.y === y)!.panel;
      gone = last = 0;
      span = TURN * Math.min(2.2, Math.max(0.5, (Math.abs(to - from) / innerHeight) ** 0.75)); // the hero's dive is long
      frame = requestAnimationFrame(glide);
    },
    { passive: false },
  );
  // Anything else that moves the page (a nav link, a key, the scrollbar) takes over at once.
  addEventListener("pointerdown", stop);
  addEventListener("keydown", stop);
  // A window of another size has its stops elsewhere: stay with the panel.
  addEventListener("resize", () => {
    if (frame || !home) return;
    const y = stops().find((s) => s.panel === home)?.y;
    if (y !== undefined) scrollTo({ top: y, behavior: "instant" });
  });
}
