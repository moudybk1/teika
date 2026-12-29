import { Keypair, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  StellarWalletsKit,
  WalletNetwork,
  allowAllModules,
  FREIGHTER_ID,
} from "@creit.tech/stellar-wallets-kit";
import {
  DEFAULT_PASSPHRASE,
  DEFAULT_RPC_URL,
  MarketContractClient,
  OracleContractClient,
  TusdContractClient,
  createStellarContext,
  fundWithFriendbot,
  keypairSigner,
  type DeploymentsJson,
  type MarketOffer,
  type MarketSeries,
  type OracleFixing,
  type SideName,
  type SignTransactionFn,
} from "@teika/clients";

export interface DailyIndexFile {
  date: string;
  period: number;
  sha256: string;
  snapshot_reference_iso?: string;
  providers: Array<{
    provider: string;
    usd_per_hr: string;
    source_url: string;
    gpu?: string;
    fetched_at?: string;
  }>;
  median: string;
  report_tx: string;
}

export interface SeriesBundle {
  series: MarketSeries;
  label: string;
  createTx: string;
  settleTx?: string;
  runningAverage: bigint;
  periodsCounted: number;
  /** True once the series' own last period has a fixing: the contract's normal settle condition. */
  hasLastFixing: boolean;
  offers: MarketOffer[];
}

/** Offers worth taking: not the visitor's own, and none dearer than the most a coupon can pay. */
export const forSale = ({ offers, series }: SeriesBundle, me?: string) =>
  offers.filter((o) => o.owner !== me && o.amount > 0n && o.price <= series.cap - series.floor);

export interface WalletSession {
  mode: "kit" | "ephemeral";
  publicKey: string;
  label: string;
  signTransaction: SignTransactionFn;
}

const STORAGE_WALLET_KEY = "teika.selectedWalletId";
const STORAGE_SERIES_KEY = "teika.lastSeriesId";

export function safeReadStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeWriteStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Blocked or private storage is explicitly allowed per Section 6.9
  }
}

export function getSavedSeriesId(): number {
  const raw = safeReadStorage(STORAGE_SERIES_KEY);
  if (!raw) return 0;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function saveSeriesId(id: number): void {
  safeWriteStorage(STORAGE_SERIES_KEY, String(id));
}

export function getSavedWalletPreference(): string | null {
  return safeReadStorage(STORAGE_WALLET_KEY);
}

let kitSingleton: StellarWalletsKit | null = null;

export function getWalletsKit(): StellarWalletsKit {
  if (!kitSingleton) {
    kitSingleton = new StellarWalletsKit({
      network: WalletNetwork.TESTNET,
      selectedWalletId: getSavedWalletPreference() || FREIGHTER_ID,
      modules: allowAllModules(),
    });
  }
  return kitSingleton;
}

export async function connectWithWalletsKit(): Promise<WalletSession> {
  const kit = getWalletsKit();
  return new Promise<WalletSession>((resolve, reject) => {
    kit
      .openModal({
        onWalletSelected: async (option) => {
          try {
            kit.setWallet(option.id);
            safeWriteStorage(STORAGE_WALLET_KEY, option.id);
            const { address } = await kit.getAddress();
            resolve({
              mode: "kit",
              publicKey: address,
              label: option.name,
              signTransaction: async (xdrString, opts) => {
                const signed = await kit.signTransaction(xdrString, {
                  networkPassphrase: opts?.networkPassphrase || DEFAULT_PASSPHRASE,
                  address,
                });
                return signed.signedTxXdr;
              },
            });
          } catch (err) {
            reject(err);
          }
        },
        onClosed: () => {
          reject(new Error("Wallet selection cancelled."));
        },
      })
      .catch(reject);
  });
}

/**
 * In-memory ephemeral testnet signer (never persisted to localStorage per Section 6.9).
 * Funded automatically via Friendbot so testers without browser wallet extensions can sign.
 */
export async function createEphemeralTestnetSession(): Promise<WalletSession> {
  const kp = Keypair.random();
  await fundWithFriendbot(kp.publicKey());
  return {
    mode: "ephemeral",
    publicKey: kp.publicKey(),
    label: "Throwaway testnet key",
    signTransaction: keypairSigner(kp, DEFAULT_PASSPHRASE),
  };
}

/** Static data lives beside the page, so the site also works from a sub-path (GitHub Pages). */
export function dataUrl(path: string): string {
  return `${import.meta.env.BASE_URL}_teika/${path}`;
}

export async function fetchStaticDeployments(): Promise<DeploymentsJson> {
  const res = await fetch(dataUrl("deployments.json"), { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Could not load deployments.json (HTTP ${res.status})`);
  }
  return (await res.json()) as DeploymentsJson;
}

export async function fetchStaticManifestAndDays(): Promise<{
  dates: string[];
  days: Record<string, DailyIndexFile>;
}> {
  const mRes = await fetch(dataUrl("data/manifest.json"), { cache: "no-store" });
  if (!mRes.ok) {
    return { dates: [], days: {} };
  }
  const manifest = (await mRes.json()) as { dates: string[] };
  const days: Record<string, DailyIndexFile> = {};
  await Promise.all(
    manifest.dates.map(async (d) => {
      const dRes = await fetch(dataUrl(`data/index/${d}.json`), { cache: "no-store" });
      if (dRes.ok) {
        days[d] = (await dRes.json()) as DailyIndexFile;
      }
    }),
  );
  return { dates: manifest.dates, days };
}

export function buildClients(deployments: DeploymentsJson) {
  const ctx = createStellarContext(
    deployments.rpc_url || DEFAULT_RPC_URL,
    deployments.network_passphrase || DEFAULT_PASSPHRASE,
  );
  return {
    ctx,
    oracle: new OracleContractClient(ctx, deployments.contracts.oracle),
    market: new MarketContractClient(ctx, deployments.contracts.market),
    tusd: new TusdContractClient(ctx, deployments.contracts.tusd),
  };
}

export async function fetchLiveProtocolSnapshot(deployments: DeploymentsJson): Promise<{
  currentPeriod: number;
  latestFixing: { period: number; fixing: OracleFixing } | null;
  bundles: SeriesBundle[];
}> {
  const { oracle, market } = buildClients(deployments);
  const [currentPeriod, latestFixing, count] = await Promise.all([
    oracle.currentPeriod(),
    oracle.latest(),
    market.seriesCount(),
  ]);

  // All series at once: one after another, seven series kept the market blank for eleven seconds.
  const bundles = await Promise.all(
    Array.from({ length: count }, async (_, i): Promise<SeriesBundle> => {
      const [series, running, offers] = await Promise.all([
        market.series(i),
        market.runningAverage(i),
        market.boardOffers(i),
      ]);
      const lastFixing = await oracle.get(series.firstPeriod + series.nPeriods - 1).catch(() => null);
      const meta = deployments.series.find((s) => s.id === i);
      return {
        series,
        label: meta?.label || `H100 Series #${i}`,
        createTx: meta?.create_tx || "",
        settleTx: meta?.settle_tx,
        runningAverage: running.average,
        periodsCounted: running.periodsCounted,
        hasLastFixing: lastFixing !== null,
        offers,
      };
    }),
  );

  return { currentPeriod, latestFixing, bundles };
}

