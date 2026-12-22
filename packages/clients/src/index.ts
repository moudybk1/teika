import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  type Transaction,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { hexToBytes32 } from "@teika/index";
import { CONTRACT_INTERFACE } from "./interface.generated.js";

export const DEFAULT_RPC_URL = "https://soroban-testnet.stellar.org";
export const DEFAULT_HORIZON_URL = "https://horizon-testnet.stellar.org";
export const DEFAULT_FRIENDBOT_URL = "https://friendbot.stellar.org";
export const DEFAULT_PASSPHRASE: string = Networks.TESTNET;

export type SideName = "UP" | "DOWN";

export interface DeploymentsJson {
  network: string;
  rpc_url: string;
  network_passphrase: string;
  contracts: {
    oracle: string;
    market: string;
    tusd: string;
  };
  wasm: {
    oracle: string;
    market: string;
    tusd: string;
  };
  series: Array<{
    id: number;
    label: string;
    floor: string;
    cap: string;
    first_period: number;
    n_periods: number;
    min_periods: number;
    create_tx: string;
    settle_tx?: string;
  }>;
  accounts: {
    admin: string;
    reporter: string;
    bot: string;
  };
  demo_sample?: {
    series_id: number;
    settle_tx: string;
    average_usd: string;
  };
}

export interface OracleFixing {
  median: bigint;
  sources: number;
  evidenceHex: string;
  reportedAt: number;
}

export interface OracleConfig {
  admin: string;
  reporter: string;
  periodSecs: number;
  minSources: number;
  minPrice: bigint;
  maxPrice: bigint;
  maxMoveBps: number;
}

export interface MarketSeries {
  id: number;
  oracle: string;
  floor: bigint;
  cap: bigint;
  firstPeriod: number;
  nPeriods: number;
  minPeriods: number;
  status: "Open" | "Settled";
  pairs: bigint;
  payoutUp: bigint;
  average: bigint;
  periodsUsed: number;
}

export interface MarketOffer {
  id: number;
  series: number;
  owner: string;
  side: SideName;
  price: bigint;
  amount: bigint;
}

export type SignTransactionFn = (
  xdrString: string,
  opts?: { networkPassphrase?: string },
) => Promise<string>;

export interface StellarContext {
  server: rpc.Server;
  networkPassphrase: string;
  rpcUrl: string;
}

export function createStellarContext(
  rpcUrl = DEFAULT_RPC_URL,
  networkPassphrase: string = DEFAULT_PASSPHRASE,
): StellarContext {
  return {
    server: new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") }),
    networkPassphrase,
    rpcUrl,
  };
}

export function keypairSigner(kp: Keypair, networkPassphrase: string = DEFAULT_PASSPHRASE): SignTransactionFn {
  return async (xdrString: string) => {
    const tx = TransactionBuilder.fromXDR(xdrString, networkPassphrase);
    tx.sign(kp);
    return tx.toXDR();
  };
}

export function explorerTxUrl(txHash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
}

export function explorerContractUrl(contractId: string): string {
  return `https://stellar.expert/explorer/testnet/contract/${contractId}`;
}

export async function fundWithFriendbot(
  publicKey: string,
  friendbotUrl = DEFAULT_FRIENDBOT_URL,
): Promise<void> {
  const url = `${friendbotUrl.replace(/\/$/, "")}/?addr=${encodeURIComponent(publicKey)}`;
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        return;
      }
      const txt = await res.text();
      if (txt.includes("createAccountAlreadyExist")) {
        return;
      }
      lastError = new Error(`Friendbot returned HTTP ${res.status}: ${txt}`);
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

const ORACLE_ERROR_MESSAGES: Record<number, string> = {
  1: "NotReporter: Only the registered reporter address may submit daily prices.",
  2: "WrongPeriod: Report period does not match the current ledger period.",
  3: "AlreadyReported: A fixing is already stored for this period.",
  4: "TooFewSources: Fewer valid H100 sources than required minimum.",
  5: "TooManyInputs: More than 64 price entries submitted.",
  6: "MoveTooLarge: Median moved more than the allowed daily guard.",
  7: "NotAdmin: Only the oracle admin may rotate the reporter.",
};

