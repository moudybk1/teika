import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import {
  DEFAULT_FRIENDBOT_URL,
  DEFAULT_PASSPHRASE,
  DEFAULT_RPC_URL,
  MarketContractClient,
  OracleContractClient,
  TusdContractClient,
  createStellarContext,
  explorerTxUrl,
  fundWithFriendbot,
  keypairSigner,
  type DeploymentsJson,
} from "@teika/clients";
import { PRICE_SCALE, formatScaledToUsd } from "@teika/index";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../../..");

function loadLocalEnv(): void {
  const envPath = path.join(ROOT, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    const k = t.slice(0, eq).trim();
    const v = t.slice(eq + 1).trim();
    if (!process.env[k]) process.env[k] = v;
  }
}

/** Keeps the settle transaction in deployments.json, where the web app's Settled list reads it. */
function recordSettleTx(seriesId: number, txHash: string): void {
  const file = path.join(ROOT, "deployments.json");
  const dep = JSON.parse(fs.readFileSync(file, "utf8")) as DeploymentsJson;
  const entry = dep.series.find((s) => s.id === seriesId);
  if (!entry) return;
  entry.settle_tx = txHash;
  fs.writeFileSync(file, JSON.stringify(dep, null, 2) + "\n");
  execSync("node apps/web/scripts/sync-data.mjs", { cwd: ROOT, stdio: "inherit" });
}

function clampBigInt(val: bigint, lo: bigint, hi: bigint): bigint {
  if (val < lo) return lo;
  if (val > hi) return hi;
  return val;
}

