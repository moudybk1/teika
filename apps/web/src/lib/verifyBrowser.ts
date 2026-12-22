import { computeDailyIndex } from "@teika/index";

export interface BrowserVerifyResult {
  date: string;
  period: number;
  sha256: string;
  medianUsd: string;
  medianScaled: bigint;
  providerCount: number;
  providers: Array<{
    provider: string;
    usd_per_hr: string;
    source_url: string;
    gpu: string;
    fetched_at: string;
  }>;
  /** Set when one price in the file was changed on purpose before hashing it. */
  forged?: { provider: string; from: string; to: string };
}

/** The same file with the middle provider's H100 quote one cent dearer. */
function forge(csv: string, providers: Array<{ provider: string; usd_per_hr: string; gpu: string }>) {
  const byPrice = [...providers].sort((a, b) => Number(a.usd_per_hr) - Number(b.usd_per_hr));
  const victim = byPrice[Math.floor(byPrice.length / 2)]!;
  const lines = csv.split("\n");
  const at = lines.findIndex((line) => {
    const cols = line.split(",");
    return (
      cols[1] === victim.provider &&
      cols[2] === victim.gpu &&
      cols[5] === "on-demand" &&
      Number(cols[4]) === Number(victim.usd_per_hr)
    );
  });
  if (at < 0) throw new Error("Could not find a price to change in the file.");
  const cols = lines[at]!.split(",");
  const to = (Number(cols[4]) + 0.01).toFixed(2);
  const from = cols[4]!;
  cols[4] = to;
  lines[at] = cols.join(",");
  return { csv: lines.join("\n"), forged: { provider: victim.provider, from, to } };
}

export async function verifyRawCsvInBrowser(
  csvUrl: string,
  dateOverride: string,
  tamper = false,
): Promise<BrowserVerifyResult> {
  const res = await fetch(csvUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch raw CSV snapshot (${res.status})`);
  }
  let bytes: Uint8Array = new Uint8Array(await res.arrayBuffer());
  let computed = await computeDailyIndex(bytes, { dateOverride });
  let forged: BrowserVerifyResult["forged"];
  if (tamper) {
    const fake = forge(new TextDecoder().decode(bytes), computed.providers);
    forged = fake.forged;
    bytes = new TextEncoder().encode(fake.csv);
    computed = await computeDailyIndex(bytes, { dateOverride });
  }
  return {
    date: computed.date,
    period: computed.period,
    sha256: computed.sha256,
    medianUsd: computed.medianUsd,
    medianScaled: computed.medianScaled,
    providerCount: computed.providers.length,
    providers: computed.providers.map((p) => ({
      provider: p.provider,
      usd_per_hr: p.usd_per_hr,
      source_url: p.source_url,
      gpu: p.gpu,
      fetched_at: p.fetched_at,
    })),
    forged,
  };
}
