// server/test/approvals.test.ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ApprovalQueue } from "../src/approvals.js";
import { openDb } from "../src/db.js";

function q() { return new ApprovalQueue(openDb(fs.mkdtempSync(path.join(os.tmpdir(), "hub-appr-")))); }

describe("ApprovalQueue", () => {
  it("resolves a pending wait the moment decide() is called", async () => {
    const a = q();
    a.create({ id: "a1", sessionKey: "s", tool: "Bash", summary: "git commit", cwd: "A:/p", createdAt: 1 });
    const waiting = a.waitForDecision("a1", 1000);
    expect(a.decide("a1", "allow", null, 2)).toBe(true);
    await expect(waiting).resolves.toEqual({ status: "allow", note: null });
  });

  it("resolves immediately if already decided", async () => {
    const a = q();
    a.create({ id: "a1", sessionKey: "s", tool: "Write", summary: "f", cwd: "", createdAt: 1 });
    a.decide("a1", "deny", "use X", 2);
    await expect(a.waitForDecision("a1", 1000)).resolves.toEqual({ status: "deny", note: "use X" });
  });

  it("times out to pending so the hook can re-poll", async () => {
    const a = q();
    a.create({ id: "a1", sessionKey: "s", tool: "Write", summary: "f", cwd: "", createdAt: 1 });
    await expect(a.waitForDecision("a1", 10)).resolves.toEqual({ status: "pending", note: null });
  });

  it("returns expired for an unknown id; decide on a resolved row is a no-op", async () => {
    const a = q();
    await expect(a.waitForDecision("nope", 10)).resolves.toEqual({ status: "expired", note: null });
    a.create({ id: "a1", sessionKey: "s", tool: "Write", summary: "f", cwd: "", createdAt: 1 });
    a.decide("a1", "allow", null, 2);
    expect(a.decide("a1", "deny", null, 3)).toBe(false);
  });

  it("expireStale resolves a hanging waiter as expired", async () => {
    const a = q();
    a.create({ id: "a1", sessionKey: "s", tool: "Write", summary: "f", cwd: "", createdAt: 0 });
    const waiting = a.waitForDecision("a1", 5000);
    a.expireStale(100, 1000); // anything older than now(1000)-100=900; created_at 0 -> expire
    await expect(waiting).resolves.toEqual({ status: "expired", note: null });
    expect(a.db.getApproval("a1")!.status).toBe("expired");
  });
});
