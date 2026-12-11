import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { loadTransform, makeInput } from "../tools/harness.mjs";
import { makeSeries, makeDexcom, FIELDS } from "../tools/mock-dexcom.mjs";

const NOW = Date.UTC(2026, 11, 11, 19, 37, 20); // 14:37 in New York
const MINUTE = 60000;

async function runOnce({ behavior = {}, fields = FIELDS, state = {}, now = NOW, dexcom } = {}) {
  dexcom = dexcom || makeDexcom(behavior);
  const { run } = loadTransform({ fetch: dexcom.fetch, now });
  const out = await run(makeInput({ fields, state }));
  return { out, dexcom, state: JSON.parse(JSON.stringify(out.trmnl_state)) };
}

test("first run logs in, reads, and reports a nominal reading", async () => {
  const rows = makeSeries({ now: NOW, end: 104, trend: "Flat" });
  const { out, dexcom, state } = await runOnce({ behavior: { rows } });
  assert.deepEqual(dexcom.calls, ["General/AuthenticatePublisherAccount", "General/LoginPublisherAccountById", "Publisher/ReadPublisherLatestGlucoseValues"]);
  assert.equal(out.state, "nominal");
  assert.deepEqual(out.glyphs, ["1", "0", "4"]);
  assert.equal(out.unit, "MG/DL");
  assert.equal(out.time.reading, "14:35");
  assert.equal(out.time.rendered, "14:37");
  assert.equal(out.time.age, "2");
  assert.equal(out.trend.en, "STEADY");
  assert.equal(out.graph.pts.length, 36);
  assert.equal(out.day.n, 288);
  assert.equal(out.day.tir + out.day.lo + out.day.hi, 100);
  assert.equal(out.notice, null);
  assert.ok(state.sid && state.aid);
});

test("a cached session costs one call; an expired one is renewed without re-authenticating", async () => {
  const rows = makeSeries({ now: NOW });
  const dexcom = makeDexcom({ rows });
  const first = await runOnce({ dexcom });
  dexcom.calls.length = 0;
  const second = await runOnce({ dexcom, state: first.state });
  assert.deepEqual(dexcom.calls, ["Publisher/ReadPublisherLatestGlucoseValues"]);
  dexcom.expire();
  dexcom.calls.length = 0;
  const third = await runOnce({ dexcom, state: second.state });
  assert.deepEqual(dexcom.calls, ["Publisher/ReadPublisherLatestGlucoseValues", "General/LoginPublisherAccountById", "Publisher/ReadPublisherLatestGlucoseValues"]);
  assert.equal(third.out.state, "nominal");
  assert.notEqual(third.state.sid, second.state.sid);
});

test("value thresholds map to states", async () => {
  const cases = [[50, "urgent_low", 2], [65, "low", 1], [70, "nominal", 0], [180, "nominal", 0], [200, "high", 1], [260, "urgent_high", 2]];
  for (const [end, state, level] of cases) {
    const { out } = await runOnce({ behavior: { rows: makeSeries({ now: NOW, end }) } });
    assert.equal(out.state, state, `value ${end}`);
    assert.equal(out.level, level);
  }
});

test("delta and trend come from the newest readings", async () => {
  const { out } = await runOnce({ behavior: { rows: makeSeries({ now: NOW, end: 150, trend: "DoubleUp" }) } });
  assert.equal(out.trend.en, "RISING FAST");
  assert.equal(out.trend.fast, true);
  assert.equal(out.trend.rot, -90);
  assert.match(out.delta, /^\+\d+$/);
});

test("mmol/L formats values, thresholds and labels", async () => {
  const fields = { ...FIELDS, units: "mmol/L", low: "3.9", high: "10" };
  const { out } = await runOnce({ fields, behavior: { rows: makeSeries({ now: NOW, end: 104 }) } });
  assert.deepEqual(out.glyphs, ["5", ".", "8"]);
  assert.equal(out.unit, "MMOL/L");
  assert.equal(out.graph.low, 70);
  assert.equal(out.graph.high, 180);
  assert.equal(out.graph.low_label, "3.9");
  assert.equal(out.graph.high_label, "10.0");
  assert.deepEqual(out.graph.grid.map((g) => g.label), ["15"]); // 5 would collide with the 3.9 label
});

test("readings older than 15 minutes are a lost signal, with the last value kept", async () => {
  const rows = makeSeries({ now: NOW, end: 131, lagMin: 42 });
  const { out } = await runOnce({ behavior: { rows } });
  assert.equal(out.state, "stale");
  assert.equal(out.level, 3);
  assert.equal(out.live, false);
  assert.deepEqual(out.glyphs, ["1", "3", "1"]);
  assert.equal(out.time.age, "42");
  assert.equal(out.delta, "--");
  assert.equal(out.trend.arrows, 0);
});

test("an empty account reports no data", async () => {
  const { out } = await runOnce({ behavior: { rows: [] } });
  assert.equal(out.state, "nodata");
  assert.deepEqual(out.glyphs, ["-", "-", "-"]);
});

