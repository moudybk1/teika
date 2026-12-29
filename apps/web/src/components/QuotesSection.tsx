import React, { useState } from "react";
import { formatQuote, parseScaledDecimal } from "../lib/format";
import type { DailyIndexFile } from "../lib/stellar";

/** The day's quotes as the fins of a heatsink: one per cloud, cheapest first, the middle in Cobalt. */
export const QuotesSection: React.FC<{ day: DailyIndexFile | null }> = ({ day }) => {
  const [over, setOver] = useState<number | null>(null);
  if (!day || day.providers.length === 0) return null;

  const fins = day.providers
    .map((p) => ({ name: p.provider, price: parseScaledDecimal(p.usd_per_hr) }))
    .sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0));
  const n = fins.length;
  const top = Number(fins[n - 1]!.price);
  const median = parseScaledDecimal(day.median);
  // The contract takes the middle quote, or the average of the middle two when the count is even.
  const middle = n % 2 ? [(n - 1) / 2] : [n / 2 - 1, n / 2];
  const cheap = fins[0]!;
  const dear = fins[n - 1]!;
  const shown = over === null ? null : fins[over]!;

  return (
    <section
      className="tk-quotes"
      aria-labelledby="quotes-title"
      style={{ "--n": n, "--mid": Number(median) / top } as React.CSSProperties}
    >
      <div className="tk-quotes__copy">
        <h2 className="tk-h2" id="quotes-title">
          One chip, {n} prices.
        </h2>
        <p>
          The same H100 hour costs {formatQuote(cheap.price, 2)} at {cheap.name} and {formatQuote(dear.price, 2)} at {dear.name}.
          Once a day the contract takes every quote, keeps the middle and writes it on-chain.
        </p>
      </div>
      <p className="tk-quotes__say">
        {shown ? `At ${shown.name}` : "In the middle"}, an hour is <strong>{formatQuote(shown?.price ?? median, 3)}</strong> and
        100 hours are <strong>{formatQuote((shown?.price ?? median) * 100n, 2)}</strong>.
      </p>

      <ol className="tk-fins" onPointerLeave={() => setOver(null)}>
        {fins.map((f, i) => (
          <li
            key={f.name}
            data-mid={middle.includes(i) ? "" : undefined}
            style={{ "--h": Number(f.price) / top, "--i": i } as React.CSSProperties}
            onPointerEnter={() => setOver(i)}
          >
            <span className="tk-fins__bar">
              <span className="tk-fins__name">{f.name}</span>
            </span>
            <span className="tk-fins__price">{formatQuote(f.price, 2)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
};
