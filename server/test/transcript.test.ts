// server/test/transcript.test.ts
import { describe, it, expect } from "vitest";
import { emptyParseState, feed, dayKey, deriveWaiting } from "../src/transcript.js";

const assistant = (tokens: Partial<Record<string, number>>, ts: string, id?: string) =>
  JSON.stringify({
    type: "assistant",
    timestamp: ts,
    message: {
      ...(id ? { id } : {}),
      model: "claude-fable-5",
      usage: {
        input_tokens: tokens.input ?? 0,
        output_tokens: tokens.output ?? 0,
        cache_creation_input_tokens: tokens.cw ?? 0,
        cache_read_input_tokens: tokens.cr ?? 0,
      },
    },
  });

const user = (text: string, ts: string) =>
  JSON.stringify({ type: "user", timestamp: ts, message: { content: text } });

describe("transcript parser", () => {
  it("accumulates tokens and turns across assistant lines", () => {
    let s = emptyParseState();
    s = feed(
      s,
      assistant({ input: 10, output: 5 }, "2026-06-12T10:00:00Z") +
        "\n" +
        assistant({ input: 20, output: 7, cw: 3, cr: 100 }, "2026-06-12T10:01:00Z") +
        "\n",
    );
    expect(s.turns).toBe(2);
    expect(s.tokens).toEqual({ input: 30, output: 12, cacheWrite: 3, cacheRead: 100 });
    expect(s.lastTimestamp).toBe(Date.parse("2026-06-12T10:01:00Z"));
    expect(s.model).toBe("claude-fable-5");
  });

  it("captures the first user text, string or block form", () => {
    let s = emptyParseState();
    s = feed(s, user("hello world", "2026-06-12T09:00:00Z") + "\n");
    expect(s.firstUserText).toBe("hello world");
    // later user messages don't overwrite it
    s = feed(s, user("second", "2026-06-12T09:01:00Z") + "\n");
    expect(s.firstUserText).toBe("hello world");

    let s2 = emptyParseState();
    const blockUser = JSON.stringify({
      type: "user",
      timestamp: "2026-06-12T09:00:00Z",
      message: { content: [{ type: "text", text: "from blocks" }] },
    });
    s2 = feed(s2, blockUser + "\n");
    expect(s2.firstUserText).toBe("from blocks");
  });

  it("holds an incomplete trailing line in carry until completed", () => {
    const line = assistant({ input: 1, output: 1 }, "2026-06-12T10:00:00Z");
    let s = emptyParseState();
    s = feed(s, line.slice(0, 20));
    expect(s.turns).toBe(0);
    expect(s.carry).toBe(line.slice(0, 20));
    s = feed(s, line.slice(20) + "\n");
    expect(s.turns).toBe(1);
    expect(s.carry).toBe("");
  });

  it("skips malformed and unknown lines without losing the rest", () => {
    let s = emptyParseState();
    const good = assistant({ input: 2, output: 2 }, "2026-06-12T10:00:00Z");
    s = feed(s, "not json at all\n{\"type\":\"queue-operation\",\"timestamp\":\"2026-06-12T11:00:00Z\"}\n" + good + "\n");
    expect(s.turns).toBe(1);
    // queue-operation timestamp counted as activity even though line is skipped
    expect(s.lastTimestamp).toBe(Date.parse("2026-06-12T11:00:00Z"));
  });

  it("skips JSON primitives (null, true, 42) without crashing", () => {
    let s = emptyParseState();
    const good = assistant({ input: 3, output: 3 }, "2026-06-12T10:00:00Z");
    // null, a boolean, and a number are all valid JSON but not objects — must be silently skipped
    expect(() => {
      s = feed(s, "null\ntrue\n42\n" + good + "\n");
    }).not.toThrow();
    expect(s.turns).toBe(1);
    expect(s.tokens.input).toBe(3);
  });

  it("counts repeated message.id (per content block) once, last-write-wins", () => {
    // Claude Code writes one assistant line per content block, all sharing the
    // same message.id and an identical copy of usage. These must count as ONE
    // turn with ONE usage contribution, not be summed per line.
    let s = emptyParseState();
    s = feed(
      s,
      assistant({ input: 100, output: 5, cw: 2, cr: 50 }, "2026-06-12T10:00:00Z", "msg_A") +
        "\n" +
        // same id, evolving usage (output grows across content blocks) — latest wins
        assistant({ input: 100, output: 9, cw: 2, cr: 50 }, "2026-06-12T10:00:01Z", "msg_A") +
        "\n",
    );
    expect(s.turns).toBe(1); // single response, not 2
    expect(s.tokens).toEqual({ input: 100, output: 9, cacheWrite: 2, cacheRead: 50 });

    // A new id is a new response: both count.
    s = feed(s, assistant({ input: 20, output: 3 }, "2026-06-12T10:01:00Z", "msg_B") + "\n");
    expect(s.turns).toBe(2);
    expect(s.tokens).toEqual({ input: 120, output: 12, cacheWrite: 2, cacheRead: 50 });
  });

  it("dedup survives across feed() calls (incremental tail reads)", () => {
    // The same message.id can straddle two debounced reads — dedup state lives
    // in ParseState so the second read replaces, not adds.
    let s = emptyParseState();
    s = feed(s, assistant({ input: 11, output: 4 }, "2026-06-12T10:00:00Z", "msg_X") + "\n");
    expect(s.turns).toBe(1);
    expect(s.tokens.input).toBe(11);
    s = feed(s, assistant({ input: 11, output: 4 }, "2026-06-12T10:00:01Z", "msg_X") + "\n");
    expect(s.turns).toBe(1); // still one turn
    expect(s.tokens.input).toBe(11); // not 22
  });

  it("counts distinct ids both, asserting no over-dedup", () => {
    let s = emptyParseState();
    s = feed(
      s,
      assistant({ input: 5, output: 1 }, "2026-06-12T10:00:00Z", "msg_1") +
        "\n" +
        assistant({ input: 7, output: 2 }, "2026-06-12T10:01:00Z", "msg_2") +
        "\n",
    );
    expect(s.turns).toBe(2);
    expect(s.tokens).toEqual({ input: 12, output: 3, cacheWrite: 0, cacheRead: 0 });
  });

  it("ignores non-numeric usage fields instead of concatenating strings", () => {
    let s = emptyParseState();
    const poisoned = JSON.stringify({
      type: "assistant",
      timestamp: "2026-06-12T10:00:00Z",
      message: {
        id: "msg_bad",
        usage: { input_tokens: "<img src=x>", output_tokens: { evil: 1 }, cache_read_input_tokens: 50 },
      },
    });
    const good = assistant({ input: 10, output: 5 }, "2026-06-12T10:01:00Z", "msg_good");
    s = feed(s, poisoned + "\n" + good + "\n");
    // string/object fields coerce to 0; later good line still adds numerically
    expect(typeof s.tokens.input).toBe("number");
    expect(typeof s.tokens.output).toBe("number");
    expect(s.tokens.input).toBe(10); // 0 (from poison) + 10
    expect(s.tokens.output).toBe(5);
    expect(s.tokens.cacheRead).toBe(50); // the one valid number on the poisoned line
    expect(Number.isFinite(s.tokens.input)).toBe(true);
  });

  it("skips <command-…>/Caveat: junk and latches the first real user text", () => {
    let s = emptyParseState();
    const caveat = JSON.stringify({
      type: "user",
      timestamp: "2026-06-12T09:00:00Z",
      isMeta: true,
      message: { content: "<command-name>/graphify</command-name>" },
    });
    const realPrompt = user("actually fix the build", "2026-06-12T09:01:00Z");
    s = feed(s, caveat + "\n" + realPrompt + "\n");
    expect(s.firstUserText).toBe("actually fix the build");
  });

  it("skips a leading 'Caveat:' preamble", () => {
    let s = emptyParseState();
    const caveatText = user("Caveat: The messages below were generated by the user…", "2026-06-12T09:00:00Z");
    const realPrompt = user("real prompt here", "2026-06-12T09:01:00Z");
    s = feed(s, caveatText + "\n" + realPrompt + "\n");
    expect(s.firstUserText).toBe("real prompt here");
  });
});

