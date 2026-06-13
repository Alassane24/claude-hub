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
import { openDb } from "../src/db.js";

const TOKEN = "t".repeat(48);

function setup(opts: { now?: () => number } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hub-srv-"));
  const db = openDb(path.join(root, "db"));
  const idx = new SessionIndex({
    storeRoot: path.join(root, "store"),
    projectsRoot: path.join(root, "projects"),
    db,
    now: opts.now,
  });
  idx.scan();
  return { db, idx, root };
}

/** Boot a real HTTP server with WS attached. Returns the port and a closer. */
async function listen(app: http.RequestListener, attachWs?: (s: http.Server) => void) {
  const httpServer = http.createServer(app);
  attachWs?.(httpServer);
  await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
  const port = (httpServer.address() as { port: number }).port;
  return { port, close: () => new Promise<void>((r) => httpServer.close(() => r())) };
}

describe("api", () => {
  it("guards /api/sessions (Bearer-only) and returns the state shape", async () => {
    const { idx, db } = setup();
    const { app } = createServer(idx, { token: TOKEN, webDist: null, db });
    await request(app).get("/api/sessions").expect(401);
    await request(app).get(`/api/sessions?token=${TOKEN}`).expect(401); // query rejected on REST
    const res = await request(app)
      .get("/api/sessions")
      .set("Authorization", `Bearer ${TOKEN}`)
      .expect(200);
    expect(res.body).toMatchObject({ sessions: [], warnings: [], projects: [], attention: [] });
    expect(res.body.assignments).toBeDefined();
    expect(res.body.usage.global.all).toEqual({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
    expect(res.body).toHaveProperty("approvals");
    expect(res.body).toHaveProperty("relay");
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

    const db = openDb(path.join(root, "db"));
    const idx = new SessionIndex({
      storeRoot: path.join(root, "store"),
      projectsRoot: path.join(root, "projects"),
      db,
      now: () => now,
    });
    idx.scan();
    const { app } = createServer(idx, { token: TOKEN, webDist: null, db, now: () => now });
    const res = await request(app)
      .get("/api/sessions")
      .set("Authorization", `Bearer ${TOKEN}`)
      .expect(200);

    const keys = res.body.sessions.map((s: { key: string }) => s.key);
    expect(keys).toEqual(["running", "idle-new", "idle-old"]);
    expect(res.body.sessions[0].status).toBe("RUNNING");
    expect(res.body.sessions[1].status).toBe("IDLE");
  });

  it("creates, lists, and deletes projects through the API", async () => {
    const { idx, db } = setup();
    const { app } = createServer(idx, { token: TOKEN, webDist: null, db });
    const created = await request(app)
      .post("/api/projects")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({ name: "Comm Coach", color: "#ff6b6b", titleKeywords: ["comm coach"] })
      .expect(201);
    expect(created.body.id).toBeTruthy();
    const list = await request(app).get("/api/sessions").set("Authorization", `Bearer ${TOKEN}`);
    expect(list.body.projects).toHaveLength(1);
    await request(app)
      .delete(`/api/projects/${created.body.id}`)
      .set("Authorization", `Bearer ${TOKEN}`)
      .expect(204);
  });

  it("POST /api/projects rejects a blank/whitespace name with 400", async () => {
    const { idx, db } = setup();
    const { app } = createServer(idx, { token: TOKEN, webDist: null, db });
    await request(app)
      .post("/api/projects")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({ name: "   " })
      .expect(400);
    // and a non-string name
    await request(app)
      .post("/api/projects")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({ name: 42 })
      .expect(400);
    expect(db.listProjects()).toHaveLength(0);
  });

  it("PATCH /api/projects/:id updates fields, leaves others, and 404s on unknown id", async () => {
    const { idx, db } = setup();
    const { app } = createServer(idx, { token: TOKEN, webDist: null, db });
    const created = await request(app)
      .post("/api/projects")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({ name: "Old", color: "#111111", titleKeywords: ["k1"] })
      .expect(201);
    const id = created.body.id;

    const patched = await request(app)
      .patch(`/api/projects/${id}`)
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({ name: "New" })
      .expect(200);
    expect(patched.body.name).toBe("New");
    // untouched fields survive the partial patch
    expect(patched.body.color).toBe("#111111");
    expect(patched.body.titleKeywords).toEqual(["k1"]);

    await request(app)
      .patch("/api/projects/does-not-exist")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({ name: "x" })
      .expect(404);
  });

  it("sets and clears a session override", async () => {
    const { idx, db } = setup();
    const { app } = createServer(idx, { token: TOKEN, webDist: null, db });
    await request(app)
      .post("/api/sessions/abc/project")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({ projectId: null })
      .expect(200);
    expect(db.getOverride("abc")).toEqual({ sessionKey: "abc", projectId: null });
    await request(app)
      .post("/api/sessions/abc/project")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({ projectId: "auto" })
      .expect(200);
    expect(db.getOverride("abc")).toBeNull();
  });

  it("round-trips a string project-id override and rejects an invalid body", async () => {
    const { idx, db } = setup();
    const { app } = createServer(idx, { token: TOKEN, webDist: null, db });
    const ok = await request(app)
      .post("/api/sessions/sess1/project")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({ projectId: "proj-xyz" })
      .expect(200);
    expect(ok.body).toEqual({ sessionKey: "sess1", override: { sessionKey: "sess1", projectId: "proj-xyz" } });
    expect(db.getOverride("sess1")).toEqual({ sessionKey: "sess1", projectId: "proj-xyz" });

    // a numeric projectId is neither undefined/'auto'/null/string => 400
    await request(app)
      .post("/api/sessions/sess1/project")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({ projectId: 42 })
      .expect(400);
    // override unchanged by the rejected request
    expect(db.getOverride("sess1")).toEqual({ sessionKey: "sess1", projectId: "proj-xyz" });
  });

  it("GET /api/config returns ntfyTopic, title, and hubUrl; PATCH updates and echoes them", async () => {
    const { idx, db } = setup();
    db.setMeta("hub_url", "http://100.64.0.1:8787");
    const { app } = createServer(idx, { token: TOKEN, webDist: null, db });

    const before = await request(app)
      .get("/api/config")
      .set("Authorization", `Bearer ${TOKEN}`)
      .expect(200);
    expect(before.body).toEqual({ ntfyTopic: "", title: "Claude Hub", hubUrl: "http://100.64.0.1:8787" });

    const patched = await request(app)
      .patch("/api/config")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({ ntfyTopic: "  my-topic  ", title: "My Hub" })
      .expect(200);
    // PATCH echoes the FULL config incl. hubUrl, matching GET's shape
    expect(patched.body).toEqual({ ntfyTopic: "my-topic", title: "My Hub", hubUrl: "http://100.64.0.1:8787" });

    const after = await request(app)
      .get("/api/config")
      .set("Authorization", `Bearer ${TOKEN}`)
      .expect(200);
    expect(after.body).toEqual({ ntfyTopic: "my-topic", title: "My Hub", hubUrl: "http://100.64.0.1:8787" });
  });

  it("POST /api/attention/:key/:marker/dismiss hides the item and returns 204", async () => {
    // Seed an IDLE CLI session whose last assistant turn is a question, so the
    // attention engine surfaces it. Pin now() far past the activity time so the
    // session is IDLE (RUNNING sessions are never flagged).
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hub-dismiss-"));
    const projDir = path.join(root, "projects", "proj");
    fs.mkdirSync(projDir, { recursive: true });
    const lines =
      JSON.stringify({ type: "user", timestamp: "2026-06-12T10:00:00Z", message: { role: "user", content: "hello there" } }) +
      "\n" +
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-06-12T10:00:01Z",
        message: { id: "msg_q", content: [{ type: "text", text: "Which option do you want?" }], usage: { input_tokens: 1, output_tokens: 1 } },
      }) +
      "\n";
    const f = path.join(projDir, "sess.jsonl");
    fs.writeFileSync(f, lines);
    const t = Date.parse("2026-06-12T10:00:01Z") / 1000;
    fs.utimesSync(f, t, t);
    const now = Date.parse("2026-06-12T12:00:00Z"); // 2h later => IDLE

    const db = openDb(path.join(root, "db"));
    const idx = new SessionIndex({
      storeRoot: path.join(root, "store"),
      projectsRoot: path.join(root, "projects"),
      db,
      now: () => now,
    });
    idx.scan();
    const { app, attachWs } = createServer(idx, { token: TOKEN, webDist: null, db, now: () => now });
    // attachWs runs the initial recompute() that populates currentAttention.
    const srv = await listen(app, attachWs);

    const state1 = await request(app).get("/api/sessions").set("Authorization", `Bearer ${TOKEN}`).expect(200);
    expect(state1.body.attention).toHaveLength(1);
    expect(state1.body.attention[0]).toMatchObject({ sessionKey: "sess", reason: "question", source: "cli" });
    const marker = state1.body.attention[0].marker;

    await request(app)
      .post(`/api/attention/sess/${marker}/dismiss`)
      .set("Authorization", `Bearer ${TOKEN}`)
      .expect(204);

    const state2 = await request(app).get("/api/sessions").set("Authorization", `Bearer ${TOKEN}`).expect(200);
    expect(state2.body.attention).toEqual([]);
    await srv.close();
  });

  it("websocket: rejects bad token, sends an enriched snapshot on good token", async () => {
    const { idx, db } = setup();
    const { app, attachWs } = createServer(idx, { token: TOKEN, webDist: null, db });
    const srv = await listen(app, attachWs);

    const bad = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?token=wrong`);
    const badResult = await new Promise<string>((resolve) => {
      bad.on("error", () => resolve("rejected"));
      bad.on("open", () => resolve("opened"));
    });
    expect(badResult).toBe("rejected");

    const good = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?token=${TOKEN}`);
    const first = await new Promise<Record<string, unknown>>((resolve, reject) => {
      good.on("message", (d) => resolve(JSON.parse(d.toString())));
      good.on("error", reject);
    });
    expect(first.type).toBe("sessions");
    expect(first).toHaveProperty("usage");
    expect(first).toHaveProperty("attention");
    good.close();
    await srv.close();
  });

  it("websocket: rejects a malformed request target without crashing", async () => {
    const { idx, db } = setup();
    const { app, attachWs } = createServer(idx, { token: TOKEN, webDist: null, db });
    const srv = await listen(app, attachWs);

    // Send a raw upgrade request whose target ("//[") makes new URL() throw.
    // Without the try/catch guard this surfaces as an uncaughtException and
    // crashes the process; the handler must catch it and reject the socket.
    const result = await new Promise<string>((resolve) => {
      const raw = net.connect(srv.port, "127.0.0.1", () => {
        raw.write(
          "GET //[ HTTP/1.1\r\n" +
            `Host: 127.0.0.1:${srv.port}\r\n` +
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
    expect(result).not.toContain("101"); // not upgraded

    // The server is still alive and serves a fresh websocket on a good token.
    const good = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?token=${TOKEN}`);
    const first = await new Promise<{ type: string }>((resolve, reject) => {
      good.on("message", (d) => resolve(JSON.parse(d.toString())));
      good.on("error", reject);
    });
    expect(first.type).toBe("sessions");
    good.close();
    await srv.close();
  });

  it("websocket: survives a protocol error on an established connection", async () => {
    const { idx, db } = setup();
    const { app, attachWs } = createServer(idx, { token: TOKEN, webDist: null, db });
    const srv = await listen(app, attachWs);

    // Complete a real handshake over a raw socket, then send an UNMASKED data
    // frame. RFC 6455 requires client->server frames to be masked, so ws's
    // Receiver emits a protocol 'error' which it re-emits on the server-side
    // WebSocket. Without the connection's 'error' listener, Node turns that into
    // an uncaughtException that crashes the hub process.
    await new Promise<void>((resolve, reject) => {
      const raw = net.connect(srv.port, "127.0.0.1", () => {
        const key = crypto.randomBytes(16).toString("base64");
        raw.write(
          `GET /ws?token=${TOKEN} HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${srv.port}\r\n` +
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
    const good = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?token=${TOKEN}`);
    const first = await new Promise<{ type: string }>((resolve, reject) => {
      good.on("message", (d) => resolve(JSON.parse(d.toString())));
      good.on("error", reject);
    });
    expect(first.type).toBe("sessions");
    good.close();
    await srv.close();
  });

  it("websocket: rebroadcasts a snapshot after an index update", async () => {
    const { idx, db } = setup();
    const { app, attachWs } = createServer(idx, { token: TOKEN, webDist: null, db });
    const srv = await listen(app, attachWs);

    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?token=${TOKEN}`);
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
    await srv.close();
  });

  it("approval flow: hook creates -> UI decides -> waiter resolves", async () => {
    const { idx, db } = setup();
    const { app } = createServer(idx, { token: TOKEN, webDist: null, db });
    const created = await request(app).post("/api/approvals").set("Authorization", `Bearer ${TOKEN}`)
      .send({ sessionKey: "s1", tool: "Bash", summary: "git commit -m x", cwd: "A:/p" }).expect(201);
    const id = created.body.id as string;
    const state = await request(app).get("/api/sessions").set("Authorization", `Bearer ${TOKEN}`);
    expect(state.body.approvals).toHaveLength(1);
    // a wait that we resolve by deciding mid-flight
    const waitP = request(app).get(`/api/approvals/${id}/wait?timeoutMs=2000`).set("Authorization", `Bearer ${TOKEN}`);
    await request(app).post(`/api/approvals/${id}/decide`).set("Authorization", `Bearer ${TOKEN}`).send({ decision: "deny", note: "no" }).expect(200);
    const waited = await waitP;
    expect(waited.body).toEqual({ status: "deny", note: "no" });
  });

  it("approval routes require the Bearer token", async () => {
    const { idx, db } = setup();
    const { app } = createServer(idx, { token: TOKEN, webDist: null, db });
    await request(app).post("/api/approvals").send({ sessionKey: "s", tool: "Write" }).expect(401);
    await request(app).get("/api/approvals/x/wait").expect(401);
  });

  it("relay pair CRUD + handoff sent", async () => {
    const { idx, db } = setup();
    const { app } = createServer(idx, { token: TOKEN, webDist: null, db });
    const p = await request(app).post("/api/relay/pairs").set("Authorization", `Bearer ${TOKEN}`)
      .send({ coderKey: "c", supervisorKey: "s", gitDiff: false }).expect(201);
    expect(db.listRelayPairs()).toHaveLength(1);
    db.insertRelayHandoff({ id: "h1", pairId: p.body.id, direction: "coder_to_supervisor", sourceKey: "c", marker: "m", text: "go", createdAt: 1 });
    await request(app).post("/api/relay/handoffs/h1/sent").set("Authorization", `Bearer ${TOKEN}`).expect(204);
    expect(db.getHandoff("h1")!.status).toBe("sent");
    await request(app).delete(`/api/relay/pairs/${p.body.id}`).set("Authorization", `Bearer ${TOKEN}`).expect(204);
  });
});
