import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { computeAttention, type AttentionItem } from "../src/attention.js";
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

// A dangling tool_use that is NOT AskUserQuestion => deriveWaiting reports a
// permission wait carrying the tool name.
const permissionState = (id: string, tool: string): ParseState =>
  feed(emptyParseState(), JSON.stringify({
    type: "assistant", timestamp: "2026-06-12T10:00:00Z",
    message: { id, content: [{ type: "tool_use", name: tool }], usage: { input_tokens: 1, output_tokens: 1 } },
  }) + "\n");

describe("computeAttention", () => {
  it("flags an idle question turn, fires ntfy once, and is stable across recompute", async () => {
    const db = tmpDb();
    const notify = vi.fn(async (_item: AttentionItem) => true);
    const states = new Map<string, ParseState>([["s1", questionState("msg_1")]]);
    const opts = { db, getState: (k: string) => states.get(k) ?? null, now: 1000, notify };

    const first = await computeAttention([session({ key: "s1", title: "Coach" })], opts);
    expect(first).toHaveLength(1);
    expect(first[0].reason).toBe("question");
    expect(first[0].title).toBe("Coach");
    expect(first[0].firstSeen).toBe(1000);
    expect(notify).toHaveBeenCalledTimes(1);
    // The push body is built from the item fields — pin the payload, not just the count.
    expect(notify.mock.calls[0][0]).toMatchObject({
      sessionKey: "s1", title: "Coach", reason: "question", tool: null, marker: "msg_1",
    });

    // recompute: same turn, already notified — still listed, no second push
    const second = await computeAttention([session({ key: "s1", title: "Coach" })], { ...opts, now: 2000 });
    expect(second).toHaveLength(1);
    // firstSeen is the FIRST sighting's epoch (DB DO-NOTHING preservation), not now=2000.
    expect(second[0].firstSeen).toBe(1000);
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

  it("propagates permission reason and tool name end-to-end", async () => {
    const db = tmpDb();
    const notify = vi.fn(async (_item: AttentionItem) => true);
    const states = new Map<string, ParseState>([["s1", permissionState("msg_1", "Edit")]]);
    const items = await computeAttention([session({ key: "s1", title: "Coach" })], {
      db, getState: (k: string) => states.get(k) ?? null, now: 1000, notify,
    });
    expect(items).toHaveLength(1);
    expect(items[0].reason).toBe("permission");
    expect(items[0].tool).toBe("Edit");
    expect(notify.mock.calls[0][0]).toMatchObject({ reason: "permission", tool: "Edit" });
  });

  it("sorts results ascending by firstSeen so the oldest-waiting item is first", async () => {
    const db = tmpDb();
    const states = new Map<string, ParseState>([
      ["s1", questionState("a")], ["s2", questionState("b")],
    ]);
    const base = { db, getState: (k: string) => states.get(k) ?? null, notify: async () => true };
    // Seed first-seen at distinct ticks: s1 older (now=1), s2 newer (now=2).
    await computeAttention([session({ key: "s1" })], { ...base, now: 1 });
    await computeAttention([session({ key: "s2" })], { ...base, now: 2 });
    // Recompute both together; order must be by firstSeen ascending, not input order.
    const items = await computeAttention(
      [session({ key: "s2" }), session({ key: "s1" })], { ...base, now: 3 },
    );
    expect(items.map((i) => i.sessionKey)).toEqual(["s1", "s2"]);
  });

  it("a failed push is not re-fired on the next tick (mark-before-push)", async () => {
    const db = tmpDb();
    const notify = vi.fn(async () => false); // push always fails
    const states = new Map<string, ParseState>([["s1", questionState("msg_1")]]);
    const opts = { db, getState: (k: string) => states.get(k) ?? null, now: 1000, notify };
    await computeAttention([session({ key: "s1" })], opts);
    await computeAttention([session({ key: "s1" })], { ...opts, now: 2000 });
    // notifiedAt is persisted before firing, so a failed push does not re-fire.
    expect(notify).toHaveBeenCalledTimes(1);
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
