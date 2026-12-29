import React, { useEffect } from "react";
import { TeikaLogo } from "./TeikaLogo";
import { formatUsd } from "../lib/format";
import type { WalletSession } from "../lib/stellar";

interface NavbarProps {
  activeSection: string;
  wallet: WalletSession | null;
  tusdBalance: bigint | null;
  faucetBusy: boolean;
  onFaucet: () => void;
  onOpenWalletModal: () => void;
  onDisconnect: () => void;
}

export const NAV_ITEMS = [
  { id: "calculator", label: "Calculator" },
  { id: "how", label: "How it works" },
  { id: "market", label: "Market" },
  { id: "portfolio", label: "Portfolio" },
  { id: "transparency", label: "Transparency" },
];

// A menu is done once something in it has been chosen.
const closeMenu = (e: React.MouseEvent<HTMLElement>) => e.currentTarget.closest("details")?.removeAttribute("open");

export const Navbar: React.FC<NavbarProps> = ({
  activeSection,
  wallet,
  tusdBalance,
  faucetBusy,
  onFaucet,
  onOpenWalletModal,
  onDisconnect,
}) => {
  // Over a Deep Carbon scene the nav wears the brand's dark-surface colours: whichever zone crosses
  // the line through the middle of the bar decides.
  useEffect(() => {
    const over = new Set<Element>();
    const line = new IntersectionObserver(
      (entries) => {
        for (const e of entries) e.isIntersecting ? over.add(e.target) : over.delete(e.target);
        document.documentElement.toggleAttribute("data-night", over.size > 0);
      },
      { rootMargin: "-36px 0px -99% 0px" },
    );
    for (const zone of document.querySelectorAll("[data-zone='night']")) line.observe(zone);
    return () => line.disconnect();
  }, []);

  // An open menu also closes on Escape and on a press anywhere else.
  useEffect(() => {
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      for (const menu of document.querySelectorAll<HTMLDetailsElement>(".tk-menu[open]")) {
        if (e instanceof KeyboardEvent || !menu.contains(e.target as Node)) menu.open = false;
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);

  const links = (className?: string) =>
    NAV_ITEMS.map((item) => (
      <a
        key={item.id}
        href={`#${item.id}`}
        className={className}
        data-label={item.label}
        aria-current={activeSection === item.id ? "true" : undefined}
        onClick={className ? undefined : closeMenu}
      >
        {item.label}
      </a>
    ));

  return (
    <header className="tk-nav">
      <a href="#top" className="tk-nav__brand" aria-label="Teika, back to top">
        <TeikaLogo height={30} />
      </a>

      <nav className="tk-nav__links" aria-label="Sections">
        {links("tk-nav__link")}
      </nav>

      <div className="tk-nav__actions">
        <details className="tk-menu tk-nav__more">
          <summary className="tk-btn">Menu</summary>
          <nav className="tk-menu__panel" aria-label="Sections">
            {links()}
          </nav>
        </details>

        {wallet ? (
          <details className="tk-menu">
            <summary className="tk-btn tk-num">
              <span>
                <span className="tk-nav__wide">{wallet.publicKey.slice(0, 5)}</span>…{wallet.publicKey.slice(-5)}
              </span>
              {tusdBalance !== null && <span className="tk-muted tk-nav__bal">{formatUsd(tusdBalance, 2)}</span>}
            </summary>
            <div className="tk-menu__panel">
              <span className="tk-muted">{wallet.label} · Stellar testnet</span>
              {tusdBalance !== null && <span className="tk-num">{formatUsd(tusdBalance, 2)} TUSD</span>}
              <button type="button" className="tk-btn tk-btn--sm tk-btn--block" onClick={onFaucet} disabled={faucetBusy}>
                {faucetBusy ? "Sending…" : "Get test dollars"}
              </button>
              <button type="button" className="tk-btn tk-btn--sm tk-btn--block" onClick={onDisconnect}>
                Disconnect
              </button>
            </div>
          </details>
        ) : (
          <button type="button" className="tk-btn" onClick={onOpenWalletModal}>
            <span>
              Connect<span className="tk-nav__wide"> wallet</span>
            </span>
          </button>
        )}
      </div>
    </header>
  );
};
