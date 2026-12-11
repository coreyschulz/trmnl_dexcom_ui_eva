// A stand-in for the Dexcom Share service: plausible glucose curves plus a
// fetch() that speaks the three endpoints the transform calls.

const MINUTE = 60000;
const TREND_PER_5MIN = { DoubleUp: 17, SingleUp: 11, FortyFiveUp: 6, Flat: 0, FortyFiveDown: -6, SingleDown: -11, DoubleDown: -17 };

function noise(i) {
  const x = Math.sin(i * 12.9898) * 43758.5453;
  return (x - Math.floor(x) - 0.5) * 2;
}

// 24 h of 5-minute readings ending `lagMin` before `now` at `end` mg/dL and
// moving the way `trend` says. `gaps` are [fromMinAgo, toMinAgo] holes.
export function makeSeries({ now, end = 104, trend = "Flat", lagMin = 2, swing = 1, gaps = [] }) {
  const slope = TREND_PER_5MIN[trend] ?? 0;
  const rows = [];
  for (let i = 0; i < 288; i++) {
    const ago = lagMin + i * 5;
    if (gaps.some(([a, b]) => ago >= a && ago <= b)) continue;
    const meals = [150, 420, 700, 1010, 1300].reduce(
      (sum, at, k) => sum + (55 + 20 * (k % 3)) * Math.exp(-(((ago - at) / (45 + 10 * (k % 2))) ** 2)), 0);
    const drift = 14 * Math.sin(ago / 95) + 9 * Math.sin(ago / 37 + 1);
    const approach = slope * (i < 9 ? i - (i * i) / 18 : 4.5); // recent readings follow the trend
    const value = end - approach + swing * (meals + drift - 14 * Math.sin(lagMin / 95) - 9 * Math.sin(lagMin / 37 + 1)) * Math.min(1, i / 6) + noise(i) * 1.5 * Math.min(1, i);
    const ms = now - ago * MINUTE;
    rows.push({
      WT: `Date(${ms})`, ST: `Date(${ms})`, DT: `Date(${ms}-0500)`,
      Value: Math.round(Math.min(400, Math.max(40, value))),
      Trend: i === 0 ? trend : "Flat",
    });
  }
  return rows; // newest first, as Dexcom answers
}

const ACCOUNT_ID = "12345678-90ab-cdef-1234-567890abcdef";

// behavior: { password, expireSessionsAfter, failNetwork, lockout, rows }
export function makeDexcom(behavior = {}) {
  const calls = [];
  let sessions = 0;
  let live = null;
  const answer = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  const fetch = async (url, init) => {
    const u = new URL(url);
    const path = u.pathname.split("/Services/")[1];
    const body = JSON.parse(init.body || "{}");
    calls.push(path);
    if (behavior.failNetwork) throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { name: "TypeError" });
    if (behavior.hang) throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    if (path === "General/AuthenticatePublisherAccount" || path === "General/LoginPublisherAccountById") {
      if (behavior.lockout) return answer(500, { Code: "SSO_AuthenticateMaxAttemptsExceeded", Message: "Maximum authentication attempts exceeded" });
      if (body.password !== (behavior.password ?? "hunter2")) return answer(500, { Code: "AccountPasswordInvalid", Message: "Publisher account password failed" });
      if (path === "General/AuthenticatePublisherAccount") return answer(200, ACCOUNT_ID);
      if (body.accountId !== ACCOUNT_ID) return answer(500, { Code: "SSO_InternalError", Message: "Cannot Authenticate by AccountId" });
      live = `00000000-0000-4000-8000-${String(++sessions).padStart(12, "0")}`;
      return answer(200, live);
    }
    if (path === "Publisher/ReadPublisherLatestGlucoseValues") {
      if (u.searchParams.get("sessionId") !== live) return answer(500, { Code: "SessionIdNotFound", Message: "Session ID not found" });
      return answer(200, behavior.rows ?? []);
    }
    return answer(404, { Code: "NotFound", Message: path });
  };
  return { fetch, calls, expire: () => { live = null; } };
}

export const FIELDS = { dexcom_username: "pilot@example.com", dexcom_password: "hunter2", dexcom_region: "US", units: "mg/dL" };
