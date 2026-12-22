import React, { useCallback, useEffect, useState } from "react";
import type { DeploymentsJson, OracleFixing, SideName } from "@teika/clients";
import {
  buildClients,
  fetchLiveProtocolSnapshot,
  fetchMarketHistory,
  fetchStaticDeployments,
  fetchStaticManifestAndDays,
  getSavedSeriesId,
  saveSeriesId,
  type DailyIndexFile,
  type MarketHistory,
  type SeriesBundle,
  type WalletSession,
} from "./lib/stellar";
import { errorText, formatUsd } from "./lib/format";
import { NAV_ITEMS, Navbar } from "./components/Navbar";
import { HeroSection, Water } from "./components/HeroSection";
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

  const refreshChain = useCallback(async (dep: DeploymentsJson, activeWallet: WalletSession | null) => {
    const snap = await fetchLiveProtocolSnapshot(dep);
    setCurrentPeriod(snap.currentPeriod);
    setLatestFixing(snap.latestFixing);
    setBundles(snap.bundles);
    setTusdBalance(activeWallet ? await buildClients(dep).tusd.balance(activeWallet.publicKey) : null);
    // Prices paid and settle transactions come from the market's events; the page does not wait for them.
    fetchMarketHistory(dep)
      .then(setHistory)
      .catch(() => {});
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
    refreshChain(deployments, wallet)
      .then(() => setChainState("ok"))
      .catch(() => setChainState("error"));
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

  const refresh = async () => {
    if (deployments) await refreshChain(deployments, wallet);
  };

  const handleFaucet = async () => {
    if (!deployments || !wallet) {
      setWalletModalOpen(true);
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
  const isOracleStale = Boolean(latestFixing && Date.now() / 1000 - latestFixing.fixing.reportedAt > 30 * 3600);
  const openWalletModal = () => setWalletModalOpen(true);
  const closeWalletModal = useCallback(() => setWalletModalOpen(false), []);

  return (
    <>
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
        <div className="tk-stage">
          <Water />
          <HeroSection latestFixing={latestFixing} isOracleStale={isOracleStale} />
          <CalculatorSection
            activeBundle={activeBundle}
            latestMedian={latestFixing ? latestFixing.fixing.median : null}
            onHedgeThis={handleHedgePrefill}
          />
        </div>
        <LifecycleSection />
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
          isOracleStale={isOracleStale}
          wallet={wallet}
          tusdBalance={tusdBalance}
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
        <ClosingDarkSection deployments={deployments} />
      </main>

      {toast && (
        <div className="tk-toast" role="status">
          {toast}
        </div>
      )}

      <WalletModal open={walletModalOpen} onClose={closeWalletModal} onConnected={setWallet} />
    </>
  );
};
