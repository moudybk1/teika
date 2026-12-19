import React, { useState } from "react";
import type { DeploymentsJson } from "@teika/clients";
import { explorerContractUrl } from "../lib/format";
import { TeikaLogo } from "./TeikaLogo";
import { Ext, Rings, TxLink } from "./ui";

const COMMANDS = [
  {
    label: "Demo",
    cmd: "npm install && npm run demo",
    note: "No secrets. Funds two fresh testnet accounts, trades both sides, reports seven prices averaging $4.03, settles, redeems, and prints a link for every transaction.",
  },
  {
    label: "Verify a day",
    cmd: "npm run verify 2026-12-18",
    note: "Hashes that day's CSV, recomputes the H100 median, and compares both with what the oracle stored.",
  },
  {
    label: "x402 agent",
    cmd: "npm run agent",
    note: "Asks the index API for the latest price, gets HTTP 402, pays 0.01 TUSD through x402 on Stellar testnet, then takes the cheapest matching offer.",
  },
];

const HONESTY = [
  ["Contracts and settlement", "Real, on Stellar testnet"],
  ["Daily H100 prices", "Real, from a public CSV (CC BY 4.0)"],
  ["Dollars", "TUSD from a faucet, worth nothing"],
  ["Liquidity", "A labelled market-maker bot"],
  ["Price oracle", "One reporter key, checked by on-chain guards"],
];

export const ClosingDarkSection: React.FC<{ deployments: DeploymentsJson | null }> = ({ deployments }) => {
  const [tab, setTab] = useState(0);
  const active = COMMANDS[tab]!;

  return (
    <section className="tk-scene" id="run">
      <Rings at={[["99%", "30%", "24vw", 90]]} />
      <div className="tk-wrap">
        <div className="tk-close">
          <div>
            <div className="tk-scene__head">
              <h2 className="tk-h2">
                Run it yourself{" "}
                <span className="tk-tone">with one command and no secrets.</span>
              </h2>
              <p className="tk-lead">
                Every contract, report and settlement on this page is public on Stellar testnet. Here is what is real and
                what stands in for the real thing.
              </p>
            </div>
            <dl className="tk-ledger">
              {HONESTY.map(([what, how]) => (
                <div key={what}>
                  <dt>{what}</dt>
                  <dd>{how}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="tk-stack">
            <div className="tk-window" data-cut="right">
              <div className="tk-window__pane">
                <div className="tk-bar">
                  <div className="tk-tabs" role="tablist" aria-label="Commands">
                    {COMMANDS.map((c, i) => (
                      <button
                        key={c.label}
                        type="button"
                        role="tab"
                        aria-selected={i === tab}
                        className="tk-tab"
                        onClick={() => setTab(i)}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                  <span className="tk-muted" style={{ fontSize: 13 }}>
                    Node 22 or newer
                  </span>
                </div>
                <div className="tk-pad">
                  <pre className="tk-code">{active.cmd}</pre>
                  <p className="tk-muted" style={{ margin: "14px 0 0", fontSize: 14 }}>
                    {active.note}
                  </p>
                </div>
              </div>
            </div>

            {deployments && (
              <dl className="tk-ledger">
                {(["oracle", "market", "tusd"] as const).map((name) => (
                  <div key={name}>
                    <dt>{name === "tusd" ? "Test dollar contract" : `${name[0]!.toUpperCase()}${name.slice(1)} contract`}</dt>
                    <dd>
                      <a
                        className="tk-link tk-num"
                        style={{ fontSize: 13 }}
                        href={explorerContractUrl(deployments.contracts[name])}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {deployments.contracts[name]}
                        <Ext />
                      </a>
                    </dd>
                  </div>
                ))}
                {deployments.demo_sample?.settle_tx && (
                  <div>
                    <dt>Demo settlement at ${deployments.demo_sample.average_usd}</dt>
                    <dd>
                      <TxLink hash={deployments.demo_sample.settle_tx}>
                        <span className="tk-num" style={{ fontSize: 13 }}>
                          {deployments.demo_sample.settle_tx.slice(0, 16)}…
                        </span>
                      </TxLink>
                    </dd>
                  </div>
                )}
              </dl>
            )}
          </div>
        </div>

        <footer className="tk-foot">
          <span>
            Price index data:{" "}
            <a href="https://gpurentalprices.com/" target="_blank" rel="noreferrer">
              GPU Rental Prices
            </a>{" "}
            (CC BY 4.0) · Inspired by PIRY &amp; Rackrate (Monad Metropolis) · Testnet only, no real funds.
          </span>
          <TeikaLogo height={22} />
        </footer>
      </div>
    </section>
  );
};
