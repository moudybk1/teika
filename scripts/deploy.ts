import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  DEFAULT_FRIENDBOT_URL,
  DEFAULT_PASSPHRASE,
  DEFAULT_RPC_URL,
  MarketContractClient,
  OracleContractClient,
  createStellarContext,
  explorerTxUrl,
  fundWithFriendbot,
  keypairSigner,
  type DeploymentsJson,
} from "@teika/clients";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function parseEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  const out: Record<string, string> = {};
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    out[k] = v;
  }
  return out;
}

function ensureLocalKeys(envPath: string, adminOnly = false): {
  admin: Keypair;
  reporter: Keypair;
  bot: Keypair;
} {
  const existing = parseEnvFile(envPath);
  // Section 8.3: the admin key can stay in the Stellar CLI key store. With ADMIN_IDENTITY=<name>
  // it is read from there for this run and never written to .env.
  const adminIdentity = process.env["ADMIN_IDENTITY"] || existing["ADMIN_IDENTITY"];
  const adminSec = adminIdentity
    ? execFileSync("stellar", ["keys", "secret", adminIdentity], { encoding: "utf8" }).trim()
    : process.env["ADMIN_SECRET"] || existing["ADMIN_SECRET"];
  const reporterSec = process.env["REPORTER_SECRET"] || existing["REPORTER_SECRET"];
  const botSec = process.env["BOT_SECRET"] || existing["BOT_SECRET"];

  // Adding a series needs only the deployed market's admin. Generating keys here would replace
  // .env with ones the contracts do not know.
  if (adminOnly) {
    if (!adminSec) throw new Error("ADMIN_SECRET or ADMIN_IDENTITY is required for --series-only.");
    const key = Keypair.fromSecret(adminSec);
    return { admin: key, reporter: key, bot: key };
  }

  const admin = adminSec ? Keypair.fromSecret(adminSec) : Keypair.random();
  const reporter = reporterSec ? Keypair.fromSecret(reporterSec) : Keypair.random();
  const bot = botSec ? Keypair.fromSecret(botSec) : Keypair.random();

  if (!adminSec || !reporterSec || !botSec) {
    const envBody = [
      `STELLAR_RPC_URL=${process.env["STELLAR_RPC_URL"] || existing["STELLAR_RPC_URL"] || DEFAULT_RPC_URL}`,
      `STELLAR_NETWORK_PASSPHRASE=${process.env["STELLAR_NETWORK_PASSPHRASE"] || existing["STELLAR_NETWORK_PASSPHRASE"] || DEFAULT_PASSPHRASE}`,
      `INDEX_CSV_URL=${process.env["INDEX_CSV_URL"] || existing["INDEX_CSV_URL"] || "https://gpurentalprices.com/gpu-prices.csv"}`,
      adminIdentity ? `ADMIN_IDENTITY=${adminIdentity}` : `ADMIN_SECRET=${admin.secret()}`,
      `REPORTER_SECRET=${reporter.secret()}`,
      `BOT_SECRET=${bot.secret()}`,
      "",
    ].join("\n");
    fs.writeFileSync(envPath, envBody, { mode: 0o600 });
    console.log("Generated local testnet keys in gitignored .env (admin, reporter, bot).");
  }

  return { admin, reporter, bot };
}

async function sendOp(
  server: rpc.Server,
  networkPassphrase: string,
  signer: Keypair,
  op: xdr.Operation,
): Promise<{ txHash: string; retval: unknown }> {
  const account = await server.getAccount(signer.publicKey());
  const rawTx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(op)
    .setTimeout(60)
    .build();

  const sim = await server.simulateTransaction(rawTx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Simulation failed: ${sim.error}`);
  }
  const prepared = rpc.assembleTransaction(rawTx, sim).build();
  prepared.sign(signer);
  const res = await server.sendTransaction(prepared);
  if (res.status === "ERROR") {
    throw new Error(`sendTransaction failed: ${JSON.stringify(res.errorResult)}`);
  }
  for (let i = 0; i < 45; i++) {
    const tx = await server.getTransaction(res.hash);
    if (tx.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        txHash: res.hash,
        retval: tx.returnValue ? scValToNative(tx.returnValue) : undefined,
      };
    }
    if (tx.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Transaction ${res.hash} failed: ${JSON.stringify(tx.resultXdr)}`);
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
  throw new Error(`Timed out waiting for transaction ${res.hash}`);
}

async function uploadWasm(
  server: rpc.Server,
  networkPassphrase: string,
  admin: Keypair,
  wasmPath: string,
): Promise<{ hashHex: string; hashBytes: Buffer; txHash: string }> {
  const wasm = fs.readFileSync(wasmPath);
  const hashBytes = crypto.createHash("sha256").update(wasm).digest();
  const hashHex = hashBytes.toString("hex");
  const op = Operation.uploadContractWasm({ wasm });
  const { txHash } = await sendOp(server, networkPassphrase, admin, op);
  return { hashHex, hashBytes, txHash };
}

