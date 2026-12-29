import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { x402Facilitator } from "@x402/core/facilitator";
import {
  HTTPFacilitatorClient,
  x402HTTPResourceServer,
  x402ResourceServer,
  type FacilitatorClient,
  type HTTPRequestContext,
} from "@x402/core/server";
import type { SupportedResponse } from "@x402/core/types";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme as ExactStellarFacilitator } from "@x402/stellar/exact/facilitator";
import { ExactStellarScheme as ExactStellarServer } from "@x402/stellar/exact/server";
import {
  DEFAULT_FRIENDBOT_URL,
  DEFAULT_PASSPHRASE,
  DEFAULT_RPC_URL,
  MarketContractClient,
  OracleContractClient,
  createStellarContext,
  fundWithFriendbot,
  type DeploymentsJson,
  type MarketSeries,
} from "@teika/clients";
import { dateFromPeriod, formatScaledToUsd, periodFromDate } from "@teika/index";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, "../../..");

export const X402_PRICE_UNITS = "100000"; // 0.01 test dollar (7 decimals)
export const X402_NETWORK = "stellar:testnet";

export interface IndexPayload {
  period: number;
  date: string;
  median_usd: string;
  sources: number;
  evidence_sha256: string;
  oracle_contract: string;
  snapshot_url: string;
  attribution: string;
}

export interface ApiDeps {
  deployments: DeploymentsJson;
  payTo: string;
  snapshotBaseUrl: string;
  getLatestFixing: () => Promise<{
    period: number;
    median: bigint;
    sources: number;
    evidenceHex: string;
  } | null>;
  getFixingByPeriod: (period: number) => Promise<{
    median: bigint;
    sources: number;
    evidenceHex: string;
  } | null>;
  listSeries: () => Promise<Array<Record<string, unknown>>>;
  /** x402 facilitator that verifies and settles payments (hosted over HTTP, or in-process). */
  facilitator: FacilitatorClient;
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    ...Object.fromEntries(Object.entries(extraHeaders ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-expose-headers": "payment-required, payment-response",
  });
  res.end(json);
}

/**
 * Zero-secret default: the official x402 facilitator run in-process. It checks the signed
 * transfer (asset, recipient, amount, payer signature) by simulation, then submits it and
 * pays the network fee from an ephemeral Friendbot-funded account.
 */
function localFacilitator(rpcUrl: string): FacilitatorClient {
  const kp = Keypair.random();
  // ponytail: one fee-paying signer, no settle queue. Concurrent paid requests can collide on
  // its sequence number (client gets a 402 and retries); pass more signers if traffic matters.
  const facilitator = new x402Facilitator().register(
    X402_NETWORK,
    new ExactStellarFacilitator([createEd25519Signer(kp.secret(), X402_NETWORK)], {
      rpcConfig: { url: rpcUrl, horizonUrl: process.env["STELLAR_HORIZON_URL"] },
      // A TUSD transfer re-extends 30-day storage TTLs and simulates at 0.01-0.08 XLM, above the
      // package's default 0.005 XLM ceiling. Allow 0.2 XLM per settlement (Friendbot gives 10,000).
      maxTransactionFeeStroops: 2_000_000,
    }),
  );
  let funded: Promise<void> | undefined;
  return {
    verify: (payload, requirements) => facilitator.verify(payload, requirements),
    async settle(payload, requirements) {
      await (funded ??= fundWithFriendbot(
        kp.publicKey(),
        process.env["STELLAR_FRIENDBOT_URL"] || DEFAULT_FRIENDBOT_URL,
      ).catch((err) => {
        funded = undefined;
        throw err;
      }));
      return facilitator.settle(payload, requirements);
    },
    getSupported: async () => facilitator.getSupported() as SupportedResponse,
  };
}

