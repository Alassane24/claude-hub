import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { SessionIndex } from "./indexer.js";
import { createServer } from "./server.js";
import { pickTailscaleIp } from "./net.js";
import { startWatchers } from "./watcher.js";
import { seedProjects } from "./seed.js";
import { exportBackup } from "./backup.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "..", "..");
const dataDir = path.join(projectRoot, "data");

const cfg = loadConfig(dataDir);
const db = openDb(dataDir);

// First-run provisioning (all idempotent).
if (seedProjects(db, Date.now())) console.log("[hub] seeded default projects");
if (!db.getMeta("ntfy_topic")) {
  db.setMeta("ntfy_topic", `claude-hub-${crypto.randomBytes(12).toString("hex")}`);
}
if (!db.getMeta("hub_title")) db.setMeta("hub_title", "Claude Hub");

const index = new SessionIndex({ storeRoot: cfg.storeRoot, projectsRoot: cfg.projectsRoot, db });

console.log(`[hub] scanning ${cfg.storeRoot} + ${cfg.projectsRoot} ...`);
index.scan();
console.log(`[hub] indexed ${index.list().length} sessions`);
startWatchers(index, cfg.storeRoot, cfg.projectsRoot);

// Nightly backup (and one now).
const backupsDir = path.join(dataDir, "backups");
exportBackup(db, backupsDir, Date.now());
setInterval(() => {
  try {
    exportBackup(db, backupsDir, Date.now());
  } catch (err) {
    console.error("[hub] backup failed:", (err as Error).message);
  }
}, 24 * 60 * 60 * 1000).unref();

const webDist = path.join(projectRoot, "web", "dist");
const { app, attachWs } = createServer(index, { token: cfg.token, webDist, db });

const servers = new Map<string, http.Server>();
const bound = new Set<string>();
const RETRY_MS = 10_000;

function listenOn(host: string): void {
  if (bound.has(host)) return;
  let server = servers.get(host);
  if (!server) {
    server = http.createServer(app);
    attachWs(server);
    server.on("error", (err) => {
      const stillListening = (server as http.Server).listening;
      if (!stillListening) bound.delete(host);
      console.error(`[hub] bind ${stillListening ? "error" : "failed"} on ${host}:`, (err as Error).message);
      if (!stillListening) setTimeout(() => listenOn(host), RETRY_MS).unref();
    });
    servers.set(host, server);
  }
  if (server.listening) {
    bound.add(host);
    return;
  }
  server.listen(cfg.port, host, () => {
    bound.add(host);
    console.log(`[hub] listening on http://${host}:${cfg.port}`);
  });
}

/** Release a host we no longer own (Tailscale IP changed) so we don't leak a
 *  listener bound to a stale address. */
function releaseHost(host: string): void {
  const server = servers.get(host);
  if (server) server.close();
  servers.delete(host);
  bound.delete(host);
  console.log(`[hub] released bind on ${host}`);
}

listenOn("127.0.0.1");

let currentTs = pickTailscaleIp();
if (currentTs) {
  listenOn(currentTs);
  db.setMeta("hub_url", `http://${currentTs}:${cfg.port}`);
}

// Watch for Tailscale coming up late OR its IP changing. On change, release the
// stale bind before binding the new one (the deferred 1a leak fix).
setInterval(() => {
  const ip = pickTailscaleIp();
  if (ip === currentTs) return;
  if (currentTs) releaseHost(currentTs);
  currentTs = ip;
  if (ip) {
    listenOn(ip);
    db.setMeta("hub_url", `http://${ip}:${cfg.port}`);
    console.log(`[hub] tailscale ip is now ${ip}`);
  }
}, RETRY_MS).unref();

console.log(`[hub] token: ${cfg.token}`);
console.log(`[hub] ntfy topic: ${db.getMeta("ntfy_topic")}`);
