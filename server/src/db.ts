import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import type { TokenTotals } from "./types.js";

export interface ProjectRow {
  id: string;
  name: string;
  color: string;
  sortOrder: number;
  cwdGlobs: string[];
  titleKeywords: string[];
  createdAt: number;
}

export interface OverrideRow {
  sessionKey: string;
  /** null = forced "no project" (distinct from no row = auto-assign). */
  projectId: string | null;
}

export interface TranscriptStateRow {
  key: string;
  filePath: string;
  offset: number;
  /** NTFS file index is a bigint — stored as string to survive JSON/SQLite. */
  ino: string;
  birthtimeMs: number;
  stateJson: string;
}

export interface UsageRow {
  sessionKey: string;
  day: string; // local YYYY-MM-DD
  tokens: TokenTotals;
}

export interface AttentionRow {
  sessionKey: string;
  marker: string;
  firstSeen: number;
  notifiedAt: number | null;
  dismissedAt: number | null;
}

export interface ApprovalRow {
  id: string;
  sessionKey: string;
  tool: string;
  summary: string;
  cwd: string;
  createdAt: number;
  status: "pending" | "allow" | "deny" | "expired";
  decidedAt: number | null;
  note: string | null;
}

export interface RelayPairRow {
  id: string;
  coderKey: string;
  supervisorKey: string;
  projectId: string | null;
  template: string;
  gitDiff: boolean;
  active: boolean;
  rounds: number;
  createdAt: number;
}

