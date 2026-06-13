import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb } from "../src/db.js";
import { seedProjects, DEFAULT_PROJECTS } from "../src/seed.js";

function tmpDb() {
  return openDb(fs.mkdtempSync(path.join(os.tmpdir(), "hub-seed-")));
}

describe("seedProjects", () => {
  it("seeds the default projects once, idempotently", () => {
    const db = tmpDb();
    expect(seedProjects(db, 1000)).toBe(true);
    expect(db.listProjects()).toHaveLength(DEFAULT_PROJECTS.length);
    expect(db.listProjects()[0].name).toBe(DEFAULT_PROJECTS[0].name); // sortOrder preserved
    expect(seedProjects(db, 2000)).toBe(false); // already seeded
    expect(db.listProjects()).toHaveLength(DEFAULT_PROJECTS.length);
  });
});
