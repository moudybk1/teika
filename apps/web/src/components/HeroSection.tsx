import React, { useEffect, useRef, useState } from "react";
import type { OracleFixing } from "@teika/clients";
import { runScene } from "../lib/scene";
import { SCALE, dateFromUtcPeriod, formatQuote, parseScaledDecimal } from "../lib/format";
import type { DailyIndexFile } from "../lib/stellar";

interface HeroSectionProps {
  latestFixing: { period: number; fixing: OracleFixing } | null;
  isOracleStale: boolean;
  /** The newest daily snapshot saved with the page: shown until the chain has answered. */
  day: DailyIndexFile | null;
}

/** Where the stage pins and the card dives into its own fins. Must match the query in app.css. */
const PINS = "(prefers-reduced-motion: no-preference) and (min-width: 761px) and (min-height: 620px)";

/** Set while the price has just locked, or the pointer rests on the lock: both fans then hold one speed. */
const grip = { locked: false, held: false };

/** Where the hero's text begins: above the headline as far as it reaches, above the price beyond it. */
const room = (stage: HTMLElement): Array<[number, number]> => {
  const copy = stage.querySelector<HTMLElement>(".tk-hero__copy")!;
  const price = stage.querySelector<HTMLElement>(".tk-price");
  const foot = (price?.offsetTop ?? innerHeight * 0.7) - 12;
  const head = copy.offsetTop - 12;
  if (foot < head) return [[Infinity, foot]]; // stacked, on a phone
  const line = copy.querySelector<HTMLElement>("h1 > span")!;
  return [[line.offsetLeft + line.offsetWidth + 20, head], [Infinity, foot]];
};

/** The graphics card behind the hero (see lib/card.ts). A picture of it stands in where there is no WebGL. */
export const Card: React.FC = () => {
  const ref = useRef<HTMLCanvasElement>(null);
  const [flat, setFlat] = useState(false);

  useEffect(() => {
    const canvas = ref.current!;
    const stage = canvas.closest<HTMLElement>(".tk-stage")!;
    const pins = matchMedia(PINS);
    const pinned = CSS.supports("animation-timeline: view()");
    let hold = 0;

    return runScene(
      canvas,
      () => import("../lib/card").then((m) => m.mountCard),
      (card, { t, k, px, py, still }) => {
        hold += ((grip.locked || grip.held ? 1 : 0) - hold) * k;
        // The first half of the pinned scroll is the dive; the quotes take over from there.
        const travel = stage.offsetHeight - innerHeight;
        const at = pinned && pins.matches ? Math.max(0, scrollY / travel) : 0;
        // Faded out under the quotes (see app.css) there is nothing to draw.
        if (at >= 0.55) return;
        const enter = still ? 1 : 1 - (1 - Math.min(1, t / 2.2)) ** 4;
        card.draw({ t, enter, dive: Math.min(1, at / 0.46), hold, px, py, top: 76, floor: room(stage) });
      },
      () => setFlat(true),
    ).release;
  }, []);

  return (
    <div className="tk-card" aria-hidden="true">
      {flat ? <img src="./card.webp" alt="" /> : <canvas ref={ref} />}
    </div>
  );
};

/** The day's real quotes run past, one cloud at a time, and stop on the price the oracle recorded. */
const Price: React.FC<{ quotes: DailyIndexFile["providers"]; price: bigint }> = ({ quotes, price }) => {
  const [at, setAt] = useState<number | null>(null);
  // Every quote once, in jumps: the stride must not share a factor with the count, or some never show.
  const stride = [7, 5, 3, 2].find((n) => quotes.length % n) ?? 1;
  const order = quotes.map((_, i) => quotes[(i * stride) % quotes.length]!);

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || order.length === 0) return;
    let timer = 0;
    const step = (i: number) => {
      if (i < order.length) {
        setAt(i);
        timer = window.setTimeout(step, 55 + 260 * (i / order.length) ** 4, i + 1);
        return;
      }
      setAt(null);
      grip.locked = true;
      timer = window.setTimeout(() => (grip.locked = false), 1600);
    };
    timer = window.setTimeout(step, 500, 0);
    return () => {
      window.clearTimeout(timer);
      grip.locked = false;
    };
    // Runs once per visit: the list is the same for the whole day.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quotes.length]);

  const now = at === null ? null : order[at]!;
  return (
    <>
      <span className="tk-sr">{formatQuote(price, 3)}</span>
      <span className="tk-price__n" data-rolling={now ? "" : undefined} aria-hidden="true">
        {formatQuote(now ? parseScaledDecimal(now.usd_per_hr) : price, 3)}
      </span>
      <span className="tk-price__who" aria-hidden="true">
        {now ? `at ${now.provider}` : "an hour, fixed on-chain"}
      </span>
    </>
  );
};

const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export const HeroSection: React.FC<HeroSectionProps> = ({ latestFixing, isOracleStale, day }) => {
  const price = latestFixing?.fixing.median ?? (day ? parseScaledDecimal(day.median) : 0n);
  const sources = latestFixing?.fixing.sources ?? day?.providers.length ?? 0;
  const date = latestFixing ? dateFromUtcPeriod(latestFixing.period) : day?.date;
  const hold = (held: boolean) => () => {
    grip.held = held;
  };

  return (
    <section className="tk-hero" id="top">
      <div className="tk-hero__copy">
        <h1 className="tk-h1">
          <span>Fix your GPU price,</span>
          <span>one hour at a time.</span>
        </h1>
        <p className="tk-hero__sub">
          Buy one coupon for every H100 hour you plan to rent. If the week gets more expensive, the coupons pay you the
          difference.
        </p>
        <div className="tk-hero__act">
          <a
            className="tk-btn tk-btn--primary tk-btn--lg"
            href="#market"
            onPointerEnter={hold(true)}
            onPointerLeave={hold(false)}
            onFocus={hold(true)}
            onBlur={hold(false)}
          >
            Lock this price
          </a>
          <a className="tk-btn tk-btn--night tk-btn--lg" href="#calculator">
            See what it costs
          </a>
        </div>
      </div>

      {price > SCALE / 100n && (
        <div className="tk-price">
          <Price quotes={day?.providers ?? []} price={price} />
          <span className="tk-price__src">
            <span className={`tk-dot ${!latestFixing ? "" : isOracleStale ? "tk-dot--down" : "tk-dot--up"}`} />
            Middle of {sources} cloud quotes, {date && longDate(date)}. Stellar testnet.
          </span>
        </div>
      )}
    </section>
  );
};
