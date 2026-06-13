import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb } from "../src/db.js";
import { exportBackup } from "../src/backup.js";

describe("exportBackup", () => {
  it("writes a dated JSON snapshot of projects and overrides", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hub-bak-"));
    const db = openDb(path.join(root, "db"));
    db.insertProject({ id: "p1", name: "P", color: "#fff", sortOrder: 1, cwdGlobs: [], titleKeywords: [], createdAt: 1 });
    db.setOverride("s1", "p1");
    const now = Date.parse("2026-06-13T12:00:00");
    const file = exportBackup(db, path.join(root, "backups"), now);
    expect(file.endsWith("hub-2026-06-13.json")).toBe(true);
    const payload = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(payload.projects).toHaveLength(1);
    expect(payload.overrides).toEqual([{ sessionKey: "s1", projectId: "p1" }]);
    expect(payload.exportedAt).toBe(now);
  });
});
