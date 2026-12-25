export const SCALE = 10_000_000n;

export function formatUsd(scaled: bigint, decimals = 2): string {
  const neg = scaled < 0n;
  const abs = neg ? -scaled : scaled;
  const whole = abs / SCALE;
  const frac = (abs % SCALE).toString().padStart(7, "0");
  const shown = decimals >= 7 ? frac : frac.slice(0, decimals);
  return `${neg ? "-" : ""}$${whole.toString()}.${shown}`;
}

/** A cloud's quote to look at, rounded to the nearest: $9.7965505 is $9.80. Money owed is never rounded this way. */
export const formatQuote = (scaled: bigint, decimals = 2): string => `$${(Number(scaled) / 1e7).toFixed(decimals)}`;

/** A cost in dollars and cents, rounded up as the contract charges it: $0.495 is $0.50, never $0.49. */
export function formatCost(scaled: bigint): string {
  return formatUsd(scaled + 99_999n, 2);
}

/** Wallets reject with a plain { code, message } object, which String() turns into "[object Object]". */
export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err !== null && "message" in err) return String(err.message);
  return String(err);
}

/** A price with as many decimals as it needs (at least two). Never rounded, so $0.495 stays $0.495. */
export function formatPrice(scaled: bigint): string {
  return formatUsd(scaled, 7).replace(/0{1,5}$/, "");
}

/** "2d 5h" / "5h 12m" until a UTC second. */
export function formatUntil(unixSeconds: number, now = Date.now() / 1000): string {
  const mins = Math.max(0, Math.floor((unixSeconds - now) / 60));
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  return d > 0 ? `${d}d ${h}h` : `${h}h ${mins % 60}m`;
}

export function formatCoupons(scaled: bigint, decimals = 0): string {
  const whole = scaled / SCALE;
  if (decimals === 0 && scaled % SCALE === 0n) {
    return whole.toString();
  }
  const frac = (scaled % SCALE).toString().padStart(7, "0").slice(0, Math.max(decimals, 2));
  return `${whole.toString()}.${frac}`;
}

/** "1 coupon", "2 coupons". */
export const countOf = (scaled: bigint, noun: string): string =>
  `${formatCoupons(scaled)} ${noun}${scaled === SCALE ? "" : "s"}`;

export function parseScaledDecimal(raw: string): bigint {
  const clean = raw.trim();
  if (!/^(\d+\.?\d*|\.\d+)$/.test(clean)) {
    throw new Error(`Invalid numeric value: "${raw}"`);
  }
  const [w = "0", f = ""] = clean.split(".");
  return BigInt(w) * SCALE + BigInt((f + "0000000").slice(0, 7));
}

/** The price asked for a coupon. It pays `most` at best, so asking more only traps a buyer. */
export function parseAsk(raw: string, most: bigint): bigint {
  const price = parseScaledDecimal(raw);
  if (price <= 0n) throw new Error("Enter a price above zero.");
  if (price > most) throw new Error(`A coupon pays at most ${formatPrice(most)}, so ask no more than that.`);
  return price;
}

export function shortAddr(addr: string): string {
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 5)}…${addr.slice(-5)}`;
}

export function dateFromUtcPeriod(period: number, periodSecs = 86400): string {
  return new Date(period * periodSecs * 1000).toISOString().slice(0, 10);
}

export function explorerTxUrl(txHash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
}

export function explorerContractUrl(contractId: string): string {
  return `https://stellar.expert/explorer/testnet/contract/${contractId}`;
}

export function explorerAccountUrl(accountId: string): string {
  return `https://stellar.expert/explorer/testnet/account/${accountId}`;
}

/** "Fri 18 Dec" for a UTC day. */
export function dayLabel(period: number, month = true): string {
  return new Date(period * 86_400_000).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: month ? "short" : undefined,
    timeZone: "UTC",
  });
}

/** The bits of a hash given in hex, first bit first. */
export const bitsOf = (hex: string): boolean[] =>
  [...hex].flatMap((c) => [8, 4, 2, 1].map((bit) => (parseInt(c, 16) & bit) > 0));
