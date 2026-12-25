import React, { useEffect, useRef, useState } from "react";
import { SCALE, dayLabel, formatPrice, formatUsd } from "../lib/format";
import { runScene } from "../lib/scene";
import type { SeriesBundle } from "../lib/stellar";

const FLOOR = 33_000_000n;
const CAP = 43_000_000n;
const CENT = SCALE / 100n;

interface LifecycleSectionProps {
  /** The series the page is showing, for the live prices in the story. */
  bundle: SeriesBundle | null;
  /** A day's fixing. null: none. undefined: not read yet. */
  priceOn: (period: number) => bigint | null | undefined;
}

/** How far the story has got: the block nearest the reading line, and how far towards the next one. */
const storyAt = (blocks: HTMLElement[], line: number) => {
  const middle = blocks.map((el) => {
    const r = el.getBoundingClientRect();
    return r.top + r.height / 2;
  });
  const next = middle.findIndex((y) => y > line);
  if (next === 0) return 0;
  if (next < 0) return blocks.length - 1;
  // Rest on each step for a while, so the slab stands still while its text is being read.
  const f = (line - middle[next - 1]!) / (middle[next]! - middle[next - 1]!);
  const s = Math.min(1, Math.max(0, (f - 0.2) / 0.6));
  return next - 1 + s * s * (3 - 2 * s);
};

const SETTLE = 4; // the block whose slab can be cut by hand

