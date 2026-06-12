import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface HubConfig {
  token: string;
  port: number;
  storeRoot: string;
  projectsRoot: string;
  dataDir: string;
}

/** A valid token is exactly 48 lowercase hex chars (crypto.randomBytes(24)). */
const TOKEN_RE = /^[0-9a-f]{48}$/;

function isValidToken(t: unknown): t is string {
  return typeof t === "string" && TOKEN_RE.test(t);
}

function generateToken(file: string): string {
  const token = crypto.randomBytes(24).toString("hex");
  fs.writeFileSync(file, JSON.stringify({ token }, null, 2));
  return token;
}

export function loadConfig(dataDir: string): HubConfig {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, "config.json");
  let token: string;
  // Read+validate the existing token. A hand-edited, schema-drifted, or
  // torn-write config.json can leave token missing/non-string/malformed —
  // booting with such a value yields cfg.token that makes checkToken throw and
  // crashes the hub on the first WS upgrade. Regenerate the file instead so the
  // hub always starts with a usable token (fail-safe, not fail-crash).
  let existing: unknown;
  if (fs.existsSync(file)) {
    try {
      existing = (JSON.parse(fs.readFileSync(file, "utf8")) as { token?: unknown }).token;
    } catch {
      existing = undefined; // corrupt JSON — treated as invalid below
    }
  }
  token = isValidToken(existing) ? existing : generateToken(file);
  return {
    token,
    dataDir,
    port: Number(process.env.CLAUDE_HUB_PORT ?? 4190),
    storeRoot:
      process.env.CLAUDE_HUB_STORE_ROOT ??
      path.join(process.env.APPDATA ?? "", "Claude", "claude-code-sessions"),
    projectsRoot:
      process.env.CLAUDE_HUB_PROJECTS_ROOT ??
      path.join(os.homedir(), ".claude", "projects"),
  };
}
