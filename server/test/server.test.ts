import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import request from "supertest";
import WebSocket from "ws";
import { SessionIndex } from "../src/indexer.js";
import { createServer } from "../src/server.js";
import { openDb } from "../src/db.js";

const TOKEN = "t".repeat(48);

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hub-srv-"));
  const db = openDb(path.join(root, "db"));
  const idx = new SessionIndex({
    storeRoot: path.join(root, "store"),
    projectsRoot: path.join(root, "projects"),
    db,
  });
  idx.scan();
  return { db, idx };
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
    expect(res.body.usage.global.all).toEqual({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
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

  it("websocket: rejects bad token, sends an enriched snapshot on good token", async () => {
    const { idx, db } = setup();
    const { app, attachWs } = createServer(idx, { token: TOKEN, webDist: null, db });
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
    const first = await new Promise<Record<string, unknown>>((resolve, reject) => {
      good.on("message", (d) => resolve(JSON.parse(d.toString())));
      good.on("error", reject);
    });
    expect(first.type).toBe("sessions");
    expect(first).toHaveProperty("usage");
    expect(first).toHaveProperty("attention");
    good.close();
    await new Promise<void>((r) => httpServer.close(() => r()));
  });
});
