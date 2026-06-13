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

  it("sets the 'seeded' guard meta to '1'", () => {
    const db = tmpDb();
    expect(db.getMeta("seeded")).toBeNull();
    seedProjects(db, 1000);
    expect(db.getMeta("seeded")).toBe("1");
  });

  it("assigns sortOrder as a 1..N sequence in list order", () => {
    const db = tmpDb();
    seedProjects(db, 1000);
    const expected = DEFAULT_PROJECTS.map((_, i) => i + 1);
    expect(db.listProjects().map((p) => p.sortOrder)).toEqual(expected);
  });

  it("round-trips cwdGlobs and titleKeywords through SQLite as string arrays", () => {
    const db = tmpDb();
    seedProjects(db, 1000);
    const rows = db.listProjects();
    // Spot-check the first project's glob survives the JSON->SQLite round-trip.
    expect(rows[0].cwdGlobs).toEqual(DEFAULT_PROJECTS[0].cwdGlobs);
    expect(rows[0].cwdGlobs).toContain("A:/Cowork/Projects/communication-coach*");
    expect(rows[0].titleKeywords).toEqual(DEFAULT_PROJECTS[0].titleKeywords);
    // A project with an empty glob list must persist as [], not null.
    const aiml = rows.find((r) => r.name === "AI/ML Learning");
    expect(aiml?.cwdGlobs).toEqual([]);
  });

  it("gives every seeded row a distinct UUID id", () => {
    const db = tmpDb();
    seedProjects(db, 1000);
    const ids = db.listProjects().map((p) => p.id);
    expect(new Set(ids).size).toBe(DEFAULT_PROJECTS.length);
  });

  it("stores createdAt as the supplied `now` argument", () => {
    const db = tmpDb();
    seedProjects(db, 1000);
    expect(db.listProjects().every((p) => p.createdAt === 1000)).toBe(true);
  });
});
