import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { SessionIndex } from "./indexer.js";
import { createServer } from "./server.js";
import { pickTailscaleIp, hubUrlFor } from "./net.js";
import { startWatchers } from "./watcher.js";
import { seedProjects } from "./seed.js";
import { exportBackup } from "./backup.js";
import { seedApprovalConfig } from "./approval-defaults.js";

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
seedApprovalConfig(dataDir); // the hook's tunable route-list

const index = new SessionIndex({ storeRoot: cfg.storeRoot, projectsRoot: cfg.projectsRoot, db });

console.log(`[hub] scanning ${cfg.storeRoot} + ${cfg.projectsRoot} ...`);
index.scan();
console.log(`[hub] indexed ${index.list().length} sessions`);
startWatchers(index, cfg.storeRoot, cfg.projectsRoot);

// Nightly backup (and one now). The boot-time call is guarded the same way as
// the interval: a write failure (disk full, unwritable data/backups/) must not
// crash the process before any port is bound, or a transient first-run I/O error
// would leave the hub completely unreachable.
const backupsDir = path.join(dataDir, "backups");
try {
  exportBackup(db, backupsDir, Date.now());
} catch (err) {
  console.error("[hub] initial backup failed:", (err as Error).message);
}
setInterval(() => {
  try {
    exportBackup(db, backupsDir, Date.now());
  } catch (err) {
    console.error("[hub] backup failed:", (err as Error).message);
  }
}, 24 * 60 * 60 * 1000).unref();

const webDist = path.join(projectRoot, "web", "dist");
const { app, attachWs } = createServer(index, { token: cfg.token, webDist, db });

// One http.Server per host — created once, reused across bind retries. attachWs()
// runs exactly once per host (at first creation) so we never accumulate leaked
// server+wss+onUpdate-listener triples.
const servers = new Map<string, http.Server>();
const bound = new Set<string>();
const RETRY_MS = 10_000;

/**
 * Bind `app` to `host:port`, idempotently and crash-safely. Three guards work
 * together:
 *   1. `bound.has(host)` fires first — never re-enter listen() on a live server
 *      or Node throws a synchronous ERR_SERVER_ALREADY_LISTEN that escapes as an
 *      uncaught exception and kills the process.
 *   2. The server is created (and attachWs'd) exactly once per host and reused,
 *      so retries accumulate no extra WS/onUpdate listeners.
 *   3. `server.listening` is re-checked after (re)entry — a reused server may
 *      already be listening even when `bound` momentarily lagged (the race
 *      between the listen() call and its callback).
 */
function listenOn(host: string): void {
  if (bound.has(host)) return;
  let server = servers.get(host);
  if (!server) {
    server = http.createServer(app);
    attachWs(server);
    server.on("error", (err) => {
      // 'error' can fire during a failed bind (not listening) or transiently
      // after a successful one (still listening). Only the not-listening case is
      // "unbound" — clearing `bound` for a live socket would let the retry tick
      // re-enter listen() on a still-listening server (guard #1's crash).
      const stillListening = (server as http.Server).listening;
      if (!stillListening) bound.delete(host);
      console.error(`[hub] bind ${stillListening ? "error" : "failed"} on ${host}:`, (err as Error).message);
      // Retry every host (loopback included): the port can be momentarily taken
      // at boot, and a never-retried 127.0.0.1 leaves the hub unreachable forever.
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
 *  listener bound to a stale address. server.close() is best-effort: it stops
 *  accepting new connections but lets existing ones drain, so the OS port may
 *  briefly remain in use after we log "released". If listenOn() then races a
 *  rebind and hits EADDRINUSE, the RETRY_MS loop recovers — Tailscale IP changes
 *  are rare enough that a drain handshake here isn't worth the complexity. */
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
  db.setMeta("hub_url", hubUrlFor(currentTs, cfg.port));
}

// Watch for Tailscale coming up late OR its IP changing. On change, release the
// stale bind before binding the new one (the deferred 1a leak fix).
setInterval(() => {
  const ip = pickTailscaleIp();
  if (ip === currentTs) return;
  if (currentTs) releaseHost(currentTs);
  currentTs = ip;
  // hubUrlFor maps a null ip to "", clearing the stale hub_url when Tailscale
  // fully disconnects so ntfy deep links (server.ts reads hub_url live per push)
  // don't deliver a dead address.
  db.setMeta("hub_url", hubUrlFor(ip, cfg.port));
  if (ip) {
    listenOn(ip);
    console.log(`[hub] tailscale ip is now ${ip}`);
  }
}, RETRY_MS).unref();

console.log(`[hub] token: ${cfg.token}`);
console.log(`[hub] ntfy topic: ${db.getMeta("ntfy_topic")}`);
