import React, { useState } from "react";
import type { SideName } from "@teika/clients";
import { SCALE, formatCost, formatPrice, formatUsd } from "../lib/format";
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
  const spot = latestMedian ?? 38_300_000n;
  const payoutUp = (avg: bigint) => (avg <= floor ? 0n : avg >= cap ? width : avg - floor);

  // What these hours cost on the board, cheapest offers first, exactly as the Market panel fills
  // them. Hours the board cannot cover are priced at the last offer, or at the index value if the
  // board is empty.
  const book = (activeBundle?.offers ?? [])
    .filter((o) => o.side === side && o.amount > 0n)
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
  const what = role === "renter" ? "bill" : "revenue";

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

  return (
    <section className="tk-ask" id="calculator">
      <div className="tk-ask__inner">
        <h2 className="tk-ask__q">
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
          />
          <span className="tk-ask__unit">GPU-hours</span>

          <div className="tk-seg" role="group" aria-label="Your role">
            <button
              type="button"
              className="tk-seg__btn"
              data-tone="up"
              aria-pressed={role === "renter"}
              onClick={() => setRole("renter")}
            >
              Renting GPUs
            </button>
            <button
              type="button"
              className="tk-seg__btn"
              data-tone="down"
              aria-pressed={role === "owner"}
              onClick={() => setRole("owner")}
            >
              Renting them out
            </button>
          </div>
        </div>

        <div className="tk-window">
          <div className="tk-window__pane">
            <div className="tk-bar">
              <strong>Three ways the week can go</strong>
              <span className="tk-muted">
                Index <span className="tk-num">{latestMedian === null ? "loading" : formatPrice(spot)}</span> · band{" "}
                <span className="tk-num">
                  {formatUsd(floor, 2)}–{formatUsd(cap, 2)}
                </span>
              </span>
            </div>

            <div className="tk-quote">
              <div className="tk-quote__buy">
                <h3 className="tk-h3">The hedge</h3>
                <p className="tk-muted">
                  {hours} {side} coupons at <span className="tk-num">{formatPrice(unitPrice)}</span> each on average,{" "}
                  {book.length > 0 ? "from the best offers on the board" : "at the last index value"}.
                </p>
                <div className="tk-quote__pay">
                  <span className="tk-muted">You pay once</span>
                  <strong className="tk-figure">{formatCost(cost)}</strong>
                </div>
                <button type="button" className="tk-btn tk-btn--primary tk-btn--block" onClick={() => onHedgeThis(hours, side)}>
                  Hedge this
                </button>
              </div>

              <div className="tk-quote__out">
                <table className="tk-table">
                  <thead>
                    <tr>
                      <th>If the week averages</th>
                      <th className="r tk-quote__wide">Coupons pay</th>
                      <th className="r">Coupon result</th>
                      <th className="r">Unhedged {what}</th>
                      <th className="r">Hedged {what}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scenarios.map((sc) => (
                      <tr key={sc.label}>
                        <td>
                          <strong>{sc.label}</strong>
                          <span className="tk-muted tk-num">{formatPrice(sc.avg)}</span>
                        </td>
                        <td className="r tk-num tk-quote__wide">{formatUsd(sc.payout, 2)}</td>
                        <td className="r tk-num" data-label="Coupon result">
                          <span className="tk-side">
                            <span className={`tk-dot ${sc.pnl >= 0n ? "tk-dot--up" : "tk-dot--down"}`} />
                            {sc.pnl >= 0n ? "+" : ""}
                            {formatUsd(sc.pnl, 2)}
                          </span>
                        </td>
                        <td className="r tk-num tk-muted" data-label={`Unhedged ${what}`}>
                          {formatUsd(sc.unhedged, 2)}
                        </td>
                        <td className="r tk-num" data-label={`Hedged ${what}`}>
                          <strong>{formatUsd(sc.hedged, 2)}</strong>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="tk-muted">
                  With the hedge, your {role === "renter" ? "compute bill" : "rental revenue"} lands on{" "}
                  <strong className="tk-num">{formatUsd(scenarios[1]!.hedged, 2)}</strong> in all three, as long as
                  the average stays inside the band.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
