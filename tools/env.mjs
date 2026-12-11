// Reads KEY=value lines from .env at the project root into an object.
import { existsSync, readFileSync } from "node:fs";

export function loadEnv() {
  const file = new URL("../.env", import.meta.url);
  const env = { ...process.env };
  if (!existsSync(file)) return env;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || m[2] === "") continue;
    env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return env;
}
