import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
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
  type SideName,
} from "@teika/clients";
import { PRICE_SCALE, formatScaledToUsd } from "@teika/index";
import {
  X402_NETWORK,
  X402_PRICE_UNITS,
  createApiServer,
  createDefaultDeps,
} from "../../api/src/server.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../../..");

interface AgentConfig {
  gpu_hours: number;
  side: SideName;
  max_spend_tusd: number;
  api_url?: string;
}

async function main() {
  const deploymentsPath = path.join(ROOT, "deployments.json");
  if (!fs.existsSync(deploymentsPath)) {
    throw new Error("deployments.json not found. Run `npm run deploy` first.");
  }
  const deployments = JSON.parse(fs.readFileSync(deploymentsPath, "utf8")) as DeploymentsJson;
  const cfg = JSON.parse(
    fs.readFileSync(path.join(ROOT, "apps", "agent", "agent.config.json"), "utf8"),
  ) as AgentConfig;
  if (!Number.isInteger(cfg.gpu_hours) || cfg.gpu_hours <= 0) {
    throw new Error(`gpu_hours must be a whole number above zero, got ${cfg.gpu_hours}.`);
  }
  // Checked before anything is paid for.
  if (cfg.side !== "UP" && cfg.side !== "DOWN") {
    throw new Error(`side must be "UP" or "DOWN", got ${JSON.stringify(cfg.side)}.`);
  }
  if (!Number.isFinite(cfg.max_spend_tusd) || cfg.max_spend_tusd <= 0) {
    throw new Error(`max_spend_tusd must be a number above zero, got ${cfg.max_spend_tusd}.`);
  }

  const rpcUrl = process.env["STELLAR_RPC_URL"] || deployments.rpc_url || DEFAULT_RPC_URL;
  const passphrase =
    process.env["STELLAR_NETWORK_PASSPHRASE"] || deployments.network_passphrase || DEFAULT_PASSPHRASE;
  const friendbotUrl = process.env["STELLAR_FRIENDBOT_URL"] || DEFAULT_FRIENDBOT_URL;
  const ctx = createStellarContext(rpcUrl, passphrase);

  // Use external API if reachable, else boot an ephemeral in-process x402 API server
  let baseUrl = (process.env["X402_API_URL"] || cfg.api_url || "").replace(/\/$/, "");
  let localServer: ReturnType<typeof createApiServer> | null = null;
  try {
    const probe = await fetch(`${baseUrl}/health`);
    const health = (await probe.json()) as { oracle_contract?: string };
    // An API left running from an older deployment prices a different oracle: do not use it.
    if (!probe.ok || health.oracle_contract !== deployments.contracts.oracle) {
      throw new Error("no API for this deployment");
    }
  } catch {
    localServer = createApiServer(createDefaultDeps(deployments));
    await new Promise<void>((resolve) => localServer!.listen(0, "127.0.0.1", resolve));
    const { port } = localServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  }

  try {
    const agentKp = process.env["AGENT_SECRET"]
      ? Keypair.fromSecret(process.env["AGENT_SECRET"])
      : Keypair.random();
    const agentAddr = agentKp.publicKey();
    const sign = keypairSigner(agentKp, passphrase);

    console.log(`[Teika Agent] Identity: ${agentAddr}`);
    await fundWithFriendbot(agentAddr, friendbotUrl);

    const tusd = new TusdContractClient(ctx, deployments.contracts.tusd);
    const bal = await tusd.balance(agentAddr);
    if (bal < 50n * PRICE_SCALE) {
      const f = await tusd.faucet(agentAddr, sign);
      console.log(`[Teika Agent] Funded 1,000 TUSD via faucet: ${explorerTxUrl(f.txHash)}`);
    }

    // Steps 1-2: @x402/fetch requests the paid endpoint, reads the HTTP 402 terms, signs a
    // TUSD transfer authorization and retries; the API's facilitator submits it on-chain.
    // Spend controls: pay in TUSD only, never more than 0.01 per call.
    const payer = new x402Client()
      .register(
        X402_NETWORK,
        new ExactStellarScheme(createEd25519Signer(agentKp.secret(), X402_NETWORK), { url: rpcUrl }),
      )
      .setSpendControls({
        allowedAssets: [
          { network: X402_NETWORK, asset: deployments.contracts.tusd, maxAmountPerPayment: X402_PRICE_UNITS },
        ],
      })
      .onBeforePaymentCreation(async ({ selectedRequirements: terms }) => {
        console.log(
          `[Teika Agent] Received 402 terms: ${formatScaledToUsd(BigInt(terms.amount), 4)} TUSD -> ${terms.payTo} (${terms.network})`,
        );
      });
    const indexRes = await wrapFetchWithPayment(fetch, payer)(`${baseUrl}/v1/index/latest`);
    if (!indexRes.ok) {
      throw new Error(`Paid x402 request failed: HTTP ${indexRes.status} ${await indexRes.text()}`);
    }
    const paymentHash = decodePaymentResponseHeader(
      indexRes.headers.get("payment-response") ?? "",
    ).transaction;
    const indexData = (await indexRes.json()) as {
      period: number;
      date: string;
      median_usd: string;
      sources: number;
      evidence_sha256: string;
    };
    console.log(
      `[Teika Agent] x402 Index Received (${indexData.date}): H100 median=$${indexData.median_usd} (${indexData.sources} sources)`,
    );

    // Step 3: Size hedge and take cheapest matching offer on market contract inside spending cap
    const market = new MarketContractClient(ctx, deployments.contracts.market);
    const seriesCount = await market.seriesCount();
    const currentPeriod = await new OracleContractClient(ctx, deployments.contracts.oracle).currentPeriod();
    const targetCoupons = BigInt(cfg.gpu_hours) * PRICE_SCALE;
    const capScaled = BigInt(Math.round(cfg.max_spend_tusd * 1e7));

    let chosenOffer: { id: number; seriesId: number; price: bigint; amount: bigint } | null = null;
    for (let sid = 0; sid < seriesCount; sid++) {
      const s = await market.series(sid);
      // Past its last day a series' payout is already decided, so a coupon there hedges nothing.
      if (s.status !== "Open" || currentPeriod > s.firstPeriod + s.nPeriods - 1) continue;
      for (const o of await market.boardOffers(sid)) {
        if (o.side !== cfg.side || o.amount < targetCoupons) continue;
        if (o.price > s.cap - s.floor) continue; // dearer than the most a coupon can pay
        if (!chosenOffer || o.price < chosenOffer.price) {
          chosenOffer = { id: o.id, seriesId: sid, price: o.price, amount: o.amount };
        }
      }
    }

    if (!chosenOffer) {
      throw new Error(`No open ${cfg.side} offer with >= ${cfg.gpu_hours} coupons in a series still running.`);
    }

    // Rounded up, as the contract charges it.
    const totalCost = (targetCoupons * chosenOffer.price + PRICE_SCALE - 1n) / PRICE_SCALE;
    if (totalCost > capScaled) {
      throw new Error(
        `Estimated hedge cost $${formatScaledToUsd(totalCost)} exceeds max_spend_tusd=$${cfg.max_spend_tusd}`,
      );
    }

    const takeRes = await market.take(
      agentAddr,
      sign,
      chosenOffer.id,
      targetCoupons,
      chosenOffer.price,
    );

    console.log(
      JSON.stringify(
        {
          agent: agentAddr,
          side: cfg.side,
          gpu_hours: cfg.gpu_hours,
          series_id: chosenOffer.seriesId,
          offer_id: chosenOffer.id,
          coupon_price_usd: formatScaledToUsd(chosenOffer.price, 4),
          total_cost_tusd: formatScaledToUsd(totalCost),
          payment_hash: paymentHash,
          payment_explorer: explorerTxUrl(paymentHash),
          trade_hash: takeRes.txHash,
          trade_explorer: explorerTxUrl(takeRes.txHash),
        },
        null,
        2,
      ),
    );
  } finally {
    if (localServer) {
      await new Promise<void>((resolve) => localServer!.close(() => resolve()));
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
