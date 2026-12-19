import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_PASSPHRASE,
  DEFAULT_RPC_URL,
  OracleContractClient,
  createStellarContext,
} from "@teika/clients";
import { computeDailyIndex, formatScaledToUsd, periodFromDate } from "@teika/index";
import { ROOT, loadDeployments, loadLocalEnv } from "./env.ts";

async function main() {
  loadLocalEnv();
  const dateArg = process.argv[2];
  if (!dateArg || !/^\d{4}-\d{2}-\d{2}$/.test(dateArg)) {
    console.error("Usage: npm run verify <YYYY-MM-DD>");
    process.exit(1);
  }

  const rawPath = path.join(ROOT, "data", "raw", `${dateArg}.csv`);
  if (!fs.existsSync(rawPath)) {
    throw new Error(`Snapshot file not found: ${rawPath}`);
  }

  const deployments = loadDeployments();
  const rpcUrl = process.env["STELLAR_RPC_URL"] || deployments.rpc_url || DEFAULT_RPC_URL;
  const passphrase =
    process.env["STELLAR_NETWORK_PASSPHRASE"] || deployments.network_passphrase || DEFAULT_PASSPHRASE;
  const ctx = createStellarContext(rpcUrl, passphrase);
  const oracle = new OracleContractClient(ctx, deployments.contracts.oracle);

  const rawBytes = fs.readFileSync(rawPath);
  const recomputed = await computeDailyIndex(rawBytes, { dateOverride: dateArg });
  const period = periodFromDate(dateArg);
  const onChain = await oracle.get(period);

  if (!onChain) {
    throw new Error(`No on-chain fixing found on oracle ${deployments.contracts.oracle} for period ${period} (${dateArg}).`);
  }

  const onChainMedianUsd = formatScaledToUsd(onChain.median, 7);
  const medianMatch = recomputed.medianScaled === onChain.median;
  const hashMatch = recomputed.sha256.toLowerCase() === onChain.evidenceHex.toLowerCase();
  const sourcesMatch = recomputed.providers.length === onChain.sources;

  console.log(`=== Teika Daily Fixing Verification (${dateArg} · period ${period}) ===`);
  console.log(`Oracle Contract   : ${deployments.contracts.oracle}`);
  console.log(`Raw CSV File      : data/raw/${dateArg}.csv`);
  console.log(`Recomputed Median : $${recomputed.medianUsd} (${recomputed.providers.length} providers)`);
  console.log(`On-Chain Median   : $${onChainMedianUsd} (${onChain.sources} sources)`);
  console.log(`Local SHA-256     : ${recomputed.sha256}`);
  console.log(`On-Chain Evidence : ${onChain.evidenceHex}`);
  console.log(`Median Match      : ${medianMatch ? "MATCH" : "MISMATCH"}`);
  console.log(`Evidence Match    : ${hashMatch ? "MATCH" : "MISMATCH"}`);
  console.log(`Source Count Match: ${sourcesMatch ? "MATCH" : "MISMATCH"}`);

  if (!medianMatch || !hashMatch || !sourcesMatch) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
