import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(WEB_ROOT, "../..");
const TARGET_ROOT = path.join(WEB_ROOT, "public", "_teika");

fs.rmSync(TARGET_ROOT, { recursive: true, force: true });
fs.mkdirSync(path.join(TARGET_ROOT, "data", "raw"), { recursive: true });
fs.mkdirSync(path.join(TARGET_ROOT, "data", "index"), { recursive: true });

const deploymentsSrc = path.join(REPO_ROOT, "deployments.json");
if (fs.existsSync(deploymentsSrc)) {
  fs.copyFileSync(deploymentsSrc, path.join(TARGET_ROOT, "deployments.json"));
}

const rawDir = path.join(REPO_ROOT, "data", "raw");
if (fs.existsSync(rawDir)) {
  for (const file of fs.readdirSync(rawDir)) {
    if (file.endsWith(".csv")) {
      fs.copyFileSync(path.join(rawDir, file), path.join(TARGET_ROOT, "data", "raw", file));
    }
  }
}

const indexDir = path.join(REPO_ROOT, "data", "index");
const manifestDates = [];
if (fs.existsSync(indexDir)) {
  for (const file of fs.readdirSync(indexDir).sort()) {
    if (file.endsWith(".json")) {
      fs.copyFileSync(path.join(indexDir, file), path.join(TARGET_ROOT, "data", "index", file));
      manifestDates.push(file.replace(/\.json$/, ""));
    }
  }
}

fs.writeFileSync(
  path.join(TARGET_ROOT, "data", "manifest.json"),
  JSON.stringify({ dates: manifestDates.sort().reverse() }, null, 2) + "\n",
);
console.log(`Synced _teika web data (${manifestDates.length} index days).`);
