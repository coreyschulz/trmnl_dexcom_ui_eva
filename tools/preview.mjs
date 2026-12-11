// Renders the plugin the way TRMNL does (Liquid -> framework page -> Firefox
// screenshot -> 1-bit) for mock scenarios, into preview/<scenario>.png.
//
//   node tools/preview.mjs                 every scenario
//   node tools/preview.mjs nominal low     just these
//   node tools/preview.mjs --json out.json render variables from a file (see tools/live.mjs)
//   --bleed  keep TRMNL's default screen padding      --2x  double the pixels for a closer look
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { Liquid } from "liquidjs";
import { firefox } from "playwright";
import { PNG } from "pngjs";
import { SCENARIOS, runScenario } from "./scenarios.mjs";

const root = new URL("../", import.meta.url);
const cache = new URL(".cache/", root);
const FRAMEWORK = {
  "https://trmnl.com/css/latest/plugins.css": "plugins.css",
  "https://trmnl.com/js/latest/plugins.js": "plugins.js",
};

async function framework() {
  mkdirSync(cache, { recursive: true });
  for (const [url, file] of Object.entries(FRAMEWORK)) {
    if (existsSync(new URL(file, cache))) continue;
    console.log(`fetching ${url}`);
    const res = await fetch(url, { headers: { "User-Agent": "trmnl-plugin-preview/0.1" } });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    writeFileSync(new URL(file, cache), Buffer.from(await res.arrayBuffer()));
  }
}

export function page(markup, { bleed = false } = {}) {
  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8">
    <link rel="stylesheet" href="https://trmnl.com/css/latest/plugins.css">
    <script type="module" src="https://trmnl.com/js/latest/plugins.js"></script>
  </head>
  <body class="environment trmnl">
    <div class="screen${bleed ? "" : " screen--no-bleed"}">
      <div class="view view--full">
${markup}
      </div>
    </div>
  </body>
</html>`;
}

export async function renderMarkup(view) {
  const liquid = new Liquid({ strictFilters: true });
  const source = readFileSync(new URL("src/shared.liquid", root), "utf8") + readFileSync(new URL("src/full.liquid", root), "utf8");
  return liquid.parseAndRender(source, { ...view, trmnl: { user: {}, device: { width: 800, height: 480 } } });
}

// What the panel shows: every pixel black or white.
function oneBit(buffer) {
  const png = PNG.sync.read(buffer);
  let gray = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    const lum = 0.299 * png.data[i] + 0.587 * png.data[i + 1] + 0.114 * png.data[i + 2];
    if (lum > 8 && lum < 247) gray++;
    const v = lum >= 128 ? 255 : 0;
    png.data[i] = png.data[i + 1] = png.data[i + 2] = v;
    png.data[i + 3] = 255;
  }
  return { png: PNG.sync.write(png), gray: (100 * gray) / (png.width * png.height), width: png.width, height: png.height };
}

async function main() {
  const args = process.argv.slice(2);
  const bleed = args.includes("--bleed");
  const zoom = args.includes("--2x");
  const jsonAt = args.indexOf("--json");
  const names = args.filter((a, i) => !a.startsWith("--") && (jsonAt < 0 || i !== jsonAt + 1));
  const jobs = jsonAt >= 0
    ? [["live", JSON.parse(readFileSync(args[jsonAt + 1], "utf8"))]]
    : await Promise.all((names.length ? names : Object.keys(SCENARIOS)).map(async (n) => [n, await runScenario(n)]));

  await framework();
  mkdirSync(new URL("preview/", root), { recursive: true });
  const browser = await firefox.launch();
  const context = await browser.newContext({ viewport: { width: 800, height: 480 }, deviceScaleFactor: 1 });
  await context.route("https://trmnl.com/**", (route) => {
    const file = FRAMEWORK[route.request().url()];
    if (!file) return route.abort();
    route.fulfill({ path: new URL(file, cache).pathname, contentType: file.endsWith(".css") ? "text/css" : "text/javascript" });
  });
  for (const [name, view] of jobs) {
    const tab = await context.newPage();
    const errors = [];
    tab.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    tab.on("pageerror", (e) => errors.push(String(e)));
    await tab.setContent(page(await renderMarkup(view), { bleed }), { waitUntil: "load" });
    await tab.waitForFunction(() => window.TRMNL_PLUGINS_READY === true, null, { timeout: 5000 }).catch(() => errors.push("TRMNL_PLUGINS_READY never set"));
    await tab.evaluate(() => document.fonts.ready);
    const shot = oneBit(await tab.screenshot());
    let out = shot.png;
    if (zoom) {
      const src = PNG.sync.read(shot.png);
      const big = new PNG({ width: src.width * 2, height: src.height * 2 });
      for (let y = 0; y < big.height; y++) for (let x = 0; x < big.width; x++) {
        const s = ((y >> 1) * src.width + (x >> 1)) * 4, d = (y * big.width + x) * 4;
        big.data[d] = big.data[d + 1] = big.data[d + 2] = src.data[s]; big.data[d + 3] = 255;
      }
      out = PNG.sync.write(big);
    }
    writeFileSync(new URL(`preview/${name}.png`, root), out);
    console.log(`preview/${name}.png  ${shot.width}x${shot.height}  antialiased ${shot.gray.toFixed(1)}%${errors.length ? "  ERRORS: " + errors.join(" | ") : ""}`);
    await tab.close();
  }
  await browser.close();
}

if (import.meta.url === new URL(process.argv[1], "file://").href) await main();
