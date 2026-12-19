import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DeploymentsJson } from "@teika/clients";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, "../../..");

export function loadLocalEnv(): void {
  const envPath = path.join(ROOT, ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

export function loadDeployments(): DeploymentsJson {
  const p = path.join(ROOT, "deployments.json");
  if (!fs.existsSync(p)) {
    throw new Error("deployments.json not found. Run `npm run deploy` first.");
  }
  return JSON.parse(fs.readFileSync(p, "utf8")) as DeploymentsJson;
}
