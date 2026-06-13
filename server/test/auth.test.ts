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

  it("rejects query token on a default (Bearer-only) route", async () => {
    await request(app()).get(`/api/ping?token=${TOKEN}`).expect(401);
  });

  it("accepts query token only when allowQuery is set", async () => {
    const a = express();
    a.use("/api", authMiddleware(TOKEN, { allowQuery: true }));
    a.get("/api/ping", (_req, res) => res.json({ ok: true }));
    await request(a).get(`/api/ping?token=${TOKEN}`).expect(200);
  });

  it("checkToken is false for length mismatch (no throw)", () => {
    expect(checkToken("short", TOKEN)).toBe(false);
    expect(checkToken(TOKEN, TOKEN)).toBe(true);
  });

  it("checkToken returns false (never throws) for a non-string expected", () => {
    // cfg.token can be undefined from a damaged config; Buffer.from(undefined)
    // would throw and crash the WS upgrade path. Must fail closed instead.
    expect(() => checkToken(TOKEN, undefined as unknown as string)).not.toThrow();
    expect(checkToken(TOKEN, undefined as unknown as string)).toBe(false);
    expect(checkToken(TOKEN, 12345 as unknown as string)).toBe(false);
  });

  it("checkToken returns false (never throws) for a non-string provided", () => {
    expect(() => checkToken(42 as unknown as string, TOKEN)).not.toThrow();
    expect(checkToken(42 as unknown as string, TOKEN)).toBe(false);
    expect(checkToken(undefined, TOKEN)).toBe(false);
  });
});
