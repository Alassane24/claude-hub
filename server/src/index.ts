import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { SessionIndex } from "./indexer.js";
import { createServer } from "./server.js";
import { pickTailscaleIp } from "./net.js";
import { startWatchers } from "./watcher.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "..", "..");

const cfg = loadConfig(path.join(projectRoot, "data"));
const index = new SessionIndex({ storeRoot: cfg.storeRoot, projectsRoot: cfg.projectsRoot });

console.log(`[hub] scanning ${cfg.storeRoot} + ${cfg.projectsRoot} ...`);
index.scan();
console.log(`[hub] indexed ${index.list().length} sessions`);
startWatchers(index, cfg.storeRoot, cfg.projectsRoot);

const webDist = path.join(projectRoot, "web", "dist");
const { app, attachWs } = createServer(index, { token: cfg.token, webDist });

const bound = new Set<string>();
function listenOn(host: string): void {
  if (bound.has(host)) return;
  const server = http.createServer(app);
  attachWs(server);
  server.on("error", (err) => {
    bound.delete(host);
    console.error(`[hub] bind failed on ${host}:`, (err as Error).message);
  });
  server.listen(cfg.port, host, () => {
    bound.add(host);
    console.log(`[hub] listening on http://${host}:${cfg.port}`);
  });
}

listenOn("127.0.0.1");
const ts = pickTailscaleIp();
if (ts) listenOn(ts);
// Tailscale may come up after the hub at boot — keep checking.
setInterval(() => {
  const ip = pickTailscaleIp();
  if (ip && !bound.has(ip)) listenOn(ip);
}, 10_000).unref();

console.log(`[hub] token: ${cfg.token}`);
