import { describe, it, expect } from "vitest";
import http from "node:http";
// @ts-expect-error — plain .mjs module, no types
import { httpFetch } from "../../hooks/lib/http-fetch.mjs";

describe("httpFetch (node-http fetch adapter for the hook)", () => {
  it("does GET + POST with headers/body and parses json (works on any port incl. 'bad' ones)", async () => {
    const server = http.createServer((req, res) => {
      if (req.method === "POST") {
        let b = "";
        req.on("data", (c) => (b += c));
        req.on("end", () => {
          res.writeHead(201, { "content-type": "application/json" });
          res.end(JSON.stringify({ echo: JSON.parse(b) }));
        });
      } else {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, auth: req.headers.authorization }));
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      const g = await httpFetch(`http://127.0.0.1:${port}/x`, { headers: { Authorization: "Bearer t" } });
      expect(g.ok).toBe(true);
      expect(g.status).toBe(200);
      expect(await g.json()).toEqual({ ok: true, auth: "Bearer t" });

      const p = await httpFetch(`http://127.0.0.1:${port}/y`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ a: 1 }),
      });
      expect(p.status).toBe(201);
      expect(await p.json()).toEqual({ echo: { a: 1 } });
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("rejects on connection error so the hook can fail open", async () => {
    // nothing listening on this port -> ECONNREFUSED -> reject
    await expect(httpFetch("http://127.0.0.1:1/nope")).rejects.toBeTruthy();
  });
});