// Helpers for the new shapes (append near the existing `assistant`/`user` helpers).
// One content block per line, same id across lines of one response — the real shape.
const aLine = (
  id: string,
  block: Record<string, unknown>,
  ts: string,
  tokens: { input?: number; output?: number } = {},
) =>
  JSON.stringify({
    type: "assistant",
    timestamp: ts,
    message: {
      id,
      model: "claude-fable-5",
      content: [block],
      usage: { input_tokens: tokens.input ?? 1, output_tokens: tokens.output ?? 1 },
    },
  }) + "\n";

const toolResultLine = (ts: string) =>
  JSON.stringify({
    type: "user",
    timestamp: ts,
    message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "ok" }] },
  }) + "\n";

describe("day buckets", () => {
  it("buckets by local day and dedupes repeats within a day", () => {
    let s = emptyParseState();
    const d1 = "2026-06-11T15:00:00"; // local-time ISO (no Z) keeps the test TZ-independent
    const d2 = "2026-06-12T15:00:00";
    s = feed(
      s,
      aLine("m1", { type: "text", text: "a" }, d1, { input: 10, output: 5 }) +
        aLine("m1", { type: "tool_use", id: "tu1", name: "Edit", input: {} }, d1, { input: 10, output: 9 }) +
        aLine("m2", { type: "text", text: "b" }, d2, { input: 3, output: 2 }),
    );
    expect(s.dayTokens[dayKey(Date.parse(d1))]).toEqual({ input: 10, output: 9, cacheWrite: 0, cacheRead: 0 });
    expect(s.dayTokens[dayKey(Date.parse(d2))]).toEqual({ input: 3, output: 2, cacheWrite: 0, cacheRead: 0 });
    expect(s.tokens.input).toBe(13); // totals still deduped
    expect(s.turns).toBe(2);
  });

  it("moves a contribution when a repeat straddles midnight", () => {
    let s = emptyParseState();
    const before = "2026-06-11T23:59:59";
    const after = "2026-06-12T00:00:01";
    s = feed(
      s,
      aLine("m1", { type: "text", text: "a" }, before, { input: 10, output: 5 }) +
        aLine("m1", { type: "text", text: "b" }, after, { input: 10, output: 7 }),
    );
    const dBefore = dayKey(Date.parse(before));
    const dAfter = dayKey(Date.parse(after));
    expect(s.dayTokens[dBefore] ?? { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }).toEqual({
      input: 0, output: 0, cacheWrite: 0, cacheRead: 0,
    });
    expect(s.dayTokens[dAfter]).toEqual({ input: 10, output: 7, cacheWrite: 0, cacheRead: 0 });
    expect(s.tokens.output).toBe(7);
  });
});

