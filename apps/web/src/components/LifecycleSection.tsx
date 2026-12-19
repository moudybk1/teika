import React, { useState } from "react";
import { SCALE, formatUsd } from "../lib/format";
import { Rings } from "./ui";

const STEPS = [
  {
    title: "Mint",
    summary: "Put in $1.00, get one UP and one DOWN coupon.",
    detail:
      "The collateral is the width of the band: $4.30 minus $3.30. Every coupon is fully backed inside the contract, so nobody can be liquidated and nobody is owed more than the contract holds.",
    call: "market.mint(user, series, amount)",
  },
  {
    title: "Trade",
    summary: "Keep the side that protects you, sell the other.",
    detail:
      "Renters keep UP to offset a rising compute bill. GPU owners keep DOWN to offset falling rental rates. Offers sit on a fixed-price board, and a matched pair can be merged back into $1.00 at any time.",
    call: "market.place(…) · market.take(…)",
  },
  {
    title: "Price",
    summary: "Once a day, the H100 price is fixed on-chain.",
    detail:
      "A reporter posts that day's on-demand H100 quotes with the SHA-256 of the source file. The contract drops prices outside $0.50–$20.00, needs at least 8 providers, rejects a move over 25% in a day, and computes the median itself.",
    call: "oracle.report(reporter, period, prices, evidence)",
  },
  {
    title: "Settle",
    summary: "After the last day, anyone can settle the series.",
    detail:
      "UP pays the weekly average minus the floor, clamped between $0 and $1.00. DOWN pays the rest. A week with 5 of 7 fixings still settles normally; three days after the end, fallback rules settle whatever was recorded.",
    call: "market.settle(series)",
  },
  {
    title: "Redeem",
    summary: "Holders swap settled coupons for test dollars.",
    detail:
      "UP and DOWN payouts together never exceed what was deposited. Once everyone has redeemed, only integer rounding dust can remain in the contract.",
    call: "market.redeem(user, series)",
  },
];

const FLOOR = 33_000_000n;
const CAP = 43_000_000n;

export const LifecycleSection: React.FC = () => {
  const [step, setStep] = useState(0);
  const [avgCents, setAvgCents] = useState(403); // the spec's worked example: $4.03

  const active = STEPS[step]!;
  const avg = BigInt(avgCents) * (SCALE / 100n);
  const width = CAP - FLOOR;
  const up = avg <= FLOOR ? 0n : avg >= CAP ? width : avg - FLOOR;
  const upPct = Number((up * 100n) / width);

  return (
    <section className="tk-scene" id="how">
      <Rings
        at={[
          ["66%", "9%", "17vw", 50],
          ["6%", "72%", "33vw", 110],
          ["91%", "56%", "17vw", 150],
          ["88%", "98%", "31vw", 70],
        ]}
      />
      <div className="tk-wrap">
        <div className="tk-scene__head">
          <h2 className="tk-h2">
            Two coupons{" "}
            <span className="tk-tone">split one dollar between them.</span>
          </h2>
          <p className="tk-lead">
            Mint a pair for $1.00, keep the side that protects you and sell the other. At the end of
            the week the average H100 price decides how that dollar is split.
          </p>
        </div>

        <div className="tk-window" data-cut="open">
          <div className="tk-window__pane">
            <div className="tk-steps" role="tablist" aria-label="Life of a series">
              {STEPS.map((s, i) => (
                <button
                  key={s.title}
                  type="button"
                  role="tab"
                  id={`how-tab-${i}`}
                  aria-selected={i === step}
                  aria-controls="how-panel"
                  className="tk-step"
                  onClick={() => setStep(i)}
                >
                  <span className="tk-step__n">{i + 1}</span>
                  <span className="tk-step__t">{s.title}</span>
                </button>
              ))}
            </div>

            <div className="tk-how">
              <div className="tk-how__text" role="tabpanel" id="how-panel" aria-labelledby={`how-tab-${step}`}>
                <h3 className="tk-h3">{active.summary}</h3>
                <p className="tk-muted">{active.detail}</p>
                <pre className="tk-code">{active.call}</pre>
              </div>

              <div className="tk-how__sim">
                <div className="tk-field">
                  <label htmlFor="how-avg" className="tk-label">
                    If the week averages <strong className="tk-num">{formatUsd(avg, 2)}</strong> per GPU-hour
                  </label>
                  <input
                    id="how-avg"
                    type="range"
                    min={300}
                    max={460}
                    step={1}
                    value={avgCents}
                    onChange={(e) => setAvgCents(Number(e.target.value))}
                  />
                </div>

                <div className="tk-split" aria-hidden="true">
                  <div className="tk-split__up" style={{ flexBasis: `${upPct}%` }} />
                  <div className="tk-split__down" />
                </div>

                <div className="tk-pair">
                  <div>
                    <span className="tk-side">
                      <span className="tk-dot tk-dot--up" />
                      UP pays
                    </span>
                    <span className="tk-figure">{formatUsd(up, 2)}</span>
                  </div>
                  <div>
                    <span className="tk-side">
                      DOWN pays
                      <span className="tk-dot tk-dot--down" />
                    </span>
                    <span className="tk-figure">{formatUsd(width - up, 2)}</span>
                  </div>
                </div>

                <div className="tk-rule">
                  <span>
                    Band {formatUsd(FLOOR, 2)}–{formatUsd(CAP, 2)}
                  </span>
                  <span>Always {formatUsd(width, 2)} per pair</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
