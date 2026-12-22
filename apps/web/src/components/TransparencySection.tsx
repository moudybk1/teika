import React, { useEffect, useRef, useState } from "react";
import type { DeploymentsJson, OracleFixing } from "@teika/clients";
import { bitsOf, formatPrice, parseScaledDecimal } from "../lib/format";
import { runScene } from "../lib/scene";
import { buildClients, dataUrl, type DailyIndexFile } from "../lib/stellar";
import { verifyRawCsvInBrowser, type BrowserVerifyResult } from "../lib/verifyBrowser";
import { Ext, TxLink } from "./ui";

interface TransparencySectionProps {
  deployments: DeploymentsJson | null;
  dates: string[];
  days: Record<string, DailyIndexFile>;
}

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

export const TransparencySection: React.FC<TransparencySectionProps> = ({ deployments, dates, days }) => {
  const [selectedDate, setSelectedDate] = useState<string>(dates[0] ?? "");
  // undefined: still asking the oracle. null: the oracle has no fixing for that day.
  const [onChain, setOnChain] = useState<OracleFixing | null | undefined>(undefined);
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState<BrowserVerifyResult | null>(null);
  const [verifyErr, setVerifyErr] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedDate && dates[0]) setSelectedDate(dates[0]);
  }, [dates, selectedDate]);

  const day = selectedDate ? (days[selectedDate] ?? null) : null;

  useEffect(() => {
    setVerified(null);
    setVerifyErr(null);
    setOnChain(undefined);
    if (!deployments || !day) return;
    let stale = false;
    let retry = 0;
    // A read that fails is not a day without a price: keep asking until the oracle answers.
    const read = () =>
      buildClients(deployments)
        .oracle.get(day.period)
        .then(
          (res) => !stale && setOnChain(res),
          () => {
            if (!stale) retry = window.setTimeout(read, 6000);
          },
        );
    read();
    return () => {
      stale = true;
      window.clearTimeout(retry);
    };
  }, [deployments, day?.period]);

  // A result that arrives after the day was switched belongs to the other day: drop it.
  const shownDate = useRef(selectedDate);
  shownDate.current = selectedDate;

  const handleVerify = async (tamper: boolean) => {
    if (!day) return;
    setVerifying(true);
    setVerifyErr(null);
    try {
      const result = await verifyRawCsvInBrowser(dataUrl(`data/raw/${day.date}.csv`), day.date, tamper);
      if (shownDate.current === day.date) setVerified(result);
    } catch (err) {
      if (shownDate.current === day.date) setVerifyErr(err instanceof Error ? err.message : String(err));
    } finally {
      setVerifying(false);
    }
  };

  const matches = Boolean(
    verified &&
      onChain &&
      verified.sha256.toLowerCase() === onChain.evidenceHex.toLowerCase() &&
      verified.medianScaled === onChain.median,
  );

  // Before a check the chip shows the saved snapshot's hash. After one it shows the hash this browser
  // computed, each bit marked by whether the oracle stored the same one.
  const hash = (verified?.sha256 ?? day?.sha256 ?? "").toLowerCase();
  const stored = onChain?.evidenceHex.toLowerCase() ?? "";
  const judged = Boolean(verified && onChain);
  const wrong = judged ? bitsOf(hash).filter((bit, i) => bit !== bitsOf(stored)[i]).length : 0;

  const root = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const wake = useRef(() => {});
  const live = useRef({ hash, stored: null as string | null, busy: false });
  live.current = { hash, stored: judged ? stored : null, busy: verifying };
  useEffect(() => wake.current());

  useEffect(() => {
    const el = canvas.current!;
    const copy = root.current!.querySelector<HTMLElement>(".tk-proof__copy")!;
    const run = runScene(
      el,
      () => import("../lib/pins").then((m) => m.mountPins),
      (pins, beat) => {
        const [w, h] = [el.clientWidth, el.clientHeight];
        // Beside the words on a wide screen, in a box of its own on a narrow one.
        // It ends where the page's content does.
        const { left, right } = copy.getBoundingClientRect();
        const x = w > 1020 ? right - 40 : 0;
        pins.draw({ ...beat, ...live.current, room: { x, y: 0, w: x ? w - x - left + 16 : w, h } });
      },
      () => (el.hidden = true),
    );
    wake.current = run.wake;
    return run.release;
  }, []);

  const verdict = verifyErr ? (
    <>
      <span className="tk-dot tk-dot--down" /> {verifyErr}
    </>
  ) : !verified ? (
    <>Nothing checked yet. The chip shows the hash saved with this page.</>
  ) : onChain === undefined ? (
    <>Still reading the oracle. The comparison appears in a moment.</>
  ) : !onChain ? (
    <>Nothing on-chain to compare with for this day.</>
  ) : verified.forged ? (
    <>
      <span className="tk-dot tk-dot--down" /> Caught. With {verified.forged.provider} moved from ${verified.forged.from} to
      ${verified.forged.to}, {wrong} of 256 bits no longer match the oracle.
    </>
  ) : matches ? (
    <>
      <span className="tk-dot tk-dot--up" /> Match. All 256 bits and the median equal what the oracle stored.
    </>
  ) : (
    <>
      <span className="tk-dot tk-dot--down" /> Mismatch. What this browser computed differs from the oracle.
    </>
  );

  return (
    <section className="tk-scene tk-proof" id="transparency" data-zone="night" ref={root}>
      <div className="tk-proof__stage">
        <canvas ref={canvas} aria-hidden="true" />
        <div className="tk-proof__copy">
          <h2 className="tk-h2">Check the price down to the bit.</h2>
          <p className="tk-lead">
            Every price file has a fingerprint of 256 bits, and the oracle keeps it. Your browser can take it again from the
            same file and compare every pin.
          </p>
          {day && (
            <>
              <div className="tk-proof__act">
                <button
                  type="button"
                  className="tk-btn tk-btn--primary tk-btn--lg"
                  disabled={verifying}
                  onClick={() => handleVerify(false)}
                >
                  {verifying ? "Hashing the file…" : "Verify in this browser"}
                </button>
                <button
                  type="button"
                  className="tk-btn tk-btn--night tk-btn--lg"
                  disabled={verifying}
                  onClick={() => handleVerify(true)}
                >
                  Cheat by one cent
                </button>
              </div>
              <p className="tk-proof__verdict" role="status">
                {verdict}
              </p>
            </>
          )}
        </div>
      </div>

      <div className="tk-wrap">
        {!day ? (
          <div className="tk-empty">
            <h3 className="tk-h3">No daily snapshot yet</h3>
            <p>
              The reporter saves each day's CSV and its on-chain report here. Run{" "}
              <code className="tk-num">npm run report</code> to record today.
            </p>
          </div>
        ) : (
          <>
            <p className="tk-hash" aria-label={`SHA-256 ${hash}`}>
              {hash.split("").map((c, i) => (
                <span
                  key={i}
                  aria-hidden="true"
                  data-ok={judged ? String(c === stored[i]) : undefined}
                  style={{ "--i": i } as React.CSSProperties}
                >
                  {c}
                </span>
              ))}
            </p>

            <dl className="tk-proof__facts">
              <div>
                <dt>{verified?.forged ? "Price in the changed file" : "Price in the file"}</dt>
                <dd>{formatPrice(verified?.medianScaled ?? parseScaledDecimal(day.median))}</dd>
              </div>
              <div>
                <dt>Price on-chain</dt>
                <dd>
                  {onChain === undefined ? "Asking the oracle…" : onChain === null ? "None for this day" : formatPrice(onChain.median)}
                </dd>
              </div>
              <div>
                <dt>Quotes used</dt>
                <dd>{onChain?.sources ?? day.providers.length} clouds</dd>
              </div>
              <div>
                <dt>Day</dt>
                <dd>
                  {dates.length > 1 ? (
                    <select
                      className="tk-input"
                      aria-label="Day"
                      value={selectedDate}
                      onChange={(e) => setSelectedDate(e.target.value)}
                    >
                      {dates.map((d) => (
                        <option key={d}>{d}</option>
                      ))}
                    </select>
                  ) : (
                    `${day.date} UTC`
                  )}
                </dd>
              </div>
            </dl>

            <details className="tk-providers">
              <summary>The {day.providers.length} provider quotes behind this fixing</summary>
              <p className="tk-muted">
                On-demand H100 only. Spot prices and the 94 GB H100 NVL are left out, and a quote older than 48 hours is
                dropped.
              </p>
              <div className="tk-table-wrap">
                <table className="tk-table">
                  <thead>
                    <tr>
                      <th>Provider</th>
                      <th>GPU</th>
                      <th className="r">Lowest on-demand / hour</th>
                      <th>Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {day.providers.map((p) => (
                      <tr key={p.provider}>
                        <td>
                          <strong>{p.provider}</strong>
                        </td>
                        <td className="tk-num">{p.gpu || "h100"}</td>
                        <td className="tk-num r">{formatPrice(parseScaledDecimal(p.usd_per_hr))}</td>
                        <td>
                          <a className="tk-link" href={p.source_url} target="_blank" rel="noreferrer">
                            {host(p.source_url)}
                            <Ext />
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>

            <p className="tk-proof__links">
              <a className="tk-link" href={dataUrl(`data/raw/${day.date}.csv`)} target="_blank" rel="noreferrer">
                Raw CSV
                <Ext />
              </a>
              {day.report_tx && <TxLink hash={day.report_tx}>Report transaction</TxLink>}
              <span>
                Or run <code className="tk-num">npm run verify {day.date}</code>
              </span>
            </p>
          </>
        )}
      </div>
    </section>
  );
};