export function createDefaultDeps(deployments: DeploymentsJson): ApiDeps {
  const rpcUrl = process.env["STELLAR_RPC_URL"] || deployments.rpc_url || DEFAULT_RPC_URL;
  const passphrase =
    process.env["STELLAR_NETWORK_PASSPHRASE"] || deployments.network_passphrase || DEFAULT_PASSPHRASE;
  const ctx = createStellarContext(rpcUrl, passphrase);
  const oracle = new OracleContractClient(ctx, deployments.contracts.oracle);
  const market = new MarketContractClient(ctx, deployments.contracts.market);
  const payTo = process.env["X402_PAY_TO"] || deployments.accounts.admin;
  const snapshotBaseUrl =
    process.env["SNAPSHOT_BASE_URL"] || "https://raw.githubusercontent.com/moudybk1/teika/main";
  const facilitatorUrl = process.env["X402_FACILITATOR_URL"];
  const apiKey = process.env["X402_API_KEY"];

  return {
    deployments,
    payTo,
    snapshotBaseUrl,
    async getLatestFixing() {
      const latest = await oracle.latest();
      if (!latest) return null;
      return {
        period: latest.period,
        median: latest.fixing.median,
        sources: latest.fixing.sources,
        evidenceHex: latest.fixing.evidenceHex,
      };
    },
    async getFixingByPeriod(period: number) {
      return oracle.get(period);
    },
    async listSeries() {
      const count = await market.seriesCount();
      const out: Array<Record<string, unknown>> = [];
      for (let i = 0; i < count; i++) {
        const s: MarketSeries = await market.series(i);
        out.push({
          id: s.id,
          oracle: s.oracle,
          floor_usd: formatScaledToUsd(s.floor, 2),
          cap_usd: formatScaledToUsd(s.cap, 2),
          first_period: s.firstPeriod,
          n_periods: s.nPeriods,
          min_periods: s.minPeriods,
          status: s.status,
          pairs: formatScaledToUsd(s.pairs, 2),
          payout_up_usd: formatScaledToUsd(s.payoutUp, 7),
          average_usd: formatScaledToUsd(s.average, 7),
          periods_used: s.periodsUsed,
        });
      }
      return out;
    },
    facilitator: facilitatorUrl
      ? new HTTPFacilitatorClient({
          url: facilitatorUrl,
          ...(apiKey && {
            createAuthHeaders: async () => {
              const headers = { Authorization: `Bearer ${apiKey}` };
              return { verify: headers, settle: headers, supported: headers };
            },
          }),
        })
      : localFacilitator(rpcUrl),
  };
}

