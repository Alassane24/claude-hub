import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { computeAttention } from "../src/attention.js";
import { openDb } from "../src/db.js";
import { emptyParseState, feed, type ParseState } from "../src/transcript.js";
import type { SessionInfo } from "../src/types.js";

function tmpDb() {
  return openDb(fs.mkdtempSync(path.join(os.tmpdir(), "hub-att-")));
}

const session = (over: Partial<SessionInfo> & Pick<SessionInfo, "key">): SessionInfo => ({
  coworkId: null, title: over.key, cwd: "", model: null, effort: null, permissionMode: null,
  isArchived: false, createdAt: null, lastActivityAt: 0, turns: 1,
  tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
  status: "IDLE", source: "cli", ...over,
});

const questionState = (id: string): ParseState =>
  feed(emptyParseState(), JSON.stringify({
    type: "assistant", timestamp: "2026-06-12T10:00:00Z",
    message: { id, content: [{ type: "text", text: "Which option do you want?" }], usage: { input_tokens: 1, output_tokens: 1 } },
  }) + "\n");

describe("computeAttention", () => {
  it("flags an idle question turn, fires ntfy once, and is stable across recompute", async () => {
    const db = tmpDb();
    const notify = vi.fn(async () => true);
    const states = new Map<string, ParseState>([["s1", questionState("msg_1")]]);
    const opts = { db, getState: (k: string) => states.get(k) ?? null, now: 1000, notify };

    const first = await computeAttention([session({ key: "s1", title: "Coach" })], opts);
    expect(first).toHaveLength(1);
    expect(first[0].reason).toBe("question");
    expect(first[0].title).toBe("Coach");
    expect(notify).toHaveBeenCalledTimes(1);

    // recompute: same turn, already notified — still listed, no second push
    const second = await computeAttention([session({ key: "s1", title: "Coach" })], { ...opts, now: 2000 });
    expect(second).toHaveLength(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("excludes RUNNING and archived sessions", async () => {
    const db = tmpDb();
    const states = new Map<string, ParseState>([
      ["run", questionState("m")], ["arch", questionState("m")],
    ]);
    const items = await computeAttention(
      [session({ key: "run", status: "RUNNING" }), session({ key: "arch", isArchived: true })],
      { db, getState: (k: string) => states.get(k) ?? null, now: 1, notify: async () => true },
    );
    expect(items).toEqual([]);
  });

  it("a dismissed turn stays hidden until a new turn (new marker) appears", async () => {
    const db = tmpDb();
    const states = new Map<string, ParseState>([["s1", questionState("msg_1")]]);
    const base = { db, getState: (k: string) => states.get(k) ?? null, notify: async () => true };

    await computeAttention([session({ key: "s1" })], { ...base, now: 1 });
    db.dismissAttention("s1", "msg_1", 2);
    const afterDismiss = await computeAttention([session({ key: "s1" })], { ...base, now: 3 });
    expect(afterDismiss).toEqual([]);

    // a new assistant turn => new marker => surfaces again
    states.set("s1", questionState("msg_2"));
    const afterNewTurn = await computeAttention([session({ key: "s1" })], { ...base, now: 4 });
    expect(afterNewTurn).toHaveLength(1);
    expect(afterNewTurn[0].marker).toBe("msg_2");
  });

  it("does not flag a plain finished turn", async () => {
    const db = tmpDb();
    const done = feed(emptyParseState(), JSON.stringify({
      type: "assistant", timestamp: "2026-06-12T10:00:00Z",
      message: { id: "m", content: [{ type: "text", text: "All done." }], usage: { input_tokens: 1, output_tokens: 1 } },
    }) + "\n");
    const items = await computeAttention([session({ key: "s1" })], {
      db, getState: () => done, now: 1, notify: async () => true,
    });
    expect(items).toEqual([]);
  });
});
