# AGENTS.md — TEIKA (定価)

Autonomous agent and judge integration guide for **TEIKA (定価)** on Stellar Testnet (Protocol 30).

## Quickstart (One Command, Zero Secrets)

```bash
npm install
npm run demo
```

`npm run demo` creates two fresh Friendbot accounts on Stellar Testnet, instantiates a fast 20-second-period oracle and market from the Wasm hashes recorded in `deployments.json`, mints `TUSD`, trades `UP` and `DOWN` coupons, reports 7 scripted H100 price vectors averaging `$4.0300000`, settles the series, redeems both accounts, and prints every Stellar Expert transaction link.

## Autonomous x402 Hedging Flow (`npm run agent`)

1. Configure `apps/agent/agent.config.json`:
   - `gpu_hours`: Planned H100 GPU-hours to hedge (1 coupon = 1 GPU-hour).
   - `side`: `"UP"` (renter protection) or `"DOWN"` (GPU owner protection).
   - `max_spend_tusd`: Maximum test-dollar budget per run.
   - `api_url`: Optional x402 Index API base URL (`http://127.0.0.1:4020`). If omitted, unreachable, or serving a different deployment (its `/health` oracle contract does not match `deployments.json`), `npm run agent` boots an ephemeral local x402 server automatically.
2. Run:
   ```bash
   npm run agent
   ```
3. Flow executed:
   - Calls `GET /v1/index/latest` and receives `HTTP 402 Payment Required` with base64 `payment-required` header (`0.01 TUSD`, `stellar:testnet`).
   - Signs an authorization for `tusd.transfer(agent, payTo, 100_000)` (`0.01 TUSD`) with `@x402/fetch`; the API's x402 facilitator verifies it, submits it on Stellar Testnet and pays the network fee.
   - Retries with the `PAYMENT-SIGNATURE` header, receives the H100 index JSON + `PAYMENT-RESPONSE` header carrying the settlement transaction hash.
   - Scans `market.boardOffers(seriesId)` for the cheapest open offer matching `side` and `gpu_hours` within `max_spend_tusd`, calls `market.take`, and prints `payment_hash` and `trade_hash`.

## Key Commands

| Command | Purpose |
| --- | --- |
| `npm run demo` | Full zero-secret 7-period fast series on Stellar Testnet |
| `npm run verify <YYYY-MM-DD>` | Recompute a day's SHA-256 and median from `data/raw/` and compare with on-chain oracle |
| `npm run deploy` | Build and deploy `tusd`, `oracle`, `market` and create series (`deployments.json`) |
| `npm run report` | Idempotent daily H100 CSV snapshot reporter (`REPORTER_SECRET`) |
| `npm run bot` | Clearly labeled market-maker bot quoting `UP` and `DOWN` offers (`BOT_SECRET`) |
| `npm run api` | Start HTTP x402 Index API (`/health`, `/v1/series`, `/v1/index/latest`, `/v1/index/:date`) |
| `npm run web` | Start local Vite web app at `http://127.0.0.1:5173` |
| `npm test` | Run the contract tests (`cargo test`) and the TypeScript tests |
| `npm run test:ts` | Run only the TypeScript index & x402 API tests (needs Node only) |
| `cargo test` | Run Rust unit, authorization, settlement-table, and property tests |

## Trust & Safety Rules for Agents

- **Testnet only**: `TUSD` is a faucet-minted test token (`tusd.faucet`) with zero real monetary value.
- **No secret commits**: Never write `S...` secret keys into tracked files (`deployments.json`, `README.md`, `data/`).
- **Verify before trusting**: Always cross-check `evidence_sha256` against `data/raw/<date>.csv` and `oracle.get(period)` on-chain.
