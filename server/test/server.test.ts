// server/test/server.test.ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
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
});
