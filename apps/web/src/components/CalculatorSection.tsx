import React, { useState } from "react";
import type { SideName } from "@teika/clients";
import { SCALE, formatCost, formatCoupons, formatPrice, formatUsd } from "../lib/format";
import type { SeriesBundle } from "../lib/stellar";

interface CalculatorSectionProps {
  activeBundle: SeriesBundle | null;
  latestMedian: bigint | null;
  onHedgeThis: (hours: number, side: SideName) => void;
}

export const CalculatorSection: React.FC<CalculatorSectionProps> = ({ activeBundle, latestMedian, onHedgeThis }) => {
  // Kept as typed, so the field can be cleared and retyped; the number is derived from it.
  const [hoursText, setHoursText] = useState("100");
  const hours = Math.max(1, Math.min(100000, Math.floor(Number(hoursText)) || 1));
  const [role, setRole] = useState<"renter" | "owner">("renter");

  const side: SideName = role === "renter" ? "UP" : "DOWN";
  const floor = activeBundle ? activeBundle.series.floor : 33_000_000n;
  const cap = activeBundle ? activeBundle.series.cap : 43_000_000n;
  const width = cap - floor;
  const spot = latestMedian ?? (floor + cap) / 2n; // never shown: without a price the outcomes stay hidden
  const payoutUp = (avg: bigint) => (avg <= floor ? 0n : avg >= cap ? width : avg - floor);

  // What these hours cost on the board, cheapest offers first, exactly as the Market panel fills
  // them. Hours the board cannot cover are priced at the last offer, or at the index value if the
  // board is empty.
  const book = (activeBundle?.offers ?? [])
    .filter((o) => o.side === side)
    .sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0));
  const qty = BigInt(hours);
  let left = qty * SCALE;
  let cost = 0n;
  let lastPrice = side === "UP" ? payoutUp(spot) : width - payoutUp(spot);
  for (const o of book) {
    if (left <= 0n) break;
    const chunk = o.amount < left ? o.amount : left;
    cost += (chunk * o.price + SCALE - 1n) / SCALE;
    left -= chunk;
    lastPrice = o.price;
  }
  cost += (left * lastPrice) / SCALE;
  const unitPrice = cost / qty;
  const what = role === "renter" ? "Bill" : "Revenue";

  const scenarios = [
    { label: "Price rises $0.20", avg: spot + 2_000_000n },
    { label: "Price stays flat", avg: spot },
    { label: "Price falls $0.20", avg: spot - 2_000_000n },
  ].map((sc) => {
    const unitPayout = side === "UP" ? payoutUp(sc.avg) : width - payoutUp(sc.avg);
    const pnl = qty * unitPayout - cost;
    const unhedged = qty * sc.avg;
    return { ...sc, payout: qty * unitPayout, pnl, unhedged, hedged: role === "renter" ? unhedged - pnl : unhedged + pnl };
  });

  // Both bars of an outcome share one scale that starts at zero, so their lengths can be compared.
  const longest = scenarios.reduce((m, sc) => [m, sc.unhedged, sc.hedged].reduce((a, b) => (a > b ? a : b)), 1n);
  const share = (v: bigint) => ({ "--w": Number(v) / Number(longest) }) as React.CSSProperties;

  return (
    <section className="tk-ask" id="calculator">
      <div className="tk-panel" data-stop>
        <div className="tk-wrap tk-ask__top">
          <div className="tk-ask__form">
            <h2 className="tk-h2">
              <label htmlFor="calc-hours">How many H100 hours do you need this week?</label>
            </h2>
            <div className="tk-ask__line">
              <input
                id="calc-hours"
                type="number"
                inputMode="numeric"
                min={1}
                max={100000}
                value={hoursText}
                onChange={(e) => setHoursText(e.target.value)}
                onBlur={() => setHoursText(String(hours))}
                className="tk-ask__input"
                style={{ "--len": Math.max(3, hoursText.length) } as React.CSSProperties}
              />
              <span className="tk-ask__unit">GPU-hours</span>
            </div>
            <div className="tk-seg" role="group" aria-label="Your role">
              <button
                type="button"
                className="tk-seg__btn"
                data-tone="up"
                aria-pressed={role === "renter"}
                onClick={() => setRole("renter")}
              >
                I rent GPUs
              </button>
              <button
                type="button"
                className="tk-seg__btn"
                data-tone="down"
                aria-pressed={role === "owner"}
                onClick={() => setRole("owner")}
              >
                I rent mine out
              </button>
            </div>
          </div>

          <div className="tk-pay">
            <p className="tk-pay__what">You pay once</p>
            <p className="tk-pay__n">{latestMedian === null && book.length === 0 ? "…" : formatCost(cost)}</p>
            <p>
              {hours} {side} {hours === 1 ? "coupon" : "coupons"} at {formatPrice(unitPrice)} each,{" "}
              {book.length === 0
                ? "at the last index value"
                : left <= 0n
                  ? "from the best offers on the board"
                  : `an estimate: the board holds only ${formatCoupons(qty * SCALE - left)} now, and the rest is counted at its last price`}
              .
            </p>
            <button type="button" className="tk-btn tk-btn--lg tk-btn--block" onClick={() => onHedgeThis(hours, side)}>
              Hedge this
            </button>
          </div>
        </div>
      </div>

      <div className="tk-panel" data-stop hidden={latestMedian === null}>
        <div className="tk-wrap tk-paths">
          <p className="tk-paths__sum">
            With coupons your {role === "renter" ? "compute bill" : "rental revenue"} lands on{" "}
            <strong>{formatUsd(scenarios[1]!.hedged, 2)}</strong> every time, as long as the average stays between{" "}
            {formatUsd(floor, 2)} and {formatUsd(cap, 2)}.
          </p>
          <p className="tk-paths__key">
            <span>
              <i /> {what} without coupons
            </span>
            <span data-hedged>
              <i /> {what} with coupons
            </span>
          </p>
          {scenarios.map((sc) => (
            <div className="tk-path" key={sc.label}>
              <h3 className="tk-path__if">
                {sc.label} <span>{sc.avg === spot ? "at" : "to"} {formatPrice(sc.avg)}</span>
              </h3>
              <div className="tk-path__bars">
                <p style={share(sc.unhedged)}>
                  <span className="tk-sr">{what} without coupons </span>
                  {formatUsd(sc.unhedged, 2)}
                </p>
                <p style={share(sc.hedged)} data-hedged>
                  <span className="tk-sr">{what} with coupons </span>
                  {formatUsd(sc.hedged, 2)}
                </p>
              </div>
              <p className="tk-path__net">
                <span className={`tk-dot ${sc.pnl >= 0n ? "tk-dot--up" : "tk-dot--down"}`} />
                Coupons {sc.pnl >= 0n ? "earn" : "cost"} {formatUsd(sc.pnl < 0n ? -sc.pnl : sc.pnl, 2)}
              </p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};
