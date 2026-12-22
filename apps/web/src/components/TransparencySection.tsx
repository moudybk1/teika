import React, { useEffect, useRef, useState } from "react";
import type { DeploymentsJson, OracleFixing } from "@teika/clients";
import { formatUsd } from "../lib/format";
import { buildClients, dataUrl, type DailyIndexFile } from "../lib/stellar";
import { verifyRawCsvInBrowser, type BrowserVerifyResult } from "../lib/verifyBrowser";
import { Ext, Rings, TxLink } from "./ui";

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
    buildClients(deployments)
      .oracle.get(day.period)
      .then((res) => !stale && setOnChain(res))
      .catch(() => !stale && setOnChain(null));
    return () => {
      stale = true;
    };
  }, [deployments, day?.period]);

  // A result that arrives after the day was switched belongs to the other day: drop it.
  const shownDate = useRef(selectedDate);
  shownDate.current = selectedDate;

  const handleVerify = async () => {
    if (!day) return;
    setVerifying(true);
    setVerifyErr(null);
    try {
      const result = await verifyRawCsvInBrowser(dataUrl(`data/raw/${day.date}.csv`), day.date);
      if (shownDate.current === day.date) setVerified(result);
    } catch (err) {
      setVerifyErr(err instanceof Error ? err.message : String(err));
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

  return (
    <section className="tk-scene" id="transparency">
      <Rings
        at={[
          ["3%", "30%", "27vw", 100],
          ["95%", "88%", "15vw", 60],
        ]}
      />
      <div className="tk-wrap">
        <div className="tk-scene__head">
          <h2 className="tk-h2">
            Check the price yourself,{" "}
            <span className="tk-tone">down to the hash.</span>
          </h2>
          <p className="tk-lead">
            Every fixing is recomputed on-chain from a public CSV snapshot. Verify any day locally with{" "}
            <code className="tk-num">npm run verify {selectedDate || "2026-12-21"}</code>.
          </p>
        </div>

        <div className="tk-window" data-cut="open">
          <div className="tk-window__pane">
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
                <div className="tk-term">
                  <div className="tk-term__bar">
                    <div className="tk-tabs" role="tablist" aria-label="Day">
                      {dates.map((d) => (
                        <button
                          key={d}
                          type="button"
                          role="tab"
                          aria-selected={selectedDate === d}
                          className="tk-tab tk-num"
                          onClick={() => setSelectedDate(d)}
                        >
                          {d}
                        </button>
                      ))}
                    </div>
                    <span>UTC day {day.period}</span>
                  </div>

                  <div className="tk-term__body">
                    <div className="tk-term__row">
                      <span>snapshot median</span>
                      <span>${day.median}</span>
                    </div>
                    <div className="tk-term__row">
                      <span>snapshot sha256</span>
                      <span>{day.sha256}</span>
                    </div>
                    <div className="tk-term__row">
                      <span>oracle fixing</span>
                      <span>
                        {onChain === undefined
                          ? "asking the oracle…"
                          : onChain === null
                            ? "no fixing stored for this day"
                            : `${formatUsd(onChain.median, 7)} from ${onChain.sources} providers`}
                      </span>
                    </div>
                    <div className="tk-term__row">
                      <span>oracle evidence</span>
                      <span>{onChain ? onChain.evidenceHex : "—"}</span>
                    </div>
                    {verified && (
                      <>
                        <div className="tk-term__row">
                          <span>this browser</span>
                          <span>
                            ${verified.medianUsd} from {verified.providerCount} providers, sha256 {verified.sha256}
                          </span>
                        </div>
                        <div className="tk-term__row" role="status">
                          <span>result</span>
                          <span className="tk-side">
                            <span className={`tk-dot ${matches ? "tk-dot--up" : "tk-dot--down"}`} />
                            {matches
                              ? "Match. The hash and the median computed here equal what the oracle stored."
                              : onChain
                                ? "Mismatch. What this browser computed differs from the oracle."
                                : onChain === undefined
                                  ? "Still reading the oracle. The comparison appears in a moment."
                                  : "Nothing on-chain to compare with for this day."}
                          </span>
                        </div>
                      </>
                    )}
                    {verifyErr && (
                      <div className="tk-term__row" role="alert">
                        <span>error</span>
                        <span>{verifyErr}</span>
                      </div>
                    )}
                  </div>

                  <div className="tk-term__foot">
                    <button type="button" className="tk-btn tk-btn--primary tk-btn--sm" disabled={verifying} onClick={handleVerify}>
                      {verifying ? "Hashing and recomputing…" : "Verify in this browser"}
                    </button>
                    <a className="tk-link" href={dataUrl(`data/raw/${day.date}.csv`)} target="_blank" rel="noreferrer">
                      Raw CSV
                      <Ext />
                    </a>
                    {day.report_tx && <TxLink hash={day.report_tx}>Report transaction</TxLink>}
                  </div>
                </div>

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
                            <td className="tk-num r">${p.usd_per_hr}</td>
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
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
