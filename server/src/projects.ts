import picomatch from "picomatch";
import type { ProjectRow, OverrideRow } from "./db.js";

export interface MatchableSession {
  cwd: string;
  title: string;
}

function normPath(p: string): string {
  return p.replace(/\\/g, "/").toLowerCase();
}

/** Compile a glob into a matcher that also matches anything BELOW the glob
 *  (a project dir glob covers its whole subtree). nocase: Windows paths. */
function compileGlob(glob: string): (path: string) => boolean {
  const g = glob.replace(/\\/g, "/").toLowerCase();
  const sub = g.endsWith("/") ? `${g}**` : `${g}/**`;
  const isMatch = picomatch([g, sub], { nocase: true, dot: true });
  return (path: string) => isMatch(path);
}

/** Cache compiled matchers per glob string so repeated assignment passes don't
 *  recompile. Module-level: glob strings are stable identifiers. */
const globCache = new Map<string, (path: string) => boolean>();
function matcherFor(glob: string): (path: string) => boolean {
  let m = globCache.get(glob);
  if (!m) {
    m = compileGlob(glob);
    globCache.set(glob, m);
  }
  return m;
}

export function matchProject(session: MatchableSession, projects: ProjectRow[]): string | null {
  const cwd = normPath(session.cwd ?? "");
  const title = (session.title ?? "").toLowerCase();
  // projects are expected pre-sorted by sortOrder (db.listProjects does this);
  // sort defensively so callers can't get order-dependent surprises.
  const ordered = [...projects].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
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
    if (overrideMap.has(s.key)) out.set(s.key, overrideMap.get(s.key) ?? null);
    else out.set(s.key, matchProject(s, projects));
  }
  return out;
}
