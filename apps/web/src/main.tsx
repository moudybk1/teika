import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/tokens.css";
import "./styles/app.css";
import { App } from "./App";

// A mouse wheel scrolls in jumps, and everything that follows the scroll (the hero's ribbons, the
// panels that open) jumps with it. Glide to where the wheel points instead. Trackpads, touch, keys
// and the scrollbar keep the browser's own scrolling, and so does anything that scrolls inside the
// page, such as the wallet dialog.
if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const EASE_MS = 120; // time to cover about two thirds of what is left: the knob for how heavy it feels
  let at = 0; // where the glide is, kept in fractions of a pixel
  let to = 0; // where the wheel has pointed it
  let last = 0;
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
  };
  const glide = (now: number) => {
    // By the clock, not by the frame, so a 120 Hz screen does not scroll twice as fast as a 60 Hz one.
    at += (to - at) * (1 - Math.exp(-(last ? now - last : 16) / EASE_MS));
    last = now;
    if (Math.abs(to - at) < 0.5) at = to;
    scrollTo({ top: at, behavior: "instant" });
    frame = at === to ? 0 : requestAnimationFrame(glide);
  };
  addEventListener(
    "wheel",
    (e) => {
      // Chrome and Safari give a trackpad a wheelDelta of exactly -3 times its delta, and it already
      // glides. Firefox has no wheelDelta; there a mouse wheel counts in lines instead of pixels.
      // ponytail: a guess from the event's numbers. A mouse it misses keeps the browser's scrolling.
      const ticks = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
      const mouse = ticks === undefined ? e.deltaMode === 1 : ticks !== -3 * e.deltaY;
      const root = document.documentElement;
      if (!mouse || !e.deltaY || e.deltaX || e.ctrlKey || e.shiftKey || e.defaultPrevented) return;
      // Leave it to the browser where the page is locked or something under the pointer scrolls itself.
      if ([root, document.body].some((el) => getComputedStyle(el).overflowY === "hidden")) return;
      const inner = (el: EventTarget) =>
        el instanceof Element &&
        el !== root &&
        el !== document.body &&
        el.scrollHeight > el.clientHeight &&
        /auto|scroll/.test(getComputedStyle(el).overflowY);
      if (e.composedPath().some(inner)) return;
      e.preventDefault();
      if (!frame) {
        at = to = scrollY;
        last = 0;
      }
      const px = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? innerHeight : 1);
      to = Math.max(0, Math.min(to + px, root.scrollHeight - innerHeight));
      frame ||= requestAnimationFrame(glide);
    },
    { passive: false },
  );
  // Anything else that moves the page (a nav link, a key, the scrollbar) takes over at once.
  addEventListener("pointerdown", stop);
  addEventListener("keydown", stop);
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
