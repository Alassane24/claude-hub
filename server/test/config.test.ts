// server/test/config.test.ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hub-cfg-"));
}

describe("loadConfig", () => {
  it("creates config.json with a random token on first run", () => {
    const dir = tmpDir();
    const cfg = loadConfig(dir);
    expect(cfg.token).toMatch(/^[0-9a-f]{48}$/);
    const onDisk = JSON.parse(
      fs.readFileSync(path.join(dir, "config.json"), "utf8"),
    );
    expect(onDisk.token).toBe(cfg.token);
  });

  it("reuses an existing token", () => {
    const dir = tmpDir();
    const first = loadConfig(dir);
    const second = loadConfig(dir);
    expect(second.token).toBe(first.token);
  });

  it("regenerates the token when config.json is missing the field", () => {
    const dir = tmpDir();
    const file = path.join(dir, "config.json");
    fs.writeFileSync(file, JSON.stringify({}));
    const cfg = loadConfig(dir);
    expect(cfg.token).toMatch(/^[0-9a-f]{48}$/);
    // file was rewritten with the valid token
    expect(JSON.parse(fs.readFileSync(file, "utf8")).token).toBe(cfg.token);
  });

  it("regenerates the token when it is a non-string", () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ token: 12345 }));
    const cfg = loadConfig(dir);
    expect(cfg.token).toMatch(/^[0-9a-f]{48}$/);
  });

  it("regenerates the token when it is malformed (wrong length/charset)", () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ token: "ZZZZ-not-hex" }));
    const cfg = loadConfig(dir);
    expect(cfg.token).toMatch(/^[0-9a-f]{48}$/);
  });

  it("regenerates the token when config.json is corrupt JSON (no throw)", () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, "config.json"), "{ not valid json");
    expect(() => loadConfig(dir)).not.toThrow();
    const cfg = loadConfig(dir);
    expect(cfg.token).toMatch(/^[0-9a-f]{48}$/);
  });

  it("honors env overrides for roots and port", () => {
    const dir = tmpDir();
    process.env.CLAUDE_HUB_STORE_ROOT = "X:\\store";
    process.env.CLAUDE_HUB_PROJECTS_ROOT = "X:\\projects";
    process.env.CLAUDE_HUB_PORT = "5555";
    try {
      const cfg = loadConfig(dir);
      expect(cfg.storeRoot).toBe("X:\\store");
      expect(cfg.projectsRoot).toBe("X:\\projects");
      expect(cfg.port).toBe(5555);
    } finally {
      delete process.env.CLAUDE_HUB_STORE_ROOT;
      delete process.env.CLAUDE_HUB_PROJECTS_ROOT;
      delete process.env.CLAUDE_HUB_PORT;
    }
  });
});
