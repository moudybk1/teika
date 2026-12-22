import React from "react";

interface TeikaLogoProps {
  variant?: "primary" | "dark" | "mark";
  height?: number;
}

export const TeikaLogo: React.FC<TeikaLogoProps> = ({
  variant = "primary",
  height = 36,
}) => {
  if (variant === "mark") {
    return (
      <svg
        viewBox="0 0 64 64"
        width={height}
        height={height}
        fill="none"
        aria-label="TEIKA mark"
      >
        <polygon points="10,12 39,12 27,24 27,22 10,22" fill="#0C1220" />
        <polygon points="45,12 54,12 54,22 37,22 37,52 27,52 27,30" fill="#2563EB" />
      </svg>
    );
  }

  const isDark = variant === "dark";
  // The nav overrides these two variables while it floats over the dark hero.
  const carbonFill = isDark ? "#F7F9FC" : "var(--tk-logo-ink, #0C1220)";
  const jpFill = isDark ? "#94A3B8" : "var(--tk-logo-jp, #64748B)";
  // Enforce >= 96px minimum lockup width per Brand Identity Guidelines Section 02
  const width = Math.max(96, Math.round((height / 40) * 156));

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "10px",
        minWidth: `${width}px`,
        padding: "4px 2px",
      }}
    >
      <svg
        viewBox="0 0 64 64"
        width={height}
        height={height}
        fill="none"
        aria-hidden="true"
      >
        <polygon points="10,12 39,12 27,24 27,22 10,22" style={{ fill: carbonFill }} />
        <polygon points="45,12 54,12 54,22 37,22 37,52 27,52 27,30" fill="#2563EB" />
      </svg>
      <span
        style={{
          display: "inline-flex",
          alignItems: "baseline",
          gap: "7px",
          lineHeight: 1,
        }}
      >
        <span
          className="tk-logo-word"
          style={{
            fontSize: `${Math.round(height * 0.56)}px`,
            letterSpacing: "0.04em",
            color: carbonFill,
          }}
        >
          TEIKA
        </span>
        <span
          className="tk-jp"
          style={{
            fontSize: `${Math.round(height * 0.42)}px`,
            fontWeight: 700,
            color: jpFill,
          }}
        >
          定価
        </span>
      </span>
    </span>
  );
};
