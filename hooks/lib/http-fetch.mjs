import http from "node:http";
import https from "node:https";

/**
 * Minimal fetch-shaped adapter over Node's http/https modules.
 *
 * WHY NOT global fetch: undici (Node's built-in fetch) enforces the WHATWG Fetch
 * "bad ports" blocklist. The hub originally ran on port 4190 (ManageSieve), which
 * IS on that list — undici `fetch` rejected it with "bad port", AND Safari/WebKit
 * refused to even navigate to it (blank page on iPhone). The hub moved to 4193 (a
 * clean port) to fix that. We KEEP this node-http adapter regardless: it has no
 * bad-port block, works on any port, and removes the whole class of surprise.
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