async function runCycle(
  botKp: Keypair,
  deployments: DeploymentsJson,
  targetInventoryCoupons: bigint,
  spreadScaled: bigint,
) {
  const rpcUrl = process.env["STELLAR_RPC_URL"] || deployments.rpc_url || DEFAULT_RPC_URL;
  const passphrase =
    process.env["STELLAR_NETWORK_PASSPHRASE"] || deployments.network_passphrase || DEFAULT_PASSPHRASE;
  const ctx = createStellarContext(rpcUrl, passphrase);
  const sign = keypairSigner(botKp, passphrase);

  const tusd = new TusdContractClient(ctx, deployments.contracts.tusd);
  const oracle = new OracleContractClient(ctx, deployments.contracts.oracle);
  const market = new MarketContractClient(ctx, deployments.contracts.market);

  const botAddr = botKp.publicKey();
  const count = await market.seriesCount();
  const latestOracle = await oracle.latest();
  const currentPeriod = await oracle.currentPeriod();

  console.log(`[Teika Market-Maker Bot] Running cycle for ${botAddr} across ${count} series...`);

  const runSeries = async (sid: number) => {
    let series = await market.series(sid);
    const last = series.firstPeriod + series.nPeriods - 1;

    // Settlement is open to anyone. The bot does it as soon as the contract allows: the last
    // day's fixing plus enough days, or three days after the end (same rule as market.settle).
    if (series.status === "Open") {
      const ready =
        ((await oracle.get(last)) !== null &&
          (await market.runningAverage(sid)).periodsCounted >= series.minPeriods) ||
        currentPeriod >= last + 3;
      if (ready) {
        const res = await market.settle(botAddr, sign, sid);
        series = res.result;
        recordSettleTx(sid, res.txHash);
        console.log(`[Teika Market-Maker Bot] Settled series #${sid} (${explorerTxUrl(res.txHash)})`);
      }
    }

    const board = await market.boardOffers(sid);
    const ownOffers = board.filter((o) => o.owner === botAddr);

    // Past its last day a series' payout is decided even before it settles, so a quote there
    // only sells a known result at a markup. Pull the offers and wait for settlement.
    if (series.status === "Settled" || currentPeriod > last) {
      for (const off of ownOffers) {
        const res = await market.cancel(botAddr, sign, off.id);
        console.log(
          `[Teika Market-Maker Bot] Series #${sid} is past its window: cancelled offer #${off.id} (${explorerTxUrl(res.txHash)})`,
        );
      }
      const upBal = await market.balance(botAddr, sid, "UP");
      const downBal = await market.balance(botAddr, sid, "DOWN");
      if (series.status === "Settled" && (upBal > 0n || downBal > 0n)) {
        const res = await market.redeem(botAddr, sign, sid);
        console.log(
          `[Teika Market-Maker Bot] Redeemed $${formatScaledToUsd(res.result, 2)} TUSD on series #${sid} (${explorerTxUrl(res.txHash)})`,
        );
      }
      return;
    }

    // Cancel stale bot offers before quoting fresh spreads
    for (const off of ownOffers) {
      const res = await market.cancel(botAddr, sign, off.id);
      console.log(
        `[Teika Market-Maker Bot] Cancelled stale ${off.side} offer #${off.id} on series #${sid} (${explorerTxUrl(res.txHash)})`,
      );
    }

    let upBal = await market.balance(botAddr, sid, "UP");
    let downBal = await market.balance(botAddr, sid, "DOWN");

    const minHeld = upBal < downBal ? upBal : downBal;
    if (minHeld < targetInventoryCoupons) {
      const needed = targetInventoryCoupons - minHeld;
      const width = series.cap - series.floor;
      const neededTusd = (needed * width) / PRICE_SCALE;
      let tusdBal = await tusd.balance(botAddr);
      while (tusdBal < neededTusd) {
        const fRes = await tusd.faucet(botAddr, sign);
        tusdBal = fRes.result;
        console.log(
          `[Teika Market-Maker Bot] Faucet minted 1,000 TUSD (${explorerTxUrl(fRes.txHash)})`,
        );
      }
      const mRes = await market.mint(botAddr, sign, sid, needed);
      console.log(
        `[Teika Market-Maker Bot] Minted ${formatScaledToUsd(needed, 0)} pairs on series #${sid} (${explorerTxUrl(mRes.txHash)})`,
      );
      upBal = await market.balance(botAddr, sid, "UP");
      downBal = await market.balance(botAddr, sid, "DOWN");
    }

    const { average: runningAvg, periodsCounted } = await market.runningAverage(sid);
    const width = series.cap - series.floor;
    const referencePrice =
      periodsCounted > 0
        ? runningAvg
        : latestOracle
          ? latestOracle.fixing.median
          : series.floor + width / 2n;

    const fairUp = clampBigInt(
      referencePrice - series.floor,
      500_000n,
      width - 500_000n,
    );
    const askUp = clampBigInt(fairUp + spreadScaled, 100_000n, width);
    const askDown = clampBigInt(width - fairUp + spreadScaled, 100_000n, width);

    if (upBal >= PRICE_SCALE) {
      const pUp = await market.place(botAddr, sign, sid, "UP", askUp, upBal);
      console.log(
        `[Teika Market-Maker Bot] Series #${sid} placed ${formatScaledToUsd(upBal, 0)} UP @ $${formatScaledToUsd(askUp, 4)} (offer #${pUp.result}: ${explorerTxUrl(pUp.txHash)})`,
      );
    }
    if (downBal >= PRICE_SCALE) {
      const pDown = await market.place(botAddr, sign, sid, "DOWN", askDown, downBal);
      console.log(
        `[Teika Market-Maker Bot] Series #${sid} placed ${formatScaledToUsd(downBal, 0)} DOWN @ $${formatScaledToUsd(askDown, 4)} (offer #${pDown.result}: ${explorerTxUrl(pDown.txHash)})`,
      );
    }
  };

  let ok = true;
  for (let sid = 0; sid < count; sid++) {
    try {
      await runSeries(sid);
    } catch (err) {
      ok = false;
      console.error(`[Teika Market-Maker Bot] Series #${sid} failed; carrying on with the next one.`, err);
    }
  }
  return ok;
}

async function main() {
  loadLocalEnv();
  const deploymentsPath = path.join(ROOT, "deployments.json");
  if (!fs.existsSync(deploymentsPath)) {
    throw new Error("deployments.json not found. Run `npm run deploy` first.");
  }
  const deployments = JSON.parse(fs.readFileSync(deploymentsPath, "utf8")) as DeploymentsJson;

  const botSecret = process.env["BOT_SECRET"];
  if (!botSecret) {
    throw new Error("BOT_SECRET is required to run `npm run bot`.");
  }
  const botKp = Keypair.fromSecret(botSecret);
  await fundWithFriendbot(
    botKp.publicKey(),
    process.env["STELLAR_FRIENDBOT_URL"] || DEFAULT_FRIENDBOT_URL,
  ).catch(() => {});

  const once = process.argv.includes("--once");
  const intervalMs = Number(process.env["BOT_INTERVAL_MS"] || 180_000);
  const targetInventory = BigInt(process.env["BOT_INVENTORY_COUPONS"] || 250) * PRICE_SCALE;
  const spreadScaled = 300_000n; // $0.03 per Section 4.8

  do {
    const ok = await runCycle(botKp, deployments, targetInventory, spreadScaled);
    if (once) {
      if (!ok) process.exitCode = 1;
      break;
    }
    console.log(`[Teika Market-Maker Bot] Sleeping ${Math.round(intervalMs / 1000)}s...`);
    await new Promise((r) => setTimeout(r, intervalMs));
  } while (!once);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
