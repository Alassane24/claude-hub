// server/test/cowork-store.test.ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readStore, readStoreFile } from "../src/cowork-store.js";

function makeStore(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hub-store-"));
  const dir = path.join(root, "org-uuid", "user-uuid");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "local_abc.json"),
    JSON.stringify({
      sessionId: "local_abc",
      cliSessionId: "cli-111",
      title: "Comm App Extractor",
      cwd: "A:\\Cowork",
      model: "claude-fable-5",
      effort: "max",
      permissionMode: "acceptEdits",
      isArchived: false,
      createdAt: 1781189778687,
      lastActivityAt: 1781283323353,
      completedTurns: 15,
    }),
  );
  // minimal/degraded entry: only ids
  fs.writeFileSync(
    path.join(dir, "local_min.json"),
    JSON.stringify({ sessionId: "local_min", cliSessionId: "cli-222" }),
  );
  // corrupt file: must be skipped, not fatal
  fs.writeFileSync(path.join(dir, "local_bad.json"), "{{{");
  return root;
}

describe("readStore", () => {
  it("parses sessions across org/user dirs and tolerates damage", () => {
    const { sessions, warnings } = readStore(makeStore());
    expect(sessions).toHaveLength(2);
    const full = sessions.find((s) => s.coworkId === "local_abc")!;
    expect(full.cliSessionId).toBe("cli-111");
    expect(full.title).toBe("Comm App Extractor");
    expect(full.completedTurns).toBe(15);
    const min = sessions.find((s) => s.coworkId === "local_min")!;
    expect(min.title).toBeNull();
    expect(warnings).toHaveLength(1); // local_bad.json
  });

  it("returns empty for a missing root", () => {
    const { sessions } = readStore("Q:\\does\\not\\exist");
    expect(sessions).toEqual([]);
  });
});

describe("readStoreFile", () => {
  it("parses a single session file", () => {
    const root = makeStore();
    const file = path.join(root, "org-uuid", "user-uuid", "local_abc.json");
    const s = readStoreFile(file)!;
    expect(s.coworkId).toBe("local_abc");
    expect(s.cliSessionId).toBe("cli-111");
  });

  it("returns null for a corrupt or missing file", () => {
    const root = makeStore();
    expect(readStoreFile(path.join(root, "org-uuid", "user-uuid", "local_bad.json"))).toBeNull();
    expect(readStoreFile("Q:\\nope.json")).toBeNull();
  });
});
