// Glucose telemetry for the TRMNL plugin. Runs on TRMNL Serverless (Node 20+)
// every time the plugin refreshes: logs in to Dexcom Share, reads the last 24 h
// of G7 readings and returns everything the Liquid template draws.
//
// TRMNL calls run(input) and awaits it. The same file runs locally through
// tools/harness.mjs, which supplies fetch.

const DEXCOM = {
  us: { base: "https://share2.dexcom.com/ShareWebServices/Services/", app: "d89443d2-327c-4a6f-89e5-496bbb0317db" },
  ous: { base: "https://shareous1.dexcom.com/ShareWebServices/Services/", app: "d89443d2-327c-4a6f-89e5-496bbb0317db" },
  jp: { base: "https://share.dexcom.jp/ShareWebServices/Services/", app: "d8665ade-9673-4e27-9ff6-92db4ce13d13" },
};
const USER_AGENT = "Dexcom Share/3.0.2.11 CFNetwork/711.2.23 Darwin/14.0.0";
const NULL_UUID = "00000000-0000-0000-0000-000000000000";
const MGDL_PER_MMOL = 18.016;

const MINUTE = 60000;
const BUDGET_MS = 4200; // TRMNL stops a transform at 5 s
const CALL_TIMEOUT_MS = 2500;
const STALE_AFTER_MIN = 15; // three missed G7 readings
const GRAPH_MIN = 180;
const DAY_MIN = 1440;
const STRIP_BUCKETS = 48; // 30 min each
const AUTH_HOLD_MIN = 20; // do not retry a rejected password sooner than this
const LOCKOUT_HOLD_MIN = 60;
const Y_MIN = 40;
const SENSOR_LOW = 39; // Dexcom reports "LOW" as 39 and "HIGH" as 401
const SENSOR_HIGH = 401;

// code: 0 none, 1 DoubleUp ... 7 DoubleDown, 8 NotComputable, 9 RateOutOfRange
const TREND_NAMES = ["None", "DoubleUp", "SingleUp", "FortyFiveUp", "Flat", "FortyFiveDown", "SingleDown", "DoubleDown", "NotComputable", "RateOutOfRange"];
// rot: degrees clockwise from "pointing right"
const TRENDS = {
  1: { arrows: 2, rot: -90, en: "RISING FAST", jp: "急上昇" },
  2: { arrows: 1, rot: -90, en: "RISING", jp: "上昇" },
  3: { arrows: 1, rot: -45, en: "RISING SLOW", jp: "微上昇" },
  4: { arrows: 1, rot: 0, en: "STEADY", jp: "安定" },
  5: { arrows: 1, rot: 45, en: "FALLING SLOW", jp: "微下降" },
  6: { arrows: 1, rot: 90, en: "FALLING", jp: "下降" },
  7: { arrows: 2, rot: 90, en: "FALLING FAST", jp: "急降下" },
};
const NO_TREND = { arrows: 0, rot: 0, en: "NO TREND", jp: "不明" };

// level: 0 nominal, 1 caution, 2 danger, 3 fault (no trustworthy current value)
const STATES = {
  nominal: { level: 0, code: "100", en: "NOMINAL", jp: "正常", tag: "範囲内" },
  high: { level: 1, code: "210", en: "HIGH", jp: "高血糖", tag: "注意" },
  urgent_high: { level: 2, code: "220", en: "VERY HIGH", jp: "高血糖", tag: "警告" },
  low: { level: 1, code: "310", en: "LOW", jp: "低血糖", tag: "警告" },
  urgent_low: { level: 2, code: "320", en: "URGENT LOW", jp: "低血糖", tag: "危険" },
  stale: { level: 3, code: "410", en: "SIGNAL LOST", jp: "信号途絶", tag: "無信号" },
  nodata: { level: 3, code: "420", en: "NO DATA", jp: "受信待機", tag: "待機中" },
  auth: { level: 3, code: "510", en: "AUTH FAILURE", jp: "認証失敗", tag: "要確認" },
  link: { level: 3, code: "520", en: "LINK FAILURE", jp: "通信障害", tag: "再試行" },
  setup: { level: 3, code: "900", en: "SETUP REQUIRED", jp: "設定未完了", tag: "要設定" },
};

