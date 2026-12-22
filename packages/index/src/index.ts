export const PRICE_SCALE = 10_000_000n;
export const DECIMALS = 7;
export const FRESHNESS_WINDOW_MS = 48 * 60 * 60 * 1000;
export const ACCEPTED_GPUS = new Set(["h100", "h100-sxm", "h100-pcie"]);

export interface CsvRow {
  date: string;
  provider: string;
  gpu: string;
  vram_gb: string;
  usd_per_hr: string;
  kind: string;
  source_url: string;
  fetched_at: string;
}

export interface ProviderQuote {
  provider: string;
  usd_per_hr: string;
  priceScaled: bigint;
  source_url: string;
  gpu: string;
  fetched_at: string;
}

export interface DailyIndexResult {
  date: string;
  period: number;
  sha256: string;
  snapshotReferenceIso: string;
  providers: ProviderQuote[];
  pricesScaled: bigint[];
  medianScaled: bigint;
  medianUsd: string;
}

export function periodFromDate(dateStr: string, periodSecs = 86400): number {
  const ms = Date.parse(`${dateStr}T00:00:00Z`);
  // Date.parse rolls 2026-11-31 over to 1 Dec, so a date must also survive the round trip.
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== dateStr) {
    throw new Error(`Invalid UTC date string: ${dateStr}`);
  }
  return Math.floor(ms / 1000 / periodSecs);
}

export function dateFromPeriod(period: number, periodSecs = 86400): string {
  const d = new Date(period * periodSecs * 1000);
  return d.toISOString().slice(0, 10);
}

/**
 * Exact decimal-string parser to 7-decimal fixed point (i128 / bigint).
 * Truncates beyond 7 fractional digits without floating-point rounding drift.
 */
export function parseUsdToScaled(raw: string): bigint {
  const s = raw.trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) {
    throw new Error(`Invalid decimal price: "${raw}"`);
  }
  const negative = s.startsWith("-");
  const unsigned = negative ? s.slice(1) : s;
  const [wholePart = "0", fracPart = ""] = unsigned.split(".");
  const paddedFrac = (fracPart + "0000000").slice(0, 7);
  const abs = BigInt(wholePart) * PRICE_SCALE + BigInt(paddedFrac);
  return negative ? -abs : abs;
}

