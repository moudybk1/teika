import React from "react";
import { explorerTxUrl } from "../lib/format";

/** Small "opens elsewhere" arrow. */
export const Ext: React.FC = () => (
  <svg className="tk-icon" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <path d="M4.5 2H10v5.5M10 2 2 10" />
  </svg>
);

export const TxLink: React.FC<{ hash: string; children: React.ReactNode }> = ({ hash, children }) => (
  <a className="tk-link" href={explorerTxUrl(hash)} target="_blank" rel="noreferrer">
    {children}
    <Ext />
  </a>
);

/** Matte spheres behind a scene. Each entry: x, y, diameter (any CSS length) and scroll drift in px. */
export const Rings: React.FC<{ at: Array<[string, string, string, number]> }> = ({ at }) => (
  <div className="tk-rings" aria-hidden="true">
    {at.map(([x, y, d, drift]) => (
      <i key={`${x}${y}${d}`} style={{ "--x": x, "--y": y, "--d": d, "--drift": `${drift}px` } as React.CSSProperties} />
    ))}
  </div>
);

export interface ActionError {
  msg: string;
  raw?: string;
}

/** A failed action, in plain words, with the raw RPC text one click away. */
export const ErrorNote: React.FC<{ error: ActionError }> = ({ error }) => (
  <div className="tk-note tk-note--warn" role="alert">
    <span>{error.msg}</span>
    {error.raw && error.raw !== error.msg && (
      <details style={{ flexBasis: "100%" }}>
        <summary className="tk-muted" style={{ cursor: "pointer", fontSize: 13 }}>
          Raw details
        </summary>
        <pre className="tk-num">{error.raw}</pre>
      </details>
    )}
  </div>
);