// Shown in the graph bay when there is nothing to plot.
const HELP = {
  stale: ["SENSOR SILENT", "CHECK PHONE + SENSOR"],
  nodata: ["NO READINGS IN 24 HOURS", "IS DEXCOM SHARE ENABLED?"],
  auth: ["DEXCOM REJECTED THE LOGIN", "CHECK USERNAME + PASSWORD"],
  link: ["DEXCOM UNREACHABLE", "RETRYING EVERY REFRESH"],
  setup: ["ADD YOUR DEXCOM LOGIN", "IN THE PLUGIN SETTINGS"],
};

class DexcomError extends Error {
  // kind: session | auth | lockout | server | network | timeout
  constructor(kind, code, message) {
    super(message || code);
    this.kind = kind;
    this.code = code;
  }
}

function classify(status, data) {
  const code = (data && data.Code) || "";
  const message = (data && data.Message) || "";
  if (code === "SessionIdNotFound" || code === "SessionNotValid") return new DexcomError("session", code, message);
  if (code === "SSO_AuthenticateMaxAttemptsExceeded") return new DexcomError("lockout", code, message);
  if (code === "AccountPasswordInvalid") return new DexcomError("auth", code, message);
  if (code === "SSO_InternalError" && /Cannot Authenticate/i.test(message)) return new DexcomError("auth", code, message);
  if (code === "InvalidArgument" && /accountName|password|UUID/i.test(message)) return new DexcomError("auth", code, message);
  return new DexcomError("server", code || "HTTP" + status, message || "HTTP " + status);
}

async function dexcomPost(cfg, path, query, body, deadline) {
  const ms = Math.min(CALL_TIMEOUT_MS, deadline - Date.now());
  if (ms < 250) throw new DexcomError("timeout", "Budget", "no time left for " + path);
  const url = DEXCOM[cfg.region].base + path + (query ? "?" + new URLSearchParams(query) : "");
  let res, text;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": USER_AGENT },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(ms),
    });
    text = await res.text();
  } catch (e) {
    const timedOut = e && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new DexcomError(timedOut ? "timeout" : "network", (e && e.name) || "FetchError", (e && e.message) || "fetch failed");
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    data = undefined;
  }
  if (!res.ok) throw classify(res.status, data);
  if (data === undefined) throw new DexcomError("server", "InvalidJSON", "Dexcom answered with something other than JSON");
  return data;
}

function isUuid(v) {
  return typeof v === "string" && /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v) && v !== NULL_UUID;
}

async function login(cfg, session, deadline) {
  if (!session.aid) {
    const aid = await dexcomPost(cfg, "General/AuthenticatePublisherAccount", null,
      { accountName: cfg.username, password: cfg.password, applicationId: DEXCOM[cfg.region].app }, deadline);
    if (!isUuid(aid)) throw new DexcomError("auth", "AccountIdInvalid", "Dexcom returned no account id");
    session.aid = aid;
  }
  const sid = await dexcomPost(cfg, "General/LoginPublisherAccountById", null,
    { accountId: session.aid, password: cfg.password, applicationId: DEXCOM[cfg.region].app }, deadline);
  if (!isUuid(sid)) throw new DexcomError("auth", "SessionIdInvalid", "Dexcom returned no session id");
  session.sid = sid;
}

function readLatest(cfg, session, deadline) {
  return dexcomPost(cfg, "Publisher/ReadPublisherLatestGlucoseValues",
    { sessionId: session.sid, minutes: String(DAY_MIN), maxCount: "288" }, {}, deadline);
}

// Reuses the cached session; logs in again only when Dexcom says it expired.
async function fetchReadings(cfg, session, deadline) {
  if (isUuid(session.sid)) {
    try {
      return await readLatest(cfg, session, deadline);
    } catch (e) {
      if (e.kind !== "session") throw e;
      session.sid = undefined;
    }
  }
  await login(cfg, session, deadline);
  return await readLatest(cfg, session, deadline);
}