describe("last-event tracking and waiting derivation", () => {
  it("tracks assistant text across blocks of one message and flags trailing questions", () => {
    let s = emptyParseState();
    s = feed(
      s,
      aLine("m1", { type: "thinking", thinking: "..." }, "2026-06-12T10:00:00Z") +
        aLine("m1", { type: "text", text: "Should I use option A" }, "2026-06-12T10:00:01Z") +
        aLine("m1", { type: "text", text: "or option B?" }, "2026-06-12T10:00:02Z"),
    );
    expect(s.lastEventType).toBe("assistant");
    expect(s.lastAssistantText).toBe("Should I use option A or option B?");
    expect(deriveWaiting(s)).toEqual({ reason: "question", tool: null });
  });

  it("question mark inside markdown trailers still counts; plain statements do not", () => {
    let s1 = emptyParseState();
    s1 = feed(s1, aLine("m1", { type: "text", text: "Want me to proceed?**" }, "2026-06-12T10:00:00Z"));
    expect(deriveWaiting(s1)).toEqual({ reason: "question", tool: null });
    let s2 = emptyParseState();
    s2 = feed(s2, aLine("m2", { type: "text", text: "All done. Merged to master." }, "2026-06-12T10:00:00Z"));
    expect(deriveWaiting(s2)).toBeNull();
  });

  it("dangling tool_use reads as permission; AskUserQuestion reads as question", () => {
    let s = emptyParseState();
    s = feed(s, aLine("m1", { type: "tool_use", id: "t1", name: "Edit", input: {} }, "2026-06-12T10:00:00Z"));
    expect(s.pendingToolUse).toBe("Edit");
    expect(deriveWaiting(s)).toEqual({ reason: "permission", tool: "Edit" });

    // tool_result (a user line) clears it and shifts lastEventType
    s = feed(s, toolResultLine("2026-06-12T10:00:01Z"));
    expect(s.pendingToolUse).toBeNull();
    expect(s.lastEventType).toBe("user");
    expect(deriveWaiting(s)).toBeNull();

    let q = emptyParseState();
    q = feed(q, aLine("m2", { type: "tool_use", id: "t2", name: "AskUserQuestion", input: {} }, "2026-06-12T10:00:00Z"));
    expect(deriveWaiting(q)).toEqual({ reason: "question", tool: "AskUserQuestion" });
  });

  it("housekeeping lines never touch lastEventType", () => {
    let s = emptyParseState();
    s = feed(
      s,
      aLine("m1", { type: "text", text: "Done?" }, "2026-06-12T10:00:00Z") +
        JSON.stringify({ type: "system", timestamp: "2026-06-12T10:00:01Z" }) + "\n" +
        JSON.stringify({ type: "queue-operation", timestamp: "2026-06-12T10:00:02Z" }) + "\n" +
        JSON.stringify({ type: "custom-title" }) + "\n",
    );
    expect(s.lastEventType).toBe("assistant");
    expect(deriveWaiting(s)).toEqual({ reason: "question", tool: null });
  });
});

