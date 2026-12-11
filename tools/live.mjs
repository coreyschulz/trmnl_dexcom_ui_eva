// Runs the real transform against the real Dexcom Share service with the
// credentials in .env, exactly as TRMNL will, then renders preview/live.png.
// The session and any login hold are kept in .cache/live-state.json between
// runs, so repeated runs do not hammer Dexcom's login.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadTransform, makeInput } from "./harness.mjs";
import { loadEnv } from "./env.mjs";

const env = loadEnv();
const cache = new URL("../.cache/", import.meta.url);
const stateFile = new URL("live-state.json", cache);
const viewFile = new URL("live.json", cache);

if (!env.DEXCOM_USERNAME || !env.DEXCOM_PASSWORD) {
  console.error("Set DEXCOM_USERNAME and DEXCOM_PASSWORD in .env first (see .env.example).");
  process.exit(1);
}
const fields = {
  dexcom_username: env.DEXCOM_USERNAME,
  dexcom_password: env.DEXCOM_PASSWORD,
  dexcom_region: env.DEXCOM_REGION || "us",
  units: env.UNITS || "mg/dL",
  low: env.LOW, high: env.HIGH, urgent_low: env.URGENT_LOW, urgent_high: env.URGENT_HIGH,
};
const zone = env.TIME_ZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {};

const started = Date.now();
const out = await loadTransform().run(makeInput({ fields, state, zone }));
const elapsed = Date.now() - started;
const { trmnl_state, ...view } = out;
mkdirSync(cache, { recursive: true });
writeFileSync(stateFile, JSON.stringify(trmnl_state));
writeFileSync(viewFile, JSON.stringify(view));

console.log(`state    ${view.state} (CODE:${view.status.code} ${view.status.en})`);
console.log(`value    ${view.glyphs.join("")} ${view.unit}   delta ${view.delta}   trend ${view.trend.en}`);
console.log(`reading  ${view.time.reading} (${view.time.age} min before ${view.time.rendered} ${zone})`);
console.log(`graph    ${view.graph.pts.length} points in 3 h;  24 h: avg ${view.day.avg}, in range ${view.day.tir}%, span ${view.day.span}`);
if (view.notice) console.log(`notice   ${view.notice.text} [${view.notice.code}]`);
console.log(`took     ${elapsed} ms (TRMNL allows 5000);  variables ${JSON.stringify(view).length} bytes;  state ${JSON.stringify(trmnl_state).length} bytes`);

if (!process.argv.includes("--no-render")) {
  execFileSync(process.execPath, [fileURLToPath(new URL("preview.mjs", import.meta.url)), "--json", fileURLToPath(viewFile)], { stdio: "inherit" });
}
