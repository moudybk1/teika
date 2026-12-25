import React, { useEffect, useRef, useState } from "react";
import { ContractReadError, type DeploymentsJson, type MarketOffer, type SideName } from "@teika/clients";
import { SCALE, countOf, errorText, formatCoupons, formatPrice, formatUsd, parseAsk, parseScaledDecimal, shortAddr } from "../lib/format";
import { buildClients, type MarketHistory, type SeriesBundle, type WalletSession } from "../lib/stellar";
import { ErrorNote, TxLink, type ActionError } from "./ui";

interface PortfolioRow {
  seriesId: number;
  label: string;
  status: "Open" | "Settled";
  upBal: bigint;
  downBal: bigint;
  /** The visitor's own offers, whose coupons the market holds until they sell or are cancelled. */
  offers: MarketOffer[];
  /** What one UP coupon is worth at today's running (or settled) average. */
  markUp: bigint;
  width: bigint;
  /** Days with a price so far; 0 means the mark is the half-way value, not an average. */
  counted: number;
}

interface PortfolioSectionProps {
  deployments: DeploymentsJson | null;
  bundles: SeriesBundle[];
  history: MarketHistory;
  wallet: WalletSession | null;
  tusdBalance: bigint | null;
  onOpenWalletModal: () => void;
  onRefresh: () => Promise<SeriesBundle[]>;
}

