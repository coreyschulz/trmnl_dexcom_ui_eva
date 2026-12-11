// Packs src/ into dist/glucose-surveillance.zip, the archive TRMNL imports
// (Plugins > Private Plugin > Import new).
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const FILES = ["settings.yml", "full.liquid", "shared.liquid", "transform.js"];
const LIMIT = 100_000; // TRMNL's per-file cap

for (const f of FILES) {
  const size = statSync(new URL(`src/${f}`, root)).size;
  console.log(`${f.padEnd(16)} ${String(size).padStart(6)} bytes`);
  if (size > LIMIT) throw new Error(`${f} is over TRMNL's ${LIMIT}-byte limit`);
}
mkdirSync(new URL("dist/", root), { recursive: true });
const zip = fileURLToPath(new URL("dist/glucose-surveillance.zip", root));
rmSync(zip, { force: true });
// -X leaves out the builder's user and group ids, which zip records by default.
execFileSync("zip", ["-j", "-q", "-X", zip, ...FILES.map((f) => fileURLToPath(new URL(`src/${f}`, root)))]);
console.log(`dist/glucose-surveillance.zip ${statSync(zip).size} bytes`);
