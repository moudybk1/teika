// Runs a WebGL scene on a canvas. Kept apart from three.js, which arrives in its own chunk.

export interface Beat {
  /** Seconds since the first frame. */
  t: number;
  /** How far anything that glides should move towards its target in this frame, 0 to 1. */
  k: number;
  /** Pointer position, -1 to 1 on both axes, already smoothed. */
  px: number;
  py: number;
  /** The visitor asked for less motion: every frame is a finished picture. */
  still: boolean;
}

/**
 * Loads the scene once its canvas is within a screen of the viewport, then draws only while it is on
 * screen. Returns `wake`, which asks for one more frame, and `release`.
 */
export function runScene<S extends { dispose(): void }>(
  canvas: HTMLCanvasElement,
  load: () => Promise<(canvas: HTMLCanvasElement) => S>,
  draw: (scene: S, beat: Beat) => void,
  fail: () => void,
) {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const pointer = { x: 0, y: 0, atX: 0, atY: 0 };
  let scene: S | null = null;
  let gone = false;
  let seen = false;
  let frame = 0;
  let born = 0;
  let then = 0;

  const tick = (ms: number) => {
    frame = 0;
    if (!scene) return;
    born ||= ms;
    const k = still ? 1 : 1 - Math.exp((then - ms) / 220);
    then = ms;
    pointer.atX += (pointer.x - pointer.atX) * k;
    pointer.atY += (pointer.y - pointer.atY) * k;
    draw(scene, { t: still ? 3 : (ms - born) / 1000, k, px: pointer.atX, py: pointer.atY, still });
    canvas.dataset.ready = "";
    if (!still && seen && !document.hidden) frame = requestAnimationFrame(tick);
  };
  const wake = () => {
    if (scene) frame ||= requestAnimationFrame(tick);
  };
  const move = (e: PointerEvent) => {
    pointer.x = (e.clientX / innerWidth) * 2 - 1;
    pointer.y = (e.clientY / innerHeight) * 2 - 1;
  };

  const near = new IntersectionObserver(
    ([entry]) => {
      if (!entry!.isIntersecting) return;
      near.disconnect();
      load()
        .then((mount) => {
          if (gone) return;
          scene = mount(canvas);
          wake();
        })
        .catch(() => !gone && fail());
    },
    { rootMargin: "100% 0px" },
  );
  near.observe(canvas);
  const views = new IntersectionObserver(([entry]) => {
    seen = entry!.isIntersecting;
    if (seen) wake();
  });
  views.observe(canvas);
  const sizes = new ResizeObserver(wake);
  sizes.observe(canvas);
  document.addEventListener("visibilitychange", wake);
  if (still) addEventListener("scroll", wake, { passive: true });
  else addEventListener("pointermove", move, { passive: true });
  canvas.addEventListener("webglcontextlost", fail);

  return {
    wake,
    release: () => {
      gone = true;
      cancelAnimationFrame(frame);
      near.disconnect();
      views.disconnect();
      sizes.disconnect();
      document.removeEventListener("visibilitychange", wake);
      removeEventListener("scroll", wake);
      removeEventListener("pointermove", move);
      canvas.removeEventListener("webglcontextlost", fail);
      scene?.dispose();
    },
  };
}
