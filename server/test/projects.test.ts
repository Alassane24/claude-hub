// server/test/projects.test.ts
import { describe, it, expect } from "vitest";
import { matchProject, resolveAssignments } from "../src/projects.js";
import type { ProjectRow } from "../src/db.js";

const P = (over: Partial<ProjectRow> & Pick<ProjectRow, "id" | "sortOrder">): ProjectRow => ({
  name: over.id, color: "#fff", cwdGlobs: [], titleKeywords: [], createdAt: 0, ...over,
});

const projects: ProjectRow[] = [
  P({ id: "coach", sortOrder: 1, cwdGlobs: ["A:/Cowork/Projects/communication-coach*"], titleKeywords: ["comm coach"] }),
  P({ id: "manga", sortOrder: 2, cwdGlobs: ["A:/Cowork/Projects/manga-pipeline*"], titleKeywords: ["manga", "honyaku"] }),
  P({ id: "hub", sortOrder: 3, cwdGlobs: ["A:/Cowork/Projects/claude-hub*"], titleKeywords: ["claude hub"] }),
];

describe("matchProject", () => {
  it("matches a cwd glob including subdirectories, case/slash-insensitive", () => {
    expect(matchProject({ cwd: "A:\\Cowork\\Projects\\communication-coach", title: "x" }, projects)).toBe("coach");
    expect(matchProject({ cwd: "a:/cowork/projects/communication-coach/server", title: "x" }, projects)).toBe("coach");
  });

  it("matches an exact (non-wildcard) dir glob through deep subpaths, but not sibling dirs", () => {
    // Isolates the implicit "/**" subtree feature from user-provided wildcards:
    // the glob has no trailing "*", so the deep-subpath match is provided solely
    // by compileGlob's sub-glob. The exact form must also not match sibling dirs.
    const exact: ProjectRow[] = [
      P({ id: "hub", sortOrder: 1, cwdGlobs: ["A:/Cowork/Projects/claude-hub"], titleKeywords: [] }),
    ];
    expect(matchProject({ cwd: "A:\\Cowork\\Projects\\claude-hub\\server\\src", title: "x" }, exact)).toBe("hub");
    expect(matchProject({ cwd: "A:\\Cowork\\Projects\\claude-hub-evil", title: "x" }, exact)).toBeNull();
  });

  it("does not crash on an empty cwd glob (bad save / seed error / manual DB edit)", () => {
    const bad: ProjectRow[] = [
      P({ id: "broken", sortOrder: 1, cwdGlobs: [""], titleKeywords: [] }),
      P({ id: "hub", sortOrder: 2, cwdGlobs: ["A:/Cowork/Projects/claude-hub*"], titleKeywords: [] }),
    ];
    // An empty glob must never match (and must not throw past it to later projects).
    expect(matchProject({ cwd: "A:\\Cowork\\Projects\\claude-hub", title: "x" }, bad)).toBe("hub");
    expect(matchProject({ cwd: "C:\\anything", title: "x" }, bad)).toBeNull();
  });

  it("matches a title keyword when cwd does not", () => {
    expect(matchProject({ cwd: "C:\\elsewhere", title: "Manga Honyaku build" }, projects)).toBe("manga");
  });

  it("returns null when nothing matches", () => {
    expect(matchProject({ cwd: "C:\\random", title: "unrelated work" }, projects)).toBeNull();
  });

  it("honors sortOrder: first match wins", () => {
    const overlap: ProjectRow[] = [
      P({ id: "a", sortOrder: 1, titleKeywords: ["build"] }),
      P({ id: "b", sortOrder: 2, titleKeywords: ["build"] }),
    ];
    expect(matchProject({ cwd: "x", title: "nightly build" }, overlap)).toBe("a");
  });
});

describe("resolveAssignments", () => {
  it("override beats matching, including forced-null", () => {
    const sessions = [
      { key: "s1", cwd: "A:\\Cowork\\Projects\\manga-pipeline", title: "x" },
      { key: "s2", cwd: "A:\\Cowork\\Projects\\manga-pipeline", title: "x" },
      { key: "s3", cwd: "C:\\nope", title: "nothing" },
      { key: "s4", cwd: "A:\\Cowork\\Projects\\claude-hub", title: "x" }, // no override, matches
    ];
    const overrides = [
      { sessionKey: "s1", projectId: "hub" },   // force to a different project
      { sessionKey: "s2", projectId: null },     // force unassigned
    ];
    const map = resolveAssignments(sessions, projects, overrides);
    expect(map.get("s1")).toBe("hub");
    expect(map.get("s2")).toBeNull();
    expect(map.get("s3")).toBeNull(); // no match, no override
    expect(map.get("s4")).toBe("hub"); // no override -> delegates to matchProject (auto-assign)
  });
});
