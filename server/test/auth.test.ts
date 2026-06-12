// server/test/auth.test.ts
import { describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import { authMiddleware, checkToken } from "../src/auth.js";

const TOKEN = "a".repeat(48);

function app() {
  const a = express();
  a.use("/api", authMiddleware(TOKEN));
  a.get("/api/ping", (_req, res) => res.json({ ok: true }));
  return a;
}

describe("auth", () => {
  it("rejects missing token", async () => {
    await request(app()).get("/api/ping").expect(401);
  });

  it("rejects wrong token", async () => {
    await request(app())
      .get("/api/ping")
      .set("Authorization", "Bearer nope")
      .expect(401);
  });

  it("accepts bearer header", async () => {
    await request(app())
      .get("/api/ping")
      .set("Authorization", `Bearer ${TOKEN}`)
      .expect(200);
  });

  it("accepts query token", async () => {
    await request(app()).get(`/api/ping?token=${TOKEN}`).expect(200);
  });

  it("checkToken is false for length mismatch (no throw)", () => {
    expect(checkToken("short", TOKEN)).toBe(false);
    expect(checkToken(TOKEN, TOKEN)).toBe(true);
  });
});
