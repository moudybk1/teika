import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import type { FacilitatorClient } from "@x402/core/server";
import { createApiServer, X402_PRICE_UNITS } from "../src/server.ts";

const MOCK_DEPLOYMENTS = {
  network: "testnet",
  rpc_url: "https://soroban-testnet.stellar.org",
  network_passphrase: "Test SDF Network ; September 2015",
  contracts: {
    oracle: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
    market: "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBC2K",
    tusd: "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCD2K",
  },
  wasm: { oracle: "00", market: "00", tusd: "00" },
  series: [],
  accounts: {
    admin: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    reporter: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    bot: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  },
};

const SETTLE_TX = "cd".repeat(32);

test("x402 API serves /health free, returns 402 with payment-required, and serves index after payment", async () => {
  // Stand-in for the on-chain facilitator: no network, records what the server asks of it.
  const calls = { verify: 0, settle: 0 };
  const facilitator: FacilitatorClient = {
    async getSupported() {
      return {
        kinds: [
          { x402Version: 2, scheme: "exact", network: "stellar:testnet", extra: { areFeesSponsored: true } },
        ],
        extensions: [],
        signers: {},
      };
    },
    async verify(payload) {
      calls.verify += 1;
      return payload.payload["transaction"] === "signed-transfer"
        ? { isValid: true }
        : { isValid: false, invalidReason: "invalid_exact_stellar_payload_malformed" };
    },
    async settle() {
      calls.settle += 1;
      return { success: true, transaction: SETTLE_TX, network: "stellar:testnet" };
    },
  };

  const server = createApiServer({
    deployments: MOCK_DEPLOYMENTS,
    payTo: MOCK_DEPLOYMENTS.accounts.admin,
    snapshotBaseUrl: "https://example.test/teika",
    async getLatestFixing() {
      return {
        period: 20808,
        median: 38_300_000n,
        sources: 22,
        evidenceHex: "ab".repeat(32),
      };
    },
    async getFixingByPeriod(period) {
      if (period !== 20808) return null;
      return {
        median: 38_300_000n,
        sources: 22,
        evidenceHex: "ab".repeat(32),
      };
    },
    async listSeries() {
      return [{ id: 0, status: "Open" }];
    },
    facilitator,
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    const h = await fetch(`${base}/health`);
    assert.equal(h.status, 200);
    const hJson = (await h.json()) as { status: string; latest_period: number };
    assert.equal(hJson.status, "ok");
    assert.equal(hJson.latest_period, 20808);

    // A path that is no URL is only an unknown path
    const odd = await new Promise<number | undefined>((resolve, reject) =>
      http.get({ host: "127.0.0.1", port, path: "//" }, (res) => resolve(res.resume().statusCode)).on("error", reject),
    );
    assert.equal(odd, 404);

    // A browser on another origin may send the payment header and read the answer to it
    const preflight = await fetch(`${base}/v1/index/latest`, { method: "OPTIONS" });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
    assert.equal(preflight.headers.get("access-control-allow-headers"), "*");
    assert.equal((await fetch(`${base}/health`, { method: "POST" })).status, 405);

    // Unpaid request -> 402 + empty JSON + payment-required header carrying the terms
    const unpaid = await fetch(`${base}/v1/index/latest`);
    assert.equal(unpaid.status, 402);
    assert.deepEqual(await unpaid.json(), {});
    const reqHeader = unpaid.headers.get("payment-required");
    assert.ok(reqHeader);
    const terms = decodePaymentRequiredHeader(reqHeader).accepts[0]!;
    assert.equal(terms.scheme, "exact");
    assert.equal(terms.network, "stellar:testnet");
    assert.equal(terms.asset, MOCK_DEPLOYMENTS.contracts.tusd);
    assert.equal(terms.amount, X402_PRICE_UNITS);
    assert.equal(terms.amount, "100000");
    assert.equal(terms.payTo, MOCK_DEPLOYMENTS.accounts.admin);

    const pay = (path: string, accepted = terms, transaction = "signed-transfer") =>
      fetch(`${base}${path}`, {
        headers: {
          "payment-signature": encodePaymentSignatureHeader({
            x402Version: 2,
            accepted,
            payload: { transaction },
          }),
        },
      });

    // Paid request -> 200 + payment-response (settlement tx hash) + index JSON
    const paid = await pay("/v1/index/2026-12-21");
    assert.equal(paid.status, 200);
    const settlement = decodePaymentResponseHeader(paid.headers.get("payment-response") ?? "");
    assert.equal(settlement.success, true);
    assert.equal(settlement.transaction, SETTLE_TX);
    assert.equal(settlement.network, "stellar:testnet");
    const body = (await paid.json()) as { median_usd: string; attribution: string };
    assert.equal(body.median_usd, "3.8300000");
    assert.equal(body.attribution, "GPU Rental Prices, CC BY 4.0");
    assert.deepEqual(calls, { verify: 1, settle: 1 });

    // Unknown date with valid payment -> 404, and the payment is not settled
    const missing = await pay("/v1/index/2026-12-31");
    assert.equal(missing.status, 404);
    assert.equal(calls.settle, 1);

    // A date that is not on the calendar -> 400, with or without payment, and nothing is charged
    assert.equal((await fetch(`${base}/v1/index/2026-11-31`)).status, 400);
    assert.equal((await pay("/v1/index/2026-13-01")).status, 400);
    assert.equal(calls.settle, 1);

    // Terms the server never offered (recipient, asset, amount) are refused before the facilitator
    const verifiedSoFar = calls.verify;
    for (const forged of [
      { ...terms, payTo: MOCK_DEPLOYMENTS.accounts.admin.replace(/^GA/, "GB") },
      { ...terms, asset: MOCK_DEPLOYMENTS.contracts.oracle },
      { ...terms, amount: "1" },
    ]) {
      const refused = await pay("/v1/index/latest", forged);
      assert.equal(refused.status, 402);
      assert.equal(refused.headers.get("payment-response"), null);
      assert.deepEqual(await refused.json(), { error: "No matching payment requirements" });
    }
    assert.equal(calls.verify, verifiedSoFar);

    // A payment the facilitator rejects -> 402 with its reason, never settled, nothing served
    const rejected = await pay("/v1/index/latest", terms, "not-a-transfer");
    assert.equal(rejected.status, 402);
    assert.deepEqual(await rejected.json(), { error: "invalid_exact_stellar_payload_malformed" });
    assert.equal(rejected.headers.get("payment-response"), null);
    assert.equal(calls.settle, 1);

    // The pre-x402 proof format (x-payment: {txHash}) no longer unlocks anything
    const legacy = await fetch(`${base}/v1/index/latest`, {
      headers: { "x-payment": Buffer.from(JSON.stringify({ txHash: SETTLE_TX })).toString("base64") },
    });
    assert.equal(legacy.status, 402);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