export const PortfolioSection: React.FC<PortfolioSectionProps> = ({
  deployments,
  bundles,
  history,
  wallet,
  tusdBalance,
  onOpenWalletModal,
  onRefresh,
}) => {
  const [rows, setRows] = useState<PortfolioRow[]>([]);
  const [mergeAmounts, setMergeAmounts] = useState<Record<number, string>>({});
  const [exitSide, setExitSide] = useState<Record<number, SideName>>({});
  const [exitPrice, setExitPrice] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ text: string; tx?: string } | null>(null);
  const [error, setError] = useState<ActionError | null>(null);
  const [unread, setUnread] = useState<string | null>(null); // the last read of the balances failed

  const loadPositions = async (bundles: SeriesBundle[]): Promise<PortfolioRow[]> => {
    if (!deployments || !wallet) return [];
    const { market } = buildClients(deployments);
    const next: PortfolioRow[] = [];
    for (const b of bundles) {
      const [upBal, downBal] = await Promise.all([
        market.balance(wallet.publicKey, b.series.id, "UP"),
        market.balance(wallet.publicKey, b.series.id, "DOWN"),
      ]);
      const width = b.series.cap - b.series.floor;
      const markUp =
        b.series.status === "Settled"
          ? b.series.payoutUp
          : b.periodsCounted === 0
            ? width / 2n
            : b.runningAverage <= b.series.floor
              ? 0n
              : b.runningAverage >= b.series.cap
                ? width
                : b.runningAverage - b.series.floor;
      next.push({
        seriesId: b.series.id,
        label: b.label,
        status: b.series.status,
        upBal,
        downBal,
        offers: b.offers.filter((o) => o.owner === wallet.publicKey),
        markUp,
        width,
        counted: b.periodsCounted,
      });
    }
    return next;
  };

  // A slower, older read must not overwrite a newer one.
  useEffect(() => {
    let stale = false;
    loadPositions(bundles)
      .then((next) => {
        if (stale) return;
        setRows(next);
        setUnread(null);
      })
      .catch((e) => !stale && setUnread(errorText(e)));
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallet?.publicKey, bundles]);

  // What one wallet did is no news to the next.
  useEffect(() => {
    setDone(null);
    setError(null);
  }, [wallet?.publicKey]);

  // Whose page it is by the time an action ends: its news is not for the next wallet.
  const me = useRef(wallet?.publicKey);
  me.current = wallet?.publicKey;

  // The result is shown only with the balances it led to, so the note and the numbers agree.
  // Re-read after a failure too, and never report a failed re-read as a failed action.
  const run = async (fn: () => Promise<{ text: string; tx?: string } | void>) => {
    setBusy(true);
    setDone(null);
    setError(null);
    let show = () => {};
    try {
      const result = await fn();
      if (result) show = () => setDone(result);
    } catch (e) {
      show = () => setError(e instanceof ContractReadError ? { msg: e.message, raw: e.raw } : { msg: errorText(e) });
    }
    const next = await onRefresh()
      .then(loadPositions)
      .catch(() => null);
    if (me.current === wallet?.publicKey) {
      if (next) setRows(next);
      show();
    }
    setBusy(false);
  };

  const holding = (row: PortfolioRow, side: SideName) => {
    const bal = side === "UP" ? row.upBal : row.downBal;
    const unit = side === "UP" ? row.markUp : row.width - row.markUp;
    const bought = wallet ? history.bought[`${wallet.publicKey}:${row.seriesId}:${side}`] : undefined;
    return (
      <div className="tk-plate" data-side={side}>
        <span className="tk-plate__name">{side}</span>
        <span className="tk-plate__n" style={{ "--len": formatCoupons(bal).length } as React.CSSProperties}>
          {formatCoupons(bal)}
        </span>
        <span className="tk-plate__who">
          {bal > 0n && (
            <>
              Worth {formatPrice(((bal * unit) / SCALE / 1000n) * 1000n)} at{" "}
              {row.status === "Settled"
                ? "settlement"
                : row.counted === 0
                  ? "the half-way value used until a price is recorded"
                  : "today’s average"}
              , {formatPrice(unit)} each.{" "}
            </>
          )}
          {bought && bought.amount > 0n
            ? `Bought ${formatCoupons(bought.amount)} at ${formatPrice((bought.cost * SCALE) / bought.amount)} each.`
            : bal > 0n
              ? "No purchase on the board in the last 7 days."
              : "None held."}
        </span>
      </div>
    );
  };

  const held = rows.filter((r) => r.upBal > 0n || r.downBal > 0n || r.offers.length > 0);
  const hasAnything = held.length > 0;

  return (
    <section className="tk-panel tk-holds" id="portfolio" data-stop>
      <div className="tk-wrap">
        <div className="tk-holds__top">
          <h2 className="tk-h2">What you hold, at today’s price.</h2>
          {!wallet ? (
            <div>
              <p>
                No extension installed? The wallet dialog can also create a throwaway testnet key for this tab.
              </p>
              <button type="button" className="tk-btn tk-btn--primary tk-btn--lg" onClick={onOpenWalletModal}>
                Connect wallet
              </button>
            </div>
          ) : (
            <dl>
              <div>
                <dt>{wallet.label}</dt>
                <dd className="tk-num">{shortAddr(wallet.publicKey)}</dd>
              </div>
              <div>
                <dt>Test dollars</dt>
                <dd>{tusdBalance !== null ? formatUsd(tusdBalance, 2) : "…"}</dd>
              </div>
            </dl>
          )}
        </div>

        {/* Before there is anything to hold: the two empty places. */}
        {!hasAnything && (
          <div className="tk-plates tk-plates--empty">
            {(["UP", "DOWN"] as const).map((side) => (
              <div key={side} className="tk-plate" data-side={side}>
                <span className="tk-plate__name">{side}</span>
                <span className="tk-plate__who">
                  {!wallet
                    ? side === "UP"
                      ? "Your UP coupons go here, with what you paid and what they are worth."
                      : "And your DOWN coupons here. Matched pairs merge back into $1.00."
                    : rows.length === 0
                      ? "Reading your balance…"
                      : side === "UP"
                        ? "None yet. Buy UP to cover hours you will rent."
                        : "None yet. Buy DOWN to cover hours you will sell."}
                </span>
              </div>
            ))}
          </div>
        )}

        {wallet && (
          <>
            {(done || error || unread) && (
              <div className="tk-notes">
                {done && (
                  <div className="tk-note tk-note--ok" role="status">
                    <span>{done.text}</span>
                    {done.tx && <TxLink hash={done.tx}>View transaction</TxLink>}
                  </div>
                )}
                {error && <ErrorNote error={error} />}
                {unread && <ErrorNote error={{ msg: `Your balances could not be read just now: ${unread}` }} />}
              </div>
            )}

            {hasAnything &&
              held.map((row) => {
                const pairable = row.upBal < row.downBal ? row.upBal : row.downBal;
                const mergeVal = mergeAmounts[row.seriesId] ?? formatCoupons(pairable, 0);
                const sideChoice = exitSide[row.seriesId] ?? (row.upBal >= row.downBal ? "UP" : "DOWN");
                const askVal = exitPrice[row.seriesId] ?? "0.52";
                const value =
                  row.offers.reduce(
                    (sum, o) => sum + o.amount * (o.side === "UP" ? row.markUp : row.width - row.markUp),
                    row.upBal * row.markUp + row.downBal * (row.width - row.markUp),
                  ) / SCALE;

                return (
                  <div key={row.seriesId} className="tk-position" data-break>
                    <div className="tk-position__head">
                      <span>
                        <strong className="tk-h3">{row.label}</strong> <span className="tk-tag">{row.status}</span>
                      </span>
                      <span>
                        Total value <strong className="tk-num">{formatUsd(value, 2)}</strong>
                      </span>
                    </div>

                    <div className="tk-plates">
                      {holding(row, "UP")}
                      {holding(row, "DOWN")}
                    </div>

                    <div className="tk-actions">
                      {pairable > 0n && (
                        <div className="tk-inline">
                          <input
                            type="number"
                            inputMode="decimal"
                            min="1"
                            className="tk-input tk-input--sm tk-num"
                            value={mergeVal}
                            onChange={(e) => setMergeAmounts((m) => ({ ...m, [row.seriesId]: e.target.value }))}
                            aria-label="Pairs to merge"
                          />
                          <button
                            type="button"
                            className="tk-btn tk-btn--sm"
                            disabled={busy}
                            onClick={() =>
                              run(async () => {
                                if (!deployments) return;
                                const amt = parseScaledDecimal(mergeVal);
                                const { market } = buildClients(deployments);
                                const res = await market.merge(
                                  wallet.publicKey,
                                  wallet.signTransaction,
                                  row.seriesId,
                                  amt,
                                );
                                return {
                                  text: `Merged ${countOf(amt, "pair")} back into ${formatUsd((amt * row.width) / SCALE, 2)} TUSD.`,
                                  tx: res.txHash,
                                };
                              })
                            }
                          >
                            Merge pairs
                          </button>
                        </div>
                      )}

                      {row.status === "Open" && (row.upBal > 0n || row.downBal > 0n) && (
                        <div className="tk-inline">
                          <select
                            className="tk-input tk-input--sm"
                            value={sideChoice}
                            onChange={(e) =>
                              setExitSide((m) => ({ ...m, [row.seriesId]: e.target.value as SideName }))
                            }
                            aria-label="Side to sell"
                          >
                            <option value="UP">UP</option>
                            <option value="DOWN">DOWN</option>
                          </select>
                          <input
                            type="number"
                            inputMode="decimal"
                            step="0.01"
                            min="0.01"
                            max="1.00"
                            className="tk-input tk-input--sm tk-num"
                            value={askVal}
                            onChange={(e) => setExitPrice((m) => ({ ...m, [row.seriesId]: e.target.value }))}
                            aria-label="Price per coupon"
                          />
                          <button
                            type="button"
                            className="tk-btn tk-btn--sm"
                            disabled={busy}
                            onClick={() =>
                              run(async () => {
                                if (!deployments) return;
                                const bal = sideChoice === "UP" ? row.upBal : row.downBal;
                                if (bal < SCALE) {
                                  throw new Error(`An offer is at least 1 coupon, and you hold ${formatCoupons(bal)} ${sideChoice}.`);
                                }
                                const price = parseAsk(askVal, row.width);
                                const { market } = buildClients(deployments);
                                const res = await market.place(
                                  wallet.publicKey,
                                  wallet.signTransaction,
                                  row.seriesId,
                                  sideChoice,
                                  price,
                                  bal,
                                );
                                return {
                                  text: `Listed all ${formatCoupons(bal)} ${sideChoice} at ${formatPrice(price)} (offer #${res.result}).`,
                                  tx: res.txHash,
                                };
                              })
                            }
                          >
                            Sell all {sideChoice}
                          </button>
                        </div>
                      )}

                      {row.status === "Settled" && (row.upBal > 0n || row.downBal > 0n) && (
                        <button
                          type="button"
                          className="tk-btn tk-btn--primary tk-btn--sm"
                          disabled={busy}
                          onClick={() =>
                            run(async () => {
                              if (!deployments) return;
                              const { market } = buildClients(deployments);
                              const res = await market.redeem(wallet.publicKey, wallet.signTransaction, row.seriesId);
                              return {
                                text: `Redeemed ${formatPrice(res.result)} TUSD from ${row.label}.`,
                                tx: res.txHash,
                              };
                            })
                          }
                        >
                          Redeem test dollars
                        </button>
                      )}
                    </div>

                    {row.offers.length > 0 && (
                      <div className="tk-table-wrap">
                        <table className="tk-table">
                          <thead>
                            <tr>
                              <th>Your offer</th>
                              <th>Side</th>
                              <th>Price</th>
                              <th>Unsold</th>
                              <th />
                            </tr>
                          </thead>
                          <tbody>
                            {row.offers.map((off) => (
                              <tr key={off.id}>
                                <td className="tk-num">#{off.id}</td>
                                <td>
                                  <span className="tk-side">
                                    <span className={`tk-dot ${off.side === "UP" ? "tk-dot--up" : "tk-dot--down"}`} />
                                    {off.side}
                                  </span>
                                </td>
                                <td className="tk-num">{formatPrice(off.price)}</td>
                                <td className="tk-num">{formatCoupons(off.amount)}</td>
                                <td className="r">
                                  <button
                                    type="button"
                                    className="tk-btn tk-btn--sm"
                                    disabled={busy}
                                    onClick={() =>
                                      run(async () => {
                                        if (!deployments) return;
                                        const { market } = buildClients(deployments);
                                        const res = await market.cancel(
                                          wallet.publicKey,
                                          wallet.signTransaction,
                                          off.id,
                                        );
                                        return {
                                          text: `Cancelled offer #${off.id}. The unsold coupons are back in your balance.`,
                                          tx: res.txHash,
                                        };
                                      })
                                    }
                                  >
                                    Cancel
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}
          </>
        )}
      </div>
    </section>
  );
};
