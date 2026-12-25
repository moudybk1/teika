import React, { useCallback, useEffect, useRef, useState } from "react";
import type { DeploymentsJson, OracleFixing, SideName } from "@teika/clients";
import {
  buildClients,
  fetchLiveProtocolSnapshot,
  fetchMarketHistory,
  fetchStaticDeployments,
  fetchStaticManifestAndDays,
  forSale,
  getSavedSeriesId,
  saveSeriesId,
  type DailyIndexFile,
  type MarketHistory,
  type SeriesBundle,
  type WalletSession,
} from "./lib/stellar";
import { dateFromUtcPeriod, errorText, formatUsd, parseScaledDecimal } from "./lib/format";
import { NAV_ITEMS, Navbar } from "./components/Navbar";
import { Card, HeroSection } from "./components/HeroSection";
import { QuotesSection } from "./components/QuotesSection";
import { LifecycleSection } from "./components/LifecycleSection";
import { MarketSection } from "./components/MarketSection";
import { CalculatorSection } from "./components/CalculatorSection";
import { PortfolioSection } from "./components/PortfolioSection";
import { TransparencySection } from "./components/TransparencySection";
import { ClosingDarkSection } from "./components/ClosingDarkSection";
import { WalletModal } from "./components/WalletModal";

export const App: React.FC = () => {
  const [deployments, setDeployments] = useState<DeploymentsJson | null>(null);
  const [chainState, setChainState] = useState<"loading" | "ok" | "error">("loading");
  const [bundles, setBundles] = useState<SeriesBundle[]>([]);
  const [history, setHistory] = useState<MarketHistory>({ settleTx: {}, bought: {} });
  // null until a series is picked in this visit; see activeBundle for what shows before that.
  const [selectedSeriesId, setSelectedSeriesId] = useState<number | null>(null);
  const [savedSeriesId] = useState<number>(() => getSavedSeriesId());
  const [currentPeriod, setCurrentPeriod] = useState<number>(Math.floor(Date.now() / 1000 / 86400));
  const [latestFixing, setLatestFixing] = useState<{ period: number; fixing: OracleFixing } | null>(null);
  const [fixings, setFixings] = useState<Record<number, bigint | null>>({});
  const [dates, setDates] = useState<string[]>([]);
  const [days, setDays] = useState<Record<string, DailyIndexFile>>({});

  const [wallet, setWallet] = useState<WalletSession | null>(null);
  const [tusdBalance, setTusdBalance] = useState<bigint | null>(null);
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [faucetBusy, setFaucetBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [prefillSide, setPrefillSide] = useState<SideName>("UP");
  const [prefillHours, setPrefillHours] = useState<number>(100);
  const [prefillSeq, setPrefillSeq] = useState<number>(0);

  const [activeSection, setActiveSection] = useState<string>("top");

  // Reads overlap (every minute, after each trade, on a new wallet); only the newest one may write.
  const newest = useRef(0);
  const refreshChain = useCallback(async (dep: DeploymentsJson, activeWallet: WalletSession | null) => {
    const turn = ++newest.current;
    const current = () => turn === newest.current;
    if (!activeWallet) setTusdBalance(null);
    const [fresh] = await Promise.all([
      fetchLiveProtocolSnapshot(dep).then((snap) => {
        if (current()) {
          setCurrentPeriod(snap.currentPeriod);
          setLatestFixing(snap.latestFixing);
          setBundles(snap.bundles);
        }
        return snap.bundles;
      }),
      activeWallet &&
        buildClients(dep)
          .tusd.balance(activeWallet.publicKey)
          .then((balance) => current() && setTusdBalance(balance)),
    ]);
    // Prices paid and settle transactions come from the market's events; the page does not wait for them.
    fetchMarketHistory(dep)
      .then(setHistory)
      .catch(() => {});
    return fresh;
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchStaticManifestAndDays()
      .then((d) => {
        if (cancelled) return;
        setDates(d.dates);
        setDays(d.days);
      })
      .catch(() => {});
    fetchStaticDeployments()
      .then((dep) => !cancelled && setDeployments(dep))
      .catch(() => !cancelled && setChainState("error"));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!deployments) return;
    let retry = 0;
    let gone = false;
    // One refused call fails the whole read, so it is tried again until it goes through.
    const load = () =>
      refreshChain(deployments, wallet).then(
        () => !gone && setChainState("ok"),
        () => {
          if (gone) return;
          setChainState("error");
          retry = window.setTimeout(load, 6000);
        },
      );
    load();
    return () => {
      gone = true;
      window.clearTimeout(retry);
    };
  }, [deployments, wallet, refreshChain]);

  // The nav link of the section in view is set in bold.
  useEffect(() => {
    const spy = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActiveSection(entry.target.id);
        }
      },
      { rootMargin: "-30% 0px -55% 0px" },
    );
    for (const id of ["top", ...NAV_ITEMS.map((n) => n.id), "run"]) {
      const el = document.getElementById(id);
      if (el) spy.observe(el);
    }
    return () => spy.disconnect();
  }, []);

  // The countdowns, the board and "today" all move while the page sits open.
  useEffect(() => {
    if (!deployments) return;
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") refreshChain(deployments, wallet).catch(() => {});
    }, 60_000);
    return () => window.clearInterval(t);
  }, [deployments, wallet, refreshChain]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 7000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const refresh = async () => (deployments ? refreshChain(deployments, wallet) : bundles);

  const handleFaucet = async () => {
    if (!deployments || !wallet) {
      openWalletModal();
      return;
    }
    if (faucetBusy) return;
    setFaucetBusy(true);
    try {
      const res = await buildClients(deployments).tusd.faucet(wallet.publicKey, wallet.signTransaction);
      setTusdBalance(res.result);
      setToast(`Test dollars sent. You now have ${formatUsd(res.result, 2)} TUSD.`);
    } catch (err) {
      setToast(`The faucet did not go through: ${errorText(err)}`);
    } finally {
      setFaucetBusy(false);
    }
  };

  const handleHedgePrefill = (hours: number, side: SideName) => {
    setPrefillHours(hours);
    setPrefillSide(side);
    setPrefillSeq((n) => n + 1);
    document.getElementById("market")?.scrollIntoView();
  };

  // A series past its last day has a decided payout and cannot hedge anything, so it is never the
  // one shown first: the visitor's own pick wins, then their last pick if it is still running, then
  // the first running series.
  const running = (b: SeriesBundle) =>
    b.series.status === "Open" && currentPeriod <= b.series.firstPeriod + b.series.nPeriods - 1;
  const activeBundle =
    bundles.find((b) => b.series.id === selectedSeriesId) ??
    bundles.find((b) => b.series.id === savedSeriesId && running(b)) ??
    bundles.find(running) ??
    bundles[0] ??
    null;

  // The same series with only what the visitor could buy.
  const buyable = activeBundle && { ...activeBundle, offers: forSale(activeBundle, wallet?.publicKey) };

  // What the oracle holds for each day of the series on show. The saved snapshots stand in until it answers.
  const seriesId = activeBundle?.series.id;
  useEffect(() => {
    if (!deployments || !activeBundle) return;
    const { firstPeriod, nPeriods } = activeBundle.series;
    const { oracle } = buildClients(deployments);
    let stale = false;
    for (let p = firstPeriod; p <= Math.min(currentPeriod, firstPeriod + nPeriods - 1); p++) {
      oracle
        .get(p)
        .then((fixing) => !stale && setFixings((m) => ({ ...m, [p]: fixing?.median ?? null })))
        .catch(() => {});
    }
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deployments, seriesId, currentPeriod, latestFixing?.period]);
  const priceOn = (period: number) => {
    if (fixings[period] !== undefined) return fixings[period];
    const day = days[dateFromUtcPeriod(period)];
    return day && parseScaledDecimal(day.median);
  };

  const today = (dates[0] && days[dates[0]]) || null; // the newest snapshot saved with the page
  const isOracleStale = Boolean(latestFixing && Date.now() / 1000 - latestFixing.fixing.reportedAt > 30 * 3600);
  // Noted on the way in: by the time the dialog is up, the focus is already inside it.
  const opener = useRef<Element | null>(null);
  const openWalletModal = () => {
    opener.current = document.activeElement;
    setWalletModalOpen(true);
  };
  useEffect(() => {
    if (!walletModalOpen) return;
    return () => (opener.current as HTMLElement | null)?.focus();
  }, [walletModalOpen]);
  const closeWalletModal = useCallback(() => setWalletModalOpen(false), []);

  return (
    <>
      {/* Behind the open dialog nothing can be reached, by Tab either. */}
      <div inert={walletModalOpen}>
        <Navbar
          activeSection={activeSection}
          wallet={wallet}
          tusdBalance={tusdBalance}
          faucetBusy={faucetBusy}
          onFaucet={handleFaucet}
          onOpenWalletModal={openWalletModal}
          onDisconnect={() => {
            if (
              wallet?.mode === "ephemeral" &&
              !window.confirm("This throwaway key exists only in this tab. Disconnecting discards it and everything it holds.")
            ) {
              return;
            }
            setWallet(null);
            setTusdBalance(null);
          }}
        />

        <main>
          <div className="tk-stage" data-zone="night">
            <div className="tk-stage__pin">
              <Card />
              <HeroSection latestFixing={latestFixing} isOracleStale={isOracleStale} day={today} />
              <QuotesSection day={today} />
            </div>
            <span className="tk-stage__end" data-stop />
          </div>
          <CalculatorSection
            activeBundle={buyable}
            latestMedian={latestFixing?.fixing.median ?? (today && parseScaledDecimal(today.median))}
            onHedgeThis={handleHedgePrefill}
          />
          <LifecycleSection bundle={buyable} priceOn={priceOn} />
          <MarketSection
            deployments={deployments}
            chainState={chainState}
            bundles={bundles}
            history={history}
            selectedSeriesId={activeBundle?.series.id ?? 0}
            onSelectSeries={(id) => {
              setSelectedSeriesId(id);
              saveSeriesId(id);
            }}
            currentPeriod={currentPeriod}
            latestFixing={latestFixing}
            priceOn={priceOn}
            isOracleStale={isOracleStale}
            wallet={wallet}
            tusdBalance={tusdBalance}
            faucetBusy={faucetBusy}
            prefillSide={prefillSide}
            prefillHours={prefillHours}
            prefillSeq={prefillSeq}
            onOpenWalletModal={openWalletModal}
            onFaucet={handleFaucet}
            onRefresh={refresh}
          />
          <PortfolioSection
            deployments={deployments}
            bundles={bundles}
            history={history}
            wallet={wallet}
            tusdBalance={tusdBalance}
            onOpenWalletModal={openWalletModal}
            onRefresh={refresh}
          />
          <TransparencySection deployments={deployments} dates={dates} days={days} />
          <ClosingDarkSection deployments={deployments} day={today?.date} />
        </main>
      </div>

      {toast && (
        <div className="tk-toast" role="status">
          {toast}
        </div>
      )}

      <WalletModal open={walletModalOpen} onClose={closeWalletModal} onConnected={setWallet} />
    </>
  );
};
