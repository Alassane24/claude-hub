// server/test/server.test.ts
import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import request from "supertest";
import WebSocket from "ws";
import { SessionIndex } from "../src/indexer.js";
import { createServer } from "../src/server.js";

const TOKEN = "t".repeat(48);

function emptyIndex(): SessionIndex {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hub-srv-"));
  const idx = new SessionIndex({
    storeRoot: path.join(root, "store"),
    projectsRoot: path.join(root, "projects"),
  });
  idx.scan();
  return idx;
}

describe("api", () => {
  it("guards /api/sessions and returns the list shape", async () => {
    const { app } = createServer(emptyIndex(), { token: TOKEN, webDist: null });
    await request(app).get("/api/sessions").expect(401);
    const res = await request(app)
      .get("/api/sessions")
      .set("Authorization", `Bearer ${TOKEN}`)
      .expect(200);
    expect(res.body).toEqual({ sessions: [], warnings: [] });
  });

  it("/api/sessions sorts RUNNING first, then lastActivityAt desc", async () => {
    // Seed three CLI sessions: one fresh (RUNNING) and two stale (IDLE) with
    // different last-activity times, then pin now() so statuses are deterministic.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hub-sort-"));
    const projDir = path.join(root, "projects", "proj");
    fs.mkdirSync(projDir, { recursive: true });
    const now = Date.parse("2026-06-12T12:00:00Z");
    const A = (ts: string) =>
      JSON.stringify({
        type: "assistant",
        timestamp: ts,
        message: { id: "m", model: "claude-fable-5", usage: { input_tokens: 1, output_tokens: 1 } },
      }) + "\n";
    // lastActivityAt = max(store, file mtime, transcript timestamp), so set BOTH
    // the JSONL timestamp and the file mtime to the intended activity time.
    const write = (name: string, ts: string) => {
      const f = path.join(projDir, name);
      fs.writeFileSync(f, A(ts));
      const t = Date.parse(ts) / 1000;
      fs.utimesSync(f, t, t);
    };
    // running: 30s ago (within 120s window) -> RUNNING
    write("running.jsonl", "2026-06-12T11:59:30Z");
    // idle-new: 1h ago, idle-old: 3h ago -> both IDLE, newer should come first
    write("idle-new.jsonl", "2026-06-12T11:00:00Z");
    write("idle-old.jsonl", "2026-06-12T09:00:00Z");

    const idx = new SessionIndex({
      storeRoot: path.join(root, "store"),
      projectsRoot: path.join(root, "projects"),
      now: () => now,
    });
    idx.scan();
    const { app } = createServer(idx, { token: TOKEN, webDist: null });
    const res = await request(app)
      .get("/api/sessions")
      .set("Authorization", `Bearer ${TOKEN}`)
      .expect(200);

    const keys = res.body.sessions.map((s: { key: string }) => s.key);
    expect(keys).toEqual(["running", "idle-new", "idle-old"]);
    expect(res.body.sessions[0].status).toBe("RUNNING");
    expect(res.body.sessions[1].status).toBe("IDLE");
  });

  it("websocket: rejects bad token, sends snapshot on good token", async () => {
    const idx = emptyIndex();
    const { app, attachWs } = createServer(idx, { token: TOKEN, webDist: null });
    const httpServer = http.createServer(app);
    attachWs(httpServer);
    await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
    const port = (httpServer.address() as { port: number }).port;

    const bad = new WebSocket(`ws://127.0.0.1:${port}/ws?token=wrong`);
    const badResult = await new Promise<string>((resolve) => {
      bad.on("error", () => resolve("rejected"));
      bad.on("open", () => resolve("opened"));
    });
    expect(badResult).toBe("rejected");

    const good = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${TOKEN}`);
    const first = await new Promise<{ type: string }>((resolve, reject) => {
      good.on("message", (d) => resolve(JSON.parse(d.toString())));
      good.on("error", reject);
    });
    expect(first.type).toBe("sessions");
    good.close();
    await new Promise<void>((r) => httpServer.close(() => r()));
  });

  it("websocket: rejects a malformed request target without crashing", async () => {
    const idx = emptyIndex();
    const { app, attachWs } = createServer(idx, { token: TOKEN, webDist: null });
    const httpServer = http.createServer(app);
    attachWs(httpServer);
    await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
    const port = (httpServer.address() as { port: number }).port;

    // Send a raw upgrade request whose target ("//[") makes new URL() throw.
    // Pre-fix this surfaced as an uncaughtException and crashed the process;
    // the handler must catch the parse failure and reject the socket instead.
    const result = await new Promise<string>((resolve) => {
      const raw = net.connect(port, "127.0.0.1", () => {
        raw.write(
          "GET //[ HTTP/1.1\r\n" +
            `Host: 127.0.0.1:${port}\r\n` +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
            "Sec-WebSocket-Version: 13\r\n\r\n",
        );
      });
      let data = "";
      raw.on("data", (chunk) => (data += chunk.toString()));
      raw.on("error", () => resolve("error"));
      raw.on("close", () => resolve(data || "closed"));
    });
    // The socket was rejected (closed/destroyed), not upgraded to a websocket.
    expect(result).not.toContain("101");

    // The server is still alive and serves a fresh websocket on a good token.
    const good = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${TOKEN}`);
    const first = await new Promise<{ type: string }>((resolve, reject) => {
      good.on("message", (d) => resolve(JSON.parse(d.toString())));
      good.on("error", reject);
    });
    expect(first.type).toBe("sessions");

    good.close();
    await new Promise<void>((r) => httpServer.close(() => r()));
  });

  it("websocket: rebroadcasts a snapshot after an index update", async () => {
    const idx = emptyIndex();
    const { app, attachWs } = createServer(idx, { token: TOKEN, webDist: null });
    const httpServer = http.createServer(app);
    attachWs(httpServer);
    await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
    const port = (httpServer.address() as { port: number }).port;

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${TOKEN}`);
    const frames: Array<{ type: string }> = [];
    ws.on("message", (d) => frames.push(JSON.parse(d.toString())));

    // Wait for the connect snapshot (frame 1).
    await new Promise<void>((resolve, reject) => {
      ws.on("open", () => resolve());
      ws.on("error", reject);
    });
    await new Promise<void>((r) => setTimeout(r, 100));
    expect(frames).toHaveLength(1);
    expect(frames[0].type).toBe("sessions");

    // An index update should trigger a coalesced (500 ms) rebroadcast.
    idx.applyStoreChange();
    await new Promise<void>((r) => setTimeout(r, 600));
    expect(frames.length).toBeGreaterThanOrEqual(2);
    expect(frames[frames.length - 1].type).toBe("sessions");

    ws.close();
    await new Promise<void>((r) => httpServer.close(() => r()));
  });

  it("websocket: survives a protocol error on an established connection", async () => {
    const idx = emptyIndex();
    const { app, attachWs } = createServer(idx, { token: TOKEN, webDist: null });
    const httpServer = http.createServer(app);
    attachWs(httpServer);
    await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
    const port = (httpServer.address() as { port: number }).port;

    // Complete a real handshake over a raw socket, then send an UNMASKED data
    // frame. RFC 6455 requires client->server frames to be masked, so ws's
    // Receiver emits a protocol 'error', which it re-emits on the server-side
    // WebSocket (receiverOnError). With no 'error' listener on the connection,
    // Node turns that into an uncaughtException that crashes the hub process.
    await new Promise<void>((resolve, reject) => {
      const raw = net.connect(port, "127.0.0.1", () => {
        const key = crypto.randomBytes(16).toString("base64");
        raw.write(
          `GET /ws?token=${TOKEN} HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${port}\r\n` +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            `Sec-WebSocket-Key: ${key}\r\n` +
            "Sec-WebSocket-Version: 13\r\n\r\n",
        );
      });
      let buf = Buffer.alloc(0);
      let handshakeDone = false;
      raw.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (!handshakeDone && buf.includes("\r\n\r\n")) {
          handshakeDone = true;
          // Unmasked text frame ("hi"): FIN+text opcode, mask bit clear, len 2.
          raw.write(Buffer.from([0x81, 0x02, 0x68, 0x69]));
        }
      });
      raw.on("error", () => resolve()); // peer reset is fine; we only care the hub lives
      raw.on("close", () => resolve());
      setTimeout(() => reject(new Error("timed out waiting for the bad frame to land")), 2000);
    });

    // If the hub crashed, this fresh connection never gets its snapshot.
    const good = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${TOKEN}`);
    const first = await new Promise<{ type: string }>((resolve, reject) => {
      good.on("message", (d) => resolve(JSON.parse(d.toString())));
      good.on("error", reject);
    });
    expect(first.type).toBe("sessions");

    good.close();
    await new Promise<void>((r) => httpServer.close(() => r()));
  });
});
