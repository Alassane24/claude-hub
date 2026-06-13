// server/test/relay.test.ts
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { computeRelay } from "../src/relay.js";
import { openDb } from "../src/db.js";
import { emptyParseState, feed, type ParseState } from "../src/transcript.js";
import type { SessionInfo } from "../src/types.js";

function tmpDb() { return openDb(fs.mkdtempSync(path.join(os.tmpdir(), "hub-relay-"))); }

const session = (over: Partial<SessionInfo> & Pick<SessionInfo, "key">): SessionInfo => ({
  coworkId: null, title: over.key, cwd: "A:/p", model: null, effort: null, permissionMode: null,
  isArchived: false, createdAt: null, lastActivityAt: 0, turns: 1,
  tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }, status: "IDLE", source: "cli", ...over,
});

const finished = (id: string, text: string): ParseState =>
  feed(emptyParseState(), JSON.stringify({
    type: "assistant", timestamp: "2026-06-13T10:00:00Z",
    message: { id, content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } },
  }) + "\n");

const question = (id: string): ParseState => finished(id, "Which approach do you want?");

describe("computeRelay", () => {
  function setup() {
    const db = tmpDb();
    db.insertRelayPair({ id: "p1", coderKey: "coder", supervisorKey: "sup", projectId: null,
      template: "REVIEW:\n{{output}}", gitDiff: false, active: true, rounds: 0, createdAt: 0 });
    return db;
  }

  it("creates one handoff when the coder finishes a non-question turn, fires ntfy, bumps rounds", async () => {
    const db = setup();
    const notify = vi.fn(async () => true);
    const states = new Map<string, ParseState>([["coder", finished("m1", "did the work")], ["sup", emptyParseState()]]);
    const items = await computeRelay([session({ key: "coder", title: "Coder" }), session({ key: "sup", title: "Supervisor" })], {
      db, getState: (k) => states.get(k) ?? null, now: 100, notify, genId: () => "h1",
    });
    expect(items).toHaveLength(1);
    expect(items[0].direction).toBe("coder_to_supervisor");
    expect(items[0].text).toBe("REVIEW:\ndid the work");
    expect(items[0].toKey).toBe("sup");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(db.listRelayPairs()[0].rounds).toBe(1);
    // recompute with the same turn -> no duplicate, no second push
    const again = await computeRelay([session({ key: "coder" }), session({ key: "sup" })], {
      db, getState: (k) => states.get(k) ?? null, now: 200, notify, genId: () => "h2",
    });
    expect(again).toHaveLength(1); // still the one pending handoff
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("does NOT relay a question turn (it goes to Needs You instead)", async () => {
    const db = setup();
    const states = new Map<string, ParseState>([["coder", question("m1")], ["sup", emptyParseState()]]);
    const items = await computeRelay([session({ key: "coder" }), session({ key: "sup" })], {
      db, getState: (k) => states.get(k) ?? null, now: 1, notify: async () => true, genId: () => "h1",
    });
    expect(items).toEqual([]);
  });

  it("skips a RUNNING member (still working)", async () => {
    const db = setup();
    const states = new Map<string, ParseState>([["coder", finished("m1", "x")], ["sup", emptyParseState()]]);
    const items = await computeRelay([session({ key: "coder", status: "RUNNING" }), session({ key: "sup" })], {
      db, getState: (k) => states.get(k) ?? null, now: 1, notify: async () => true, genId: () => "h1",
    });
    expect(items).toEqual([]);
  });

  it("flags ping-pong past the threshold", async () => {
    const db = setup();
    db.updateRelayPair("p1", { rounds: 4 }); // next round = 5 > 4
    const states = new Map<string, ParseState>([["coder", finished("m9", "again")], ["sup", emptyParseState()]]);
    const items = await computeRelay([session({ key: "coder" }), session({ key: "sup" })], {
      db, getState: (k) => states.get(k) ?? null, now: 1, notify: async () => true, genId: () => "h1", pingPongThreshold: 4,
    });
    expect(items[0].pingPong).toBe(true);
  });

  it("increments rounds once per leg when both members hand off in one pass (I-1)", async () => {
    const db = setup();
    const states = new Map<string, ParseState>([["coder", finished("mc", "coder done")], ["sup", finished("ms", "sup done")]]);
    let n = 0;
    const items = await computeRelay([session({ key: "coder" }), session({ key: "sup" })], {
      db, getState: (k) => states.get(k) ?? null, now: 1, notify: async () => true, genId: () => `h${++n}`,
    });
    expect(items).toHaveLength(2); // both directions handed off
    expect(db.listRelayPairs()[0].rounds).toBe(2); // not 1 — each leg increments
  });
});