export interface MarketHistory {
  /** series id -> transaction that settled it */
  settleTx: Record<number, string>;
  /** `${buyer}:${series}:${side}` -> everything that address bought on the board */
  bought: Record<string, { cost: bigint; amount: bigint }>;
}

// ponytail: reads the market's own events, which the RPC keeps for about 7 days and serves
// 10,000 ledgers per call (~13 calls on first load, then only what is new). That covers a weekly
// series; history that must reach further back needs an indexer.
const history: MarketHistory = { settleTx: {}, bought: {} };
const offerMeta = new Map<string, { series: number; side: SideName }>();
let historyCursor: string | undefined;

let historyJob: Promise<MarketHistory> | null = null;

/** Callers that overlap share one walk, so no event is ever counted twice. */
export function fetchMarketHistory(deployments: DeploymentsJson): Promise<MarketHistory> {
  return (historyJob ??= walkMarketEvents(deployments).finally(() => {
    historyJob = null;
  }));
}

async function walkMarketEvents(deployments: DeploymentsJson): Promise<MarketHistory> {
  const { server } = buildClients(deployments).ctx;
  const sym = (name: string) => xdr.ScVal.scvSymbol(name).toXDR("base64");
  const filters = [
    {
      type: "contract" as const,
      contractIds: [deployments.contracts.market],
      topics: [[sym("place"), "**"], [sym("take"), "**"], [sym("settle"), "**"]],
    },
  ];

  for (let page = 0; page < 40; page++) {
    const res = historyCursor
      ? await server.getEvents({ cursor: historyCursor, filters, limit: 200 })
      : await server.getEvents({
          startLedger: (await server.getHealth()).oldestLedger + 2,
          filters,
          limit: 200,
        });

    for (const ev of res.events) {
      const topic = ev.topic.map((t) => scValToNative(t) as unknown);
      const data = scValToNative(ev.value) as Record<string, bigint | number>;
      if (topic[0] === "place") {
        offerMeta.set(String(topic[1]), {
          series: Number(data.series),
          side: Number(data.side) === 0 ? "UP" : "DOWN",
        });
      } else if (topic[0] === "take") {
        const offer = offerMeta.get(String(topic[1]));
        if (!offer) continue; // placed before the RPC's window
        const key = `${String(topic[2])}:${offer.series}:${offer.side}`;
        const prev = history.bought[key] ?? { cost: 0n, amount: 0n };
        const amount = BigInt(data.amount ?? 0);
        history.bought[key] = {
          cost: prev.cost + (amount * BigInt(data.price ?? 0)) / 10_000_000n,
          amount: prev.amount + amount,
        };
      } else if (topic[0] === "settle") {
        history.settleTx[Number(topic[1])] = ev.txHash;
      }
    }

    historyCursor = res.cursor;
    // The cursor's high 32 bits are the ledger the scan stopped at.
    if (Number(BigInt(res.cursor.split("-")[0] ?? "0") >> 32n) >= res.latestLedger - 1) break;
  }
  return { settleTx: { ...history.settleTx }, bought: { ...history.bought } };
}
