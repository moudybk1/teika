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
  const rawPath = path.join(ROOT, "data", "raw", `${todayDate}.csv`);
  const indexPath = path.join(ROOT, "data", "index", `${todayDate}.json`);
  const existing = await oracle.get(period);
  if (existing && fs.existsSync(rawPath) && fs.existsSync(indexPath)) {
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
  try {
    assertSnapshotDate(rawBuf, todayDate);
  } catch (err) {
    // GitHub starts some evening slots after midnight UTC, when the source still serves yesterday's
    // file (today's comes around 09:10 UTC). Nothing is reported, but nothing is wrong yet either.
    if (new Date().getUTCHours() >= 10) throw err;
    console.warn(`${(err as Error).message} Today's file is not out yet; a later run reports it.`);
    return;
  }

  // Compute filtered H100 index strictly following Section 6.8 (fails closed on parse error)
  const index = await computeDailyIndex(rawBuf);
  if (index.providers.length < 8) {
    throw new Error(
      `Fewer than 8 valid H100 on-demand providers remained (${index.providers.length}). Aborting without reporting.`,
    );
  }

  // The data files are the evidence for a fixing, so they are written only once the fixing is
  // on-chain: a CSV with no fixing would fail the nightly verifier for good.
  const isRecorded = (f: { evidenceHex: string } | null) =>
    f?.evidenceHex.toLowerCase() === index.sha256.toLowerCase();
  let reportTx = "";
  if (existing) {
    // Reported by an earlier run whose files never reached the repo (a rejected push, a timeout).
    // The CSV does not change within a UTC day, so they can still be written from the same bytes.
    if (!isRecorded(existing)) {
      throw new Error(
        `Period ${period} is on-chain with evidence ${existing.evidenceHex}, but today's CSV hashes to ${index.sha256}. Not writing files.`,
      );
    }
    console.log(`Oracle already has the fixing for ${todayDate}; restoring its missing data files.`);
  } else {
    console.log(
      `Reporting period ${period} with ${index.providers.length} providers, median $${index.medianUsd}, sha256=${index.sha256}...`,
    );
    try {
      const txRes = await oracle.report(
        reporterKp.publicKey(),
        keypairSigner(reporterKp, passphrase),
        period,
        index.pricesScaled,
        index.sha256,
      );
      reportTx = txRes.txHash;
    } catch (err) {
      // Waiting for a transaction can fail after it landed. Losing the files then loses the evidence.
      if (!isRecorded(await oracle.get(period).catch(() => null))) throw err;
      console.warn(`Report landed although waiting for it failed: ${(err as Error).message}`);
    }
  }

  fs.mkdirSync(path.dirname(rawPath), { recursive: true });
  fs.mkdirSync(path.dirname(indexPath), { recursive: true });
  fs.writeFileSync(rawPath, rawBuf);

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
    report_tx: reportTx,
  };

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

  if (reportTx) console.log(`Reported on-chain: ${explorerTxUrl(reportTx)}`);
  console.log(`Saved raw snapshot: ${rawPath}`);
  console.log(`Saved derived JSON: ${indexPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
