// Draws data/index/*.json as data/index-chart.svg: the picture for the README and the weekly thread.
// Static on purpose (an <img> cannot hover). The numbers behind it are the JSON files it reads,
// and the same values are in the <desc> for screen readers.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(ROOT, "data", "index");
const band = JSON.parse(fs.readFileSync(path.join(ROOT, "series.config.json"), "utf8")).band;
const floor = Number(band.floor_usd);
const cap = Number(band.cap_usd);
const days = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { date: string; median: string })
  .map((d) => ({ date: d.date, usd: Number(d.median) }));
if (days.length === 0) throw new Error("No recorded days in data/index yet.");

// Brand palette (Cobalt Ribbon). One series, so one hue; everything else is ink or line.
const INK = "#0C1220";
const MUTED = "#64748B";
const LINE = "#DCE3EE";
const SURFACE = "#F7F9FC";
const SERIES = "#2563EB";
const SANS = "'Familjen Grotesk', 'Be Vietnam Pro', system-ui, sans-serif";
const MONO = "'Azeret Mono', ui-monospace, Menlo, monospace";

const W = 720;
const H = 360;
const plot = { left: 64, right: W - 112, top: 84, bottom: H - 64 };
const lo = Math.floor((Math.min(floor, ...days.map((d) => d.usd)) - 0.1) * 5) / 5;
const hi = Math.ceil((Math.max(cap, ...days.map((d) => d.usd)) + 0.1) * 5) / 5;
const x = (i: number) =>
  days.length === 1
    ? (plot.left + plot.right) / 2
    : plot.left + 24 + (i * (plot.right - plot.left - 48)) / (days.length - 1);
const y = (usd: number) => plot.bottom - ((usd - lo) / (hi - lo)) * (plot.bottom - plot.top);
const usd = (v: number, digits = 2) => `$${v.toFixed(digits)}`;
const r = (n: number) => n.toFixed(1);

const ticks: number[] = [];
for (let v = lo; v <= hi + 1e-9; v += 0.2) ticks.push(Number(v.toFixed(2)));
const labelEvery = Math.ceil(days.length / 8);
const last = days[days.length - 1]!;
const lastX = x(days.length - 1);

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d">
  <title id="t">H100 on-demand index, ${days[0]!.date} to ${last.date}</title>
  <desc id="d">${days.map((d) => `${d.date}: ${usd(d.usd, 3)}`).join("; ")}. Settlement band ${usd(floor)} to ${usd(cap)}.</desc>
  <rect width="${W}" height="${H}" fill="${SURFACE}"/>
  <text x="${plot.left}" y="36" fill="${INK}" font-family="${SANS}" font-size="20" font-weight="700">H100 on-demand index</text>
  <text x="${plot.left}" y="58" fill="${MUTED}" font-family="${SANS}" font-size="13">Median USD per GPU-hour, one fixing per UTC day</text>
${ticks
  .map(
    (t) => `  <line x1="${plot.left}" x2="${plot.right}" y1="${r(y(t))}" y2="${r(y(t))}" stroke="${LINE}" stroke-width="1"/>
  <text x="${plot.left - 10}" y="${r(y(t) + 4)}" fill="${MUTED}" font-family="${MONO}" font-size="11" text-anchor="end">${usd(t)}</text>`,
  )
  .join("\n")}
${[
  ["cap", cap],
  ["floor", floor],
]
  .map(
    ([name, v]) => `  <line x1="${plot.left}" x2="${plot.right}" y1="${r(y(v as number))}" y2="${r(y(v as number))}" stroke="${MUTED}" stroke-width="1.5" stroke-dasharray="6 4"/>
  <text x="${plot.right + 8}" y="${r(y(v as number) + 4)}" fill="${MUTED}" font-family="${MONO}" font-size="11">${name} ${usd(v as number)}</text>`,
  )
  .join("\n")}
  <polyline points="${days.map((d, i) => `${r(x(i))},${r(y(d.usd))}`).join(" ")}" fill="none" stroke="${SERIES}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
${days
  .map((d, i) => `  <circle cx="${r(x(i))}" cy="${r(y(d.usd))}" r="5" fill="${SERIES}" stroke="${SURFACE}" stroke-width="2"/>`)
  .join("\n")}
  <text x="${r(lastX)}" y="${r(y(last.usd) - 14)}" fill="${INK}" font-family="${MONO}" font-size="13" font-weight="500" text-anchor="middle" stroke="${SURFACE}" stroke-width="4" paint-order="stroke">${usd(last.usd, 3)}</text>
${days
  .map((d, i) =>
    i % labelEvery === 0 || i === days.length - 1
      ? `  <text x="${r(x(i))}" y="${plot.bottom + 20}" fill="${MUTED}" font-family="${MONO}" font-size="11" text-anchor="middle">${d.date.slice(5)}</text>`
      : "",
  )
  .filter(Boolean)
  .join("\n")}
  <text x="${plot.left}" y="${H - 14}" fill="${MUTED}" font-family="${SANS}" font-size="11">Data: GPU Rental Prices (CC BY 4.0). Fixings stored in the Teika oracle on Stellar testnet.</text>
</svg>
`;

const out = path.join(ROOT, "data", "index-chart.svg");
fs.writeFileSync(out, svg);
console.log(`Wrote ${path.relative(ROOT, out)} (${days.length} day${days.length === 1 ? "" : "s"}).`);
