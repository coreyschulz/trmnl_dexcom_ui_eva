// Downloads the image TRMNL is currently serving to the device (the real,
// server-rendered frame) to preview/device.png. Needs TRMNL_DEVICE_KEY in .env.
// Does not advance the device's playlist.
import { mkdirSync, writeFileSync } from "node:fs";
import { loadEnv } from "./env.mjs";

const env = loadEnv();
if (!env.TRMNL_DEVICE_KEY) {
  console.error("Set TRMNL_DEVICE_KEY in .env (Devices > Edit > Developer perks).");
  process.exit(1);
}
const headers = { "Access-Token": env.TRMNL_DEVICE_KEY, "User-Agent": "glucose-surveillance-dev/0.1" };
const res = await fetch("https://trmnl.com/api/display/current", { headers });
const body = await res.json();
if (!res.ok || !body.image_url) {
  console.error(`TRMNL answered ${res.status}: ${JSON.stringify(body)}`);
  process.exit(1);
}
const image = Buffer.from(await (await fetch(body.image_url)).arrayBuffer());
mkdirSync(new URL("../preview/", import.meta.url), { recursive: true });
writeFileSync(new URL("../preview/device.png", import.meta.url), image);
console.log(`preview/device.png  ${image.length} bytes  (${body.filename}, device checks in every ${body.refresh_rate}s)`);
