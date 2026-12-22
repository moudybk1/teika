import React, { useEffect, useState } from "react";
import { ContractReadError, type DeploymentsJson, type SideName } from "@teika/clients";
import { SCALE, errorText, formatCoupons, formatPrice, formatUsd, parseScaledDecimal, shortAddr } from "../lib/format";
import { buildClients, type MarketHistory, type SeriesBundle, type WalletSession } from "../lib/stellar";
import { ErrorNote, Rings, TxLink, type ActionError } from "./ui";

interface PortfolioRow {
  seriesId: number;
  label: string;
  status: "Open" | "Settled";
  upBal: bigint;
  downBal: bigint;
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
  onRefresh: () => Promise<void>;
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

  const loadPositions = async (): Promise<PortfolioRow[]> => {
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
    loadPositions()
      .then((next) => !stale && setRows(next))
      .catch((e) => !stale && setError({ msg: errorText(e) }));
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallet?.publicKey, bundles]);

  // Read from the board itself, so an offer just cancelled is gone as soon as the board is re-read.
  const ownOffers = (seriesId: number) =>
    bundles.find((b) => b.series.id === seriesId)?.offers.filter((o) => o.owner === wallet?.publicKey) ?? [];

  // The result is shown only after the page has re-read the chain, so the note and the numbers agree.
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
    await onRefresh().catch(() => {});
    show();
    setBusy(false);
  };

  const holding = (row: PortfolioRow, side: SideName) => {
    const bal = side === "UP" ? row.upBal : row.downBal;
    const unit = side === "UP" ? row.markUp : row.width - row.markUp;
    const bought = wallet ? history.bought[`${wallet.publicKey}:${row.seriesId}:${side}`] : undefined;
    return (
      <div>
        <span className="tk-side">
          <span className={`tk-dot ${side === "UP" ? "tk-dot--up" : "tk-dot--down"}`} />
          {side}
        </span>
        <span className="tk-figure">{formatCoupons(bal)}</span>
        <span className="tk-muted" style={{ fontSize: 14 }}>
          {bought && bought.amount > 0n
            ? `Bought ${formatCoupons(bought.amount)} at ${formatPrice((bought.cost * SCALE) / bought.amount)} each`
            : bal > 0n
              ? "Minted, not bought on the board"
              : "None held"}
        </span>
        {bal > 0n && (
          <span style={{ fontSize: 14 }}>
            Worth <strong className="tk-num">{formatUsd((bal * unit) / SCALE, 2)}</strong> at{" "}
            {row.status === "Settled"
              ? "settlement"
              : row.counted === 0
                ? "the half-way value used until a price is recorded"
                : "today's average"}{" "}
            ({formatPrice(unit)} each)
          </span>
        )}
      </div>
    );
  };

  const held = rows.filter((r) => r.upBal > 0n || r.downBal > 0n || ownOffers(r.seriesId).length > 0);
  const hasAnything = held.length > 0;

  return (
    <section className="tk-scene" id="portfolio">
      <Rings
        at={[
          ["96%", "78%", "26vw", 80],
          ["4%", "20%", "13vw", 120],
        ]}
      />
      <div className="tk-wrap">
        <div className="tk-scene__head tk-scene__head--split">
          <h2 className="tk-h2">
            What you hold,{" "}
            <span className="tk-tone">and what it is worth today.</span>
          </h2>
          <p className="tk-lead">
            Balances are read from the market contract each time. Merge matched pairs back into test
            dollars, sell a side, or redeem once a series has settled.
          </p>
        </div>

        <div className="tk-window" data-cut="down">
          <div className="tk-window__pane">
            {!wallet ? (
              <div className="tk-empty">
                <h3 className="tk-h3">Connect a wallet to see your positions</h3>
                <p>
                  Everything else on this page works without one. No extension installed? The wallet
                  dialog can also create a throwaway testnet key for this tab.
                </p>
                <button type="button" className="tk-btn tk-btn--primary" onClick={onOpenWalletModal}>
                  Connect wallet
                </button>
              </div>
            ) : (
              <>
                <div className="tk-bar">
                  <span>
                    {wallet.label} · <span className="tk-num">{shortAddr(wallet.publicKey)}</span>
                  </span>
                  <span>
                    Test dollars{" "}
                    <strong className="tk-num">{tusdBalance !== null ? formatUsd(tusdBalance, 2) : "…"}</strong>
                  </span>
                </div>

                {(done || error) && (
                  <div className="tk-notes">
                    {done && (
                      <div className="tk-note tk-note--ok" role="status">
                        <span>{done.text}</span>
                        {done.tx && <TxLink hash={done.tx}>View transaction</TxLink>}
                      </div>
                    )}
                    {error && <ErrorNote error={error} />}
                  </div>
                )}

                {rows.length > 0 && !hasAnything && (
                  <div className="tk-empty">
                    <h3 className="tk-h3">Nothing here yet</h3>
                    <p>Buy a side or mint a pair in the Market and it shows up here with its price and value.</p>
                    <a className="tk-btn" href="#market">
                      Go to the Market
                    </a>
                  </div>
                )}

                {hasAnything &&
                  held.map((row) => {
                    const pairable = row.upBal < row.downBal ? row.upBal : row.downBal;
                    const mergeVal = mergeAmounts[row.seriesId] ?? formatCoupons(pairable, 0);
                    const sideChoice = exitSide[row.seriesId] ?? (row.upBal >= row.downBal ? "UP" : "DOWN");
                    const askVal = exitPrice[row.seriesId] ?? "0.52";
                    const value = (row.upBal * row.markUp + row.downBal * (row.width - row.markUp)) / SCALE;

                    return (
                      <div key={row.seriesId} className="tk-position">
                        <div className="tk-position__head">
                          <span>
                            <strong className="tk-h3">{row.label}</strong> <span className="tk-tag">{row.status}</span>
                          </span>
                          <span>
                            Total value <strong className="tk-num">{formatUsd(value, 2)}</strong>
                          </span>
                        </div>

                        <div className="tk-holdings">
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
                                      text: `Merged ${formatCoupons(amt)} pairs back into ${formatUsd((amt * row.width) / SCALE, 2)} TUSD.`,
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
                                    const price = parseScaledDecimal(askVal);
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
                                    text: `Redeemed ${formatUsd(res.result, 2)} TUSD from ${row.label}.`,
                                    tx: res.txHash,
                                  };
                                })
                              }
                            >
                              Redeem test dollars
                            </button>
                          )}
                        </div>

                        {ownOffers(row.seriesId).length > 0 && (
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
                                {ownOffers(row.seriesId).map((off) => (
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
        </div>
      </div>
    </section>
  );
};