export function formatScaledToUsd(val: bigint, fractionDigits = 7): string {
  const negative = val < 0n;
  const abs = negative ? -val : val;
  const whole = abs / PRICE_SCALE;
  if (fractionDigits <= 0) {
    return `${negative ? "-" : ""}${whole.toString()}`;
  }
  const frac = (abs % PRICE_SCALE).toString().padStart(7, "0");
  const sliced = fractionDigits >= 7 ? frac : frac.slice(0, fractionDigits);
  return `${negative ? "-" : ""}${whole.toString()}.${sliced}`;
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function hexToBytes32(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase().replace(/^0x/, "");
  if (clean.length !== 64 || !/^[0-9a-f]{64}$/.test(clean)) {
    throw new Error(`Expected 64-char SHA-256 hex, got "${hex}"`);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function parseCsv(csvText: string): CsvRow[] {
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      if (row.some((c) => c.trim().length > 0)) {
        records.push(row);
      }
      row = [];
      field = "";
    } else if (ch === "\r") {
      // Ignore CR; LF will finish the line (or flush at EOF)
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((c) => c.trim().length > 0)) {
      records.push(row);
    }
  }

  if (records.length === 0) {
    throw new Error("CSV file is empty");
  }

  const headers = records[0]!.map((h) => h.trim().toLowerCase());
  const required = [
    "date",
    "provider",
    "gpu",
    "vram_gb",
    "usd_per_hr",
    "kind",
    "source_url",
    "fetched_at",
  ];
  for (const col of required) {
    if (!headers.includes(col)) {
      throw new Error(`Missing required CSV column: ${col}`);
    }
  }

  const idx = Object.fromEntries(headers.map((h, i) => [h, i])) as Record<string, number>;
  const out: CsvRow[] = [];
  for (let r = 1; r < records.length; r++) {
    const cols = records[r]!;
    if (cols.length < headers.length) {
      continue;
    }
    out.push({
      date: (cols[idx["date"]!] ?? "").trim(),
      provider: (cols[idx["provider"]!] ?? "").trim(),
      gpu: (cols[idx["gpu"]!] ?? "").trim(),
      vram_gb: (cols[idx["vram_gb"]!] ?? "").trim(),
      usd_per_hr: (cols[idx["usd_per_hr"]!] ?? "").trim(),
      kind: (cols[idx["kind"]!] ?? "").trim(),
      source_url: (cols[idx["source_url"]!] ?? "").trim(),
      fetched_at: (cols[idx["fetched_at"]!] ?? "").trim(),
    });
  }
  return out;
}

/**
 * Reporter guard (spec 7.6, fail closed): every row of the snapshot must carry the expected
 * UTC date, so yesterday's file can never be reported as today's price.
 */
export function assertSnapshotDate(rawBytes: Uint8Array, expectedDate: string): void {
  const dates = new Set(parseCsv(new TextDecoder("utf-8").decode(rawBytes)).map((r) => r.date));
  if (dates.size !== 1 || !dates.has(expectedDate)) {
    const found = [...dates].slice(0, 3).join(", ") || "none";
    throw new Error(`Snapshot rows are dated ${found}; expected only ${expectedDate}. Not reporting.`);
  }
}

export function computeOnChainMedian(pricesScaled: readonly bigint[]): bigint {
  if (pricesScaled.length === 0) {
    throw new Error("Cannot compute median of empty vector");
  }
  const sorted = [...pricesScaled].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const n = sorted.length;
  if (n % 2 === 1) {
    return sorted[Math.floor(n / 2)]!;
  }
  const lo = sorted[n / 2 - 1]!;
  const hi = sorted[n / 2]!;
  return (lo + hi) / 2n;
}

/**
 * Shared Section 6.8 index definition used identically by reporter, CLI verifier,
 * API, and browser Price Transparency verifier:
 * 1. Keep rows where kind is `on-demand`
 * 2. Keep rows where gpu is `h100`, `h100-sxm`, or `h100-pcie` (drops `h100-nvl` 94GB)
 * 3. Drop rows whose fetched_at is more than 48 hours older than the snapshot
 * 4. Keep the lowest price per provider
 * 5. Convert each price to a 7-decimal integer, sorted by provider name
 */
// The deployed oracle's min_price and max_price ($0.50 and $20.00), from series.config.json.
export const ORACLE_MIN_PRICE = 5_000_000n;
export const ORACLE_MAX_PRICE = 200_000_000n;

export async function computeDailyIndex(
  rawBytes: Uint8Array,
  options?: { snapshotReferenceIso?: string; dateOverride?: string },
): Promise<DailyIndexResult> {
  const sha256 = await sha256Hex(rawBytes);
  const text = new TextDecoder("utf-8").decode(rawBytes);
  const rows = parseCsv(text);

  const detectedDate =
    options?.dateOverride ??
    rows.find((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date))?.date ??
    new Date().toISOString().slice(0, 10);

  // Deterministic snapshot reference timestamp: use explicit override, else max fetched_at
  // in the CSV (or end of snapshot UTC date if timestamps are missing).
  let maxFetchedMs = Number.NEGATIVE_INFINITY;
  for (const r of rows) {
    const t = Date.parse(r.fetched_at);
    if (!Number.isNaN(t) && t > maxFetchedMs) {
      maxFetchedMs = t;
    }
  }
  const snapshotRefMs = options?.snapshotReferenceIso
    ? Date.parse(options.snapshotReferenceIso)
    : Number.isFinite(maxFetchedMs)
      ? maxFetchedMs
      : Date.parse(`${detectedDate}T23:59:59Z`);

  if (Number.isNaN(snapshotRefMs)) {
    throw new Error("Invalid snapshot reference timestamp");
  }

  const bestByProvider = new Map<string, ProviderQuote>();

  for (const row of rows) {
    if (row.kind.toLowerCase() !== "on-demand") {
      continue;
    }
    const gpuNorm = row.gpu.toLowerCase();
    if (!ACCEPTED_GPUS.has(gpuNorm)) {
      continue;
    }
    const fetchedMs = Date.parse(row.fetched_at);
    if (Number.isNaN(fetchedMs)) {
      continue;
    }
    if (snapshotRefMs - fetchedMs > FRESHNESS_WINDOW_MS) {
      continue;
    }

    let priceScaled: bigint;
    try {
      priceScaled = parseUsdToScaled(row.usd_per_hr);
    } catch {
      continue;
    }
    if (priceScaled <= 0n || !row.provider) {
      continue;
    }

    const providerKey = row.provider.trim();
    const existing = bestByProvider.get(providerKey);
    if (!existing || priceScaled < existing.priceScaled) {
      bestByProvider.set(providerKey, {
        provider: providerKey,
        usd_per_hr: formatScaledToUsd(priceScaled, 7),
        priceScaled,
        source_url: row.source_url,
        gpu: gpuNorm,
        fetched_at: row.fetched_at,
      });
    }
  }

  // The oracle drops prices outside its bounds before taking the median, so the same ones are
  // dropped here; otherwise the recorded median and source count could differ from the fixing.
  const providers = [...bestByProvider.values()]
    .filter((p) => p.priceScaled >= ORACLE_MIN_PRICE && p.priceScaled <= ORACLE_MAX_PRICE)
    .sort((a, b) => (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0));

  if (providers.length === 0) {
    throw new Error("No valid H100 on-demand providers remained after Section 6.8 filtering");
  }

  const pricesScaled = providers.map((p) => p.priceScaled);
  const medianScaled = computeOnChainMedian(pricesScaled);

  return {
    date: detectedDate,
    period: periodFromDate(detectedDate),
    sha256,
    snapshotReferenceIso: new Date(snapshotRefMs).toISOString(),
    providers,
    pricesScaled,
    medianScaled,
    medianUsd: formatScaledToUsd(medianScaled, 7),
  };
}
