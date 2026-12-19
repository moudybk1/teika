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
}

export async function verifyRawCsvInBrowser(
  csvUrl: string,
  dateOverride: string,
): Promise<BrowserVerifyResult> {
  const res = await fetch(csvUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch raw CSV snapshot (${res.status})`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const computed = await computeDailyIndex(bytes, { dateOverride });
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
  };
}
