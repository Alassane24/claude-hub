// server/test/indexer.test.ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionIndex } from "../src/indexer.js";
import { openDb } from "../src/db.js";

const A = (input: number, output: number, ts: string) =>
  JSON.stringify({
    type: "assistant",
    timestamp: ts,
    message: {
      model: "claude-fable-5",
      usage: { input_tokens: input, output_tokens: output },
    },
  }) + "\n";

const U = (text: string, ts: string) =>
  JSON.stringify({ type: "user", timestamp: ts, message: { content: text } }) + "\n";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hub-idx-"));
  const storeRoot = path.join(root, "store");
  const projectsRoot = path.join(root, "projects");
  const userDir = path.join(storeRoot, "org", "user");
  const projDir = path.join(projectsRoot, "A--Cowork");
  fs.mkdirSync(userDir, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });

  fs.writeFileSync(
    path.join(userDir, "local_one.json"),
    JSON.stringify({
      sessionId: "local_one",
      cliSessionId: "cli-aaa",
      title: "Desktop Session",
      cwd: "A:\\Cowork",
      model: "claude-fable-5",
      isArchived: false,
      lastActivityAt: Date.parse("2026-06-12T10:00:00Z"),
      completedTurns: 9,
    }),
  );
  fs.writeFileSync(
    path.join(projDir, "cli-aaa.jsonl"),
    U("desktop work", "2026-06-12T09:59:00Z") + A(100, 50, "2026-06-12T10:00:00Z"),
  );
  fs.writeFileSync(
    path.join(projDir, "cli-orphan.jsonl"),
    U("fix the manga server binding please", "2026-06-12T08:00:00Z") +
      A(10, 5, "2026-06-12T08:01:00Z"),
  );
  return { storeRoot, projectsRoot, projDir };
}

