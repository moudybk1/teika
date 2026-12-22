import React, { useEffect, useRef, useState } from "react";
import {
  ContractReadError,
  type DeploymentsJson,
  type MarketOffer,
  type OracleFixing,
  type SideName,
} from "@teika/clients";
import {
  SCALE,
  countOf,
  dateFromUtcPeriod,
  errorText,
  formatCost,
  formatCoupons,
  dayLabel,
  formatPrice,
  formatUntil,
  formatUsd,
  parseAsk,
  parseScaledDecimal,
  shortAddr,
} from "../lib/format";
import { buildClients, forSale, type MarketHistory, type SeriesBundle, type WalletSession } from "../lib/stellar";
import { WeekChart } from "./WeekChart";
import { ErrorNote, TxLink, type ActionError } from "./ui";

interface MarketSectionProps {
  deployments: DeploymentsJson | null;
  chainState: "loading" | "ok" | "error";
  bundles: SeriesBundle[];
  history: MarketHistory;
  selectedSeriesId: number;
  onSelectSeries: (id: number) => void;
  currentPeriod: number;
  latestFixing: { period: number; fixing: OracleFixing } | null;
  /** A day's fixing. null: none. undefined: not read yet. */
  priceOn: (period: number) => bigint | null | undefined;
  isOracleStale: boolean;
  wallet: WalletSession | null;
  tusdBalance: bigint | null;
  faucetBusy: boolean;
  prefillSide: SideName;
  prefillHours: number;
  prefillSeq: number;
  onOpenWalletModal: () => void;
  onFaucet: () => Promise<void>;
  onRefresh: () => Promise<unknown>;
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
  priceOn,
  isOracleStale,
  wallet,
  tusdBalance,
  faucetBusy,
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

  // A result belongs to the order and the wallet it came from; changing either clears it.
  useEffect(() => {
    setDone(null);
    setError(null);
  }, [tab, side, hoursInput, selectedSeriesId, wallet?.publicKey]);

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

  // Your own offers are on the board, but not for sale to you.
  const isOwn = (o: MarketOffer) => o.owner === wallet?.publicKey;
  const buyable = active ? forSale(active, wallet?.publicKey).sort(byPrice) : [];
  const offersFor = (s: SideName) => buyable.filter((o) => o.side === s);
  const board = active ? [...buyable, ...active.offers.filter(isOwn)].sort(byPrice) : [];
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

  // Whose page it is by the time an action ends: its news is not for the next wallet.
  const me = useRef(wallet?.publicKey);
  me.current = wallet?.publicKey;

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
    if (me.current === wallet?.publicKey) show();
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
      const listPrice = parseAsk(fallbackListPrice, width);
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
        text: `Minted ${countOf(amount, "pair")} and listed the ${other} side at ${formatPrice(listPrice)} (offer #${placed.result}). You keep the ${side} coupons.`,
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
      const price = parseAsk(offerPriceInput, width);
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

  const shortOfOffers = tab === "buy" && amount > 0n && available < amount;
  // With too few offers the only way on is to mint, so that is what has to be paid for.
  const need = tab === "mint" || shortOfOffers ? mintCost : tab === "buy" ? fillCost : 0n;
  const shortOfDollars = Boolean(wallet && tusdBalance !== null && need > 0n && tusdBalance < need);
  const settled = bundles.filter((b) => b.series.status === "Settled");

  const pick = (o: MarketOffer) => {
    setTab("buy");
    setSide(o.side);
    setHoursInput(formatCoupons(o.amount, 0));
    document.getElementById("market")?.scrollIntoView(); // the ticket is a screen up
  };

