import React from "react";
import { dateFromUtcPeriod, dayLabel, formatPrice, formatUsd } from "../lib/format";
import type { SeriesBundle } from "../lib/stellar";

interface WeekChartProps {
  bundle: SeriesBundle;
  currentPeriod: number;
  priceOn: (period: number) => bigint | null | undefined;
}

/** The series' days side by side. Each is a dollar standing up, cut where that day's price would cut it. */
export const WeekChart: React.FC<WeekChartProps> = ({ bundle, currentPeriod, priceOn }) => {
  const { floor, cap, firstPeriod, nPeriods, status, average, payoutUp } = bundle.series;
  const width = cap - floor;
  const within = (price: bigint) => (price < floor ? 0n : price > cap ? width : price - floor);
  const share = (price: bigint) => Number((within(price) * 10_000n) / width) / 100;
  const settled = status === "Settled";
  const counted = bundle.periodsCounted;
  const mean = counted === 0 ? null : settled ? average : bundle.runningAverage;
  const up = settled ? payoutUp : mean === null ? null : within(mean);

  return (
    <div className="tk-week">
      <p className="tk-week__say">
        {mean === null || up === null ? (
          settled ? (
            <>No day was priced, so UP and DOWN each paid half.</>
          ) : (
            <>No day is priced yet. The first fixing decides where the dollar starts out cut.</>
          )
        ) : (
          <>
            {counted} of {nPeriods} days priced, {formatPrice(mean)} on average.{" "}
            {settled ? "UP paid" : "Settled now, UP would pay"} {formatPrice(up)} and DOWN{" "}
            {formatPrice(width - up)}.
          </>
        )}
      </p>
      <div className="tk-week__plot">
        <p className="tk-week__axis" aria-hidden="true">
          <span>{formatUsd(cap, 2)}</span>
          <span>{formatUsd(floor, 2)}</span>
        </p>
        <ol style={{ "--n": nPeriods } as React.CSSProperties}>
          {Array.from({ length: nPeriods }, (_, i) => firstPeriod + i).map((p) => {
            const price = priceOn(p);
            const state = price ? "priced" : p > currentPeriod ? "ahead" : price === undefined ? "reading" : p === currentPeriod ? "today" : "missed";
            return (
              <li
                key={p}
                data-state={state}
                data-low={price && share(price) < 22 ? "" : undefined}
                style={price ? ({ "--h": `${share(price)}%` } as React.CSSProperties) : undefined}
              >
                <span className="tk-week__bar">
                  <b>
                    {price
                      ? formatPrice(price)
                      : { ahead: "", reading: "", today: "Due today", missed: "No price" }[state as "ahead"]}
                  </b>
                </span>
                <time dateTime={dateFromUtcPeriod(p)}>{dayLabel(p, false)}</time>
              </li>
            );
          })}
          {mean !== null && (
            <li className="tk-week__mean" aria-hidden="true" style={{ "--h": `${share(mean)}%` } as React.CSSProperties} />
          )}
        </ol>
      </div>
      <p className="tk-week__key">
        Each day is one dollar. The dark part would go to UP, the light part to DOWN, and the blue line is the average that
        counts.
      </p>
    </div>
  );
};
