import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execSync } from "node:child_process";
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
  TusdContractClient,
  createStellarContext,
  explorerTxUrl,
  fundWithFriendbot,
  keypairSigner,
  type DeploymentsJson,
} from "@teika/clients";
import { PRICE_SCALE, formatScaledToUsd, sha256Hex } from "@teika/index";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../../..");

interface TxRecord {
  step: string;
  txHash: string;
}

async function createContractFromWasmHash(
  server: rpc.Server,
  networkPassphrase: string,
  admin: Keypair,
  wasmHashHex: string,
  constructorArgs: xdr.ScVal[],
): Promise<{ contractId: string; txHash: string }> {
  const account = await server.getAccount(admin.publicKey());
  const op = Operation.createCustomContract({
    address: Address.fromString(admin.publicKey()),
    wasmHash: Buffer.from(wasmHashHex, "hex"),
    salt: crypto.randomBytes(32),
    constructorArgs,
  });

  const rawTx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(op)
    .setTimeout(60)
    .build();

  const sim = await server.simulateTransaction(rawTx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Create contract simulation failed: ${sim.error}`);
  }
  const prepared = rpc.assembleTransaction(rawTx, sim).build();
  prepared.sign(admin);
  const sendRes = await server.sendTransaction(prepared);
  if (sendRes.status === "ERROR") {
    throw new Error(`Create contract send failed: ${JSON.stringify(sendRes.errorResult)}`);
  }

  for (let i = 0; i < 45; i++) {
    const tx = await server.getTransaction(sendRes.hash);
    if (tx.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        contractId: String(scValToNative(tx.returnValue!)),
        txHash: sendRes.hash,
      };
    }
    if (tx.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Create contract failed: ${JSON.stringify(tx.resultXdr)}`);
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
  throw new Error(`Timed out deploying contract from wasm ${wasmHashHex}`);
}

