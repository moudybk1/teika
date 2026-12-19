import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { Keypair } from "@stellar/stellar-sdk";
import {
  DEFAULT_PASSPHRASE,
  DEFAULT_RPC_URL,
  OracleContractClient,
  createStellarContext,
  explorerTxUrl,
  keypairSigner,
} from "@teika/clients";
import { assertSnapshotDate, computeDailyIndex, dateFromPeriod } from "@teika/index";
import { ROOT, loadDeployments, loadLocalEnv } from "./env.ts";

const DEFAULT_CSV_URL = "https://gpurentalprices.com/gpu-prices.csv";

async function main() {
  loadLocalEnv();
  const deployments = loadDeployments();
  const rpcUrl = process.env["STELLAR_RPC_URL"] || deployments.rpc_url || DEFAULT_RPC_URL;
  const passphrase =
    process.env["STELLAR_NETWORK_PASSPHRASE"] || deployments.network_passphrase || DEFAULT_PASSPHRASE;
  const csvUrl = process.env["INDEX_CSV_URL"] || DEFAULT_CSV_URL;
  const reporterSecret = process.env["REPORTER_SECRET"];
  if (!reporterSecret) {
    throw new Error("REPORTER_SECRET is required to run `npm run report`.");
  }

  const reporterKp = Keypair.fromSecret(reporterSecret);
  const ctx = createStellarContext(rpcUrl, passphrase);
  const oracle = new OracleContractClient(ctx, deployments.contracts.oracle);

  const period = await oracle.currentPeriod();
  const todayDate = dateFromPeriod(period);
  const existing = await oracle.get(period);
  if (existing) {
    console.log(
      `Oracle already has fixing for period ${period} (${todayDate}): median=$${(Number(existing.median) / 1e7).toFixed(7)}, sources=${existing.sources}. Exiting idempotently.`,
    );
    return;
  }

  console.log(`Downloading daily CSV from ${csvUrl} for period ${period} (${todayDate})...`);
  const resp = await fetch(csvUrl);
  if (!resp.ok) {
    throw new Error(`Failed to fetch ${csvUrl}: HTTP ${resp.status}`);
  }
  const rawBuf = new Uint8Array(await resp.arrayBuffer());
  assertSnapshotDate(rawBuf, todayDate);

  // Compute filtered H100 index strictly following Section 6.8 (fails closed on parse error)
  const index = await computeDailyIndex(rawBuf);
  if (index.providers.length < 8) {
    throw new Error(
      `Fewer than 8 valid H100 on-demand providers remained (${index.providers.length}). Aborting without reporting.`,
    );
  }

  const rawDir = path.join(ROOT, "data", "raw");
  const indexDir = path.join(ROOT, "data", "index");
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(indexDir, { recursive: true });

  const rawPath = path.join(rawDir, `${todayDate}.csv`);
  fs.writeFileSync(rawPath, rawBuf);

  console.log(
    `Reporting period ${period} with ${index.providers.length} providers, median $${index.medianUsd}, sha256=${index.sha256}...`,
  );
  const txRes = await oracle.report(
    reporterKp.publicKey(),
    keypairSigner(reporterKp, passphrase),
    period,
    index.pricesScaled,
    index.sha256,
  );

  const record = {
    date: todayDate,
    period,
    sha256: index.sha256,
    snapshot_reference_iso: index.snapshotReferenceIso,
    providers: index.providers.map((p) => ({
      provider: p.provider,
      usd_per_hr: p.usd_per_hr,
      source_url: p.source_url,
      gpu: p.gpu,
      fetched_at: p.fetched_at,
    })),
    median: index.medianUsd,
    report_tx: txRes.txHash,
  };

  const indexPath = path.join(indexDir, `${todayDate}.json`);
  fs.writeFileSync(indexPath, JSON.stringify(record, null, 2) + "\n");

  if (fs.existsSync(path.join(ROOT, "apps", "web", "scripts", "sync-data.mjs"))) {
    execSync("node apps/web/scripts/sync-data.mjs", { cwd: ROOT, stdio: "inherit" });
  }

  // The chart is a convenience for the README. The fixing is already on-chain, so never fail on it.
  try {
    execSync("node --experimental-strip-types scripts/chart.ts", { cwd: ROOT, stdio: "inherit" });
  } catch (err) {
    console.warn(`Index chart was not redrawn: ${(err as Error).message}`);
  }

  console.log(`Reported on-chain: ${explorerTxUrl(txRes.txHash)}`);
  console.log(`Saved raw snapshot: ${rawPath}`);
  console.log(`Saved derived JSON: ${indexPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
