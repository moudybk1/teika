import React, { useEffect, useState } from "react";
import { connectWithWalletsKit, createEphemeralTestnetSession, type WalletSession } from "../lib/stellar";

interface WalletModalProps {
  open: boolean;
  onClose: () => void;
  onConnected: (session: WalletSession) => void;
}

export const WalletModal: React.FC<WalletModalProps> = ({ open, onClose, onConnected }) => {
  const [busy, setBusy] = useState<"kit" | "ephemeral" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const connect = async (kind: "kit" | "ephemeral") => {
    setBusy(kind);
    setError(null);
    try {
      onConnected(await (kind === "kit" ? connectWithWalletsKit() : createEphemeralTestnetSession()));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="tk-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="tk-modal" role="dialog" aria-modal="true" aria-labelledby="wallet-modal-title">
        <div className="tk-modal__head">
          <h2 id="wallet-modal-title" className="tk-h3">
            Connect a testnet wallet
          </h2>
          <button type="button" className="tk-btn tk-btn--sm" onClick={onClose}>
            Close
          </button>
        </div>

        <p>Reading the market needs no wallet. Signing a trade does.</p>

        <button type="button" className="tk-btn tk-btn--primary" onClick={() => connect("kit")} disabled={busy !== null} autoFocus>
          <span>{busy === "kit" ? "Waiting for your wallet…" : "Use a browser wallet"}</span>
          <span style={{ fontSize: 13 }}>Freighter, xBull, Albedo, Lobstr</span>
        </button>

        <button type="button" className="tk-btn" onClick={() => connect("ephemeral")} disabled={busy !== null}>
          <span>{busy === "ephemeral" ? "Funding a new key with Friendbot…" : "Create a throwaway key"}</span>
          <span className="tk-muted" style={{ fontSize: 13 }}>
            No extension needed
          </span>
        </button>

        <p>
          A throwaway key lives only in this tab's memory and is gone when you close it. Nothing is saved to your browser.
          Testnet only, no real funds.
        </p>

        {error && (
          <div className="tk-note tk-note--warn" role="alert">
            {error}
          </div>
        )}
      </div>
    </div>
  );
};
