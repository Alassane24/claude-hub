import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { SessionIndex } from "./indexer.js";
import { createServer } from "./server.js";
import { pickTailscaleIp } from "./net.js";
import { startWatchers } from "./watcher.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "..", "..");

const dataDir = path.join(projectRoot, "data");
const cfg = loadConfig(dataDir);
const db = openDb(dataDir);
const index = new SessionIndex({ storeRoot: cfg.storeRoot, projectsRoot: cfg.projectsRoot, db });

console.log(`[hub] scanning ${cfg.storeRoot} + ${cfg.projectsRoot} ...`);
index.scan();
console.log(`[hub] indexed ${index.list().length} sessions`);
startWatchers(index, cfg.storeRoot, cfg.projectsRoot);

const webDist = path.join(projectRoot, "web", "dist");
const { app, attachWs } = createServer(index, { token: cfg.token, webDist, db });

/**
 * One server instance per host — created once, reused across bind retries.
 * attachWs() is called exactly once per host (when the server is first created)
 * so we never accumulate leaked server+wss+onUpdate-listener triples.
 */
const servers = new Map<string, http.Server>();
const bound = new Set<string>();
const RETRY_MS = 10_000;

function listenOn(host: string): void {
  // Already listening on this host — never re-enter listen() on a live server,
  // or Node throws a synchronous ERR_SERVER_ALREADY_LISTEN that escapes as an
  // uncaught exception and crashes the process.
  if (bound.has(host)) return;

  // Create the server for this host only once; reuse it on every retry.
  let server = servers.get(host);
  if (!server) {
    server = http.createServer(app);
    // attachWs registers exactly one onUpdate listener — do it here, once.
    attachWs(server);
    server.on("error", (err) => {
      // An 'error' can fire either during a failed bind (server is not
      // listening) or transiently after a successful one (server stays
      // listening). Only treat the not-listening case as "unbound" so a live
      // socket's state isn't corrupted — corrupting it would let the retry
      // tick re-enter listen() on a still-listening server (the crash above).
      const stillListening = (server as http.Server).listening;
      if (!stillListening) bound.delete(host);
      console.error(
        `[hub] bind ${stillListening ? "error" : "failed"} on ${host}:`,
        (err as Error).message,
      );
      // Retry every host (loopback included) on bind failure — at boot the port
      // can be momentarily taken, and a never-retried 127.0.0.1 leaves the hub
      // unreachable on localhost forever.
      if (!stillListening) setTimeout(() => listenOn(host), RETRY_MS).unref();
    });
    servers.set(host, server);
  }

  // Second guard: a reused server may already be listening even when `bound`
  // momentarily lagged (e.g. between the listen() call and its callback).
  if (server.listening) {
    bound.add(host);
    return;
  }

  server.listen(cfg.port, host, () => {
    bound.add(host);
    console.log(`[hub] listening on http://${host}:${cfg.port}`);
  });
}

listenOn("127.0.0.1");
const ts = pickTailscaleIp();
if (ts) listenOn(ts);
// Tailscale may come up after the hub at boot — keep checking. listenOn() is a
// no-op for hosts already bound, so re-calling it for the current IP is safe.
setInterval(() => {
  const ip = pickTailscaleIp();
  if (ip) listenOn(ip);
}, RETRY_MS).unref();

console.log(`[hub] token: ${cfg.token}`);