describe("recent turns ring", () => {
  it("keeps one entry per message id, appending text blocks, capped at 20", () => {
    let s = emptyParseState();
    s = feed(
      s,
      aLine("m1", { type: "text", text: "first part" }, "2026-06-12T10:00:00Z") +
        aLine("m1", { type: "text", text: "second part" }, "2026-06-12T10:00:01Z"),
    );
    expect(s.recentTurns).toHaveLength(1);
    expect(s.recentTurns[0].text).toBe("first part second part");

    for (let i = 0; i < 25; i++) {
      s = feed(s, aLine(`mx${i}`, { type: "text", text: `turn ${i}` }, "2026-06-12T11:00:00Z"));
    }
    expect(s.recentTurns).toHaveLength(20);
    expect(s.recentTurns[19].text).toBe("turn 24");
  });

  it("caps lastAssistantText at 500 and ring text at 200", () => {
    // One response (one id) whose text blocks total well over 500 chars. The
    // re-slice on every text block must converge to exactly the caps:
    // lastAssistantText -> 500, recentTurns[0].text -> 200.
    let s = emptyParseState();
    const big = "x".repeat(300); // two blocks -> 300 + 1 space + 300 = 601 chars pre-cap
    s = feed(
      s,
      aLine("m1", { type: "text", text: big }, "2026-06-12T10:00:00Z") +
        aLine("m1", { type: "text", text: big }, "2026-06-12T10:00:01Z"),
    );
    expect(s.lastAssistantText.length).toBe(500);
    expect(s.recentTurns).toHaveLength(1);
    expect(s.recentTurns[0].text.length).toBe(200);
    // The ring text is a strict prefix of the (capped) lastAssistantText.
    expect(s.lastAssistantText.startsWith(s.recentTurns[0].text)).toBe(true);
  });

  it("ring text caps to 200 even when lastAssistantText exceeds 200 but is under 500", () => {
    // Distinguishes RING_TEXT_CAP (200) from LAST_TEXT_CAP (500): a single block
    // of 300 chars stays whole in lastAssistantText but is clipped in the ring.
    let s = emptyParseState();
    s = feed(s, aLine("m1", { type: "text", text: "y".repeat(300) }, "2026-06-12T10:00:00Z"));
    expect(s.lastAssistantText.length).toBe(300);
    expect(s.recentTurns[0].text.length).toBe(200);
  });
});

describe("day bucket cleanup on midnight straddle", () => {
  it("drops the pre-midnight bucket key once a repeat zeroes it out", () => {
    let s = emptyParseState();
    const before = "2026-06-11T23:59:59";
    const after = "2026-06-12T00:00:01";
    s = feed(
      s,
      aLine("m1", { type: "text", text: "a" }, before, { input: 10, output: 5 }) +
        aLine("m1", { type: "text", text: "b" }, after, { input: 10, output: 7 }),
    );
    const dBefore = dayKey(Date.parse(before));
    const dAfter = dayKey(Date.parse(after));
    // The all-zero pre-midnight key is removed entirely (no zero row to mirror).
    expect(Object.prototype.hasOwnProperty.call(s.dayTokens, dBefore)).toBe(false);
    expect(s.dayTokens[dAfter]).toEqual({ input: 10, output: 7, cacheWrite: 0, cacheRead: 0 });
  });
});
