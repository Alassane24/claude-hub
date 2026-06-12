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

export function loadConfig(dataDir: string): HubConfig {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, "config.json");
  let token: string;
  if (fs.existsSync(file)) {
    token = JSON.parse(fs.readFileSync(file, "utf8")).token;
  } else {
    token = crypto.randomBytes(24).toString("hex");
    fs.writeFileSync(file, JSON.stringify({ token }, null, 2));
  }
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
