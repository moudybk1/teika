import test from "node:test";
import assert from "node:assert/strict";
import {
  assertSnapshotDate,
  computeDailyIndex,
  computeOnChainMedian,
  formatScaledToUsd,
  parseUsdToScaled,
  periodFromDate,
} from "../dist/index.js";

test("periodFromDate computes expected UTC day number for 2026-12-21", () => {
  assert.equal(periodFromDate("2026-12-21"), 20808);
});

test("periodFromDate refuses a date that is not on the calendar", () => {
  assert.throws(() => periodFromDate("2026-11-31"), /Invalid UTC date/);
  assert.throws(() => periodFromDate("2026-13-01"), /Invalid UTC date/);
});

test("computeDailyIndex drops the prices the oracle would drop ($0.50 to $20.00)", async () => {
  const row = (provider: string, usd: string) =>
    `2026-12-21,${provider},h100,80,${usd},on-demand,https://x.example,2026-12-21T08:00:00Z`;
  const csv = [
    "date,provider,gpu,vram_gb,usd_per_hr,kind,source_url,fetched_at",
    row("alpha", "0.49"),
    row("bravo", "0.50"),
    row("charlie", "3.00"),
    row("delta", "20.00"),
    row("echo", "20.01"),
  ].join("\n");
  const res = await computeDailyIndex(new TextEncoder().encode(csv));
  assert.deepEqual(
    res.providers.map((p) => p.provider),
    ["bravo", "charlie", "delta"],
  );
  assert.equal(res.medianUsd, "3.0000000");
});

test("parseUsdToScaled and formatScaledToUsd avoid float drift", () => {
  assert.equal(parseUsdToScaled("3.83"), 38_300_000n);
  assert.equal(parseUsdToScaled("9.796550569"), 97_965_505n);
  assert.equal(formatScaledToUsd(38_300_000n), "3.8300000");
});

test("computeDailyIndex applies all 5 Section 6.8 rules and rounds even median down", async () => {
  const csv = [
    "date,provider,gpu,vram_gb,usd_per_hr,kind,source_url,fetched_at",
    "2026-12-21,alpha,h100,80,3.90,on-demand,https://a.example,2026-12-21T08:00:00Z",
    "2026-12-21,alpha,h100-sxm,80,3.70,on-demand,https://a.example,2026-12-21T08:00:00Z",
    "2026-12-21,alpha,h100,80,1.20,spot,https://a.example,2026-12-21T08:00:00Z",
    "2026-12-21,bravo,h100-nvl,94,2.10,on-demand,https://b.example,2026-12-21T08:00:00Z",
    "2026-12-21,bravo,h100-pcie,80,3.50,on-demand,https://b.example,2026-12-21T08:00:00Z",
    "2026-12-21,charlie,h100,80,2.00,on-demand,https://c.example,2026-12-18T00:00:00Z",
    "2026-12-21,delta,h100,80,4.1000001,on-demand,https://d.example,2026-12-21T07:00:00Z",
    "2026-12-21,echo,h100,80,3.8000002,on-demand,https://e.example,2026-12-21T08:47:00Z",
  ].join("\n");

  const res = await computeDailyIndex(new TextEncoder().encode(csv));
  assert.equal(res.date, "2026-12-21");
  assert.equal(res.period, 20808);
  // charlie dropped (>48h stale), bravo h100-nvl dropped, alpha spot dropped -> 4 providers
  assert.deepEqual(
    res.providers.map((p) => p.provider),
    ["alpha", "bravo", "delta", "echo"],
  );
  // Sorted prices: 3.50, 3.70, 3.8000002, 4.1000001 -> middle two: 37_000_000 & 38_000_002 -> 37_500_001
  assert.equal(res.medianScaled, 37_500_001n);
  assert.equal(res.medianUsd, "3.7500001");
});

test("computeOnChainMedian rounds even odd-sum down", () => {
  assert.equal(computeOnChainMedian([38_000_001n, 38_000_002n]), 38_000_001n);
  assert.equal(computeOnChainMedian([10n, 30n, 20n]), 20n);
});

test("assertSnapshotDate refuses a stale, mixed or dateless snapshot", () => {
  const head = "date,provider,gpu,vram_gb,usd_per_hr,kind,source_url,fetched_at\n";
  const row = (d: string) => `${d},alpha,h100,80,3.90,on-demand,https://a.example,2026-12-21T08:00:00Z\n`;
  const enc = (s: string) => new TextEncoder().encode(s);
  assertSnapshotDate(enc(head + row("2026-12-21")), "2026-12-21");
  assert.throws(() => assertSnapshotDate(enc(head + row("2026-12-20")), "2026-12-21"), /Not reporting/);
  assert.throws(
    () => assertSnapshotDate(enc(head + row("2026-12-21") + row("2026-12-20")), "2026-12-21"),
    /Not reporting/,
  );
  assert.throws(() => assertSnapshotDate(enc(head), "2026-12-21"), /Not reporting/);
});