export const LifecycleSection: React.FC<LifecycleSectionProps> = ({ bundle, priceOn }) => {
  const [avgCents, setAvgCents] = useState(403); // the spec's worked example: $4.03
  const [flat, setFlat] = useState(false);
  const root = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const wake = useRef(() => {});
  const grab = useRef<{ x: number; cents: number; width: number } | null>(null);

  const width = CAP - FLOOR;
  const up = BigInt(avgCents) * CENT - FLOOR;
  const running = bundle && bundle.periodsCounted > 0 ? bundle.runningAverage : null;
  const best = (side: "UP" | "DOWN") =>
    bundle?.offers
      .filter((o) => o.side === side && o.amount > 0n)
      .reduce<bigint | null>((low, o) => (low === null || o.price < low ? o.price : low), null) ?? null;
  const priced = bundle
    ? Array.from({ length: bundle.series.nPeriods }, (_, i) => bundle.series.firstPeriod + i).filter((p) => priceOn(p))
    : [];

  // What the scene reads on every frame, without React in between.
  const live = useRef({ now: 0.5, set: 0.5 });
  live.current = {
    now: running === null ? 0.5 : Math.min(1, Math.max(0, Number(running - FLOOR) / Number(width))),
    set: Number(up) / Number(width),
  };
  useEffect(() => wake.current());

  useEffect(() => {
    const el = canvas.current!;
    const blocks = [...root.current!.querySelectorAll<HTMLElement>("[data-step]")];
    let share = 0.5;
    const run = runScene(
      el,
      () => import("../lib/dollar").then((m) => m.mountDollar),
      (dollar, { t, k, px, py, still }) => {
        const [w, h] = [el.clientWidth, el.clientHeight];
        const beside = w > 1020;
        const box = el.getBoundingClientRect();
        const line = beside ? innerHeight * 0.52 : (box.bottom + innerHeight) / 2;
        const at = storyAt(blocks, line);
        const step = still ? Math.round(at) : at;
        const { now, set } = live.current;
        const goal = step < 2 ? 0.5 : step < 3 ? 0.5 + (now - 0.5) * (step - 2) : now + (set - now) * Math.min(1, step - 3);
        share += (goal - share) * Math.min(1, k * 1.8);
        const { left, right } = blocks[0]!.getBoundingClientRect();
        const room = beside ? { x: right + 24, y: 72, w: w - right - left, h: h - 88 } : { x: 14, y: 0, w: w - 28, h };
        el.dataset.grab = Math.abs(step - SETTLE) < 0.5 ? "" : "off";
        dollar.draw({ t, px, py, step, share, room });
      },
      () => setFlat(true),
    );
    wake.current = run.wake;
    return run.release;
  }, []);

  const pull = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.type === "pointerdown" && e.currentTarget.dataset.grab === "") {
      e.currentTarget.setPointerCapture(e.pointerId);
      const el = e.currentTarget;
      const wide = el.clientWidth > 1020 ? el.clientWidth * 0.58 : el.clientWidth * 0.9;
      grab.current = { x: e.clientX, cents: avgCents, width: wide };
    } else if (e.type !== "pointermove") {
      grab.current = null;
    } else if (grab.current) {
      const { x, cents, width: wide } = grab.current;
      setAvgCents(Math.min(430, Math.max(330, cents + Math.round(((e.clientX - x) / wide) * 100))));
    }
  };

  return (
    <section className="tk-how" id="how" data-zone="night" ref={root}>
      <div className="tk-how__track" aria-hidden="true">
        <div className="tk-how__stage">
          {flat ? (
            <div className="tk-plates">
              <div className="tk-plate" data-side="UP">
                <span className="tk-plate__n">UP</span>
              </div>
              <div className="tk-plate" data-side="DOWN">
                <span className="tk-plate__n">DOWN</span>
              </div>
            </div>
          ) : (
            <canvas ref={canvas} onPointerDown={pull} onPointerMove={pull} onPointerUp={pull} onPointerCancel={pull} />
          )}
        </div>
      </div>

      <div className="tk-how__steps">
        <div data-step data-stop>
          <h2 className="tk-h2">Two coupons split one dollar.</h2>
          <p>
            One coupon pays when H100 hours get dearer, the other when they get cheaper. Together they are always worth
            exactly $1.00.
          </p>
        </div>

        <div data-step data-stop>
          <h3>Mint</h3>
          <p className="tk-how__sum">Put in $1.00, get one UP and one DOWN.</p>
          <p>
            The dollar is the width of the price band, $4.30 minus $3.30, and it stays locked in the contract. Every coupon
            is fully backed, so nobody can be liquidated.
          </p>
          <code>market.mint(user, series, amount)</code>
        </div>

        <div data-step data-stop>
          <h3>Trade</h3>
          <p className="tk-how__sum">Keep the side that protects you, sell the other.</p>
          <p>
            Renters keep UP against a rising bill. GPU owners keep DOWN against falling rates. A matched pair turns back
            into $1.00 at any time.
          </p>
          {bundle && (
            <dl className="tk-how__live">
              {(["UP", "DOWN"] as const).map((side) => {
                const price = best(side);
                return (
                  <div key={side} data-side={side}>
                    <dt>{side} on the board now</dt>
                    <dd>{price === null ? "None" : formatPrice(price)}</dd>
                  </div>
                );
              })}
            </dl>
          )}
          <code>market.place(…) · market.take(…)</code>
        </div>

        <div data-step data-stop>
          <h3>Price</h3>
          <p className="tk-how__sum">Every recorded day moves the cut.</p>
          <p>
            Once a day the contract takes at least 8 cloud quotes, drops the outliers and stores the median. It refuses a
            jump of more than 25% in a day.
          </p>
          {running !== null && (
            <dl className="tk-how__live">
              {priced.slice(-2).map((p) => (
                <div key={p}>
                  <dt>{dayLabel(p)}</dt>
                  <dd>{formatPrice(priceOn(p)!)}</dd>
                </div>
              ))}
              <div>
                <dt>Average so far</dt>
                <dd>{formatPrice(running)}</dd>
              </div>
            </dl>
          )}
          <code>oracle.report(reporter, period, prices, evidence)</code>
        </div>

        <div data-step data-stop>
          <h3>Settle</h3>
          <p className="tk-how__sum">The week’s average makes the final cut.</p>
          <div className="tk-how__cut">
            <label htmlFor="how-avg">
              If the week averages <strong>{formatUsd(BigInt(avgCents) * CENT, 2)}</strong>
            </label>
            <input
              id="how-avg"
              type="range"
              min={330}
              max={430}
              step={1}
              value={avgCents}
              onChange={(e) => setAvgCents(Number(e.target.value))}
            />
            <dl className="tk-how__live">
              <div data-side="UP">
                <dt>UP pays</dt>
                <dd>{formatUsd(up, 2)}</dd>
              </div>
              <div data-side="DOWN">
                <dt>DOWN pays</dt>
                <dd>{formatUsd(width - up, 2)}</dd>
              </div>
            </dl>
          </div>
          <p>
            Anyone can settle after the last day. At $3.30 or less DOWN takes the whole dollar, at $4.30 or more UP does.
          </p>
          <code>market.settle(series)</code>
        </div>

        <div data-step data-stop>
          <h3>Redeem</h3>
          <p className="tk-how__sum">
            {formatUsd(up, 2)} and {formatUsd(width - up, 2)} make $1.00 again.
          </p>
          <p>
            Holders swap settled coupons for test dollars. The two payouts never add up to more than what was put in.
          </p>
          <code>market.redeem(user, series)</code>
        </div>
      </div>
    </section>
  );
};