const MARKET_ERROR_MESSAGES: Record<number, string> = {
  1: "NotAdmin: Only the market admin may create series.",
  2: "BadSeries: Series does not exist or parameters are invalid.",
  3: "BadAmount: Amount or price must be greater than zero.",
  4: "Insufficient: Balance or offer amount is lower than requested.",
  5: "NotOpen: Series is already settled.",
  6: "NotReady: Settlement conditions (last fixing or 3 grace periods) are not met yet.",
  7: "AlreadySettled: Series has already been settled.",
  8: "NotSettled: Coupons can only be redeemed after settlement.",
  9: "BadOffer: Offer no longer exists or was already filled.",
  10: "NotOwner: You do not own this offer.",
  11: "PriceTooHigh: This offer changed or exceeds your maximum price.",
  12: "BoardFull: This series' board has 50 offers, or you already have 5 open offers on it.",
};

export function decodeContractError(raw: string, contractType: "oracle" | "market" | "tusd" = "market"): string {
  const match = raw.match(/Error\(Contract,\s*#(\d+)\)/);
  if (match && match[1]) {
    const code = Number(match[1]);
    if (contractType === "oracle" && ORACLE_ERROR_MESSAGES[code]) {
      return ORACLE_ERROR_MESSAGES[code]!;
    }
    if (contractType === "market" && MARKET_ERROR_MESSAGES[code]) {
      return MARKET_ERROR_MESSAGES[code]!;
    }
  }
  if (raw.includes("Archived") || raw.includes("restore")) {
    return "This balance needs restoring. Try the action again: it restores the entry first, then continues.";
  }
  if (raw.includes("txBadSeq")) {
    return "Account sequence changed; please retry.";
  }
  // TUSD panics instead of returning a code, and the market calls it to move the dollars.
  if (raw.includes("Error(WasmVm, InvalidAction)")) {
    return "The contract refused this, usually because the wallet holds less TUSD than it needs.";
  }
  return raw;
}

function toBigInt(v: unknown): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number") return BigInt(v);
  if (typeof v === "string") return BigInt(v);
  throw new Error(`Expected integer value, got ${typeof v}`);
}

function bytesToHex(bytes: unknown): string {
  if (bytes instanceof Uint8Array) {
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  if (Array.isArray(bytes)) {
    return bytes.map((b) => Number(b).toString(16).padStart(2, "0")).join("");
  }
  return String(bytes);
}

function sideToScVal(side: SideName): xdr.ScVal {
  return xdr.ScVal.scvU32(side === "UP" ? 0 : 1);
}

/**
 * The clients below are written by hand; the interface they must match is generated from the
 * deployed Wasm (scripts/gen-interface.ts). A call that no longer matches fails here, before
 * anything is simulated or signed.
 */
function assertMatchesContract(contractType: string, method: string, args: xdr.ScVal[]): void {
  const params = CONTRACT_INTERFACE[contractType]?.[method];
  if (!params || params.length !== args.length) {
    throw new Error(
      `Client is out of date: ${contractType}.${method}(${params ? params.join(", ") : "no such function"}) ` +
        `was called with ${args.length} argument(s). Run \`npm run deploy\` to regenerate.`,
    );
  }
}

export class ContractReadError extends Error {
  raw: string;
  constructor(message: string, raw: string) {
    super(message);
    this.raw = raw;
  }
}

export async function simulateRead<T>(
  ctx: StellarContext,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  sourcePublicKey?: string,
  contractType: "oracle" | "market" | "tusd" = "market",
): Promise<T> {
  assertMatchesContract(contractType, method, args);
  const contract = new Contract(contractId);
  // Any valid funded G-address works for read-only simulation; fall back to dummy G if omitted
  const sourceKey =
    sourcePublicKey ?? Keypair.random().publicKey();
  let sequence = "0";
  if (sourcePublicKey) {
    try {
      const acct = await ctx.server.getAccount(sourcePublicKey);
      sequence = acct.sequenceNumber();
    } catch {
      sequence = "0";
    }
  }
  const account = {
    accountId: () => sourceKey,
    sequenceNumber: () => sequence,
    incrementSequenceNumber: () => {},
  };

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: ctx.networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await ctx.server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new ContractReadError(decodeContractError(sim.error, contractType), sim.error);
  }
  if (!sim.result) {
    return undefined as T;
  }
  return scValToNative(sim.result.retval) as T;
}

export interface InvokeResult<T> {
  txHash: string;
  result: T;
}

async function signSendWait<T>(
  ctx: StellarContext,
  tx: Transaction,
  signTransaction: SignTransactionFn,
  contractType: "oracle" | "market" | "tusd",
): Promise<InvokeResult<T>> {
  const signedXdr = await signTransaction(tx.toXDR(), {
    networkPassphrase: ctx.networkPassphrase,
  });
  const signedTx = TransactionBuilder.fromXDR(signedXdr, ctx.networkPassphrase);
  let sendRes = await ctx.server.sendTransaction(signedTx);
  // TRY_AGAIN_LATER means the node did not queue it. The same signed transaction can be resent.
  for (let i = 0; i < 3 && sendRes.status === "TRY_AGAIN_LATER"; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    sendRes = await ctx.server.sendTransaction(signedTx);
  }
  if (sendRes.status === "TRY_AGAIN_LATER") {
    throw new Error("The network is busy and did not accept the transaction. Try again.");
  }

  if (sendRes.status === "ERROR") {
    const rawErr = JSON.stringify(sendRes.errorResult ?? sendRes);
    throw new ContractReadError(decodeContractError(rawErr, contractType), rawErr);
  }

  const txHash = sendRes.hash;
  for (let i = 0; i < 45; i++) {
    // One failed poll says nothing about the transaction, which may still land: keep polling.
    const txRes = await ctx.server.getTransaction(txHash).catch(() => null);
    if (txRes?.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      const retval = txRes.returnValue ? scValToNative(txRes.returnValue) : undefined;
      return { txHash, result: retval as T };
    }
    if (txRes?.status === rpc.Api.GetTransactionStatus.FAILED) {
      // The result XDR carries no contract error code, so there is nothing to decode.
      throw new ContractReadError(
        "The transaction passed its check but failed on-chain, usually because the same offer or balance changed first. Try again.",
        JSON.stringify(txRes.resultXdr ?? txRes),
      );
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
  throw new Error(`Timed out waiting for transaction ${txHash}`);
}

/** The SDK reports every failed read as "Account not found", an unreachable RPC included. */
async function loadAccount(ctx: StellarContext, publicKey: string) {
  try {
    return await ctx.server.getAccount(publicKey);
  } catch (err) {
    await ctx.server.getHealth().catch(() => {
      throw new Error("Stellar testnet did not answer. Check your connection and try again.");
    });
    throw err;
  }
}

export async function invokeAndWait<T>(
  ctx: StellarContext,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  sourcePublicKey: string,
  signTransaction: SignTransactionFn,
  contractType: "oracle" | "market" | "tusd" = "market",
): Promise<InvokeResult<T>> {
  assertMatchesContract(contractType, method, args);
  const contract = new Contract(contractId);

  // At most one restore, then the call itself.
  for (let attempt = 0; ; attempt++) {
    const account = await loadAccount(ctx, sourcePublicKey);
    const rawTx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: ctx.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(60)
      .build();

    const sim = await ctx.server.simulateTransaction(rawTx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new ContractReadError(decodeContractError(sim.error, contractType), sim.error);
    }

    // An entry this call needs has expired from the ledger. Restore it first (one extra
    // signature), then run the call again. Not exercised on testnet: entries live for months.
    if (attempt === 0 && rpc.Api.isSimulationRestore(sim)) {
      // build() above already advanced `account`'s sequence, so the restore needs a fresh one.
      const restoreTx = new TransactionBuilder(await loadAccount(ctx, sourcePublicKey), {
        fee: (Number(BASE_FEE) + Number(sim.restorePreamble.minResourceFee)).toString(),
        networkPassphrase: ctx.networkPassphrase,
      })
        .setSorobanData(sim.restorePreamble.transactionData.build())
        .addOperation(Operation.restoreFootprint({}))
        .setTimeout(60)
        .build();
      await signSendWait(ctx, restoreTx, signTransaction, contractType);
      continue;
    }

    return signSendWait<T>(ctx, rpc.assembleTransaction(rawTx, sim).build(), signTransaction, contractType);
  }
}

export class OracleContractClient {
  ctx: StellarContext;
  contractId: string;

  constructor(ctx: StellarContext, contractId: string) {
    this.ctx = ctx;
    this.contractId = contractId;
  }

  async currentPeriod(): Promise<number> {
    const res = await simulateRead<number>(
      this.ctx,
      this.contractId,
      "current_period",
      [],
      undefined,
      "oracle",
    );
    return Number(res);
  }

  async config(): Promise<OracleConfig> {
    const raw = await simulateRead<Record<string, unknown>>(
      this.ctx,
      this.contractId,
      "config",
      [],
      undefined,
      "oracle",
    );
    return {
      admin: String(raw["admin"]),
      reporter: String(raw["reporter"]),
      periodSecs: Number(raw["period_secs"]),
      minSources: Number(raw["min_sources"]),
      minPrice: toBigInt(raw["min_price"]),
      maxPrice: toBigInt(raw["max_price"]),
      maxMoveBps: Number(raw["max_move_bps"]),
    };
  }

  async get(period: number): Promise<OracleFixing | null> {
    const raw = await simulateRead<Record<string, unknown> | null | undefined>(
      this.ctx,
      this.contractId,
      "get",
      [nativeToScVal(period, { type: "u32" })],
      undefined,
      "oracle",
    );
    if (!raw) return null;
    return {
      median: toBigInt(raw["median"]),
      sources: Number(raw["sources"]),
      evidenceHex: bytesToHex(raw["evidence"]),
      reportedAt: Number(raw["reported_at"]),
    };
  }

  async latest(): Promise<{ period: number; fixing: OracleFixing } | null> {
    const raw = await simulateRead<[number, Record<string, unknown>] | null | undefined>(
      this.ctx,
      this.contractId,
      "latest",
      [],
      undefined,
      "oracle",
    );
    if (!raw) return null;
    return {
      period: Number(raw[0]),
      fixing: {
        median: toBigInt(raw[1]["median"]),
        sources: Number(raw[1]["sources"]),
        evidenceHex: bytesToHex(raw[1]["evidence"]),
        reportedAt: Number(raw[1]["reported_at"]),
      },
    };
  }

  async report(
    reporterPublicKey: string,
    sign: SignTransactionFn,
    period: number,
    pricesScaled: readonly bigint[],
    evidenceSha256Hex: string,
  ): Promise<InvokeResult<OracleFixing>> {
    const evBytes = hexToBytes32(evidenceSha256Hex);
    const pricesScVal = xdr.ScVal.scvVec(
      pricesScaled.map((p) => nativeToScVal(p, { type: "i128" })),
    );
    const res = await invokeAndWait<Record<string, unknown>>(
      this.ctx,
      this.contractId,
      "report",
      [
        new Address(reporterPublicKey).toScVal(),
        nativeToScVal(period, { type: "u32" }),
        pricesScVal,
        xdr.ScVal.scvBytes(evBytes),
      ],
      reporterPublicKey,
      sign,
      "oracle",
    );
    return {
      txHash: res.txHash,
      result: {
        median: toBigInt(res.result["median"]),
        sources: Number(res.result["sources"]),
        evidenceHex: bytesToHex(res.result["evidence"]),
        reportedAt: Number(res.result["reported_at"]),
      },
    };
  }
}

export class TusdContractClient {
  ctx: StellarContext;
  contractId: string;

  constructor(ctx: StellarContext, contractId: string) {
    this.ctx = ctx;
    this.contractId = contractId;
  }

  async balance(account: string): Promise<bigint> {
    const raw = await simulateRead<bigint | number | string>(
      this.ctx,
      this.contractId,
      "balance",
      [new Address(account).toScVal()],
      undefined,
      "tusd",
    );
    return toBigInt(raw ?? 0);
  }

  async faucet(
    toPublicKey: string,
    sign: SignTransactionFn,
  ): Promise<InvokeResult<bigint>> {
    const res = await invokeAndWait<bigint | number | string>(
      this.ctx,
      this.contractId,
      "faucet",
      [new Address(toPublicKey).toScVal()],
      toPublicKey,
      sign,
      "tusd",
    );
    return { txHash: res.txHash, result: toBigInt(res.result ?? 0) };
  }

  async transfer(
    fromPublicKey: string,
    sign: SignTransactionFn,
    toPublicKey: string,
    amountScaled: bigint,
  ): Promise<InvokeResult<void>> {
    return invokeAndWait<void>(
      this.ctx,
      this.contractId,
      "transfer",
      [
        new Address(fromPublicKey).toScVal(),
        new Address(toPublicKey).toScVal(),
        nativeToScVal(amountScaled, { type: "i128" }),
      ],
      fromPublicKey,
      sign,
      "tusd",
    );
  }
}

function parseSeries(id: number, raw: Record<string, unknown>): MarketSeries {
  const statusRaw = raw["status"];
  const isSettled =
    statusRaw === 1 ||
    statusRaw === "Settled" ||
    (Array.isArray(statusRaw) && statusRaw[0] === "Settled");
  return {
    id,
    oracle: String(raw["oracle"]),
    floor: toBigInt(raw["floor"]),
    cap: toBigInt(raw["cap"]),
    firstPeriod: Number(raw["first_period"]),
    nPeriods: Number(raw["n_periods"]),
    minPeriods: Number(raw["min_periods"]),
    status: isSettled ? "Settled" : "Open",
    pairs: toBigInt(raw["pairs"]),
    payoutUp: toBigInt(raw["payout_up"]),
    average: toBigInt(raw["average"]),
    periodsUsed: Number(raw["periods_used"]),
  };
}

export class MarketContractClient {
  ctx: StellarContext;
  contractId: string;

  constructor(ctx: StellarContext, contractId: string) {
    this.ctx = ctx;
    this.contractId = contractId;
  }

  async seriesCount(): Promise<number> {
    const res = await simulateRead<number>(
      this.ctx,
      this.contractId,
      "series_count",
      [],
      undefined,
      "market",
    );
    return Number(res ?? 0);
  }

  async series(id: number): Promise<MarketSeries> {
    const raw = await simulateRead<Record<string, unknown>>(
      this.ctx,
      this.contractId,
      "series",
      [nativeToScVal(id, { type: "u32" })],
      undefined,
      "market",
    );
    return parseSeries(id, raw);
  }

  async balance(user: string, seriesId: number, side: SideName): Promise<bigint> {
    const raw = await simulateRead<bigint | number | string>(
      this.ctx,
      this.contractId,
      "balance",
      [
        new Address(user).toScVal(),
        nativeToScVal(seriesId, { type: "u32" }),
        sideToScVal(side),
      ],
      undefined,
      "market",
    );
    return toBigInt(raw ?? 0);
  }

  async offers(seriesId: number): Promise<number[]> {
    const raw = await simulateRead<Array<bigint | number>>(
      this.ctx,
      this.contractId,
      "offers",
      [nativeToScVal(seriesId, { type: "u32" })],
      undefined,
      "market",
    );
    return (raw ?? []).map((n) => Number(n));
  }

  async offer(offerId: number): Promise<MarketOffer | null> {
    const raw = await simulateRead<Record<string, unknown> | null | undefined>(
      this.ctx,
      this.contractId,
      "offer",
      [nativeToScVal(BigInt(offerId), { type: "u64" })],
      undefined,
      "market",
    );
    if (!raw) return null;
    const sideRaw = raw["side"];
    const side: SideName =
      sideRaw === 1 || sideRaw === "Down" || (Array.isArray(sideRaw) && sideRaw[0] === "Down")
        ? "DOWN"
        : "UP";
    return {
      id: offerId,
      series: Number(raw["series"]),
      owner: String(raw["owner"]),
      side,
      price: toBigInt(raw["price"]),
      amount: toBigInt(raw["amount"]),
    };
  }

  async boardOffers(seriesId: number): Promise<MarketOffer[]> {
    const ids = await this.offers(seriesId);
    const items = await Promise.all(ids.map((id) => this.offer(id)));
    return items.filter((x): x is MarketOffer => x !== null && x.amount > 0n);
  }

  async runningAverage(seriesId: number): Promise<{ average: bigint; periodsCounted: number }> {
    const raw = await simulateRead<[bigint | number, number]>(
      this.ctx,
      this.contractId,
      "running_average",
      [nativeToScVal(seriesId, { type: "u32" })],
      undefined,
      "market",
    );
    return {
      average: toBigInt(raw[0] ?? 0),
      periodsCounted: Number(raw[1] ?? 0),
    };
  }

  async createSeries(
    adminPublicKey: string,
    sign: SignTransactionFn,
    params: {
      oracle: string;
      floor: bigint;
      cap: bigint;
      firstPeriod: number;
      nPeriods: number;
      minPeriods: number;
    },
  ): Promise<InvokeResult<number>> {
    const res = await invokeAndWait<number>(
      this.ctx,
      this.contractId,
      "create_series",
      [
        new Address(adminPublicKey).toScVal(),
        new Address(params.oracle).toScVal(),
        nativeToScVal(params.floor, { type: "i128" }),
        nativeToScVal(params.cap, { type: "i128" }),
        nativeToScVal(params.firstPeriod, { type: "u32" }),
        nativeToScVal(params.nPeriods, { type: "u32" }),
        nativeToScVal(params.minPeriods, { type: "u32" }),
      ],
      adminPublicKey,
      sign,
      "market",
    );
    return { txHash: res.txHash, result: Number(res.result) };
  }

  async mint(
    userPublicKey: string,
    sign: SignTransactionFn,
    seriesId: number,
    amountScaled: bigint,
  ): Promise<InvokeResult<void>> {
    return invokeAndWait<void>(
      this.ctx,
      this.contractId,
      "mint",
      [
        new Address(userPublicKey).toScVal(),
        nativeToScVal(seriesId, { type: "u32" }),
        nativeToScVal(amountScaled, { type: "i128" }),
      ],
      userPublicKey,
      sign,
      "market",
    );
  }

  async merge(
    userPublicKey: string,
    sign: SignTransactionFn,
    seriesId: number,
    amountScaled: bigint,
  ): Promise<InvokeResult<void>> {
    return invokeAndWait<void>(
      this.ctx,
      this.contractId,
      "merge",
      [
        new Address(userPublicKey).toScVal(),
        nativeToScVal(seriesId, { type: "u32" }),
        nativeToScVal(amountScaled, { type: "i128" }),
      ],
      userPublicKey,
      sign,
      "market",
    );
  }

  async place(
    userPublicKey: string,
    sign: SignTransactionFn,
    seriesId: number,
    side: SideName,
    priceScaled: bigint,
    amountScaled: bigint,
  ): Promise<InvokeResult<number>> {
    const res = await invokeAndWait<bigint | number>(
      this.ctx,
      this.contractId,
      "place",
      [
        new Address(userPublicKey).toScVal(),
        nativeToScVal(seriesId, { type: "u32" }),
        sideToScVal(side),
        nativeToScVal(priceScaled, { type: "i128" }),
        nativeToScVal(amountScaled, { type: "i128" }),
      ],
      userPublicKey,
      sign,
      "market",
    );
    return { txHash: res.txHash, result: Number(res.result) };
  }

  async take(
    userPublicKey: string,
    sign: SignTransactionFn,
    offerId: number,
    amountScaled: bigint,
    maxPriceScaled: bigint,
  ): Promise<InvokeResult<void>> {
    return invokeAndWait<void>(
      this.ctx,
      this.contractId,
      "take",
      [
        new Address(userPublicKey).toScVal(),
        nativeToScVal(BigInt(offerId), { type: "u64" }),
        nativeToScVal(amountScaled, { type: "i128" }),
        nativeToScVal(maxPriceScaled, { type: "i128" }),
      ],
      userPublicKey,
      sign,
      "market",
    );
  }

  async cancel(
    userPublicKey: string,
    sign: SignTransactionFn,
    offerId: number,
  ): Promise<InvokeResult<void>> {
    return invokeAndWait<void>(
      this.ctx,
      this.contractId,
      "cancel",
      [
        new Address(userPublicKey).toScVal(),
        nativeToScVal(BigInt(offerId), { type: "u64" }),
      ],
      userPublicKey,
      sign,
      "market",
    );
  }

  async settle(
    callerPublicKey: string,
    sign: SignTransactionFn,
    seriesId: number,
  ): Promise<InvokeResult<MarketSeries>> {
    const res = await invokeAndWait<Record<string, unknown>>(
      this.ctx,
      this.contractId,
      "settle",
      [nativeToScVal(seriesId, { type: "u32" })],
      callerPublicKey,
      sign,
      "market",
    );
    return { txHash: res.txHash, result: parseSeries(seriesId, res.result) };
  }

  async redeem(
    userPublicKey: string,
    sign: SignTransactionFn,
    seriesId: number,
  ): Promise<InvokeResult<bigint>> {
    const res = await invokeAndWait<bigint | number | string>(
      this.ctx,
      this.contractId,
      "redeem",
      [
        new Address(userPublicKey).toScVal(),
        nativeToScVal(seriesId, { type: "u32" }),
      ],
      userPublicKey,
      sign,
      "market",
    );
    return { txHash: res.txHash, result: toBigInt(res.result ?? 0) };
  }
}