function trendCode(raw) {
  if (typeof raw === "number" && raw >= 0 && raw <= 9) return Math.trunc(raw);
  const i = TREND_NAMES.findIndex((n) => n.toLowerCase() === String(raw).toLowerCase());
  return i < 0 ? 0 : i;
}

// Dexcom rows -> [{t: epoch ms, v: mg/dL, tr: trend code}], oldest first.
function normalize(rows) {
  if (!Array.isArray(rows)) return [];
  const byTime = new Map();
  for (const row of rows) {
    const m = /Date\((\d+)/.exec((row && (row.WT || row.ST || row.DT)) || "");
    const v = Number(row && row.Value);
    if (!m || !Number.isFinite(v) || v <= 0) continue;
    const t = Number(m[1]);
    byTime.set(t, { t, v, tr: trendCode(row.Trend) });
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

function fingerprint(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

function readConfig(trmnl) {
  const f = (trmnl.plugin_settings && trmnl.plugin_settings.custom_fields_values) || {};
  const text = (v) => (v === undefined || v === null ? "" : String(v).trim());
  const regionText = text(f.dexcom_region).toLowerCase();
  const region = /jp|japan/.test(regionText) ? "jp" : /ous|outside|international|europe/.test(regionText) ? "ous" : "us";
  const mmol = /mmol/i.test(text(f.units));
  // Thresholds may be typed in either unit; anything under 30 can only be mmol/L.
  const threshold = (v, fallback) => {
    const n = Number(text(v));
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.round(n < 30 ? n * MGDL_PER_MMOL : n);
  };
  const low = threshold(f.low, 70);
  const high = Math.max(threshold(f.high, 180), low + 20);
  const cfg = {
    username: text(f.dexcom_username),
    password: f.dexcom_password === undefined || f.dexcom_password === null ? "" : String(f.dexcom_password),
    region,
    mmol,
    low,
    high,
    urgentLow: Math.min(threshold(f.urgent_low, 55), low),
    urgentHigh: Math.max(threshold(f.urgent_high, 250), high),
  };
  cfg.fp = fingerprint([cfg.region, cfg.username, cfg.password].join("\n"));
  return cfg;
}

function clock(trmnl) {
  const user = trmnl.user || {};
  let zone = user.time_zone_iana;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
  } catch (e) {
    zone = undefined;
  }
  const shift = zone ? 0 : (Number(user.utc_offset) || 0) * 1000;
  const parts = (ms) => {
    const fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone || "UTC", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    const out = {};
    for (const p of fmt.formatToParts(new Date(ms + shift))) out[p.type] = p.value;
    return out;
  };
  return {
    hm: (ms) => { const p = parts(ms); return p.hour + ":" + p.minute; },
    date: (ms) => { const p = parts(ms); return p.year + "." + p.month + "." + p.day; },
    minuteOfHour: (ms) => Number(parts(ms).minute),
    hour: (ms) => parts(ms).hour,
  };
}

function classOf(v, cfg) {
  return v < cfg.low ? 1 : v > cfg.high ? 2 : 0;
}

function dayStats(series, now, cfg, show) {
  const day = series.filter((r) => r.t > now - DAY_MIN * MINUTE && r.t <= now + MINUTE);
  const buckets = Array.from({ length: STRIP_BUCKETS }, () => []);
  const width = (DAY_MIN / STRIP_BUCKETS) * MINUTE;
  for (const r of day) {
    const i = STRIP_BUCKETS - 1 - Math.floor(Math.max(0, now - r.t) / width);
    if (i >= 0) buckets[i].push(r.v);
  }
  const strip = buckets.map((b) => {
    if (!b.length) return [0, 0];
    const mean = b.reduce((a, x) => a + x, 0) / b.length;
    return [Math.round(Math.min(300, Math.max(Y_MIN, mean))), classOf(mean, cfg)];
  });
  if (!day.length) return { n: 0, avg: "--", span: "--", tir: 0, lo: 0, hi: 0, strip };
  const values = day.map((r) => r.v);
  const lo = Math.round((100 * values.filter((v) => v < cfg.low).length) / values.length);
  const hi = Math.round((100 * values.filter((v) => v > cfg.high).length) / values.length);
  return {
    n: values.length,
    avg: show(values.reduce((a, x) => a + x, 0) / values.length),
    span: show(Math.min(...values)) + "–" + show(Math.max(...values)),
    tir: Math.max(0, 100 - lo - hi),
    lo,
    hi,
    strip,
  };
}

// Everything the template needs, from a reading series (possibly the cached
// one) and an optional problem ({state: auth|link|setup, code, text}).
function buildView(series, day, now, cfg, problem, trmnl) {
  const time = clock(trmnl);
  const show = (v) => (cfg.mmol ? (v / MGDL_PER_MMOL).toFixed(1) : String(Math.round(v)));
  const last = series.length ? series[series.length - 1] : null;
  const age = last ? Math.max(0, Math.floor((now - last.t) / MINUTE)) : null;

  let state;
  if (!last) state = problem ? problem.state : "nodata";
  else if (age > STALE_AFTER_MIN) state = problem ? problem.state : "stale";
  else if (last.v < cfg.urgentLow) state = "urgent_low";
  else if (last.v < cfg.low) state = "low";
  else if (last.v > cfg.urgentHigh) state = "urgent_high";
  else if (last.v > cfg.high) state = "high";
  else state = "nominal";
  const info = STATES[state];
  const live = info.level < 3;

  let glyphs = ["-", "-", "-"];
  if (last) {
    if (last.v <= SENSOR_LOW) glyphs = ["L", "O"];
    else if (last.v >= SENSOR_HIGH) glyphs = ["H", "I"];
    else glyphs = show(last.v).split("");
  }

  let delta = "--";
  if (last && live) {
    const prev = [...series].reverse().find((r) => last.t - r.t >= 2.5 * MINUTE && last.t - r.t <= 7.5 * MINUTE);
    if (prev) {
      const d = last.v - prev.v;
      const shown = cfg.mmol ? Math.abs(d / MGDL_PER_MMOL).toFixed(1) : String(Math.abs(Math.round(d)));
      delta = (d > 0 ? "+" : d < 0 ? "-" : "±") + shown;
    }
  }

  const t = (live && last && TRENDS[last.tr]) || NO_TREND;
  const trend = { arrows: t.arrows, rot: t.rot, en: t.en, jp: t.jp, fast: t.arrows === 2 };

  const recent = series.filter((r) => r.t >= now - GRAPH_MIN * MINUTE && r.t <= now + MINUTE);
  const ymax = recent.some((r) => r.v > 300) ? 400 : 300;
  const pts = recent.map((r) => [
    Math.max(0, Math.round((now - r.t) / MINUTE)),
    Math.round(Math.min(ymax, Math.max(Y_MIN, r.v))),
    classOf(r.v, cfg),
  ]);
  // Gridlines on round numbers of the display unit, dropped where their label
  // would collide with a threshold label.
  const step = cfg.mmol ? 5 * MGDL_PER_MMOL : 100;
  const clear = (ymax - Y_MIN) / 10;
  const grid = [1, 2, 3, 4]
    .map((k) => k * step)
    .filter((v) => v <= ymax && Math.abs(v - cfg.low) >= clear && Math.abs(v - cfg.high) >= clear)
    .map((v) => ({ v: Math.round(v), label: String(Math.round(cfg.mmol ? v / MGDL_PER_MMOL : v)) }));
  const ticks = [];
  for (let m = time.minuteOfHour(now) % 30; m <= GRAPH_MIN; m += 30) {
    const at = now - m * MINUTE;
    const onHour = time.minuteOfHour(at) === 0;
    ticks.push({ m, label: onHour ? time.hour(at) + ":00" : "" });
  }

  return {
    state,
    level: info.level,
    live,
    status: { en: info.en, jp: info.jp, tag: info.tag, code: info.code },
    glyphs,
    unit: cfg.mmol ? "MMOL/L" : "MG/DL",
    delta,
    trend,
    time: {
      reading: last ? time.hm(last.t) : "--:--",
      age: age === null ? "--" : age > 999 ? "999+" : String(age),
      rendered: time.hm(now),
      date: time.date(now),
    },
    graph: {
      ymin: Y_MIN, ymax, low: cfg.low, high: cfg.high,
      low_label: show(cfg.low), high_label: show(cfg.high),
      pts, grid, ticks,
    },
    day,
    help: HELP[state] || null,
    notice: problem ? { state: problem.state, code: problem.code || "", text: problem.text } : null,
  };
}

// TRMNL keeps showing the previous frame when a transform throws, which would
// leave a stale number on screen with no sign of trouble. Report instead.
async function run(input) {
  try {
    return await refresh(input);
  } catch (e) {
    const saved = input && input.trmnl && input.trmnl.state;
    return {
      fatal: String((e && e.message) || e).toUpperCase().slice(0, 56),
      trmnl_state: saved && typeof saved === "object" ? saved : {},
    };
  }
}

async function refresh(input) {
  const now = Date.now();
  const trmnl = (input && input.trmnl) || {};
  const cfg = readConfig(trmnl);
  const saved = trmnl.state && typeof trmnl.state === "object" && trmnl.state.fp === cfg.fp ? trmnl.state : {};
  const session = { aid: saved.aid, sid: saved.sid };
  let hold = saved.hold;
  let cache = saved.cache;
  let series = null;
  let problem = null;

  if (!cfg.username || !cfg.password) {
    problem = { state: "setup", text: "ADD DEXCOM LOGIN IN PLUGIN SETTINGS" };
  } else if (hold && hold.until > now) {
    // A rejected login is not retried every refresh: repeated failures lock the Dexcom account.
    problem = { state: "auth", code: hold.code, text: hold.text };
  } else {
    hold = undefined;
    try {
      series = normalize(await fetchReadings(cfg, session, now + BUDGET_MS));
    } catch (e) {
      const kind = e instanceof DexcomError ? e.kind : "server";
      const code = (e && e.code) || (e && e.name) || "Error";
      if (kind === "auth" || kind === "lockout") {
        session.aid = undefined;
        session.sid = undefined;
        const text = kind === "lockout" ? "LOGIN LOCKED BY DEXCOM: RETRY IN " + LOCKOUT_HOLD_MIN + " MIN" : "LOGIN REJECTED: CHECK USERNAME + PASSWORD";
        hold = { until: now + (kind === "lockout" ? LOCKOUT_HOLD_MIN : AUTH_HOLD_MIN) * MINUTE, code, text };
        problem = { state: "auth", code, text };
      } else {
        problem = { state: "link", code, text: "DEXCOM UNREACHABLE: " + String(code).toUpperCase().slice(0, 24) };
      }
    }
  }

  const show = (v) => (cfg.mmol ? (v / MGDL_PER_MMOL).toFixed(1) : String(Math.round(v)));
  let day;
  if (series) {
    day = dayStats(series, now, cfg, show);
    cache = {
      rd: series.filter((r) => r.t >= now - GRAPH_MIN * MINUTE).map((r) => [Math.round(r.t / 1000), r.v, r.tr]),
      day,
    };
  } else {
    // Fall back to what the last good run saw, so the screen can say how old it is.
    series = ((cache && cache.rd) || []).map((r) => ({ t: r[0] * 1000, v: r[1], tr: r[2] }));
    day = (cache && cache.day) || dayStats([], now, cfg, show);
  }

  const view = buildView(series, day, now, cfg, problem, trmnl);
  view.trmnl_state = { fp: cfg.fp, aid: session.aid, sid: session.sid, hold, cache };
  return view;
}
