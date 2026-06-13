import picomatch from "picomatch";
import type { ProjectRow, OverrideRow } from "./db.js";

export interface MatchableSession {
  cwd: string;
  title: string;
}

function normPath(p: string): string {
  return p.replace(/\\/g, "/").toLowerCase();
}

/** Normalize a glob the same way normPath normalizes a path: forward slashes,
 *  lowercase. Inputs are pre-lowercased here and in normPath, so picomatch's
 *  nocase option is unnecessary — case normalization lives in one layer. */
function normGlob(glob: string): string {
  return glob.replace(/\\/g, "/").toLowerCase();
}

/** Compile a glob into a matcher that also matches anything BELOW the glob
 *  (a project dir glob covers its whole subtree). */
function compileGlob(glob: string): (path: string) => boolean {
  const g = normGlob(glob);
  // Empty/whitespace-only globs (bad UI save, seed error, manual DB edit) would
  // make picomatch throw "Expected pattern to be a non-empty string". Never match.
  if (!g.trim()) return () => false;
  const sub = g.endsWith("/") ? `${g}**` : `${g}/**`;
  const isMatch = picomatch([g, sub], { dot: true });
  return (path: string) => isMatch(path);
}

/** Cache compiled matchers per normalized glob so repeated assignment passes
 *  don't recompile. Keyed on the normalized string so case/slash variants of
 *  the same pattern share one entry. Intentionally unbounded: the number of
 *  distinct globs over the process lifetime is bounded by project edits, which
 *  is negligible for a single-user tool. */
const globCache = new Map<string, (path: string) => boolean>();
function matcherFor(glob: string): (path: string) => boolean {
  const key = normGlob(glob);
  let m = globCache.get(key);
  if (!m) {
    m = compileGlob(glob);
    globCache.set(key, m);
  }
  return m;
}

export function matchProject(session: MatchableSession, projects: ProjectRow[]): string | null {
  const cwd = normPath(session.cwd);
  const title = session.title.toLowerCase();
  // projects are expected pre-sorted by sortOrder (db.listProjects does this);
  // sort defensively so callers can't get order-dependent surprises.
  const ordered = [...projects].sort((a, b) => a.sortOrder - b.sortOrder);
  for (const p of ordered) {
    if (cwd && p.cwdGlobs.some((g) => matcherFor(g)(cwd))) return p.id;
    if (title && p.titleKeywords.some((k) => k && title.includes(k.toLowerCase()))) return p.id;
  }
  return null;
}

export function resolveAssignments(
  sessions: Array<{ key: string } & MatchableSession>,
  projects: ProjectRow[],
  overrides: OverrideRow[],
): Map<string, string | null> {
  const overrideMap = new Map(overrides.map((o) => [o.sessionKey, o.projectId]));
  const out = new Map<string, string | null>();
  for (const s of sessions) {
    if (overrideMap.has(s.key)) out.set(s.key, overrideMap.get(s.key)!);
    else out.set(s.key, matchProject(s, projects));
  }
  return out;
}
