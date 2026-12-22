import React, { useEffect, useState } from "react";
import {
  ContractReadError,
  type DeploymentsJson,
  type MarketOffer,
  type OracleFixing,
  type SideName,
} from "@teika/clients";
import {
  SCALE,
  dateFromUtcPeriod,
  errorText,
  formatCost,
  formatCoupons,
  formatPrice,
  formatUntil,
  formatUsd,
  parseScaledDecimal,
  shortAddr,
} from "../lib/format";
import { buildClients, type MarketHistory, type SeriesBundle, type WalletSession } from "../lib/stellar";
import { ErrorNote, Rings, TxLink, type ActionError } from "./ui";

interface MarketSectionProps {
  deployments: DeploymentsJson | null;
  chainState: "loading" | "ok" | "error";
  bundles: SeriesBundle[];
  history: MarketHistory;
  selectedSeriesId: number;
  onSelectSeries: (id: number) => void;
  currentPeriod: number;
  latestFixing: { period: number; fixing: OracleFixing } | null;
  isOracleStale: boolean;
  wallet: WalletSession | null;
  tusdBalance: bigint | null;
  prefillSide: SideName;
  prefillHours: number;
  prefillSeq: number;
  onOpenWalletModal: () => void;
  onFaucet: () => Promise<void>;
  onRefresh: () => Promise<void>;
}

const GRACE_PERIODS = 3; // market contract: fallback settlement opens this many days after the last one
const MIN_OFFER = SCALE; // market contract: an offer is at least one coupon
const byPrice = (a: MarketOffer, b: MarketOffer) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0);
const TABS = [
  ["buy", "Buy"],
  ["mint", "Mint pair"],
  ["place", "Sell offer"],
] as const;

