<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/logo-dark.png">
  <img src="apps/web/public/logo-primary.png" alt="TEIKA 定価" width="273">
</picture>

# TEIKA (定価)

[![Daily reporter](https://github.com/moudybk1/teika/actions/workflows/reporter.yml/badge.svg)](https://github.com/moudybk1/teika/actions/workflows/reporter.yml)
[![Nightly verifier](https://github.com/moudybk1/teika/actions/workflows/verify.yml/badge.svg)](https://github.com/moudybk1/teika/actions/workflows/verify.yml)
[![CI](https://github.com/moudybk1/teika/actions/workflows/ci.yml/badge.svg)](https://github.com/moudybk1/teika/actions/workflows/ci.yml)

**Fix your GPU price, one hour at a time.** · Live site: <https://moudybk1.github.io/teika/>

Teika is a weekly, fully collateralized NVIDIA H100 GPU-hour price-lock market on **Stellar Testnet (Protocol 30)**. One coupon covers **1 GPU-hour** over a **$1.00** price band (`$3.30–$4.30` TUSD) with **zero margin, zero leverage, and zero liquidation**.

Every settlement price is computed on-chain from a committed daily CSV snapshot whose SHA-256 evidence hash is stored in the Soroban oracle contract.

## Who It Is For

- **GPU renters (small AI teams)** buy **UP (NAIK)** coupons equal to the GPU-hours they plan to rent, so next week's bill does not jump.
- **GPU owners and operators** buy **DOWN (TURUN)** coupons equal to the hours they rent out, so next week's income does not drop.
- **Agents that buy compute** pay for the index over x402 and hedge a stated number of hours inside a budget, with no human in the loop (`npm run agent`).

Nobody outside the team has used it yet. It runs on testnet with test dollars only.

![H100 on-demand index recorded by the Teika oracle](data/index-chart.svg)

The chart is redrawn from `data/index/*.json` after every daily report (`npm run chart`).

---

## How to Run (One Command, Zero Secrets)

```bash
npm install
npm run demo
```

`npm test` runs the contract tests (needs Rust) and the TypeScript tests; `npm run test:ts` needs Node only. `npm run web` starts the site at `http://127.0.0.1:5173`.

`npm run demo` requires **Node 22.12+** and zero secret keys. It funds two fresh Friendbot accounts (`Andi` as Renter, `Budi` as Owner), deploys fast 20-second-period `oracle` and `market` instances from the Wasm hashes in `deployments.json`, mints `TUSD`, trades `100 DOWN` at `$0.47`, reports 7 scripted H100 vectors averaging `$4.0300000`, settles (`UP = $0.73`, `DOWN = $0.27`), redeems both accounts (`+$20.00` / `-$20.00` net hedge), and prints every Stellar Expert link.

---

## Live Stellar Testnet Deployments (`deployments.json`)

| Component | Stellar Testnet Contract ID / Hash | Explorer |
| --- | --- | --- |
| `oracle` | `CCNK4DWZCETTFKIXAPMBED7CIG5RWC6NQ6RKADVOJTSK3TOSZFYRIKNF` | [View Contract](https://stellar.expert/explorer/testnet/contract/CCNK4DWZCETTFKIXAPMBED7CIG5RWC6NQ6RKADVOJTSK3TOSZFYRIKNF) |
| `market` | `CCW3653P46WTAACUCWJWG7IGM3WNLV6Q2XUVHRNFOTQ4ALDXK3ARMTWJ` | [View Contract](https://stellar.expert/explorer/testnet/contract/CCW3653P46WTAACUCWJWG7IGM3WNLV6Q2XUVHRNFOTQ4ALDXK3ARMTWJ) |
| `tusd` | `CCA4FWXTB2KGU3YFJ4LMXZISLNTP3ENFEXBXVXS636AFRJKYGH4PGHWH` | [View Contract](https://stellar.expert/explorer/testnet/contract/CCA4FWXTB2KGU3YFJ4LMXZISLNTP3ENFEXBXVXS636AFRJKYGH4PGHWH) |

### Key Verification Hashes

- **Oracle Wasm SHA-256**: `d7d81d38ae84e5ecda6179771d87b132b3f8c963b5b122cf98bceacdbcde4a0a`
- **Market Wasm SHA-256**: `fec85f4092d11ecb60236b86ab327fef9556cd9b365958a1efb8403c158ea49b`
- **TUSD Wasm SHA-256**: `bac7f91ef1be73c0dffdfe7dccf4d53d7ae967e902d55de90326ad64d44e0135`
- **2026-12-18 Daily Report (`$3.7650000`, 22 sources)**: [`9c9e9722...d9ca`](https://stellar.expert/explorer/testnet/tx/9c9e9722eacbfd82434a675d3891cacf16fa4b44d25cdc62c4766ac1c0eed9ca) · CSV SHA-256 `d915b68179eaf798b79914d3962ebb3da2c16171c0f6f3498e751203ed0cbf19`
- **Fast Demo Settlement (`$4.0300000`)**: [`d3f075f2...f7a2`](https://stellar.expert/explorer/testnet/tx/d3f075f2e03af230d404d356596ee1f800dbe9f387029bdb97e2c7ea11e9f7a2)
- **x402 Agent Payment (`0.01 TUSD`, settled by the x402 facilitator)**: [`3f2c0a7e...4c7b`](https://stellar.expert/explorer/testnet/tx/3f2c0a7ec8d7e73f133747308b43d7b70502c9424aef8d84ce4c5b34a78c4c7b)
- **x402 Agent Trade (`10 UP`)**: [`65c52240...fac9`](https://stellar.expert/explorer/testnet/tx/65c5224027968f28483c8292ec6f796e69d7001038dbfb7ad4a68b8f1ab9fac9)

### Series on real prices

Four series have settled on the recorded daily prices. Three more are open, so there is a market to trade until 15 January 2027.

| Series | Settled average | Days priced | UP / DOWN paid | Created | Settled |
| --- | --- | --- | --- | --- | --- |
| #0 `H100 18-20 Dec (3-Day)` | `$3.7650000` | 1 of 3, fallback rule | `$0.4650000` / `$0.5350000` | [`1314b4f0...fd46`](https://stellar.expert/explorer/testnet/tx/1314b4f0396be4ee139ea8d63c70edf904c162a42dd8b75b7f5f7bd028d8fd46) | [`ea2b53cd...5092`](https://stellar.expert/explorer/testnet/tx/ea2b53cd7c42c540bbb415ec5dabb08920501ff9321d4729554357ff506a5092) |
| #1 `H100 18-24 Dec (Weekly)` | `$3.8187500` | 4 of 7, fallback rule | `$0.5187500` / `$0.4812500` | [`147f23e1...ed63`](https://stellar.expert/explorer/testnet/tx/147f23e179aeecffea3c6f796531ec465d4ebc94bdeba1d06338e80a634ced63) | [`ae444dd3...93ed`](https://stellar.expert/explorer/testnet/tx/ae444dd35c1aa98da8e1221d0fb37473430e79cd93998d090df9be0a05f593ed) |
| #2 `H100 22-24 Dec (3-Day)` | `$3.8366666` | 3 of 3 | `$0.5366666` / `$0.4633334` | [`cca62427...3ac2`](https://stellar.expert/explorer/testnet/tx/cca62427aced73bbb855d432d37a85cecf60428e8c8b597b8b9b91bc93843ac2) | [`db0bea1d...4d7d`](https://stellar.expert/explorer/testnet/tx/db0bea1d3d1dfea708617f5744f464719ed781ea4789eae35708656377334d7d) |
| #3 `H100 26-28 Dec (3-Day)` | `$3.9166666` | 3 of 3 | `$0.6166666` / `$0.3833334` | [`05989e69...c584`](https://stellar.expert/explorer/testnet/tx/05989e695872125c6f90a2484edbaa12b4986da4506dd3485901e3f499aec584) | [`d9eb64c9...a743`](https://stellar.expert/explorer/testnet/tx/d9eb64c915dab57d8273858c8ddab27990027b33b7e480be6b8897271ba0a743) |
| #4 `H100 26 Dec-1 Jan (Weekly)` | open | - | - | [`6b9e393e...db8b`](https://stellar.expert/explorer/testnet/tx/6b9e393ef31e702b2721ef161339b5c5ef0c9daf0a0cbee429ca06d49a47db8b) | - |
| #5 `H100 2-8 Jan (Weekly)` | open | - | - | [`8e9e0df9...2cff`](https://stellar.expert/explorer/testnet/tx/8e9e0df9da0e60b16193517f1a5f34225c3812b076454590fbc31fb758b62cff) | - |
| #6 `H100 9-15 Jan (Weekly)` | open | - | - | [`4cc2523f...0ac9`](https://stellar.expert/explorer/testnet/tx/4cc2523fc0277ef4437c168a22ac301d3a7fd1b16dbd1f1e191e942736f90ac9) | - |

The fallback rule settles a series on the days that exist, three days after it ends. It applied to #0 and #1 because 19 to 21 Dec have no price (see Incidents).
### Deployment history

- **18 Dec 2026, redeploy.** The contracts were redeployed and both series recreated so the on-chain
  behaviour matches the specification: event names (`report`, `mint`, `take`, `settle`, ...), a
  1-coupon minimum offer, at most 5 open offers per address, a faucet anyone can call, and SEP-41
  token events. The first deployment is no longer used: oracle
  `CD5VIO4FWVIRAJN2CD46HRDU4PKIJCX7I4AGCU7WACDCDVL2TRTN3FNQ`, market
  `CBWKEAV4RVMSQRCMVI6I57PK2MH4TDHJF5ZJ56WQSQM3YXTDSL67JPK2`, tusd
  `CA2OGBSQX6K7JCCMWMXQACTSYM4RH2TDQEH56UV6EBSUMPXXY2T5LMWD`.

---

## Criterion-to-Evidence Verification

The hackathon scores four questions out of 100. Each row is a claim with the command, test or
hash that checks it. What cannot be checked yet is listed under "What Is Unfinished".

| Judging criterion | Claim | How to check it |
| --- | --- | --- |
| **Working product (30)** | A full series runs from mint to redeem with one command and no secrets | `npm run demo` (about 4 minutes on testnet); on a clean machine: the `demo` job of the CI workflow, started by hand |
| | The three contracts are live on Stellar testnet | Contract IDs and Wasm hashes above |
| | Real daily prices are on-chain and match the committed files (18 Dec, and every day since 22 Dec) | `npm run verify 2026-12-18` or any date in `data/raw/`, **Verify in this browser** on the site's Transparency section, and the nightly verifier workflow |
| | The whole coupon life works from the site: mint, buy, sell, cancel, merge, settle, redeem. Settle and redeem were run from the site on a fast test market only; the real series were settled by the bot before anyone clicked | `npm run web`, then Connect wallet and create a throwaway testnet key. The 29 Dec test: [settle](https://stellar.expert/explorer/testnet/tx/5d692a2103b7984a690d1552224bcaf14a6327407974fad396dad802c5d434bf), [redeem](https://stellar.expert/explorer/testnet/tx/33934ebedade1e0c16fdc46fc8706f730ed768462c729366cd7a95dfef2332f0) |
| | An agent pays for the index over x402 and hedges by itself | `npm run agent` (`HTTP 402` -> `PAYMENT-SIGNATURE` for `0.01 TUSD` via `@x402/fetch` -> `market.take`); payment and trade hashes above |
| **Innovation (25)** | A dated, fully collateralized price lock for GPU rental in units of one GPU-hour: no margin, no leverage, no liquidation | `cargo test` (`mint_merge_transfer_and_worked_example`: a `$4.03` week pays UP `$0.73` and DOWN `$0.27` on the `$3.30-$4.30` band) |
| | The oracle computes the median itself and stores the SHA-256 of the public file, so the reporter cannot choose the price | `cargo test -p teika-oracle`, `npm run verify 2026-12-18` |
| | A missing or rejected day never blocks settlement | `cargo test` (`settlement_table_all_cases`: 5, 4 and 0 fixings, below floor, above cap, grace-period fallback) |
| **Market fit (25)** | A renter or owner sizes a hedge in GPU-hours and sees the cost before trading | Calculator on the site; `npm run demo` prints the renter's `+$20.00` and the owner's `-$20.00` on a `$0.20` move for 100 GPU-hours |
| | One coupon covers one GPU-hour because the band is exactly `$1.00` wide | `series.config.json`, worked-example test above |
| | The limits are stated, not hidden: list prices, one reporter, no outside users yet | "Who It Is For", "Known Limitations" and "What Is Unfinished" in this README |
| **Code quality (20)** | Collateral always covers every payout; all invariants hold under random sequences | `cargo test` (`property_invariants_across_random_sequences`) |
| | Every contract error and every missing signature has a test | `cargo test` (`all_market_errors_covered`, `authorization_negative_tests`, `reporter_auth_and_error_cases`) |
| | Offer limits: 1 coupon minimum, 5 offers per address, 50 per board | `cargo test` (`all_market_errors_covered`, and the per-address check inside the property test) |
| | The reporter never posts yesterday's file as today's price | `npm run test:ts` (`assertSnapshotDate refuses a stale, mixed or dateless snapshot`) |
| | The index API only serves a paid request | `npm run test:ts` (forged terms, the old proof format and a rejected payment all get `402`) |
| | The TypeScript clients cannot drift from the deployed contracts | `packages/clients/src/interface.generated.ts`, regenerated by `npm run deploy` and checked before every call |
| | Format, lint, tests and dependencies are checked on every push | CI: `cargo fmt --check`, `cargo clippy`, `cargo test`, `cargo audit`, type check, TypeScript tests, web build, `npm audit` for every package that holds a key or serves a request, actions pinned by commit |

---

## What Is Real and What Is Mocked

| Component | Status |
| --- | --- |
| Soroban contracts (`oracle`, `market`, `tusd`) | **Real**, deployed on Stellar Testnet (Protocol 30) |
| Live daily H100 prices (`data/raw/*.csv`) | **Real**, fetched from public GPU Rental Prices CSV |
| Fast 20s-period demo (`npm run demo`) | **Mocked prices**, scripted 7-period H100 vectors averaging `$4.0300000` |
| Collateral (`TUSD`) | **Testnet only**, minted freely via `tusd.faucet` with zero real value |
| Initial offer board liquidity | **Team market-maker bot**, explicitly labeled `[Market-Maker Bot]` |
| Oracle reporting | **Single reporter key** with on-chain bounds (`$0.50–$20.00`, `>=8` sources, `<=25%` move guard) |
| x402 payments (`npm run api`, `npm run agent`) | **Real protocol**, official `@x402/stellar` and `@x402/fetch` (x402 v2). The facilitator runs inside the API with a throwaway Friendbot-funded fee account, and the asset is `TUSD` |
| TypeScript contract clients | **Hand-written**. `npm run deploy` regenerates the contract interface from the built Wasm, and every call is checked against it before anything is signed |

## What Is Unfinished

- **Three days of prices are missing.** 19, 20 and 21 Dec have no fixing and never will, because the oracle only accepts a report for the current UTC day. Series #0 and #1 settled by the fallback rule as a result: #0 on the 18 Dec price alone, #1 on four of its seven days. No seven-day series has settled by the normal rule yet; #4 is the first that can, once the 1 Jan price lands.
- **The daily reporter depends on GitHub's scheduler.** It runs every two hours from 10:00 to 22:00 UTC and is idempotent (with `BOT_SECRET` it also refreshes the bot's quotes and settles a finished series). GitHub starts scheduled runs hours late, and a day with no successful run is lost for good. `npm run report` by hand covers a day the scheduler missed.
- **No demo video (optional under the rules), not in the Stellar Registry.** The site is hosted on GitHub Pages.
- **x402 pays in `TUSD`, not test USDC.** The design document prices the index in test USDC. `TUSD` is used instead so that the agent needs no trustline and no external faucet, which keeps `npm run agent` at zero secrets.
- **A hosted x402 facilitator is untested with `TUSD`.** The `X402_FACILITATOR_URL` path was exercised only against a local facilitator. Public facilitators list USDC, and the package's default fee ceiling is lower than a `TUSD` transfer costs.
- **Restoring an expired ledger entry is untested.** The clients restore and retry in one flow, but testnet entries live for months, so that path has never run.
- **Prices paid and settle links come from RPC events**, which the public RPC keeps for about 7 days. Older history needs an indexer. The bot also writes the settle transaction into `deployments.json` when it settles a series.
- **Wallet kit advisories.** `@creit.tech/stellar-wallets-kit` 1.9.5 installs Trezor and WalletConnect packages with open `npm audit` advisories (16 high, 1 critical). The site does not import them and CI fails if the built bundle ever contains them. Clearing them needs the kit's 2.x line, which was tried and rejected for now: it brings a far larger dependency tree and a different API.
- **`cargo audit` exceptions.** `RUSTSEC-2026-0387` and `RUSTSEC-2026-0620` are ignored in `.cargo/audit.toml`: both crates are only in the native test host (`soroban-env-host`), not in the `wasm32v1-none` contract build.

---

## Known Limitations

- Single reporter key and single upstream price CSV source (`gpurentalprices.com`).
- Unaudited hackathon contracts deployed strictly on Stellar Testnet with test dollars (`TUSD`).
- Index tracks public on-demand list prices rather than negotiated private cluster discounts.
- 50 offers per series board and 5 per address (`BoardFull`), without sybil resistance across many testnet accounts.
- **The oracle's move guard can lock reporting.** A report whose median is more than 25% away from the last recorded one is rejected, however old that one is, and no admin function can override it. A real move of that size, or a smaller one after several unreported days, would block every later report until the oracle is redeployed.
- **A series stays tradable after its last day.** Its payout is decided by then, but the contract takes trades until it settles, which on the fallback rule is three days later. The site says so on such a series, the bot withdraws its offers and the agent skips it; the contract itself does not stop the trade.
- **Board slots and dust.** A take may leave an offer of any size, so tiny remainders can fill the 50 slots of a board, and `redeem` rounds down, which leaves fractions of a cent in the contract.
- **`series.config.json` labels carry dates.** `npm run deploy -- --series-only` adds entries by label. A full `npm run deploy` creates every entry relative to the deploy day (`first_period_offset_days`) under those same dated labels, on a new oracle that knows none of the recorded days.
- Single admin key (`create_series` and `set_reporter` only; no admin function touches user funds). It can stay in the Stellar CLI key store: set `ADMIN_IDENTITY` instead of `ADMIN_SECRET` (see `.env.example`).

## Incidents

- **19 to 21 Dec 2026: three days without a price.** The scheduled reporter ran, but the repository had no `REPORTER_SECRET` until 22 Dec, so every run stopped before reporting. The oracle only accepts a report for the current UTC day, so those days cannot be filled in. Series #0 and #1 settled by the fallback rule as a result. Since then the reporter has more daily slots, restores a day's files if a run loses them, and the bot runs even when a report fails.

---

## Repository Structure & CLI Reference

- `contracts/oracle`, `contracts/market`, `contracts/tusd`: Rust Soroban contracts (`soroban-sdk` 30.1.0, `wasm32v1-none`).
- `packages/index`: Shared TypeScript CSV parser, Section 6.8 H100 filter, SHA-256 & integer median.
- `packages/clients`: Typed `@stellar/stellar-sdk` v17 Soroban RPC clients, checked against `interface.generated.ts`.
- `apps/reporter`: Daily idempotent reporter (`npm run report`) and CLI verifier (`npm run verify <YYYY-MM-DD>`).
- `apps/bot`: Market-maker bot (`npm run bot`).
- `apps/demo`: Zero-secret 7-period fast demo (`npm run demo`).
- `apps/api`: Optional HTTP x402 Index API (`npm run api`), built on `@x402/core` and `@x402/stellar`.
- `apps/agent`: Autonomous x402 hedging agent (`npm run agent`).
- `apps/web`: Static Vite + React frontend (`npm run web`).
- `scripts/`: `deploy.ts` (`npm run deploy`; `npm run deploy -- --series-only` adds the new entries of `series.config.json` to the deployed contracts), `gen-interface.ts`, `chart.ts` (`npm run chart`).

---

## Attributions

- **Price index data**: [GPU Rental Prices](https://gpurentalprices.com/) (CC BY 4.0)
- **Design inspiration**: PIRY and Rackrate (Monad Metropolis)
- **Network**: Stellar Testnet (`Test SDF Network ; September 2015`) — Testnet only, no real funds.