export function createApiServer(deps: ApiDeps): http.Server {
  const rateWindow = new Map<string, { count: number; resetAt: number }>();
  const x402 = new x402HTTPResourceServer(
    new x402ResourceServer(deps.facilitator).register(X402_NETWORK, new ExactStellarServer()),
    {
      accepts: {
        scheme: "exact",
        network: X402_NETWORK,
        payTo: deps.payTo,
        price: { asset: deps.deployments.contracts.tusd, amount: X402_PRICE_UNITS },
        maxTimeoutSeconds: 60,
      },
      description: "Teika NVIDIA H100 Daily Index Fixing (0.01 TUSD)",
      mimeType: "application/json",
      unpaidResponseBody: () => ({ contentType: "application/json", body: {} }),
      settlementFailedResponseBody: (_ctx, failure) => ({
        contentType: "application/json",
        body: { error: failure.errorReason },
      }),
    },
  );
  let ready: Promise<void> | undefined; // facilitator handshake, on the first paid request

  return http.createServer(async (req, res) => {
    try {
      const ip = req.socket.remoteAddress || "local";
      const now = Date.now();
      const bucket = rateWindow.get(ip);
      if (!bucket || now > bucket.resetAt) {
        rateWindow.set(ip, { count: 1, resetAt: now + 60_000 });
      } else {
        bucket.count += 1;
        if (bucket.count > 120) {
          sendJson(res, 429, { error: "Rate limit exceeded" });
          return;
        }
      }

      const pathname = (req.url || "/").split("?", 1)[0]!;
      // A browser on another origin asks first, before it sends the payment header.
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET",
          "access-control-allow-headers": "*",
          "access-control-max-age": "86400",
        });
        res.end();
        return;
      }
      if (req.method !== "GET") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }

      if (pathname === "/health") {
        const latest = await deps.getLatestFixing();
        sendJson(res, 200, {
          status: "ok",
          network: "stellar:testnet",
          oracle_contract: deps.deployments.contracts.oracle,
          market_contract: deps.deployments.contracts.market,
          latest_period: latest?.period ?? null,
          latest_date: latest ? dateFromPeriod(latest.period) : null,
        });
        return;
      }

      if (pathname === "/v1/series") {
        const series = await deps.listSeries();
        sendJson(res, 200, { network: "stellar:testnet", series });
        return;
      }

      const isLatest = pathname === "/v1/index/latest";
      const dateMatch = pathname.match(/^\/v1\/index\/(\d{4}-\d{2}-\d{2})$/);
      if (dateMatch) {
        try {
          periodFromDate(dateMatch[1]!);
        } catch {
          sendJson(res, 400, { error: `Not a calendar date: ${dateMatch[1]}` });
          return;
        }
      }
      if (isLatest || dateMatch) {
        await (ready ??= x402.initialize().catch((err) => {
          ready = undefined;
          throw err;
        }));
        const request: HTTPRequestContext = {
          path: pathname,
          method: "GET",
          adapter: {
            getHeader: (name) => {
              const value = req.headers[name.toLowerCase()];
              return Array.isArray(value) ? value[0] : value;
            },
            getMethod: () => "GET",
            getPath: () => pathname,
            getUrl: () => `http://${req.headers.host ?? "127.0.0.1"}${pathname}`,
            // JSON-only API: never answer with the HTML paywall.
            getAcceptHeader: () => "application/json",
            getUserAgent: () => "",
          },
        };

        // No or bad PAYMENT-SIGNATURE -> 402 + PAYMENT-REQUIRED. The facilitator has verified
        // asset, recipient, amount and payer signature before we get past this point.
        const gate = await x402.processHTTPRequest(request);
        if (gate.type === "payment-error") {
          sendJson(res, gate.response.status, gate.response.body ?? {}, gate.response.headers);
          return;
        }
        if (gate.type !== "payment-verified") {
          throw new Error("x402 gate did not match a paid route");
        }

        let period: number;
        let date: string;
        let fixing: { median: bigint; sources: number; evidenceHex: string } | null;

        if (isLatest) {
          const latest = await deps.getLatestFixing();
          if (!latest) {
            sendJson(res, 404, { error: "No oracle fixing recorded yet" });
            return;
          }
          period = latest.period;
          date = dateFromPeriod(period);
          fixing = latest;
        } else {
          date = dateMatch![1]!;
          period = periodFromDate(date);
          fixing = await deps.getFixingByPeriod(period);
          if (!fixing) {
            sendJson(res, 404, { error: `No fixing for ${date}` });
            return;
          }
        }

        const payload: IndexPayload = {
          period,
          date,
          median_usd: formatScaledToUsd(fixing.median, 7),
          sources: fixing.sources,
          evidence_sha256: fixing.evidenceHex,
          oracle_contract: deps.deployments.contracts.oracle,
          snapshot_url: `${deps.snapshotBaseUrl.replace(/\/$/, "")}/data/raw/${date}.csv`,
          attribution: "GPU Rental Prices, CC BY 4.0",
        };

        // Settle on-chain only now that there is something to deliver; a 404 above costs nothing.
        const settled = await x402.processSettlement(
          gate.paymentPayload,
          gate.paymentRequirements,
          gate.declaredExtensions,
          { request },
        );
        if (!settled.success) {
          sendJson(res, settled.response.status, settled.response.body ?? {}, settled.response.headers);
          return;
        }
        sendJson(res, 200, payload, settled.headers);
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  const deploymentsPath = path.join(ROOT, "deployments.json");
  if (!fs.existsSync(deploymentsPath)) {
    throw new Error("deployments.json not found. Run `npm run deploy` first.");
  }
  const deployments = JSON.parse(fs.readFileSync(deploymentsPath, "utf8")) as DeploymentsJson;
  const port = Number(process.env["PORT"] || 4020);
  const server = createApiServer(createDefaultDeps(deployments));
  server.listen(port, "127.0.0.1", () => {
    console.log(`Teika x402 Index API listening on http://127.0.0.1:${port}`);
  });
}