export const MarketSection: React.FC<MarketSectionProps> = ({
  deployments,
  chainState,
  bundles,
  history,
  selectedSeriesId,
  onSelectSeries,
  currentPeriod,
  latestFixing,
  isOracleStale,
  wallet,
  tusdBalance,
  prefillSide,
  prefillHours,
  prefillSeq,
  onOpenWalletModal,
  onFaucet,
  onRefresh,
}) => {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("buy");
  const [side, setSide] = useState<SideName>(prefillSide);
  const [hoursInput, setHoursInput] = useState(String(prefillHours));
  const [offerPriceInput, setOfferPriceInput] = useState("0.55");
  const [fallbackListPrice, setFallbackListPrice] = useState("0.50");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ text: string; tx?: string } | null>(null);
  const [error, setError] = useState<ActionError | null>(null);

  useEffect(() => {
    setSide(prefillSide);
    setHoursInput(String(prefillHours));
    setTab("buy");
  }, [prefillSide, prefillHours, prefillSeq]);

  // A result belongs to the order it came from; changing the order clears it.
  useEffect(() => {
    setDone(null);
    setError(null);
  }, [tab, side, hoursInput, selectedSeriesId]);

  const active = bundles.find((b) => b.series.id === selectedSeriesId) ?? bundles[0] ?? null;
  const other: SideName = side === "UP" ? "DOWN" : "UP";

  const amount = (() => {
    try {
      const val = parseScaledDecimal(hoursInput || "0");
      return val > 0n ? val : 0n;
    } catch {
      return 0n;
    }
  })();

  const offersFor = (s: SideName) =>
    active ? active.offers.filter((o) => o.side === s && o.amount > 0n).sort(byPrice) : [];
  const sideOffers = offersFor(side);
  const available = sideOffers.reduce((acc, o) => acc + o.amount, 0n);

  // What the cheapest offers would cost for this amount. Each take is rounded up, as the contract does.
  let left = amount;
  let fillCost = 0n;
  for (const off of sideOffers) {
    if (left <= 0n) break;
    const chunk = off.amount < left ? off.amount : left;
    fillCost += (chunk * off.price + SCALE - 1n) / SCALE;
    left -= chunk;
  }
  const filled = amount - left;

  const width = active ? active.series.cap - active.series.floor : SCALE;
  const mintCost = (amount * width) / SCALE;

  // Same rule as market.settle: the last day's fixing plus enough days, or the grace period.
  const lastPeriod = active ? active.series.firstPeriod + active.series.nPeriods - 1 : 0;
  const isSettled = active?.series.status === "Settled";
  const readyToSettle = Boolean(
    active &&
      !isSettled &&
      ((active.hasLastFixing && active.periodsCounted >= active.series.minPeriods) ||
        currentPeriod >= lastPeriod + GRACE_PERIODS),
  );
  const ended = currentPeriod > lastPeriod;
  const todayHasFixing = Boolean(latestFixing && latestFixing.period === currentPeriod);

  // The result is shown only after the page has re-read the chain, so the note and the numbers agree.
  // The page is re-read after a failure too: part of the action may have gone through (one of
  // several takes, a mint before a refused listing), and a failed re-read is not a failed action.
  const run = async (fn: () => Promise<{ text: string; tx?: string } | void>) => {
    setBusy(true);
    setError(null);
    setDone(null);
    let show = () => {};
    try {
      const result = await fn();
      if (result) show = () => setDone(result);
    } catch (err) {
      show = () =>
        setError(err instanceof ContractReadError ? { msg: err.message, raw: err.raw } : { msg: errorText(err) });
    }
    await onRefresh().catch(() => {});
    show();
    setBusy(false);
  };

  const handleBuy = () =>
    run(async () => {
      if (!deployments || !active || !wallet) return;
      if (amount <= 0n) throw new Error("Enter how many GPU-hours you want to cover.");
      const { market } = buildClients(deployments);
      let remaining = amount;
      let lastTx = "";
      for (const off of sideOffers) {
        if (remaining <= 0n) break;
        const chunk = off.amount < remaining ? off.amount : remaining;
        const res = await market.take(wallet.publicKey, wallet.signTransaction, off.id, chunk, off.price);
        lastTx = res.txHash;
        remaining -= chunk;
      }
      return {
        text: `Bought ${formatCoupons(amount)} ${side} for ${formatCost(fillCost)} TUSD.`,
        tx: lastTx,
      };
    });

  const handleMintAndList = () =>
    run(async () => {
      if (!deployments || !active || !wallet) return;
      if (amount < MIN_OFFER) throw new Error("An offer is at least 1 coupon.");
      const listPrice = parseScaledDecimal(fallbackListPrice);
      if (listPrice <= 0n) throw new Error("Enter a price above zero.");
      const { market } = buildClients(deployments);
      await market.mint(wallet.publicKey, wallet.signTransaction, active.series.id, amount);
      const placed = await market.place(
        wallet.publicKey,
        wallet.signTransaction,
        active.series.id,
        other,
        listPrice,
        amount,
      );
      return {
        text: `Minted ${formatCoupons(amount)} pairs and listed the ${other} side at ${formatPrice(listPrice)} (offer #${placed.result}). You keep the ${side} coupons.`,
        tx: placed.txHash,
      };
    });

  const handleMint = () =>
    run(async () => {
      if (!deployments || !active || !wallet) return;
      if (amount <= 0n) throw new Error("Enter how many pairs to mint.");
      const { market } = buildClients(deployments);
      const res = await market.mint(wallet.publicKey, wallet.signTransaction, active.series.id, amount);
      return {
        text: `Minted ${formatCoupons(amount)} UP and ${formatCoupons(amount)} DOWN.`,
        tx: res.txHash,
      };
    });

  const handlePlace = () =>
    run(async () => {
      if (!deployments || !active || !wallet) return;
      if (amount < MIN_OFFER) throw new Error("An offer is at least 1 coupon.");
      const price = parseScaledDecimal(offerPriceInput);
      if (price <= 0n) throw new Error("Enter a price above zero.");
      const { market } = buildClients(deployments);
      const res = await market.place(wallet.publicKey, wallet.signTransaction, active.series.id, side, price, amount);
      return {
        text: `Listed ${formatCoupons(amount)} ${side} at ${formatPrice(price)} (offer #${res.result}).`,
        tx: res.txHash,
      };
    });

  const handleSettle = () =>
    run(async () => {
      if (!deployments || !active || !wallet) return;
      const { market } = buildClients(deployments);
      const res = await market.settle(wallet.publicKey, wallet.signTransaction, active.series.id);
      return {
        text: `Settled at ${formatPrice(res.result.average)}. UP pays ${formatPrice(res.result.payoutUp)}. Redeem in Portfolio.`,
        tx: res.txHash,
      };
    });

  const need = tab === "buy" ? fillCost : tab === "mint" ? mintCost : 0n;
  const shortOfDollars = Boolean(wallet && tusdBalance !== null && need > 0n && tusdBalance < need);
  const shortOfOffers = tab === "buy" && amount > 0n && available < amount;
  const settled = bundles.filter((b) => b.series.status === "Settled");

  const board = (s: SideName) => {
    const rows = offersFor(s);
    return (
      <div key={s}>
        <div className="tk-board__head">
          <span className="tk-side">
            <span className={`tk-dot ${s === "UP" ? "tk-dot--up" : "tk-dot--down"}`} />
            {s === "UP" ? "UP · for renters" : "DOWN · for GPU owners"}
          </span>
          <span className="tk-muted tk-num" style={{ fontSize: 13 }}>
            {rows.length} open
          </span>
        </div>
        <div className="tk-table-wrap">
          <table className="tk-table">
            <thead>
              <tr>
                <th>Offer</th>
                <th>Price each</th>
                <th>Coupons</th>
                <th>Seller</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="tk-muted">
                    No {s} offers right now. Mint a pair and keep the {s} side instead.
                  </td>
                </tr>
              ) : (
                rows.map((o) => (
                  <tr key={o.id}>
                    <td className="tk-num">#{o.id}</td>
                    <td className="tk-num">
                      <strong>{formatPrice(o.price)}</strong>
                    </td>
                    <td className="tk-num">{formatCoupons(o.amount)}</td>
                    <td>
                      <span className="tk-num" style={{ fontSize: 13 }}>
                        {shortAddr(o.owner)}
                      </span>{" "}
                      {deployments?.accounts.bot === o.owner && <span className="tk-tag">Market-Maker Bot</span>}
                    </td>
                    <td className="r">
                      <button
                        type="button"
                        className="tk-btn tk-btn--sm"
                        onClick={() => {
                          setTab("buy");
                          setSide(s);
                          setHoursInput(formatCoupons(o.amount, 0));
                        }}
                      >
                        Select
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  return (
    <section className="tk-scene" id="market">
      <Rings
        at={[
          ["1%", "62%", "19vw", 70],
          ["98%", "94%", "15vw", 110],
        ]}
      />
      <div className="tk-wrap">
        <div className="tk-scene__head tk-scene__head--split">
          <h2 className="tk-h2">
            Buy the hours you need{" "}
            <span className="tk-tone">at one fixed price.</span>
          </h2>
          <p className="tk-lead">
            H100 Weekly Band ·{" "}
            {active ? `${formatUsd(active.series.floor, 2)}–${formatUsd(active.series.cap, 2)}` : "$3.30–$4.30"} · 1
            coupon = 1 GPU-hour · No margin, no liquidation.
          </p>
        </div>

        <div className="tk-window" data-cut="open">
          <div className="tk-window__pane">
            {!active ? (
              <div className="tk-empty">
                <h3 className="tk-h3">
                  {chainState === "error" ? "Stellar testnet did not answer" : "Reading the market from Stellar testnet"}
                </h3>
                <p>
                  {chainState === "error"
                    ? "The series and offers are read live from the chain, and the RPC could not be reached. Reload the page to try again."
                    : "Series, offers and prices come straight from the contracts. This takes a few seconds."}
                </p>
              </div>
            ) : (
              <>
                <div className="tk-bar">
                  <div className="tk-tabs" role="tablist" aria-label="Series">
                    {bundles.map((b) => (
                      <button
                        key={b.series.id}
                        type="button"
                        role="tab"
                        aria-selected={active.series.id === b.series.id}
                        className="tk-tab"
                        onClick={() => onSelectSeries(b.series.id)}
                      >
                        <span className={`tk-dot ${b.series.status === "Settled" ? "" : "tk-dot--up"}`} />
                        {b.label}
                      </button>
                    ))}
                  </div>

                  <div className="tk-inline">
                    <span style={{ fontSize: 14 }}>
                      {isSettled
                        ? active.periodsCounted === 0
                          ? "Settled with no recorded price: UP and DOWN each pay half"
                          : `Settled at ${formatPrice(active.series.average)}`
                        : readyToSettle
                          ? "Ready to settle"
                          : ended
                            ? `Ended ${dateFromUtcPeriod(lastPeriod)} UTC without the prices a normal settlement needs. The fallback rule applies in ${formatUntil((lastPeriod + GRACE_PERIODS) * 86400)}.`
                            : `Open until ${dateFromUtcPeriod(lastPeriod)} UTC`}
                    </span>
                    {readyToSettle && (
                      <button
                        type="button"
                        className="tk-btn tk-btn--sm tk-btn--primary"
                        disabled={busy}
                        onClick={wallet ? handleSettle : onOpenWalletModal}
                      >
                        {busy ? "Waiting for Stellar…" : "Settle"}
                      </button>
                    )}
                  </div>
                </div>

                {(isOracleStale || !todayHasFixing) && (
                  <div className="tk-notes">
                    {isOracleStale && (
                      <div className="tk-note tk-note--warn">
                        <span className="tk-dot tk-dot--down" />
                        <span>
                          <strong>The price feed is stale.</strong> The latest fixing is more than 30 hours old.
                        </span>
                      </div>
                    )}
                    {!todayHasFixing && (
                      <div className="tk-note">
                        <span>
                          <strong>No price recorded yet today.</strong> Last recorded day:{" "}
                          {latestFixing
                            ? `${dateFromUtcPeriod(latestFixing.period)} at ${formatPrice(latestFixing.fixing.median)}`
                            : "none yet"}
                          . Trading continues as usual.
                        </span>
                      </div>
                    )}
                  </div>
                )}

                <dl className="tk-facts">
                  <div>
                    <dt>H100 index today</dt>
                    <dd>{todayHasFixing && latestFixing ? formatUsd(latestFixing.fixing.median, 7) : "Not recorded yet"}</dd>
                  </div>
                  <div>
                    <dt>
                      {isSettled ? "Settled average" : "Running average"} ({active.periodsCounted} of{" "}
                      {active.series.nPeriods} days)
                    </dt>
                    <dd>
                      {isSettled
                        ? formatUsd(active.series.average, 7)
                        : active.periodsCounted > 0
                          ? formatUsd(active.runningAverage, 7)
                          : "No fixings yet"}
                    </dd>
                  </div>
                  <div>
                    <dt>Window (UTC days)</dt>
                    <dd>
                      {dateFromUtcPeriod(active.series.firstPeriod)} to {dateFromUtcPeriod(lastPeriod)}
                    </dd>
                  </div>
                  <div>
                    <dt>Offers on the board</dt>
                    <dd>{active.offers.length} of 50</dd>
                  </div>
                </dl>

                <div className="tk-market">
                  <div className="tk-board">{(["UP", "DOWN"] as const).map(board)}</div>

                  <div className="tk-order">
                    <div className="tk-seg" role="group" aria-label="What to do">
                      {TABS.map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          className="tk-seg__btn"
                          aria-pressed={tab === id}
                          onClick={() => setTab(id)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {tab !== "mint" && (
                      <div className="tk-field">
                        <span className="tk-label">Side</span>
                        <div className="tk-seg" role="group" aria-label="Coupon side">
                          {(["UP", "DOWN"] as const).map((s) => (
                            <button
                              key={s}
                              type="button"
                              className="tk-seg__btn"
                              data-tone={s === "UP" ? "up" : "down"}
                              aria-pressed={side === s}
                              onClick={() => setSide(s)}
                            >
                              {s}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="tk-field">
                      <label htmlFor="market-hours" className="tk-label">
                        {tab === "mint" ? "Pairs (1 pair = 1 UP + 1 DOWN)" : "GPU-hours (1 coupon each)"}
                      </label>
                      <input
                        id="market-hours"
                        type="number"
                        inputMode="decimal"
                        min="1"
                        step="1"
                        className="tk-input tk-num"
                        value={hoursInput}
                        onChange={(e) => setHoursInput(e.target.value)}
                      />
                    </div>

                    {tab === "place" && (
                      <div className="tk-field">
                        <label htmlFor="market-ask" className="tk-label">
                          Your price per coupon (TUSD)
                        </label>
                        <input
                          id="market-ask"
                          type="number"
                          inputMode="decimal"
                          min="0.01"
                          max="1.00"
                          step="0.01"
                          className="tk-input tk-num"
                          value={offerPriceInput}
                          onChange={(e) => setOfferPriceInput(e.target.value)}
                        />
                      </div>
                    )}

                    <div className="tk-sum">
                      {tab === "buy" && (
                        <>
                          <div>
                            <span>{side} on the board</span>
                            <strong className="tk-num">{formatCoupons(available)}</strong>
                          </div>
                          <div>
                            <span>Cost at the best prices</span>
                            <strong className="tk-num">{formatCost(fillCost)} TUSD</strong>
                          </div>
                          {filled > 0n && (
                            <div>
                              <span>Average per GPU-hour</span>
                              <strong className="tk-num">{formatPrice((fillCost * SCALE) / filled)}</strong>
                            </div>
                          )}
                        </>
                      )}
                      {tab === "mint" && (
                        <>
                          <div>
                            <span>Collateral</span>
                            <strong className="tk-num">{formatUsd(mintCost, 2)} TUSD</strong>
                          </div>
                          <div>
                            <span>You receive</span>
                            <strong className="tk-num">
                              {formatCoupons(amount)} UP + {formatCoupons(amount)} DOWN
                            </strong>
                          </div>
                        </>
                      )}
                      {tab === "place" && (
                        <div>
                          <span>You receive if it sells</span>
                          <strong className="tk-num">
                            {(() => {
                              try {
                                return formatUsd((amount * parseScaledDecimal(offerPriceInput || "0")) / SCALE, 2);
                              } catch {
                                return "$0.00";
                              }
                            })()}{" "}
                            TUSD
                          </strong>
                        </div>
                      )}
                    </div>

                    {shortOfDollars && (
                      <div className="tk-note">
                        <span>
                          You have {formatUsd(tusdBalance ?? 0n, 2)} TUSD, and this needs {formatCost(need)}.
                        </span>
                        <button type="button" className="tk-btn tk-btn--sm" onClick={onFaucet} disabled={busy}>
                          Get test dollars
                        </button>
                      </div>
                    )}

                    {ended && !isSettled && (
                      <div className="tk-note tk-note--warn">
                        <span className="tk-dot tk-dot--down" />
                        <span>
                          This series is past its last day, so what its coupons pay is already decided. Buying here no
                          longer hedges a price.
                        </span>
                      </div>
                    )}

                    {isSettled ? (
                      <div className="tk-note">This series is settled. Redeem your coupons in Portfolio.</div>
                    ) : !wallet ? (
                      <button type="button" className="tk-btn tk-btn--primary tk-btn--block" onClick={onOpenWalletModal}>
                        Connect wallet to trade
                      </button>
                    ) : tab === "buy" ? (
                      <button
                        type="button"
                        className="tk-btn tk-btn--primary tk-btn--block"
                        disabled={busy || amount <= 0n || shortOfOffers || shortOfDollars}
                        onClick={handleBuy}
                      >
                        {busy ? "Waiting for Stellar…" : `Buy ${hoursInput || 0} ${side}`}
                      </button>
                    ) : tab === "mint" ? (
                      <button
                        type="button"
                        className="tk-btn tk-btn--primary tk-btn--block"
                        disabled={busy || amount <= 0n || shortOfDollars}
                        onClick={handleMint}
                      >
                        {busy ? "Waiting for Stellar…" : `Mint ${hoursInput || 0} pairs`}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={`tk-btn tk-btn--block ${side === "UP" ? "tk-btn--up" : "tk-btn--down"}`}
                        disabled={busy || amount <= 0n}
                        onClick={handlePlace}
                      >
                        {busy ? "Waiting for Stellar…" : `List ${hoursInput || 0} ${side} at $${offerPriceInput || 0}`}
                      </button>
                    )}

                    {shortOfOffers && !isSettled && (
                      <div className="tk-note">
                        <span>
                          <strong>
                            Only {formatCoupons(available)} {side} available.
                          </strong>{" "}
                          Mint {formatCoupons(amount)} pairs for {formatUsd(mintCost, 2)} TUSD, keep the {side} side
                          and list the {other} side at your price:
                        </span>
                        <div className="tk-inline">
                          <input
                            type="number"
                            inputMode="decimal"
                            step="0.01"
                            min="0.01"
                            max="1.00"
                            className="tk-input tk-input--sm tk-num"
                            value={fallbackListPrice}
                            onChange={(e) => setFallbackListPrice(e.target.value)}
                            aria-label={`Price for the ${other} side`}
                          />
                          <button
                            type="button"
                            className="tk-btn tk-btn--sm tk-btn--primary"
                            disabled={busy}
                            onClick={wallet ? handleMintAndList : onOpenWalletModal}
                          >
                            Mint and list {other}
                          </button>
                        </div>
                      </div>
                    )}

                    {done && (
                      <div className="tk-note tk-note--ok" role="status">
                        <span>{done.text}</span>
                        {done.tx && <TxLink hash={done.tx}>View transaction</TxLink>}
                      </div>
                    )}
                    {error && <ErrorNote error={error} />}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        <div className="tk-settled">
          <h3 className="tk-h3">Settled series</h3>
          {settled.length === 0 ? (
            <p className="tk-muted">
              None yet. A series settles once its last day's price is recorded, or three days after it ends.
            </p>
          ) : (
            <ul>
              {settled.map((b) => {
                const tx = b.settleTx || history.settleTx[b.series.id];
                return (
                  <li key={b.series.id}>
                    <strong>{b.label}</strong>
                    <span className="tk-num">
                      {b.periodsCounted === 0 ? "no recorded price" : `average ${formatPrice(b.series.average)}`} · UP{" "}
                      {formatPrice(b.series.payoutUp)} · DOWN{" "}
                      {formatPrice(b.series.cap - b.series.floor - b.series.payoutUp)}
                    </span>
                    {tx ? (
                      <TxLink hash={tx}>Settle transaction</TxLink>
                    ) : (
                      <span className="tk-muted">Settle transaction is older than the RPC keeps</span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
};