export interface RelayHandoffRow {
  id: string;
  pairId: string;
  direction: "coder_to_supervisor" | "supervisor_to_coder";
  sourceKey: string;
  marker: string;
  text: string;
  createdAt: number;
  status: "pending" | "sent";
  sentAt: number | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  cwd_globs TEXT NOT NULL,
  title_keywords TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS session_overrides (
  session_key TEXT PRIMARY KEY,
  project_id TEXT
);
CREATE TABLE IF NOT EXISTS transcript_state (
  key TEXT PRIMARY KEY,
  file_path TEXT NOT NULL,
  offset INTEGER NOT NULL,
  ino TEXT NOT NULL,
  birthtime_ms REAL NOT NULL,
  state_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS usage_daily (
  session_key TEXT NOT NULL,
  day TEXT NOT NULL,
  input INTEGER NOT NULL,
  output INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  PRIMARY KEY (session_key, day)
);
CREATE TABLE IF NOT EXISTS attention (
  session_key TEXT NOT NULL,
  marker TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  notified_at INTEGER,
  dismissed_at INTEGER,
  PRIMARY KEY (session_key, marker)
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  session_key TEXT NOT NULL,
  tool TEXT NOT NULL,
  summary TEXT NOT NULL,
  cwd TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decided_at INTEGER,
  note TEXT
);
CREATE TABLE IF NOT EXISTS relay_pairs (
  id TEXT PRIMARY KEY,
  coder_key TEXT NOT NULL,
  supervisor_key TEXT NOT NULL,
  project_id TEXT,
  template TEXT NOT NULL,
  git_diff INTEGER NOT NULL,
  active INTEGER NOT NULL,
  rounds INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS relay_handoffs (
  id TEXT PRIMARY KEY,
  pair_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  source_key TEXT NOT NULL,
  marker TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  sent_at INTEGER
);
`;

function parseJsonArray(v: string): string[] {
  try {
    const parsed = JSON.parse(v);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Bump when the on-disk schema changes. There is no migration runner — the
 *  policy is "delete data/hub.db to rebuild". This constant is load-bearing: a
 *  stored version that differs from it surfaces a warning so a maintainer who
 *  adds a column is told their old DB is stale instead of silently diverging. */
export const SCHEMA_VERSION = "1";

export class HubDb {
  /** Escape hatch for tests/pragmas; production code uses the typed methods. */
  readonly raw: Database.Database;
  /** Non-fatal schema-drift warnings (e.g. an older DB opened by newer code). */
  readonly warnings: string[] = [];

  // Hot-path statements (called per transcript-advance from the indexer) are
  // prepared once in the constructor and reused; better-sqlite3 does not cache
  // across prepare(). Assigned in the constructor because field initializers run
  // before `this.raw` exists.
  private readonly _getTranscriptState: Database.Statement;
  private readonly _saveTranscriptState: Database.Statement;
  private readonly _replaceUsageDay: Database.Statement;

  constructor(file: string) {
    this.raw = new Database(file);
    this.raw.pragma("journal_mode = WAL");
    this.raw.exec(SCHEMA);
    const version = this.getMeta("schema_version");
    if (version === null) {
      this.setMeta("schema_version", SCHEMA_VERSION);
    } else if (version !== SCHEMA_VERSION) {
      // No migration runner by design; flag the mismatch so it is not silent.
      this.warnings.push(
        `schema_version mismatch: db has "${version}", code expects "${SCHEMA_VERSION}" — delete data/hub.db to rebuild`,
      );
    }
    this._getTranscriptState = this.raw.prepare("SELECT * FROM transcript_state WHERE key = ?");
    this._saveTranscriptState = this.raw.prepare(
      `INSERT INTO transcript_state (key, file_path, offset, ino, birthtime_ms, state_json)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET file_path = excluded.file_path, offset = excluded.offset,
         ino = excluded.ino, birthtime_ms = excluded.birthtime_ms, state_json = excluded.state_json`,
    );
    this._replaceUsageDay = this.raw.prepare(
      `INSERT INTO usage_daily (session_key, day, input, output, cache_write, cache_read)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_key, day) DO UPDATE SET input = excluded.input, output = excluded.output,
         cache_write = excluded.cache_write, cache_read = excluded.cache_read`,
    );
  }

  close(): void {
    this.raw.close();
  }

  /** Run `fn` inside a single synchronous SQLite transaction. better-sqlite3
   *  transactions are synchronous and commit/rollback atomically, so callers can
   *  make a multi-statement write (e.g. save offset + mirror all usage_daily
   *  rows) crash-safe as one unit. */
  transaction<T>(fn: () => T): T {
    return this.raw.transaction(fn)();
  }

  // --- meta ---
  getMeta(key: string): string | null {
    const row = this.raw.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }
  setMeta(key: string, value: string): void {
    this.raw
      .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  // --- projects ---
  listProjects(): ProjectRow[] {
    const rows = this.raw
      .prepare("SELECT * FROM projects ORDER BY sort_order ASC, created_at ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: r.id as string,
      name: r.name as string,
      color: r.color as string,
      sortOrder: r.sort_order as number,
      cwdGlobs: parseJsonArray(r.cwd_globs as string),
      titleKeywords: parseJsonArray(r.title_keywords as string),
      createdAt: r.created_at as number,
    }));
  }
  insertProject(p: ProjectRow): void {
    this.raw
      .prepare(
        "INSERT INTO projects (id, name, color, sort_order, cwd_globs, title_keywords, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(p.id, p.name, p.color, p.sortOrder, JSON.stringify(p.cwdGlobs), JSON.stringify(p.titleKeywords), p.createdAt);
  }
  /** Single-row fetch — avoids a full-table listProjects() scan when a caller
   *  only needs one project (e.g. the PATCH handler returning the updated row). */
  getProject(id: string): ProjectRow | null {
    const r = this.raw.prepare("SELECT * FROM projects WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      id: r.id as string,
      name: r.name as string,
      color: r.color as string,
      sortOrder: r.sort_order as number,
      cwdGlobs: parseJsonArray(r.cwd_globs as string),
      titleKeywords: parseJsonArray(r.title_keywords as string),
      createdAt: r.created_at as number,
    };
  }
  updateProject(
    id: string,
    patch: Partial<Pick<ProjectRow, "name" | "color" | "sortOrder" | "cwdGlobs" | "titleKeywords">>,
  ): boolean {
    const existing = this.getProject(id);
    if (!existing) return false;
    const merged = { ...existing, ...patch };
    this.raw
      .prepare(
        "UPDATE projects SET name = ?, color = ?, sort_order = ?, cwd_globs = ?, title_keywords = ? WHERE id = ?",
      )
      .run(merged.name, merged.color, merged.sortOrder, JSON.stringify(merged.cwdGlobs), JSON.stringify(merged.titleKeywords), id);
    return true;
  }
  deleteProject(id: string): void {
    this.raw.prepare("DELETE FROM projects WHERE id = ?").run(id);
  }

  // --- session overrides ---
  getOverride(sessionKey: string): OverrideRow | null {
    const row = this.raw
      .prepare("SELECT session_key, project_id FROM session_overrides WHERE session_key = ?")
      .get(sessionKey) as { session_key: string; project_id: string | null } | undefined;
    return row ? { sessionKey: row.session_key, projectId: row.project_id } : null;
  }
  listOverrides(): OverrideRow[] {
    const rows = this.raw
      .prepare("SELECT session_key, project_id FROM session_overrides")
      .all() as Array<{ session_key: string; project_id: string | null }>;
    return rows.map((r) => ({ sessionKey: r.session_key, projectId: r.project_id }));
  }
  setOverride(sessionKey: string, projectId: string | null): void {
    this.raw
      .prepare(
        "INSERT INTO session_overrides (session_key, project_id) VALUES (?, ?) ON CONFLICT(session_key) DO UPDATE SET project_id = excluded.project_id",
      )
      .run(sessionKey, projectId);
  }
  deleteOverride(sessionKey: string): void {
    this.raw.prepare("DELETE FROM session_overrides WHERE session_key = ?").run(sessionKey);
  }
  clearOverridesForProject(projectId: string): void {
    this.raw.prepare("DELETE FROM session_overrides WHERE project_id = ?").run(projectId);
  }

  // --- transcript parse state ---
  getTranscriptState(key: string): TranscriptStateRow | null {
    const r = this._getTranscriptState.get(key) as Record<string, unknown> | undefined;
    return r ? this.stateRow(r) : null;
  }
  listTranscriptStates(): TranscriptStateRow[] {
    const rows = this.raw.prepare("SELECT * FROM transcript_state").all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.stateRow(r));
  }
  private stateRow(r: Record<string, unknown>): TranscriptStateRow {
    return {
      key: r.key as string,
      filePath: r.file_path as string,
      offset: r.offset as number,
      ino: r.ino as string,
      birthtimeMs: r.birthtime_ms as number,
      stateJson: r.state_json as string,
    };
  }
  saveTranscriptState(row: TranscriptStateRow): void {
    this._saveTranscriptState.run(
      row.key,
      row.filePath,
      row.offset,
      row.ino,
      row.birthtimeMs,
      row.stateJson,
    );
  }
  deleteTranscriptState(key: string): void {
    this.raw.prepare("DELETE FROM transcript_state WHERE key = ?").run(key);
  }

  // --- usage rollups ---
  replaceUsageDay(sessionKey: string, day: string, t: TokenTotals): void {
    this._replaceUsageDay.run(sessionKey, day, t.input, t.output, t.cacheWrite, t.cacheRead);
  }
  deleteUsageForSession(sessionKey: string): void {
    this.raw.prepare("DELETE FROM usage_daily WHERE session_key = ?").run(sessionKey);
  }
  listUsageRows(): UsageRow[] {
    const rows = this.raw.prepare("SELECT * FROM usage_daily").all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      sessionKey: r.session_key as string,
      day: r.day as string,
      tokens: {
        input: r.input as number,
        output: r.output as number,
        cacheWrite: r.cache_write as number,
        cacheRead: r.cache_read as number,
      },
    }));
  }

  // --- attention ---
  getAttention(sessionKey: string, marker: string): AttentionRow | null {
    const r = this.raw
      .prepare("SELECT * FROM attention WHERE session_key = ? AND marker = ?")
      .get(sessionKey, marker) as Record<string, unknown> | undefined;
    return r
      ? {
          sessionKey: r.session_key as string,
          marker: r.marker as string,
          firstSeen: r.first_seen as number,
          notifiedAt: (r.notified_at as number | null) ?? null,
          dismissedAt: (r.dismissed_at as number | null) ?? null,
        }
      : null;
  }
  /** Insert-if-absent and return the resolved row. On a fresh insert first_seen
   *  is `now`; on conflict the existing (earlier) first_seen is preserved
   *  (DO NOTHING). Returns the row so callers avoid a second getAttention. */
  upsertAttentionFirstSeen(sessionKey: string, marker: string, now: number): AttentionRow {
    this.raw
      .prepare(
        "INSERT INTO attention (session_key, marker, first_seen) VALUES (?, ?, ?) ON CONFLICT(session_key, marker) DO NOTHING",
      )
      .run(sessionKey, marker, now);
    // The row is guaranteed to exist after the upsert above.
    return this.getAttention(sessionKey, marker) as AttentionRow;
  }
  markAttentionNotified(sessionKey: string, marker: string, now: number): void {
    this.raw
      .prepare("UPDATE attention SET notified_at = ? WHERE session_key = ? AND marker = ?")
      .run(now, sessionKey, marker);
  }
  dismissAttention(sessionKey: string, marker: string, now: number): void {
    // UPDATE-only: a dismiss of a (session, marker) pair that was never seen is
    // a no-op, not a new "ghost" row whose first_seen == dismissed_at. In normal
    // flow computeAttention has already inserted the row via upsertAttentionFirstSeen.
    this.raw
      .prepare("UPDATE attention SET dismissed_at = ? WHERE session_key = ? AND marker = ?")
      .run(now, sessionKey, marker);
  }

  // --- approvals ---
  createApproval(a: Omit<ApprovalRow, "status" | "decidedAt" | "note">): string {
    this.raw
      .prepare("INSERT INTO approvals (id, session_key, tool, summary, cwd, created_at, status) VALUES (?, ?, ?, ?, ?, ?, 'pending')")
      .run(a.id, a.sessionKey, a.tool, a.summary, a.cwd, a.createdAt);
    return a.id;
  }
  getApproval(id: string): ApprovalRow | null {
    const r = this.raw.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.approvalRow(r) : null;
  }
  listApprovals(): ApprovalRow[] {
    return (this.raw.prepare("SELECT * FROM approvals ORDER BY created_at ASC").all() as Array<Record<string, unknown>>).map((r) => this.approvalRow(r));
  }
  private approvalRow(r: Record<string, unknown>): ApprovalRow {
    return {
      id: r.id as string, sessionKey: r.session_key as string, tool: r.tool as string,
      summary: r.summary as string, cwd: r.cwd as string, createdAt: r.created_at as number,
      status: r.status as ApprovalRow["status"], decidedAt: (r.decided_at as number | null) ?? null,
      note: (r.note as string | null) ?? null,
    };
  }
  /** First decision wins (idempotent): only updates a row still pending. */
  decideApproval(id: string, decision: "allow" | "deny", note: string | null, now: number): void {
    this.raw
      .prepare("UPDATE approvals SET status = ?, note = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
      .run(decision, note, now, id);
  }
  expireApproval(id: string, now: number): void {
    this.raw.prepare("UPDATE approvals SET status = 'expired', decided_at = ? WHERE id = ? AND status = 'pending'").run(now, id);
  }
  /** Remove resolved (non-pending) rows whose created_at is older than (now - keepMs).
   *  `now` is injected (default 0) to match this class's convention of taking time
   *  as a parameter rather than reading the clock — production callers pass the
   *  real now; tests pass deterministic timestamps. */
  pruneApprovals(keepMs: number, now = 0): void {
    this.raw.prepare("DELETE FROM approvals WHERE status != 'pending' AND created_at < ?").run(now - keepMs);
  }

  // --- relay pairs ---
  insertRelayPair(p: RelayPairRow): void {
    this.raw
      .prepare("INSERT INTO relay_pairs (id, coder_key, supervisor_key, project_id, template, git_diff, active, rounds, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(p.id, p.coderKey, p.supervisorKey, p.projectId, p.template, p.gitDiff ? 1 : 0, p.active ? 1 : 0, p.rounds, p.createdAt);
  }
  listRelayPairs(): RelayPairRow[] {
    return (this.raw.prepare("SELECT * FROM relay_pairs ORDER BY created_at ASC").all() as Array<Record<string, unknown>>).map((r) => ({
      id: r.id as string, coderKey: r.coder_key as string, supervisorKey: r.supervisor_key as string,
      projectId: (r.project_id as string | null) ?? null, template: r.template as string,
      gitDiff: r.git_diff === 1, active: r.active === 1, rounds: r.rounds as number, createdAt: r.created_at as number,
    }));
  }
  updateRelayPair(id: string, patch: Partial<Pick<RelayPairRow, "coderKey" | "supervisorKey" | "projectId" | "template" | "gitDiff" | "active" | "rounds">>): boolean {
    const cur = this.listRelayPairs().find((p) => p.id === id);
    if (!cur) return false;
    const m = { ...cur, ...patch };
    this.raw
      .prepare("UPDATE relay_pairs SET coder_key = ?, supervisor_key = ?, project_id = ?, template = ?, git_diff = ?, active = ?, rounds = ? WHERE id = ?")
      .run(m.coderKey, m.supervisorKey, m.projectId, m.template, m.gitDiff ? 1 : 0, m.active ? 1 : 0, m.rounds, id);
    return true;
  }
  deleteRelayPair(id: string): void {
    // Atomic: drop the pair and its handoffs as one unit so a crash between the
    // two can't leave orphan handoffs (the cascade exists to prevent exactly that).
    this.transaction(() => {
      this.raw.prepare("DELETE FROM relay_pairs WHERE id = ?").run(id);
      this.raw.prepare("DELETE FROM relay_handoffs WHERE pair_id = ?").run(id);
    });
  }

  // --- relay handoffs ---
  insertRelayHandoff(h: Omit<RelayHandoffRow, "status" | "sentAt">): void {
    this.raw
      .prepare("INSERT INTO relay_handoffs (id, pair_id, direction, source_key, marker, text, created_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')")
      .run(h.id, h.pairId, h.direction, h.sourceKey, h.marker, h.text, h.createdAt);
  }
  getHandoff(id: string): RelayHandoffRow | null {
    const r = this.raw.prepare("SELECT * FROM relay_handoffs WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.handoffRow(r) : null;
  }
  listHandoffsForPair(pairId: string): RelayHandoffRow[] {
    return (this.raw.prepare("SELECT * FROM relay_handoffs WHERE pair_id = ? ORDER BY created_at ASC").all(pairId) as Array<Record<string, unknown>>).map((r) => this.handoffRow(r));
  }
  listHandoffs(): RelayHandoffRow[] {
    return (this.raw.prepare("SELECT * FROM relay_handoffs ORDER BY created_at ASC").all() as Array<Record<string, unknown>>).map((r) => this.handoffRow(r));
  }
  hasHandoffForMarker(pairId: string, marker: string): boolean {
    return !!this.raw.prepare("SELECT 1 FROM relay_handoffs WHERE pair_id = ? AND marker = ? LIMIT 1").get(pairId, marker);
  }
  markHandoffSent(id: string, now: number): void {
    this.raw.prepare("UPDATE relay_handoffs SET status = 'sent', sent_at = ? WHERE id = ?").run(now, id);
  }
  private handoffRow(r: Record<string, unknown>): RelayHandoffRow {
    return {
      id: r.id as string, pairId: r.pair_id as string, direction: r.direction as RelayHandoffRow["direction"],
      sourceKey: r.source_key as string, marker: r.marker as string, text: r.text as string,
      createdAt: r.created_at as number, status: r.status as RelayHandoffRow["status"], sentAt: (r.sent_at as number | null) ?? null,
    };
  }
}

export function openDb(dataDir: string): HubDb {
  fs.mkdirSync(dataDir, { recursive: true });
  return new HubDb(path.join(dataDir, "hub.db"));
}