describe("SessionIndex", () => {
  it("joins store and transcripts; derives titles for CLI-only sessions", () => {
    const { storeRoot, projectsRoot } = fixture();
    const idx = new SessionIndex({ storeRoot, projectsRoot, now: () => Date.parse("2026-06-12T12:00:00Z") });
    idx.scan();
    const list = idx.list();
    expect(list).toHaveLength(2);

    const desktop = list.find((s) => s.key === "cli-aaa")!;
    expect(desktop.source).toBe("cowork");
    expect(desktop.title).toBe("Desktop Session");
    expect(desktop.turns).toBe(9); // store completedTurns wins
    expect(desktop.tokens.input).toBe(100);

    const orphan = list.find((s) => s.key === "cli-orphan")!;
    expect(orphan.source).toBe("cli");
    expect(orphan.title).toBe("fix the manga server binding please");
    expect(orphan.turns).toBe(1); // parser count when no store entry
  });

  it("derives RUNNING within 120s of activity, IDLE after", () => {
    const { storeRoot, projectsRoot, projDir } = fixture();
    const recent = Date.now();
    fs.writeFileSync(
      path.join(projDir, "cli-live.jsonl"),
      A(1, 1, new Date(recent).toISOString()),
    );
    const idx = new SessionIndex({ storeRoot, projectsRoot, now: () => recent + 60_000 });
    idx.scan();
    const live = idx.list().find((s) => s.key === "cli-live")!;
    expect(live.status).toBe("RUNNING"); // mtime is fresh relative to now()

    const later = new SessionIndex({ storeRoot, projectsRoot, now: () => recent + 10 * 60_000 });
    later.scan();
    expect(later.list().find((s) => s.key === "cli-live")!.status).toBe("IDLE");
  });

  it("applyTranscriptChange tails only new bytes and emits update", () => {
    const { storeRoot, projectsRoot, projDir } = fixture();
    const idx = new SessionIndex({ storeRoot, projectsRoot, now: () => Date.now() });
    idx.scan();
    let updates = 0;
    idx.onUpdate(() => updates++);

    const file = path.join(projDir, "cli-aaa.jsonl");
    fs.appendFileSync(file, A(7, 3, "2026-06-12T10:05:00Z"));
    idx.applyTranscriptChange(file);

    const s = idx.list().find((x) => x.key === "cli-aaa")!;
    expect(s.tokens.input).toBe(107);
    expect(updates).toBe(1);
  });

  it("resets parse state when a transcript is rewritten shorter (no double-counting)", () => {
    const { storeRoot, projectsRoot, projDir } = fixture();
    const idx = new SessionIndex({ storeRoot, projectsRoot, now: () => Date.now() });
    idx.scan();

    // cli-orphan starts at input 10 / output 5 from the fixture.
    const file = path.join(projDir, "cli-orphan.jsonl");
    const before = idx.list().find((x) => x.key === "cli-orphan")!;
    expect(before.tokens.input).toBe(10);

    // Rewrite the file shorter than its previous byte length with brand-new
    // content. The shrink must reset both offset AND ParseState; if only the
    // offset reset, the old 10/5 tokens would survive and we'd double-count.
    fs.writeFileSync(file, A(3, 2, "2026-06-12T11:00:00Z"));
    idx.applyTranscriptChange(file);

    const after = idx.list().find((x) => x.key === "cli-orphan")!;
    expect(after.tokens.input).toBe(3); // new file only — not 13
    expect(after.tokens.output).toBe(2); // new file only — not 7
    expect(after.turns).toBe(1); // one assistant entry in the rewrite
  });

  it("counts repeated assistant message.id once for CLI turn count (#10)", () => {
    const { storeRoot, projectsRoot, projDir } = fixture();
    // One API response written as 3 content-block lines, all sharing msg-1.
    const Aid = (input: number, output: number, ts: string, id: string) =>
      JSON.stringify({
        type: "assistant",
        timestamp: ts,
        message: { id, model: "claude-fable-5", usage: { input_tokens: input, output_tokens: output } },
      }) + "\n";
    fs.writeFileSync(
      path.join(projDir, "cli-dedup.jsonl"),
      U("dedup me", "2026-06-12T07:00:00Z") +
        Aid(100, 5, "2026-06-12T07:01:00Z", "msg-1") +
        Aid(100, 5, "2026-06-12T07:01:01Z", "msg-1") +
        Aid(100, 5, "2026-06-12T07:01:02Z", "msg-1") +
        Aid(40, 2, "2026-06-12T07:02:00Z", "msg-2"),
    );
    const idx = new SessionIndex({ storeRoot, projectsRoot, now: () => Date.parse("2026-06-12T12:00:00Z") });
    idx.scan();
    const s = idx.list().find((x) => x.key === "cli-dedup")!;
    expect(s.turns).toBe(2); // two responses, not four lines
    expect(s.tokens.input).toBe(140); // 100 (deduped) + 40, not 340
    expect(s.tokens.output).toBe(7);
  });

  it("removeTranscript drops a deleted session so list() no longer shows it (#7/#14)", () => {
    const { storeRoot, projectsRoot, projDir } = fixture();
    const idx = new SessionIndex({ storeRoot, projectsRoot, now: () => Date.now() });
    idx.scan();
    const file = path.join(projDir, "cli-temp.jsonl");
    fs.writeFileSync(file, U("temporary", "2026-06-12T07:00:00Z") + A(1, 1, "2026-06-12T07:01:00Z"));
    idx.applyTranscriptChange(file);
    expect(idx.list().some((s) => s.key === "cli-temp")).toBe(true);

    fs.rmSync(file);
    idx.removeTranscript(file);
    expect(idx.list().some((s) => s.key === "cli-temp")).toBe(false);
  });

  it("keeps a multibyte char intact when it straddles two tail reads (#12)", () => {
    const { storeRoot, projectsRoot, projDir } = fixture();
    const idx = new SessionIndex({ storeRoot, projectsRoot, now: () => Date.now() });
    idx.scan();

    const file = path.join(projDir, "cli-emoji.jsonl");
    // A user line whose text contains a 4-byte emoji. Write it in two appends
    // with the byte boundary landing INSIDE the emoji, reading after each.
    const line = U("fix the 🚀 deploy", "2026-06-12T07:00:00Z"); // includes trailing \n
    const bytes = Buffer.from(line, "utf8");
    const emojiByteIndex = Buffer.from("fix the ", "utf8").length; // start of 🚀
    const splitAt = emojiByteIndex + 2; // 2 bytes into the 4-byte emoji

    fs.writeFileSync(file, bytes.subarray(0, splitAt));
    idx.applyTranscriptChange(file); // first read: emoji is incomplete, held as pending bytes
    fs.appendFileSync(file, bytes.subarray(splitAt));
    idx.applyTranscriptChange(file); // second read: completes the emoji + the line

    // Also add an assistant line so totals come through.
    fs.appendFileSync(file, A(11, 5, "2026-06-12T07:01:00Z"));
    idx.applyTranscriptChange(file);

    const s = idx.list().find((x) => x.key === "cli-emoji")!;
    expect(s.title).toBe("fix the 🚀 deploy"); // no U+FFFD corruption
    expect(s.title).not.toContain("�");
    expect(s.tokens.input).toBe(11);
    expect(s.turns).toBe(1);
  });

  it("detects file replacement via birthtime change even when size grows (#13)", () => {
    const { storeRoot, projectsRoot, projDir } = fixture();
    const idx = new SessionIndex({ storeRoot, projectsRoot, now: () => Date.now() });
    idx.scan();
    // cli-orphan: input 10 from fixture.
    const file = path.join(projDir, "cli-orphan.jsonl");
    expect(idx.list().find((x) => x.key === "cli-orphan")!.tokens.input).toBe(10);

    // Recreate the file with LARGER content but a new birthtime (delete+create).
    // Size grows, so the shrink check alone would miss it; birthtime catches it.
    fs.rmSync(file);
    const fresh =
      U("brand new session", "2026-06-12T11:00:00Z") +
      A(3, 2, "2026-06-12T11:00:00Z") +
      A(4, 1, "2026-06-12T11:01:00Z") +
      A(5, 1, "2026-06-12T11:02:00Z"); // definitely larger than the 2-line original
    fs.writeFileSync(file, fresh);
    expect(fs.statSync(file).size).toBeGreaterThan(0);
    idx.applyTranscriptChange(file);

    const after = idx.list().find((x) => x.key === "cli-orphan")!;
    expect(after.tokens.input).toBe(12); // 3+4+5 from the fresh file only — not 10+...
    expect(after.title).toBe("brand new session");
  });

  it("warns and keeps the first file when two project dirs share a stem (#26)", () => {
    const { storeRoot, projectsRoot } = fixture();
    const dirA = path.join(projectsRoot, "proj-A");
    const dirB = path.join(projectsRoot, "proj-B");
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    const fileA = path.join(dirA, "dup.jsonl");
    const fileB = path.join(dirB, "dup.jsonl");
    fs.writeFileSync(fileA, U("first dir", "2026-06-12T07:00:00Z") + A(10, 1, "2026-06-12T07:01:00Z"));
    fs.writeFileSync(fileB, U("second dir", "2026-06-12T08:00:00Z") + A(99, 9, "2026-06-12T08:01:00Z"));

    const idx = new SessionIndex({ storeRoot, projectsRoot, now: () => Date.now() });
    idx.applyTranscriptChange(fileA);
    idx.applyTranscriptChange(fileB); // same stem, fileA still exists → keep A, warn, skip B

    const dup = idx.list().filter((s) => s.key === "dup");
    expect(dup).toHaveLength(1);
    expect(dup[0].tokens.input).toBe(10); // fileA's value, not merged with 99
    expect(idx.warnings.some((w) => w.includes("duplicate transcript stem"))).toBe(true);
  });

  it("store-only session with no transcript file appears with zero tokens and store turns (#22)", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hub-storeonly-"));
    const storeRoot = path.join(root, "store");
    const projectsRoot = path.join(root, "projects");
    const userDir = path.join(storeRoot, "org", "user");
    fs.mkdirSync(userDir, { recursive: true });
    fs.mkdirSync(projectsRoot, { recursive: true });

    // Store entry with a cliSessionId but NO matching transcript file.
    fs.writeFileSync(
      path.join(userDir, "local_ghost.json"),
      JSON.stringify({
        sessionId: "local_ghost",
        cliSessionId: "cli-missing",
        title: "Ghost Session",
        isArchived: false,
        lastActivityAt: Date.parse("2026-06-12T11:59:30Z"),
        completedTurns: 4,
      }),
    );
    // Store entry with cliSessionId === null (no transcript join possible).
    fs.writeFileSync(
      path.join(userDir, "local_nullcli.json"),
      JSON.stringify({
        sessionId: "local_nullcli",
        cliSessionId: null,
        title: "No CLI Session",
        isArchived: false,
        lastActivityAt: Date.parse("2026-06-12T01:00:00Z"),
        completedTurns: 0,
      }),
    );

    const idx = new SessionIndex({ storeRoot, projectsRoot, now: () => Date.parse("2026-06-12T12:00:00Z") });
    idx.scan();
    const list = idx.list();

    const ghost = list.find((s) => s.key === "cli-missing")!;
    expect(ghost).toBeTruthy();
    expect(ghost.source).toBe("cowork");
    expect(ghost.title).toBe("Ghost Session");
    expect(ghost.turns).toBe(4); // store completedTurns
    expect(ghost.tokens).toEqual({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
    expect(ghost.status).toBe("RUNNING"); // within 120s of 11:59:30 at 12:00:00

    const nullcli = list.find((s) => s.key === "local_nullcli")!;
    expect(nullcli).toBeTruthy();
    expect(nullcli.coworkId).toBe("local_nullcli");
    expect(nullcli.turns).toBe(0);
    expect(nullcli.tokens).toEqual({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
    expect(nullcli.status).toBe("IDLE"); // 01:00 is far in the past
  });
});

describe("SessionIndex persistence", () => {
  it("persists parse state so a reopened index has sessions before scanning", () => {
    const { storeRoot, projectsRoot } = fixture();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-idx-db-"));
    const db1 = openDb(dbDir);
    const idx1 = new SessionIndex({ storeRoot, projectsRoot, db: db1, now: () => Date.parse("2026-06-12T12:00:00Z") });
    idx1.scan();
    const before = idx1.list().find((s) => s.key === "cli-aaa")!;
    db1.close();

    // "reboot": a fresh index over the SAME db hydrates from persisted state.
    const db2 = openDb(dbDir);
    const idx2 = new SessionIndex({ storeRoot, projectsRoot, db: db2, now: () => Date.parse("2026-06-12T12:00:00Z") });
    // BEFORE any scan(), the persisted session is already present.
    const restored = idx2.list().find((s) => s.key === "cli-aaa");
    expect(restored).toBeTruthy();
    expect(restored!.tokens.input).toBe(before.tokens.input);
    db2.close();
  });

  it("after reboot, applyTranscriptChange tails only the new bytes", () => {
    const { storeRoot, projectsRoot, projDir } = fixture();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-idx-db2-"));
    const db1 = openDb(dbDir);
    const idx1 = new SessionIndex({ storeRoot, projectsRoot, db: db1, now: () => Date.now() });
    idx1.scan();
    const start = idx1.list().find((s) => s.key === "cli-aaa")!.tokens.input; // 100
    db1.close();

    const file = path.join(projDir, "cli-aaa.jsonl");
    fs.appendFileSync(file, A(7, 3, "2026-06-12T10:05:00Z"));

    const db2 = openDb(dbDir);
    const idx2 = new SessionIndex({ storeRoot, projectsRoot, db: db2, now: () => Date.now() });
    idx2.applyTranscriptChange(file);
    const after = idx2.list().find((s) => s.key === "cli-aaa")!.tokens.input;
    expect(after).toBe(start + 7); // delta only, not 207+100 double-read
    db2.close();
  });

  it("writes per-day usage rows that survive transcript deletion", () => {
    const { storeRoot, projectsRoot, projDir } = fixture();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-idx-db3-"));
    const db = openDb(dbDir);
    const idx = new SessionIndex({ storeRoot, projectsRoot, db, now: () => Date.now() });
    idx.scan();
    // cli-orphan is CLI-only (no store join), so removing its transcript truly
    // removes it from the board — unlike cli-aaa, which a store row re-surfaces.
    const rows = db.listUsageRows().filter((r) => r.sessionKey === "cli-orphan");
    expect(rows.length).toBeGreaterThan(0);
    const total = rows.reduce((n, r) => n + r.tokens.input, 0);
    expect(total).toBe(10);

    // delete the transcript: board entry goes, usage history stays
    fs.rmSync(path.join(projDir, "cli-orphan.jsonl"));
    idx.removeTranscript(path.join(projDir, "cli-orphan.jsonl"));
    expect(idx.list().find((s) => s.key === "cli-orphan")).toBeUndefined();
    expect(db.listUsageRows().filter((r) => r.sessionKey === "cli-orphan").length).toBeGreaterThan(0);
    db.close();
  });

  it("resetEntry clears stale usage rows when a transcript file is recreated (with db)", () => {
    const { storeRoot, projectsRoot, projDir } = fixture();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-idx-db4-"));
    const db = openDb(dbDir);
    const idx = new SessionIndex({ storeRoot, projectsRoot, db, now: () => Date.now() });
    idx.scan();

    const file = path.join(projDir, "cli-orphan.jsonl");
    // Original fixture: input 10. Confirm the usage row landed.
    let rows = db.listUsageRows().filter((r) => r.sessionKey === "cli-orphan");
    expect(rows.reduce((n, r) => n + r.tokens.input, 0)).toBe(10);

    // Delete + recreate the file so ino/birthtime change → resetEntry fires with a
    // db present. The new content is a DIFFERENT day so old day rows can't merge by
    // key — if deleteUsageForSession is omitted, the old 10-input row would survive
    // alongside the new one (double-count). After the fix only the new file remains.
    fs.rmSync(file);
    fs.writeFileSync(file, A(3, 2, "2026-06-13T11:00:00Z"));
    idx.applyTranscriptChange(file);

    rows = db.listUsageRows().filter((r) => r.sessionKey === "cli-orphan");
    expect(rows.reduce((n, r) => n + r.tokens.input, 0)).toBe(3); // only the new file
    expect(rows.reduce((n, r) => n + r.tokens.output, 0)).toBe(2);
    // The in-memory board reflects the new file too.
    expect(idx.list().find((s) => s.key === "cli-orphan")!.tokens.input).toBe(3);
    db.close();
  });

  it("re-includes pending (partial mid-line) bytes after reboot via the committed offset", () => {
    const { storeRoot, projectsRoot, projDir } = fixture();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-idx-db5-"));
    const file = path.join(projDir, "cli-partial.jsonl");

    // Write a transcript whose LAST line is incomplete (no trailing newline). The
    // committed offset must stop before this partial line so a later reboot re-reads
    // it. If persistEntry stored entry.offset directly (dropping - pending.length),
    // the partial line's bytes would be skipped and its tokens lost forever.
    const completeLine = A(5, 1, "2026-06-13T07:00:00Z"); // ends with \n
    const partialLine = JSON.stringify({
      type: "assistant",
      timestamp: "2026-06-13T07:01:00Z",
      message: { model: "claude-fable-5", usage: { input_tokens: 40, output_tokens: 9 } },
    }); // NO trailing newline → held as pending
    fs.writeFileSync(file, completeLine + partialLine);

    const db1 = openDb(dbDir);
    const idx1 = new SessionIndex({ storeRoot, projectsRoot, db: db1, now: () => Date.now() });
    idx1.scan();
    // Only the complete line is counted so far; the partial line is pending.
    expect(idx1.list().find((s) => s.key === "cli-partial")!.tokens.input).toBe(5);
    db1.close();

    // "reboot": complete the partial line with a newline + append nothing else.
    fs.appendFileSync(file, "\n");

    const db2 = openDb(dbDir);
    const idx2 = new SessionIndex({ storeRoot, projectsRoot, db: db2, now: () => Date.now() });
    idx2.applyTranscriptChange(file);
    // The previously-partial line is now complete and must be included: 5 + 40.
    expect(idx2.list().find((s) => s.key === "cli-partial")!.tokens.input).toBe(45);
    expect(idx2.list().find((s) => s.key === "cli-partial")!.tokens.output).toBe(10);
    db2.close();
  });

  it("scan() prunes hydrated ghost transcript_state rows from the DB", () => {
    const { storeRoot, projectsRoot, projDir } = fixture();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-idx-db6-"));
    const db = openDb(dbDir);
    const idx = new SessionIndex({ storeRoot, projectsRoot, db, now: () => Date.now() });
    idx.scan();
    // cli-orphan got a transcript_state row written during the scan.
    expect(db.getTranscriptState("cli-orphan")).toBeTruthy();

    // Delete the transcript file, then rescan. The ghost-pruning loop must drop the
    // in-memory entry AND the DB transcript_state row — otherwise the row leaks and
    // rehydrates every reboot.
    fs.rmSync(path.join(projDir, "cli-orphan.jsonl"));
    idx.scan();
    expect(idx.list().find((s) => s.key === "cli-orphan")).toBeUndefined();
    expect(db.getTranscriptState("cli-orphan")).toBeNull();
    db.close();
  });

  it("syncs the DB to a zeroed state when a recreated file is empty", () => {
    const { storeRoot, projectsRoot, projDir } = fixture();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-idx-db7-"));
    const db = openDb(dbDir);
    const idx = new SessionIndex({ storeRoot, projectsRoot, db, now: () => Date.now() });
    idx.scan();

    const file = path.join(projDir, "cli-orphan.jsonl");
    // The DB starts with a non-zero offset and the fixture's 10/5 state.
    const before = db.getTranscriptState("cli-orphan")!;
    expect(before.offset).toBeGreaterThan(0);

    // Recreate the file as EMPTY (ino/birthtime change → resetEntry fires, then
    // readTranscript returns at `size === entry.offset` before persistEntry). The
    // DB must already reflect offset 0 / empty state from resetEntry — otherwise it
    // keeps the stale non-zero offset and re-resets on every reboot.
    fs.rmSync(file);
    fs.writeFileSync(file, "");
    idx.applyTranscriptChange(file);

    const after = db.getTranscriptState("cli-orphan")!;
    expect(after.offset).toBe(0);
    expect(JSON.parse(after.stateJson).tokens.input).toBe(0);
    expect(db.listUsageRows().filter((r) => r.sessionKey === "cli-orphan").length).toBe(0);
    db.close();
  });

  it("normalises a corrupted dayTokens bucket on hydrate (no NaN contamination)", () => {
    const { storeRoot, projectsRoot } = fixture();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-idx-db8-"));
    const db1 = openDb(dbDir);
    const idx1 = new SessionIndex({ storeRoot, projectsRoot, db: db1, now: () => Date.now() });
    idx1.scan();
    db1.close();

    // Corrupt the persisted state_json: give one day bucket a non-TokenTotals shape
    // (string fields). A naive deserialiser would let these reach bumpDay() and
    // produce NaN that contaminates every subsequent accumulation for the session.
    const db2 = openDb(dbDir);
    const row = db2.getTranscriptState("cli-orphan")!;
    const state = JSON.parse(row.stateJson);
    state.dayTokens["2026-06-12"] = { input: "oops", output: null };
    db2.saveTranscriptState({ ...row, stateJson: JSON.stringify(state) });
    db2.close();

    // Reopen → hydrate must normalise the bad bucket to numeric zeros so the
    // session's totals stay finite.
    const db3 = openDb(dbDir);
    const idx3 = new SessionIndex({ storeRoot, projectsRoot, db: db3, now: () => Date.now() });
    const st = idx3.getState("cli-orphan")!;
    const bucket = st.dayTokens["2026-06-12"];
    expect(bucket).toEqual({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
    expect(Number.isNaN(bucket.input)).toBe(false);
    db3.close();
  });

  it("exposes parser state via getState for the attention engine", () => {
    const { storeRoot, projectsRoot } = fixture();
    const idx = new SessionIndex({ storeRoot, projectsRoot, now: () => Date.now() });
    idx.scan();
    expect(idx.getState("cli-aaa")).toBeTruthy();
    expect(idx.getState("nope")).toBeNull();
  });
});

describe("SessionIndex.applyStoreFileChange", () => {
  it("splices a single changed store file without dropping others (add path)", () => {
    const { storeRoot, projectsRoot } = fixture();
    const idx = new SessionIndex({ storeRoot, projectsRoot, now: () => Date.parse("2026-06-12T12:00:00Z") });
    idx.scan();
    let updates = 0;
    idx.onUpdate(() => updates++);
    const userDir = path.join(storeRoot, "org", "user");
    // add a new store file after the initial scan
    fs.writeFileSync(
      path.join(userDir, "local_two.json"),
      JSON.stringify({ sessionId: "local_two", cliSessionId: "cli-zzz", title: "Second", lastActivityAt: Date.parse("2026-06-12T10:00:00Z") }),
    );
    idx.applyStoreFileChange(path.join(userDir, "local_two.json"));
    const list = idx.list();
    expect(list.find((s) => s.title === "Second")).toBeTruthy();
    expect(list.find((s) => s.key === "cli-aaa")).toBeTruthy(); // existing preserved
    expect(updates).toBe(1); // emit fires exactly once on a single-file change
  });

  it("replaces an existing store row in place — no duplicate, value updated (replace path)", () => {
    const { storeRoot, projectsRoot } = fixture();
    const idx = new SessionIndex({ storeRoot, projectsRoot, now: () => Date.parse("2026-06-12T12:00:00Z") });
    idx.scan();
    let updates = 0;
    idx.onUpdate(() => updates++);

    const userDir = path.join(storeRoot, "org", "user");
    const file = path.join(userDir, "local_one.json");
    // Overwrite the SAME store file that existed at scan time with changed data —
    // the dominant real-world event (Cowork CLI bumps completedTurns/title on an
    // active session). findIndex must hit (i >= 0) and splice in place.
    fs.writeFileSync(
      file,
      JSON.stringify({
        sessionId: "local_one",
        cliSessionId: "cli-aaa",
        title: "Desktop Session (renamed)",
        cwd: "A:\\Cowork",
        model: "claude-fable-5",
        isArchived: false,
        lastActivityAt: Date.parse("2026-06-12T10:30:00Z"),
        completedTurns: 12, // was 9
      }),
    );
    idx.applyStoreFileChange(file);

    // The critical guard: exactly one row joins to cli-aaa — not two.
    const desktop = idx.list().filter((s) => s.key === "cli-aaa");
    expect(desktop).toHaveLength(1);
    // And the updated values are reflected.
    expect(desktop[0].title).toBe("Desktop Session (renamed)");
    expect(desktop[0].turns).toBe(12);
    expect(updates).toBe(1); // single emit for the in-place replace
  });
});