async function waitForLedgerPeriod(
  oracle: OracleContractClient,
  targetPeriod: number,
): Promise<number> {
  for (let attempt = 0; attempt < 90; attempt++) {
    const current = await oracle.currentPeriod();
    if (current > targetPeriod) {
      // The oracle only accepts a report for the period the ledger is in, so a missed one is final.
      throw new Error(`Missed oracle period ${targetPeriod} (ledger is already in ${current}); run the demo again.`);
    }
    if (current === targetPeriod) {
      return current;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Timed out waiting for ledger period >= ${targetPeriod}`);
}

async function main() {
  const deploymentsPath = path.join(ROOT, "deployments.json");
  if (!fs.existsSync(deploymentsPath)) {
    throw new Error("deployments.json not found. Cannot instantiate demo contracts from Wasm hashes.");
  }
  const deployments = JSON.parse(fs.readFileSync(deploymentsPath, "utf8")) as DeploymentsJson;

  const rpcUrl = process.env["STELLAR_RPC_URL"] || deployments.rpc_url || DEFAULT_RPC_URL;
  const passphrase =
    process.env["STELLAR_NETWORK_PASSPHRASE"] || deployments.network_passphrase || DEFAULT_PASSPHRASE;
  const friendbotUrl = process.env["STELLAR_FRIENDBOT_URL"] || DEFAULT_FRIENDBOT_URL;
  const periodSecs = Number(process.env["DEMO_PERIOD_SECS"] || 20);

  const ctx = createStellarContext(rpcUrl, passphrase);
  const txs: TxRecord[] = [];

  console.log("=== TEIKA (定価) — Zero-Secret Stellar Testnet One-Command Demo ===");
  console.log("Generating fresh ephemeral testnet accounts for Andi (Renter) and Budi (Owner)...");
  const andi = Keypair.random();
  const budi = Keypair.random();
  await Promise.all([
    fundWithFriendbot(andi.publicKey(), friendbotUrl),
    fundWithFriendbot(budi.publicKey(), friendbotUrl),
  ]);
  console.log(`  Andi (Renter): ${andi.publicKey()}`);
  console.log(`  Budi (Owner) : ${budi.publicKey()}`);

  const andiSign = keypairSigner(andi, passphrase);
  const budiSign = keypairSigner(budi, passphrase);

  console.log(
    `Instantiating fresh demo oracle (${periodSecs}s periods) and demo market from deployments.json Wasm hashes...`,
  );
  const demoOracleDep = await createContractFromWasmHash(
    ctx.server,
    passphrase,
    andi,
    deployments.wasm.oracle,
    [
      new Address(andi.publicKey()).toScVal(),
      new Address(andi.publicKey()).toScVal(),
      nativeToScVal(BigInt(periodSecs), { type: "u64" }),
      nativeToScVal(8, { type: "u32" }),
      nativeToScVal(5_000_000n, { type: "i128" }),
      nativeToScVal(200_000_000n, { type: "i128" }),
      nativeToScVal(2500, { type: "u32" }),
    ],
  );
  txs.push({ step: "Deploy Demo Oracle", txHash: demoOracleDep.txHash });

  const demoMarketDep = await createContractFromWasmHash(
    ctx.server,
    passphrase,
    andi,
    deployments.wasm.market,
    [
      new Address(andi.publicKey()).toScVal(),
      new Address(deployments.contracts.tusd).toScVal(),
    ],
  );
  txs.push({ step: "Deploy Demo Market", txHash: demoMarketDep.txHash });

  const tusd = new TusdContractClient(ctx, deployments.contracts.tusd);
  const oracle = new OracleContractClient(ctx, demoOracleDep.contractId);
  const market = new MarketContractClient(ctx, demoMarketDep.contractId);

  console.log("Calling tusd.faucet (1,000 TUSD each)...");
  const f1 = await tusd.faucet(andi.publicKey(), andiSign);
  const f2 = await tusd.faucet(budi.publicKey(), budiSign);
  txs.push({ step: "Andi Faucet (+1,000 TUSD)", txHash: f1.txHash });
  txs.push({ step: "Budi Faucet (+1,000 TUSD)", txHash: f2.txHash });

  const floor = 33_000_000n; // $3.30
  const cap = 43_000_000n; // $4.30
  // The series starts a few periods ahead: creating it and the three trades below take four
  // transactions (roughly 30s on a slow runner), and each report must then land inside its own period.
  // ponytail: fixed headroom of 4 periods; raise it, or DEMO_PERIOD_SECS, if testnet gets slower.
  const startPeriod = (await oracle.currentPeriod()) + 4;

  const csRes = await market.createSeries(andi.publicKey(), andiSign, {
    oracle: demoOracleDep.contractId,
    floor,
    cap,
    firstPeriod: startPeriod,
    nPeriods: 7,
    minPeriods: 5,
  });
  txs.push({ step: "Create 7-Period Series ($3.30-$4.30)", txHash: csRes.txHash });
  const sid = csRes.result;

  const hundred = 100n * PRICE_SCALE;
  console.log("Andi mints 100 pairs ($100 TUSD) and lists 100 DOWN at $0.47...");
  const mintRes = await market.mint(andi.publicKey(), andiSign, sid, hundred);
  txs.push({ step: "Andi Mint 100 Pairs", txHash: mintRes.txHash });

  const placeRes = await market.place(
    andi.publicKey(),
    andiSign,
    sid,
    "DOWN",
    4_700_000n,
    hundred,
  );
  txs.push({ step: "Andi Place 100 DOWN @ $0.47", txHash: placeRes.txHash });

  console.log("Budi buys 100 DOWN for $47.00 TUSD...");
  const takeRes = await market.take(
    budi.publicKey(),
    budiSign,
    placeRes.result,
    hundred,
    4_700_000n,
  );
  txs.push({ step: "Budi Take 100 DOWN @ $0.47", txHash: takeRes.txHash });

  // 7 scripted daily H100 medians averaging $4.0300000
  const dailyMediansUsd = [3.83, 3.91, 3.98, 4.03, 4.08, 4.15, 4.23];
  console.log("Reporting 7 scripted H100 price vectors (averaging $4.0300000)...");

  for (let i = 0; i < dailyMediansUsd.length; i++) {
    const targetPeriod = startPeriod + i;
    await waitForLedgerPeriod(oracle, targetPeriod);
    const center = BigInt(Math.round(dailyMediansUsd[i]! * 1e7));
    // 9 valid sources whose median equals `center`
    const vector = [
      center - 4_000_000n,
      center - 3_000_000n,
      center - 2_000_000n,
      center - 1_000_000n,
      center,
      center + 1_000_000n,
      center + 2_000_000n,
      center + 3_000_000n,
      center + 4_000_000n,
    ];
    const evidence = await sha256Hex(
      new TextEncoder().encode(`teika-demo-period-${targetPeriod}-median-${center}`),
    );
    const repRes = await oracle.report(
      andi.publicKey(),
      andiSign,
      targetPeriod,
      vector,
      evidence,
    );
    txs.push({ step: `Oracle Report Day ${i + 1}/7 ($${formatScaledToUsd(center, 2)})`, txHash: repRes.txHash });
    console.log(
      `  Day ${i + 1}/7 (period ${targetPeriod}): median=$${formatScaledToUsd(repRes.result.median, 7)} tx=${repRes.txHash}`,
    );
  }

  console.log("Settling series and redeeming coupons...");
  const settleRes = await market.settle(andi.publicKey(), andiSign, sid);
  txs.push({ step: "Settle Series", txHash: settleRes.txHash });

  const redeemAndi = await market.redeem(andi.publicKey(), andiSign, sid);
  const redeemBudi = await market.redeem(budi.publicKey(), budiSign, sid);
  txs.push({ step: "Andi Redeem 100 UP", txHash: redeemAndi.txHash });
  txs.push({ step: "Budi Redeem 100 DOWN", txHash: redeemBudi.txHash });

  const [finalAndi, finalBudi] = await Promise.all([
    tusd.balance(andi.publicKey()),
    tusd.balance(budi.publicKey()),
  ]);

  console.log("\n=== Demo Settlement & Final Balances ===");
  console.log(
    `Settled Average : $${formatScaledToUsd(settleRes.result.average, 7)} (${settleRes.result.periodsUsed} periods)`,
  );
  console.log(
    `Payout per UP   : $${formatScaledToUsd(settleRes.result.payoutUp, 7)} | Payout per DOWN: $${formatScaledToUsd(cap - floor - settleRes.result.payoutUp, 7)}`,
  );
  console.log(
    `Andi (Renter)   : redeemed $${formatScaledToUsd(redeemAndi.result, 2)} | final TUSD = $${formatScaledToUsd(finalAndi, 2)} (net +$20.00)`,
  );
  console.log(
    `Budi (Owner)    : redeemed $${formatScaledToUsd(redeemBudi.result, 2)} | final TUSD = $${formatScaledToUsd(finalBudi, 2)} (net -$20.00 hedged by higher GPU income)`,
  );

  console.log("\n=== Transaction Explorer Links ===");
  for (const r of txs) {
    console.log(`- ${r.step}: ${explorerTxUrl(r.txHash)}`);
  }

  if (process.argv.includes("--record")) {
    deployments.demo_sample = {
      series_id: sid,
      settle_tx: settleRes.txHash,
      average_usd: formatScaledToUsd(settleRes.result.average, 7),
    };
    fs.writeFileSync(deploymentsPath, JSON.stringify(deployments, null, 2) + "\n");
    if (fs.existsSync(path.join(ROOT, "apps", "web", "scripts", "sync-data.mjs"))) {
      execSync("node apps/web/scripts/sync-data.mjs", { cwd: ROOT, stdio: "inherit" });
    }
    console.log(`Recorded demo_sample settle_tx=${settleRes.txHash} into deployments.json.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