async function deployContract(
  server: rpc.Server,
  networkPassphrase: string,
  admin: Keypair,
  wasmHash: Buffer,
  constructorArgs: xdr.ScVal[],
): Promise<{ contractId: string; txHash: string }> {
  const salt = crypto.randomBytes(32);
  const op = Operation.createCustomContract({
    address: Address.fromString(admin.publicKey()),
    wasmHash,
    salt,
    constructorArgs,
  });
  const { txHash, retval } = await sendOp(server, networkPassphrase, admin, op);
  return { contractId: String(retval), txHash };
}

type SeriesSpec = {
  label: string;
  first_period_offset_days: number;
  n_periods: number;
  min_periods: number;
};

type SeriesConfig = {
  band: { floor: string; cap: string };
  oracle: {
    period_secs: number;
    min_sources: number;
    min_price: string;
    max_price: string;
    max_move_bps: number;
  };
  series: SeriesSpec[];
};

function readSeriesConfig(): SeriesConfig {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "series.config.json"), "utf8")) as SeriesConfig;
}

/** Creates one series per spec on the market contract, each starting `first_period_offset_days` from today (UTC). */
async function createSeries(
  ctx: ReturnType<typeof createStellarContext>,
  passphrase: string,
  admin: Keypair,
  contracts: { oracle: string; market: string },
  band: SeriesConfig["band"],
  specs: SeriesSpec[],
  onCreated: (entry: DeploymentsJson["series"][number]) => void,
): Promise<void> {
  const marketClient = new MarketContractClient(ctx, contracts.market);
  const currPeriod = await new OracleContractClient(ctx, contracts.oracle).currentPeriod();
  const adminSign = keypairSigner(admin, passphrase);

  for (const spec of specs) {
    const firstPeriod = currPeriod + spec.first_period_offset_days;
    const res = await marketClient.createSeries(admin.publicKey(), adminSign, {
      oracle: contracts.oracle,
      floor: BigInt(band.floor),
      cap: BigInt(band.cap),
      firstPeriod,
      nPeriods: spec.n_periods,
      minPeriods: spec.min_periods,
    });
    onCreated({
      id: res.result,
      label: spec.label,
      floor: band.floor,
      cap: band.cap,
      first_period: firstPeriod,
      n_periods: spec.n_periods,
      min_periods: spec.min_periods,
      create_tx: res.txHash,
    });
    console.log(`  Series #${res.result} "${spec.label}" created: ${explorerTxUrl(res.txHash)}`);
  }
}

/**
 * `npm run deploy -- --series-only`: adds the series.config.json entries that deployments.json does
 * not list yet (matched by label) to the contracts that are already deployed. Nothing is redeployed.
 */
async function addSeries(ctx: ReturnType<typeof createStellarContext>, passphrase: string): Promise<void> {
  const depPath = path.join(ROOT, "deployments.json");
  const dep = JSON.parse(fs.readFileSync(depPath, "utf8")) as DeploymentsJson;
  const cfg = readSeriesConfig();
  const missing = cfg.series.filter((spec) => !dep.series.some((d) => d.label === spec.label));
  if (missing.length === 0) {
    console.log("Every series in series.config.json is already in deployments.json; nothing to create.");
    return;
  }
  const { admin } = ensureLocalKeys(path.join(ROOT, ".env"), true);
  await createSeries(ctx, passphrase, admin, dep.contracts, cfg.band, missing, (entry) => {
    dep.series.push(entry);
    // Written after every series, so a later failure keeps the ones that already exist on-chain.
    fs.writeFileSync(depPath, JSON.stringify(dep, null, 2) + "\n");
  });
  execSync("node apps/web/scripts/sync-data.mjs", { cwd: ROOT, stdio: "inherit" });
}

