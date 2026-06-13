// server/test/gate.test.ts
import { describe, it, expect, vi } from "vitest";
// @ts-expect-error — plain .mjs
import { decideFromHook } from "../../hooks/lib/gate.mjs";

const optIn = { CLAUDE_HUB_REMOTE_APPROVAL: "1", CLAUDE_HUB_URL: "http://hub", CLAUDE_HUB_TOKEN: "t" };
const writePayload = { tool_name: "Write", tool_input: { file_path: "A:/p/x.ts" }, session_id: "s1", cwd: "A:/p" };

function fetchSeq(...responses: Array<{ ok?: boolean; json?: unknown; throw?: boolean }>) {
  let i = 0;
  return vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)];
    i++;
    if (r.throw) throw new Error("network");
    return { ok: r.ok !== false, json: async () => r.json } as unknown as Response;
  });
}

describe("decideFromHook", () => {
  it("defers (\"\") when not opted in", async () => {
    const out = await decideFromHook({ payload: writePayload, env: { CLAUDE_HUB_URL: "http://hub" }, fetchImpl: vi.fn() });
    expect(out).toBe("");
  });

  it("defers for a non-consequential tool without contacting the hub", async () => {
    const f = vi.fn();
    const out = await decideFromHook({ payload: { tool_name: "Read", tool_input: { file_path: "x" }, session_id: "s" }, env: optIn, fetchImpl: f });
    expect(out).toBe("");
    expect(f).not.toHaveBeenCalled();
  });

  it("defers (fail-open) when the hub is unreachable", async () => {
    const out = await decideFromHook({ payload: writePayload, env: optIn, fetchImpl: fetchSeq({ throw: true }) });
    expect(out).toBe("");
  });

  it("returns an ALLOW decision when the phone approves", async () => {
    const out = await decideFromHook({ payload: writePayload, env: optIn,
      fetchImpl: fetchSeq({ json: { id: "a1" } }, { json: { status: "allow", note: null } }) });
    expect(JSON.parse(out).hookSpecificOutput.permissionDecision).toBe("allow");
  });

  it("returns a DENY decision carrying the note", async () => {
    const out = await decideFromHook({ payload: writePayload, env: optIn,
      fetchImpl: fetchSeq({ json: { id: "a1" } }, { json: { status: "deny", note: "do it another way" } }) });
    const parsed = JSON.parse(out).hookSpecificOutput;
    expect(parsed.permissionDecision).toBe("deny");
    expect(parsed.permissionDecisionReason).toBe("do it another way");
  });

  it("keeps polling on pending, then resolves", async () => {
    const out = await decideFromHook({ payload: writePayload, env: optIn, sleep: async () => {},
      fetchImpl: fetchSeq({ json: { id: "a1" } }, { json: { status: "pending" } }, { json: { status: "allow", note: null } }) });
    expect(JSON.parse(out).hookSpecificOutput.permissionDecision).toBe("allow");
  });

  it("defers when the approval expires", async () => {
    const out = await decideFromHook({ payload: writePayload, env: optIn,
      fetchImpl: fetchSeq({ json: { id: "a1" } }, { json: { status: "expired", note: null } }) });
    expect(out).toBe("");
  });

  it("defers on an unknown/missing status instead of busy-looping (I-1)", async () => {
    const out = await decideFromHook({ payload: writePayload, env: optIn,
      fetchImpl: fetchSeq({ json: { id: "a1" } }, { json: { status: "working" } }) });
    expect(out).toBe("");
  });

  it("defers on a malformed (null) wait body (M-1)", async () => {
    const out = await decideFromHook({ payload: writePayload, env: optIn,
      fetchImpl: fetchSeq({ json: { id: "a1" } }, { json: null }) });
    expect(out).toBe("");
  });
});
