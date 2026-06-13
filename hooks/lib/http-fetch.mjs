import http from "node:http";
import https from "node:https";

/**
 * Minimal fetch-shaped adapter over Node's http/https modules.
 *
 * WHY NOT global fetch: undici (Node's built-in fetch) enforces the WHATWG Fetch
 * "bad ports" blocklist, and the hub's port 4190 (ManageSieve / sieve) is ON that
 * list — so `fetch('http://127.0.0.1:4190/...')` rejects with "bad port". Node's
 * http module has no such block, and the browser web UI is unaffected (Chrome's
 * list differs + the page is same-origin from :4190). So the hook uses this.
 *
 * Supports exactly the subset gate.mjs needs: { method, headers, body, signal }
 * and a response with { ok, status, json() }. Honors an AbortSignal (e.g.
 * AbortSignal.timeout(...)) so the hook's timeouts still fire (→ reject → defer).
 */
export function httpFetch(url, opts = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      reject(e);
      return;
    }
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.request(
      u,
      { method: opts.method || "GET", headers: opts.headers, signal: opts.signal },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          data += c;
        });
        res.on("end", () => {
          const status = res.statusCode ?? 0;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            json: async () => JSON.parse(data || "null"),
          });
        });
      },
    );
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}
