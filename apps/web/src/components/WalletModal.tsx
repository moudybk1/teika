import React, { useEffect, useState } from "react";
import { errorText } from "../lib/format";
import { connectWithWalletsKit, createEphemeralTestnetSession, type WalletSession } from "../lib/stellar";

interface WalletModalProps {
  open: boolean;
  onClose: () => void;
  onConnected: (session: WalletSession) => void;
}

export const WalletModal: React.FC<WalletModalProps> = ({ open, onClose, onConnected }) => {
  const [busy, setBusy] = useState<"kit" | "ephemeral" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // While a wallet is answering, closing would hide the dialog and let it connect unseen.
  const close = () => busy === null && onClose();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, onClose, busy]);

  // Each opening starts clean, and focus goes back to whatever opened the dialog.
  useEffect(() => {
    if (!open) return;
    setError(null);
    const opener = document.activeElement as HTMLElement | null;
    return () => opener?.focus();
  }, [open]);

  if (!open) return null;

  const connect = async (kind: "kit" | "ephemeral") => {
    setBusy(kind);
    setError(null);
    try {
      onConnected(await (kind === "kit" ? connectWithWalletsKit() : createEphemeralTestnetSession()));
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="tk-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="tk-modal" role="dialog" aria-modal="true" aria-labelledby="wallet-modal-title">
        <div className="tk-modal__head">
          <h2 id="wallet-modal-title" className="tk-h3">
            Connect a testnet wallet
          </h2>
          <button type="button" className="tk-btn tk-btn--sm" onClick={close} disabled={busy !== null}>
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
