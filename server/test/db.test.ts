// server/test/db.test.ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb } from "../src/db.js";

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hub-db-"));
}

describe("openDb", () => {
  it("creates the schema in WAL mode and survives reopen", () => {
    const dir = tmp();
    const db = openDb(dir);
    expect(db.raw.pragma("journal_mode", { simple: true })).toBe("wal");
    db.setMeta("seeded", "1");
    db.close();
    const again = openDb(dir);
    expect(again.getMeta("seeded")).toBe("1");
    expect(again.getMeta("missing")).toBeNull();
    again.close();
  });

  it("round-trips projects with JSON rule arrays", () => {
    const db = openDb(tmp());
    db.insertProject({
      id: "p1", name: "Comm Coach", color: "#ff6b6b", sortOrder: 1,
      cwdGlobs: ["A:/Cowork/Projects/communication-coach*"],
      titleKeywords: ["comm coach"], createdAt: 123,
    });
    const all = db.listProjects();
    expect(all).toHaveLength(1);
    expect(all[0].cwdGlobs).toEqual(["A:/Cowork/Projects/communication-coach*"]);
    db.updateProject("p1", { name: "Coach", titleKeywords: ["coach"] });
    expect(db.listProjects()[0].name).toBe("Coach");
    expect(db.listProjects()[0].color).toBe("#ff6b6b"); // untouched fields survive
    db.deleteProject("p1");
    expect(db.listProjects()).toEqual([]);
  });

  it("orders projects by sortOrder", () => {
    const db = openDb(tmp());
    db.insertProject({ id: "b", name: "B", color: "#fff", sortOrder: 2, cwdGlobs: [], titleKeywords: [], createdAt: 1 });
    db.insertProject({ id: "a", name: "A", color: "#fff", sortOrder: 1, cwdGlobs: [], titleKeywords: [], createdAt: 1 });
    expect(db.listProjects().map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("stores overrides incl. forced-none, and clears by project", () => {
    const db = openDb(tmp());
    db.setOverride("s1", "p1");
    db.setOverride("s2", null); // forced unassigned
    expect(db.getOverride("s1")).toEqual({ sessionKey: "s1", projectId: "p1" });
    expect(db.getOverride("s2")).toEqual({ sessionKey: "s2", projectId: null });
    expect(db.getOverride("nope")).toBeNull();
    expect(db.listOverrides()).toHaveLength(2);
    db.clearOverridesForProject("p1");
    expect(db.getOverride("s1")).toBeNull();
    db.deleteOverride("s2");
    expect(db.listOverrides()).toEqual([]);
  });

  it("round-trips transcript state with bigint-safe ino", () => {
    const db = openDb(tmp());
    db.saveTranscriptState({
      key: "cli-a", filePath: "C:\\x\\cli-a.jsonl", offset: 4096,
      ino: "12345678901234567890", birthtimeMs: 111.5, stateJson: '{"turns":3}',
    });
    const row = db.getTranscriptState("cli-a")!;
    expect(row.ino).toBe("12345678901234567890");
    expect(row.offset).toBe(4096);
    db.saveTranscriptState({ key: "cli-a", filePath: "C:\\x\\cli-a.jsonl", offset: 8192, ino: "1", birthtimeMs: 2, stateJson: "{}" });
    expect(db.getTranscriptState("cli-a")!.offset).toBe(8192); // upsert
    expect(db.listTranscriptStates()).toHaveLength(1);
    db.deleteTranscriptState("cli-a");
    expect(db.getTranscriptState("cli-a")).toBeNull();
  });

  it("replaces usage days idempotently and deletes per session", () => {
    const db = openDb(tmp());
    const t = { input: 10, output: 5, cacheWrite: 1, cacheRead: 100 };
    db.replaceUsageDay("cli-a", "2026-06-12", t);
    db.replaceUsageDay("cli-a", "2026-06-12", t); // idempotent, not doubled
    db.replaceUsageDay("cli-a", "2026-06-11", t);
    db.replaceUsageDay("cli-b", "2026-06-12", t);
    const rows = db.listUsageRows();
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.sessionKey === "cli-a" && r.day === "2026-06-12")!.tokens).toEqual(t);
    db.deleteUsageForSession("cli-a");
    expect(db.listUsageRows()).toHaveLength(1);
  });

  it("REPLACES (not INSERT OR IGNORE) a usage day when the parser reruns it", () => {
    // A parser rerun of the same day (e.g. after a midnight straddle) must
    // overwrite the prior contribution with the NEW value. INSERT OR IGNORE
    // would keep the stale 10 and silently under/over-report downstream.
    const db = openDb(tmp());
    db.replaceUsageDay("cli-a", "2026-06-12", { input: 10, output: 5, cacheWrite: 1, cacheRead: 100 });
    db.replaceUsageDay("cli-a", "2026-06-12", { input: 99, output: 0, cacheWrite: 0, cacheRead: 0 });
    const row = db.listUsageRows().find((r) => r.sessionKey === "cli-a" && r.day === "2026-06-12")!;
    expect(row.tokens).toEqual({ input: 99, output: 0, cacheWrite: 0, cacheRead: 0 }); // new value, not 10
    expect(db.listUsageRows()).toHaveLength(1); // still one row, not a second
  });

  it("tracks attention rows through notify and dismiss", () => {
    const db = openDb(tmp());
    expect(db.getAttention("s1", "m1")).toBeNull();
    db.upsertAttentionFirstSeen("s1", "m1", 1000);
    db.upsertAttentionFirstSeen("s1", "m1", 2000); // keeps first first_seen
    let row = db.getAttention("s1", "m1")!;
    expect(row.firstSeen).toBe(1000);
    expect(row.notifiedAt).toBeNull();
    db.markAttentionNotified("s1", "m1", 1500);
    db.dismissAttention("s1", "m1", 1800);
    row = db.getAttention("s1", "m1")!;
    expect(row.notifiedAt).toBe(1500);
    expect(row.dismissedAt).toBe(1800);
  });

  it("dismissAttention is a no-op on an unseen pair (no ghost row)", () => {
    // A dismiss for a (session, marker) that was never seen must NOT create a
    // row whose first_seen == dismissed_at — that is semantically meaningless.
    const db = openDb(tmp());
    db.dismissAttention("ghost", "m1", 1800);
    expect(db.getAttention("ghost", "m1")).toBeNull();
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM attention").get()).toEqual({ n: 0 });
  });

  it("transaction commits all writes atomically and rolls back on throw", () => {
    const db = openDb(tmp());
    // Commit path: both rows land.
    db.transaction(() => {
      db.replaceUsageDay("tx", "2026-06-12", { input: 1, output: 0, cacheWrite: 0, cacheRead: 0 });
      db.replaceUsageDay("tx", "2026-06-13", { input: 2, output: 0, cacheWrite: 0, cacheRead: 0 });
    });
    expect(db.listUsageRows().filter((r) => r.sessionKey === "tx")).toHaveLength(2);

    // Rollback path: a throw mid-transaction undoes the partial write, so
    // usage_daily can never diverge from the offset it was derived from.
    expect(() =>
      db.transaction(() => {
        db.replaceUsageDay("tx", "2026-06-14", { input: 3, output: 0, cacheWrite: 0, cacheRead: 0 });
        throw new Error("crash mid-persist");
      }),
    ).toThrow("crash mid-persist");
    expect(db.listUsageRows().some((r) => r.sessionKey === "tx" && r.day === "2026-06-14")).toBe(false);
  });

  it("warns when an existing db has a different schema_version", () => {
    const dir = tmp();
    const db = openDb(dir);
    expect(db.warnings).toEqual([]); // fresh db: version set, no warning
    db.setMeta("schema_version", "999"); // simulate a stale/forward DB on disk
    db.close();
    const reopened = openDb(dir);
    expect(reopened.warnings.some((w) => w.includes("schema_version mismatch"))).toBe(true);
    reopened.close();
  });
});

describe("approvals", () => {
  it("creates, lists pending, and decides", () => {
    const db = openDb(tmp());
    const id = db.createApproval({ id: "a1", sessionKey: "s1", tool: "Bash", summary: "git commit -m x", cwd: "A:/p", createdAt: 1000 });
    expect(id).toBe("a1");
    expect(db.listApprovals().filter((a) => a.status === "pending")).toHaveLength(1);
    expect(db.getApproval("a1")!.summary).toBe("git commit -m x");
    db.decideApproval("a1", "allow", null, 2000);
    const row = db.getApproval("a1")!;
    expect(row.status).toBe("allow");
    expect(row.decidedAt).toBe(2000);
    // deciding again is a no-op (idempotent: first decision wins)
    db.decideApproval("a1", "deny", "no", 3000);
    expect(db.getApproval("a1")!.status).toBe("allow");
  });

  it("expires a pending approval and prunes old resolved rows", () => {
    const db = openDb(tmp());
    db.createApproval({ id: "a1", sessionKey: "s", tool: "Write", summary: "f", cwd: "", createdAt: 1 });
    db.expireApproval("a1", 5);
    expect(db.getApproval("a1")!.status).toBe("expired");
    db.createApproval({ id: "a2", sessionKey: "s", tool: "Write", summary: "f", cwd: "", createdAt: 1 });
    db.decideApproval("a2", "deny", null, 10);
    db.pruneApprovals(100); // remove resolved rows older than (now - keep); here keep all by passing cutoff 0
    expect(db.getApproval("a2")).toBeTruthy();
    db.pruneApprovals(0, 1_000_000); // cutoff in the future -> prune both resolved (a1 expired, a2 denied)
    expect(db.getApproval("a1")).toBeNull();
    expect(db.getApproval("a2")).toBeNull();
  });
});

describe("relay pairs + handoffs", () => {
  it("round-trips a pair and updates it", () => {
    const db = openDb(tmp());
    db.insertRelayPair({ id: "p1", coderKey: "c", supervisorKey: "s", projectId: null, template: "REVIEW:\n{{output}}", gitDiff: true, active: true, rounds: 0, createdAt: 1 });
    const all = db.listRelayPairs();
    expect(all).toHaveLength(1);
    expect(all[0].gitDiff).toBe(true);
    db.updateRelayPair("p1", { active: false, rounds: 2 });
    expect(db.listRelayPairs()[0].active).toBe(false);
    expect(db.listRelayPairs()[0].rounds).toBe(2);
    db.deleteRelayPair("p1");
    expect(db.listRelayPairs()).toEqual([]);
  });

  it("records handoffs and marks them sent", () => {
    const db = openDb(tmp());
    db.insertRelayHandoff({ id: "h1", pairId: "p1", direction: "coder_to_supervisor", sourceKey: "c", marker: "m1", text: "do review", createdAt: 5 });
    expect(db.getHandoff("h1")!.status).toBe("pending");
    expect(db.listHandoffsForPair("p1")).toHaveLength(1);
    expect(db.hasHandoffForMarker("p1", "m1")).toBe(true);
    expect(db.hasHandoffForMarker("p1", "nope")).toBe(false);
    db.markHandoffSent("h1", 9);
    expect(db.getHandoff("h1")!.status).toBe("sent");
    expect(db.getHandoff("h1")!.sentAt).toBe(9);
  });
});
