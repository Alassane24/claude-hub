// server/test/indexer.test.ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionIndex } from "../src/indexer.js";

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
});
