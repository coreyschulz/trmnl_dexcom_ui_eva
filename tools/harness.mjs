// Loads src/transform.js the way TRMNL Serverless does (the file body followed
// by a call to run), with fetch and the clock supplied by the caller.
import { readFileSync } from "node:fs";

const SOURCE = new URL("../src/transform.js", import.meta.url);

export function loadTransform({ fetch = globalThis.fetch, now } = {}) {
  const Clock = now === undefined ? Date : class extends Date {
    constructor(...args) {
      if (args.length) super(...args);
      else super(now);
    }
    static now() {
      return now;
    }
  };
  const body = readFileSync(SOURCE, "utf8") + "\nreturn { run, normalize, readConfig };";
  return new Function("fetch", "Date", body)(fetch, Clock);
}

// The `input` TRMNL hands to run(): saved state, form field values, user zone.
export function makeInput({ fields = {}, state = {}, zone = "America/New_York" } = {}) {
  return {
    trmnl: {
      user: { time_zone_iana: zone, utc_offset: 0 },
      plugin_settings: { strategy: "static", custom_fields_values: fields },
      state,
    },
  };
}
