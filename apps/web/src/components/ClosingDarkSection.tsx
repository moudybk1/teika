import React, { useState } from "react";
import type { DeploymentsJson } from "@teika/clients";
import { explorerContractUrl } from "../lib/format";
import { Ext, TxLink } from "./ui";

const commands = (day = "2026-12-18") => [
  {
    cmd: "npm run demo",
    note: "After npm install, needs no secrets. Funds two fresh testnet accounts, trades both sides, reports seven prices averaging $4.03, settles, redeems, and prints a link for every transaction.",
  },
  {
    cmd: `npm run verify ${day}`,
    note: "Hashes that day's CSV, recomputes the H100 median, and compares both with what the oracle stored.",
  },
  {
    cmd: "npm run agent",
    note: "Asks the index API for the latest price, gets HTTP 402, pays 0.01 TUSD through x402 on Stellar testnet, then takes the cheapest matching offer.",
  },
];

const HONESTY: Array<[string, React.ReactNode]> = [
  ["Contracts and settlement", "Real, on Stellar testnet"],
  // The licence asks for this credit, and this is the only place on the page that gives it.
  [
    "Daily H100 prices",
    <>
      Real, from{" "}
      <a className="tk-link" href="https://gpurentalprices.com/" target="_blank" rel="noreferrer">
        GPU Rental Prices
        <Ext />
      </a>{" "}
      (CC&nbsp;BY&nbsp;4.0)
    </>,
  ],
  ["Dollars", "TUSD from a faucet, worth nothing"],
  ["Liquidity", "A labelled market-maker bot"],
  ["Price oracle", "One reporter key, checked by on-chain guards"],
];

export const ClosingDarkSection: React.FC<{ deployments: DeploymentsJson | null; day?: string }> = ({ deployments, day }) => {
  const [copied, setCopied] = useState<string | null>(null);

  return (
    <section className="tk-run" id="run" data-zone="night">
      <div className="tk-panel" data-stop>
        <div className="tk-wrap">
          <h2 className="tk-h2">Run all of it yourself.</h2>

          <ul className="tk-cmds">
            {commands(day).map(({ cmd, note }) => (
              <li key={cmd}>
                <button type="button" onClick={() => navigator.clipboard?.writeText(cmd).then(() => setCopied(cmd), () => {})}>
                  <code>{cmd}</code>
                  <span className="tk-cmds__copy" role="status">
                    {copied === cmd ? "Copied" : "Copy"}
                  </span>
                </button>
                <p>{note}</p>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="tk-panel" data-stop>
        <div className="tk-wrap tk-honest">
          <div>
            <h3 className="tk-h3">What is real here</h3>
            <dl className="tk-ledger">
              {HONESTY.map(([what, how]) => (
                <div key={what}>
                  <dt>{what}</dt>
                  <dd>{how}</dd>
                </div>
              ))}
            </dl>
          </div>

          {deployments && (
            <div>
              <h3 className="tk-h3">Where it lives on Stellar testnet</h3>
              <dl className="tk-ledger">
                {(["oracle", "market", "tusd"] as const).map((name) => (
                  <div key={name}>
                    <dt>{name === "tusd" ? "Test dollar" : name === "oracle" ? "Oracle" : "Market"}</dt>
                    <dd>
                      <a
                        className="tk-link tk-num"
                        href={explorerContractUrl(deployments.contracts[name])}
                        title={deployments.contracts[name]}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {deployments.contracts[name].slice(0, 10)}…{deployments.contracts[name].slice(-10)}
                        <Ext />
                      </a>
                    </dd>
                  </div>
                ))}
                {deployments.demo_sample?.settle_tx && (
                  <div>
                    <dt>Demo settled at ${Number(deployments.demo_sample.average_usd).toFixed(2)}</dt>
                    <dd>
                      <TxLink hash={deployments.demo_sample.settle_tx}>
                        <span className="tk-num">
                          {deployments.demo_sample.settle_tx.slice(0, 10)}…{deployments.demo_sample.settle_tx.slice(-10)}
                        </span>
                      </TxLink>
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