test("sensor LOW and HIGH sentinels are spelled out", async () => {
  const lo = await runOnce({ behavior: { rows: [{ WT: `Date(${NOW - MINUTE})`, Value: 39, Trend: "Flat" }] } });
  assert.deepEqual(lo.out.glyphs, ["L", "O"]);
  assert.equal(lo.out.state, "urgent_low");
  const hi = await runOnce({ behavior: { rows: [{ WT: `Date(${NOW - MINUTE})`, Value: 401, Trend: 4 }] } });
  assert.deepEqual(hi.out.glyphs, ["H", "I"]);
  assert.equal(hi.out.trend.en, "STEADY");
});

test("a wrong password is reported and not retried until the hold expires", async () => {
  const dexcom = makeDexcom({ rows: makeSeries({ now: NOW }) });
  const fields = { ...FIELDS, dexcom_password: "wrong" };
  const first = await runOnce({ dexcom, fields });
  assert.equal(first.out.state, "auth");
  assert.equal(first.out.notice.code, "AccountPasswordInvalid");
  assert.deepEqual(first.out.help, ["DEXCOM REJECTED THE LOGIN", "CHECK USERNAME + PASSWORD"]);
  dexcom.calls.length = 0;
  const held = await runOnce({ dexcom, fields, state: first.state, now: NOW + 5 * MINUTE });
  assert.equal(held.out.state, "auth");
  assert.deepEqual(dexcom.calls, []);
  const later = await runOnce({ dexcom, fields, state: held.state, now: NOW + 21 * MINUTE });
  assert.equal(dexcom.calls.length, 1);
  assert.equal(later.out.state, "auth");
  // Correcting the password takes effect at once.
  const fixed = await runOnce({ dexcom, state: later.state, now: NOW + 22 * MINUTE });
  assert.notEqual(fixed.out.state, "auth");
});

test("a network failure keeps showing the cached reading, then calls it a link failure", async () => {
  const good = await runOnce({ behavior: { rows: makeSeries({ now: NOW, end: 118 }) } });
  const soon = await runOnce({ behavior: { failNetwork: true }, state: good.state, now: NOW + 5 * MINUTE });
  assert.equal(soon.out.state, "nominal");
  assert.deepEqual(soon.out.glyphs, ["1", "1", "8"]);
  assert.equal(soon.out.notice.state, "link");
  assert.equal(soon.out.time.age, "7");
  assert.equal(soon.state.sid, good.state.sid);
  const late = await runOnce({ behavior: { hang: true }, state: soon.state, now: NOW + 30 * MINUTE });
  assert.equal(late.out.state, "link");
  assert.equal(late.out.live, false);
  assert.deepEqual(late.out.glyphs, ["1", "1", "8"]);
  assert.equal(late.out.time.reading, "14:35");
});

test("missing credentials ask for setup without calling Dexcom", async () => {
  const { out, dexcom } = await runOnce({ fields: {} });
  assert.equal(out.state, "setup");
  assert.deepEqual(dexcom.calls, []);
});

test("output and saved state stay well inside TRMNL's size limits", async () => {
  const { out, state } = await runOnce({ behavior: { rows: makeSeries({ now: NOW, end: 104 }) } });
  const { trmnl_state, ...view } = out;
  assert.ok(JSON.stringify(view).length < 4500, `view is ${JSON.stringify(view).length} bytes`);
  assert.ok(JSON.stringify(state).length < 6000, `state is ${JSON.stringify(state).length} bytes`);
});

test("the file runs under TRMNL's Node wrapper (input const, run awaited)", () => {
  // Mirrors the harness TRMNL wraps Serverless code in.
  const code = readFileSync(new URL("../src/transform.js", import.meta.url), "utf8");
  const wrapped = `const input = JSON.parse(require('fs').readFileSync(0, 'utf8'));
${code}
let output;
if (typeof run === "function") { output = run(input); } else { output = input; }
Promise.resolve(output).then((o) => process.stdout.write(JSON.stringify(o)));`;
  const done = spawnSync(process.execPath, ["-e", wrapped], { input: JSON.stringify(makeInput({ fields: {} })), encoding: "utf8" });
  assert.equal(done.status, 0, done.stderr);
  const out = JSON.parse(done.stdout);
  assert.equal(out.state, "setup");
  assert.equal(out.status.code, "900");
});

test("an unexpected failure is reported on screen rather than thrown", async () => {
  const { run } = loadTransform({ fetch: async () => { throw new Error("unused"); }, now: NOW });
  const out = await run({ trmnl: { user: { time_zone_iana: "America/New_York" }, plugin_settings: { custom_fields_values: { dexcom_username: { toString() { throw new Error("boom"); } }, dexcom_password: "x" } }, state: { keep: 1 } } });
  assert.equal(out.fatal, "BOOM");
  assert.deepEqual(out.trmnl_state, { keep: 1 });
});