  return (
    <section className="tk-trade" id="market">
      <div className="tk-panel" data-stop>
        <div className="tk-wrap tk-desk">
          <h2 className="tk-h2">Buy your hours at a fixed price.</h2>
          {active && (
            <div className="tk-series" role="group" aria-label="Series">
              {bundles.map((b) => (
                <button
                  key={b.series.id}
                  type="button"
                  aria-pressed={active.series.id === b.series.id}
                  onClick={() => onSelectSeries(b.series.id)}
                >
                  {b.label}
                  {b.series.status === "Settled" && <span className="tk-tag">Settled</span>}
                </button>
              ))}
            </div>
          )}

        {!active ? (
          <div className="tk-empty">
            <h3 className="tk-h3">
              {chainState === "error" ? "Stellar testnet did not answer" : "Reading the market from Stellar testnet"}
            </h3>
            <p>
              {chainState === "error"
                ? "The series and offers are read live from the chain, and the RPC could not be reached. This page keeps trying."
                : "Series, offers and prices come straight from the contracts. This takes a few seconds."}
            </p>
          </div>
        ) : (
          <>
            {/* The dollar again, as two buttons: the side picked here is the one the ticket buys. */}
            <div className="tk-plates" role="group" aria-label="Coupon side">
              {(["UP", "DOWN"] as const).map((s) => {
                const offers = offersFor(s);
                const { cap, floor, payoutUp } = active.series;
                const figure = isSettled
                  ? formatPrice(s === "UP" ? payoutUp : cap - floor - payoutUp)
                  : offers[0]
                    ? formatPrice(offers[0].price)
                    : "No offers";
                return (
                  <button
                    key={s}
                    type="button"
                    className="tk-plate"
                    data-side={s}
                    aria-pressed={tab === "mint" || side === s}
                    onClick={() => {
                      setSide(s);
                      if (tab === "mint") setTab("buy");
                    }}
                  >
                    <span className="tk-plate__name">{s}</span>
                    <span className="tk-plate__n" style={{ "--len": figure.length } as React.CSSProperties}>
                      {figure}
                    </span>
                    <span className="tk-plate__who">
                      {isSettled
                        ? "What each coupon paid."
                        : s === "UP"
                          ? "For renters. Pays when H100 hours get dearer."
                          : "For GPU owners. Pays when they get cheaper."}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="tk-order">
              {isSettled ? (
                <>
                  <h3 className="tk-h3">This series is settled.</h3>
                  <p>Its coupons no longer trade. Each one you hold can be swapped for what it paid.</p>
                  <a className="tk-btn tk-btn--primary tk-btn--block" href="#portfolio">
                    Redeem in Portfolio
                  </a>
                </>
              ) : (
                <>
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
                  <div className="tk-order__hours">
                    <label htmlFor="market-hours">
                      {tab === "mint" ? "Pairs of UP and DOWN" : `${side} coupons, one per GPU-hour`}
                    </label>
                    <input
                      id="market-hours"
                      type="number"
                      inputMode="decimal"
                      min="1"
                      step="1"
                      value={hoursInput}
                      style={{ "--len": hoursInput.length } as React.CSSProperties}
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
                          <span>Cost at best prices</span>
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
                        You have {formatUsd(tusdBalance ?? 0n, 2)} TUSD, and {shortOfOffers ? "minting the pairs" : "this"} needs{" "}
                        {formatCost(need)}.
                      </span>
                      <button type="button" className="tk-btn tk-btn--sm" onClick={onFaucet} disabled={busy || faucetBusy}>
                        {faucetBusy ? "Sending…" : "Get test dollars"}
                      </button>
                    </div>
                  )}
                  {ended && (
                    <div className="tk-note tk-note--warn">
                      <span>
                        This series is past its last day, so what its coupons pay is already decided. Buying here no
                        longer hedges a price.
                      </span>
                    </div>
                  )}
                  {readyToSettle && (
                    <button
                      type="button"
                      className="tk-btn tk-btn--night tk-btn--block"
                      disabled={busy}
                      onClick={wallet ? handleSettle : onOpenWalletModal}
                    >
                      {busy ? "Waiting for Stellar…" : "Settle this series"}
                    </button>
                  )}

                  {!wallet ? (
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
                      {busy ? "Waiting for Stellar…" : `Buy ${formatCoupons(amount)} ${side}`}
                    </button>
                  ) : tab === "mint" ? (
                    <button
                      type="button"
                      className="tk-btn tk-btn--primary tk-btn--block"
                      disabled={busy || amount <= 0n || shortOfDollars}
                      onClick={handleMint}
                    >
                      {busy ? "Waiting for Stellar…" : `Mint ${countOf(amount, "pair")}`}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="tk-btn tk-btn--primary tk-btn--block"
                      disabled={busy || amount <= 0n}
                      onClick={handlePlace}
                    >
                      {busy ? "Waiting for Stellar…" : `List ${formatCoupons(amount)} ${side} at $${offerPriceInput || 0}`}
                    </button>
                  )}
                  {shortOfOffers && (
                    <div className="tk-note">
                      <span>
                        <strong>
                          {available > 0n ? `Only ${formatCoupons(available)} ${side} available.` : `No ${side} for sale right now.`}
                        </strong>{" "}
                        Mint {countOf(amount, "pair")} for {formatUsd(mintCost, 2)} TUSD, keep the {side} side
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
                          disabled={busy || shortOfDollars}
                          onClick={wallet ? handleMintAndList : onOpenWalletModal}
                        >
                          Mint and list {other}
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
              {done && (
                <div className="tk-note tk-note--ok" role="status">
                  <span>{done.text}</span>
                  {done.tx && <TxLink hash={done.tx}>View transaction</TxLink>}
                </div>
              )}
              {error && <ErrorNote error={error} />}
            </div>
          </>
        )}
        </div>
      </div>

      {active && (
        <div className="tk-panel" data-stop>
          <div className="tk-wrap tk-market">
            <WeekChart bundle={active} currentPeriod={currentPeriod} priceOn={priceOn} />

            <div className="tk-market__side">
              <div className="tk-market__state">
                <p>
                  {isSettled
                    ? active.periodsCounted === 0
                      ? "Settled with no recorded price: UP and DOWN each pay half."
                      : `Settled at ${formatPrice(active.series.average)}.`
                    : readyToSettle
                      ? "Ready to settle."
                      : ended
                        ? `Ended ${dateFromUtcPeriod(lastPeriod)} UTC without the prices a normal settlement needs. The fallback rule applies in ${formatUntil((lastPeriod + GRACE_PERIODS) * 86400)}.`
                        : `Open until the end of ${dayLabel(lastPeriod)}, UTC.`}
                </p>
                {isOracleStale ? (
                  <p>
                    <span className="tk-dot tk-dot--down" /> <strong>The price feed is stale.</strong> The latest fixing is
                    more than 30 hours old
                    {latestFixing && `: ${formatPrice(latestFixing.fixing.median)} on ${dayLabel(latestFixing.period)}`}.
                  </p>
                ) : (
                  !todayHasFixing && (
                    <p>
                      <span className="tk-dot" /> <strong>No price recorded yet today.</strong> Last one:{" "}
                      {latestFixing
                        ? `${formatPrice(latestFixing.fixing.median)} on ${dayLabel(latestFixing.period)}`
                        : "none yet"}
                      . Trading continues.
                    </p>
                  )
                )}
              </div>

              {!isSettled && (
                <div className="tk-offers">
                  <h3 className="tk-h3">Offers on the board</h3>
                  {board.length === 0 ? (
                    <p className="tk-muted">No offers right now. Mint a pair and keep the side you need instead.</p>
                  ) : (
                    <ul>
                      {(["UP", "DOWN"] as const).flatMap((s) => board.filter((o) => o.side === s)).map((o) => (
                        <li key={o.id}>
                          <span className="tk-side">
                            <span className={`tk-dot ${o.side === "UP" ? "tk-dot--up" : "tk-dot--down"}`} />
                            {o.side}
                          </span>
                          <strong>{formatPrice(o.price)}</strong>
                          <span>{countOf(o.amount, "coupon")}</span>
                          <span className="tk-offers__who" title={o.owner}>
                            #{o.id} from{" "}
                            {isOwn(o)
                              ? "you"
                              : deployments?.accounts.bot === o.owner
                                ? "the market-maker bot"
                                : shortAddr(o.owner)}
                          </span>
                          {isOwn(o) ? (
                            <a className="tk-btn tk-btn--sm" href="#portfolio">
                              Manage
                            </a>
                          ) : (
                            <button type="button" className="tk-btn tk-btn--sm" onClick={() => pick(o)}>
                              Select
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div className="tk-settled">
                {settled.length === 0 ? (
                  <p className="tk-muted">
                    No series has settled yet. That happens once its last day’s price is recorded, or three days after it ends.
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
          </div>
        </div>
      )}
    </section>
  );
};
