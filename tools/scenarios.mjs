// Named situations the screen has to handle, each producing the variables the
// template receives. Used by the preview renderer and the build's sample data.
import { loadTransform, makeInput } from "./harness.mjs";
import { makeSeries, makeDexcom, FIELDS } from "./mock-dexcom.mjs";

export const NOW = Date.UTC(2026, 11, 11, 19, 37, 20); // 14:37 in New York
const MINUTE = 60000;
const MMOL = { ...FIELDS, units: "mmol/L", low: "3.9", high: "10", urgent_low: "3", urgent_high: "13.9" };

export const SCENARIOS = {
  nominal: { series: { end: 104, trend: "Flat" } },
  rising: { series: { end: 146, trend: "SingleUp" } },
  rising_fast: { series: { end: 168, trend: "DoubleUp" } },
  high: { series: { end: 214, trend: "FortyFiveUp", swing: 1.3 } },
  urgent_high: { series: { end: 312, trend: "SingleUp", swing: 1.5 } },
  low: { series: { end: 64, trend: "FortyFiveDown", swing: 0.6 } },
  urgent_low: { series: { end: 48, trend: "DoubleDown", swing: 0.6 } },
  two_digits: { series: { end: 88, trend: "Flat", swing: 0.5 } },
  gaps: { series: { end: 122, trend: "FortyFiveDown", gaps: [[40, 75], [300, 420]] } },
  stale: { series: { end: 131, trend: "Flat", lagMin: 47 } },
  sensor_low: { rows: (now) => [{ WT: `Date(${now - 2 * MINUTE})`, Value: 39, Trend: "SingleDown" }] },
  nodata: { rows: () => [] },
  auth: { fields: { ...FIELDS, dexcom_password: "wrong" } },
  link_recent: { series: { end: 118 }, failAfter: 5 },
  link_long: { series: { end: 118 }, failAfter: 40 },
  setup: { fields: {} },
  mmol: { fields: MMOL, series: { end: 104, trend: "Flat" } },
  mmol_high: { fields: MMOL, series: { end: 224, trend: "SingleUp", swing: 1.3 } },
};

export async function runScenario(name, now = NOW) {
  const s = SCENARIOS[name];
  if (!s) throw new Error(`Unknown scenario "${name}". Known: ${Object.keys(SCENARIOS).join(", ")}`);
  const fields = s.fields ?? FIELDS;
  const rows = s.rows ? s.rows(now) : makeSeries({ now, ...(s.series ?? {}) });
  const dexcom = makeDexcom({ rows });
  let out = await loadTransform({ fetch: dexcom.fetch, now }).run(makeInput({ fields }));
  if (s.failAfter) {
    const later = now + s.failAfter * MINUTE;
    const state = JSON.parse(JSON.stringify(out.trmnl_state));
    out = await loadTransform({ fetch: makeDexcom({ failNetwork: true }).fetch, now: later }).run(makeInput({ fields, state }));
  }
  const { trmnl_state, ...view } = out;
  return view;
}