async function main() {
  const rpcUrl = process.env["STELLAR_RPC_URL"] || DEFAULT_RPC_URL;
  const passphrase = process.env["STELLAR_NETWORK_PASSPHRASE"] || DEFAULT_PASSPHRASE;
  const friendbotUrl = process.env["STELLAR_FRIENDBOT_URL"] || DEFAULT_FRIENDBOT_URL;
  const ctx = createStellarContext(rpcUrl, passphrase);

  if (process.argv.includes("--series-only")) {
    await addSeries(ctx, passphrase);
    return;
  }

  const wasmDir = path.join(ROOT, "target", "wasm32v1-none", "release");
  const tusdWasmPath = path.join(wasmDir, "teika_tusd.wasm");
  const oracleWasmPath = path.join(wasmDir, "teika_oracle.wasm");
  const marketWasmPath = path.join(wasmDir, "teika_market.wasm");

  if (
    process.argv.includes("--skip-build") &&
    fs.existsSync(tusdWasmPath) &&
    fs.existsSync(oracleWasmPath) &&
    fs.existsSync(marketWasmPath)
  ) {
    console.log("1/6 Using existing compiled Wasm binaries (--skip-build)...");
  } else {
    console.log("1/6 Building Soroban contracts (`stellar contract build`)...");
    execSync("stellar contract build", {
      cwd: ROOT,
      stdio: "inherit",
      env: {
        ...process.env,
        PATH: `${process.env["HOME"]}/.cargo/bin:/opt/homebrew/bin:${process.env["PATH"] ?? ""}`,
      },
    });
  }

  const envPath = path.join(ROOT, ".env");
  const { admin, reporter, bot } = ensureLocalKeys(envPath);

  console.log("2/6 Funding admin, reporter, and bot via Friendbot...");
  await Promise.all([
    fundWithFriendbot(admin.publicKey(), friendbotUrl),
    fundWithFriendbot(reporter.publicKey(), friendbotUrl),
    fundWithFriendbot(bot.publicKey(), friendbotUrl),
  ]);

  console.log("3/6 Uploading contract Wasm binaries...");
  const tusdWasm = await uploadWasm(ctx.server, passphrase, admin, tusdWasmPath);
  const oracleWasm = await uploadWasm(ctx.server, passphrase, admin, oracleWasmPath);
  const marketWasm = await uploadWasm(ctx.server, passphrase, admin, marketWasmPath);

  const seriesCfg = readSeriesConfig();

  console.log("4/6 Deploying tusd, oracle, and market contracts...");
  const tusdDep = await deployContract(ctx.server, passphrase, admin, tusdWasm.hashBytes, []);
  const oracleDep = await deployContract(ctx.server, passphrase, admin, oracleWasm.hashBytes, [
    new Address(admin.publicKey()).toScVal(),
    new Address(reporter.publicKey()).toScVal(),
    nativeToScVal(BigInt(seriesCfg.oracle.period_secs), { type: "u64" }),
    nativeToScVal(seriesCfg.oracle.min_sources, { type: "u32" }),
    nativeToScVal(BigInt(seriesCfg.oracle.min_price), { type: "i128" }),
    nativeToScVal(BigInt(seriesCfg.oracle.max_price), { type: "i128" }),
    nativeToScVal(seriesCfg.oracle.max_move_bps, { type: "u32" }),
  ]);
  const marketDep = await deployContract(ctx.server, passphrase, admin, marketWasm.hashBytes, [
    new Address(admin.publicKey()).toScVal(),
    new Address(tusdDep.contractId).toScVal(),
  ]);

  console.log(`  tusd:   ${tusdDep.contractId} (${explorerTxUrl(tusdDep.txHash)})`);
  console.log(`  oracle: ${oracleDep.contractId} (${explorerTxUrl(oracleDep.txHash)})`);
  console.log(`  market: ${marketDep.contractId} (${explorerTxUrl(marketDep.txHash)})`);

  console.log("5/6 Creating live series on market contract...");
  const deployedSeries: DeploymentsJson["series"] = [];
  await createSeries(
    ctx,
    passphrase,
    admin,
    { oracle: oracleDep.contractId, market: marketDep.contractId },
    seriesCfg.band,
    seriesCfg.series,
    (entry) => deployedSeries.push(entry),
  );

  console.log("6/6 Writing deployments.json and syncing web public assets...");
  const prevDeployments = fs.existsSync(path.join(ROOT, "deployments.json"))
    ? (JSON.parse(fs.readFileSync(path.join(ROOT, "deployments.json"), "utf8")) as Partial<DeploymentsJson>)
    : {};

  const out: DeploymentsJson = {
    network: "testnet",
    rpc_url: rpcUrl,
    network_passphrase: passphrase,
    contracts: {
      oracle: oracleDep.contractId,
      market: marketDep.contractId,
      tusd: tusdDep.contractId,
    },
    wasm: {
      oracle: oracleWasm.hashHex,
      market: marketWasm.hashHex,
      tusd: tusdWasm.hashHex,
    },
    series: deployedSeries,
    accounts: {
      admin: admin.publicKey(),
      reporter: reporter.publicKey(),
      bot: bot.publicKey(),
    },
    ...(prevDeployments.demo_sample ? { demo_sample: prevDeployments.demo_sample } : {}),
  };

  fs.writeFileSync(path.join(ROOT, "deployments.json"), JSON.stringify(out, null, 2) + "\n");
  execSync("node apps/web/scripts/sync-data.mjs", { cwd: ROOT, stdio: "inherit" });
  // Spec 8.4 step 6: regenerate the contract interface the TypeScript clients are checked against.
  execSync("node --experimental-strip-types scripts/gen-interface.ts", { cwd: ROOT, stdio: "inherit" });
  console.log("Deployment complete.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
