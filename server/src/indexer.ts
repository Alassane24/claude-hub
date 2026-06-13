import fs from "node:fs";
import path from "node:path";
import { readStore, readStoreFile, type CoworkSession } from "./cowork-store.js";
import { emptyParseState, feed, type ParseState } from "./transcript.js";
import type { SessionInfo, TokenTotals } from "./types.js";
import { emptyTokens } from "./types.js";
import type { HubDb } from "./db.js";

/** A session is RUNNING if its last activity is within this window, else IDLE. */
const RUNNING_WINDOW_MS = 120_000;
/** Tail-read deltas in chunks of at most this many bytes. 4 MiB. */
const READ_CHUNK_BYTES = 4 * 1024 * 1024;
/** Title is the firstUserText truncated to this many chars on CLI-only cards. */
const TITLE_MAX_CHARS = 60;

interface TranscriptEntry {
  filePath: string;
  /** Raw byte read position (INCLUDES bytes currently held in `pending`). */
  offset: number;
  state: ParseState;
  mtimeMs: number;
  birthtimeMs: number;
  ino: bigint;
  /** Unconsumed trailing bytes (a line not yet \n-terminated). Kept as BYTES so
   *  a multibyte char split across reads stays intact. */
  pending: Buffer;
}

export interface IndexOptions {
  storeRoot: string;
  projectsRoot: string;
  now?: () => number;
  /** When present, parse offsets + per-day usage persist across reboots. */
  db?: HubDb;
}

function safeBigInt(s: string): bigint {
  try {
    return BigInt(s);
  } catch {
    return 0n;
  }
}

/** Coerce an unknown value to a fully-populated TokenTotals, defaulting any
 *  non-numeric field to 0. A corrupted or older-shape state_json could otherwise
 *  carry partial/string day buckets that reach bumpDay() and contaminate the
 *  accumulators with NaN. */
function safeTok(v: unknown): TokenTotals {
  const t = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  return {
    input: typeof t.input === "number" ? t.input : 0,
    output: typeof t.output === "number" ? t.output : 0,
    cacheWrite: typeof t.cacheWrite === "number" ? t.cacheWrite : 0,
    cacheRead: typeof t.cacheRead === "number" ? t.cacheRead : 0,
  };
}

/** ParseState is JSON-safe; merge over a fresh state so an older/partial stored
 *  shape never yields undefined fields. */
function deserializeState(json: string): ParseState {
  const base = emptyParseState();
  try {
    const o = JSON.parse(json) as Partial<ParseState> | null;
    if (!o || typeof o !== "object") return base;
    const dayTokens: Record<string, TokenTotals> = {};
    if (o.dayTokens && typeof o.dayTokens === "object") {
      for (const [day, tok] of Object.entries(o.dayTokens)) dayTokens[day] = safeTok(tok);
    }
    return {
      ...base,
      ...o,
      tokens: safeTok(o.tokens),
      lastAssistantUsage: safeTok(o.lastAssistantUsage),
      dayTokens,
      recentTurns: Array.isArray(o.recentTurns) ? o.recentTurns : [],
      carry: "", // committed offset excludes pending; carry is always empty at rest
    };
  } catch {
    return base;
  }
}

export class SessionIndex {
  private storeRoot: string;
  private projectsRoot: string;
  private now: () => number;
  private db?: HubDb;
  private transcripts = new Map<string, TranscriptEntry>(); // key = cliSessionId
  private storeSessions: CoworkSession[] = [];
  private listeners: Array<() => void> = [];
  warnings: string[] = [];

  constructor(opts: IndexOptions) {
    this.storeRoot = opts.storeRoot;
    this.projectsRoot = opts.projectsRoot;
    this.now = opts.now ?? (() => Date.now());
    this.db = opts.db;
    this.hydrate();
  }

  /** Restore in-memory entries from persisted parse state so the first scan tails
   *  only new bytes instead of re-reading every transcript from offset 0. */
  private hydrate(): void {
    if (!this.db) return;
    for (const row of this.db.listTranscriptStates()) {
      this.transcripts.set(row.key, {
        filePath: row.filePath,
        offset: row.offset,
        state: deserializeState(row.stateJson),
        mtimeMs: 0,
        birthtimeMs: row.birthtimeMs,
        ino: safeBigInt(row.ino),
        pending: Buffer.alloc(0),
      });
    }
  }

  onUpdate(cb: () => void): void {
    this.listeners.push(cb);
  }

  private emit(): void {
    for (const cb of this.listeners) cb();
  }

  /** Parser state for a session, for the attention engine. */
  getState(key: string): ParseState | null {
    return this.transcripts.get(key)?.state ?? null;
  }

  scan(): void {
    const { sessions, warnings } = readStore(this.storeRoot);
    this.storeSessions = sessions;
    this.warnings = warnings;

    let projDirs: string[] = [];
    try {
      projDirs = fs
        .readdirSync(this.projectsRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => path.join(this.projectsRoot, d.name));
    } catch {
      /* projects root missing — empty index */
    }
    const seen = new Set<string>();
    for (const dir of projDirs) {
      let files: string[] = [];
      try {
        files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
      } catch {
        continue;
      }
      for (const f of files) {
        seen.add(path.basename(f, ".jsonl"));
        this.readTranscript(path.join(dir, f));
      }
    }
    // Prune hydrated ghosts: persisted entries whose transcript no longer exists.
    // Drop them from the board and from transcript_state; usage history (a
    // separate table) is intentionally retained.
    for (const [key, entry] of [...this.transcripts]) {
      if (!seen.has(key) && !fs.existsSync(entry.filePath)) {
        this.transcripts.delete(key);
        this.db?.deleteTranscriptState(key);
      }
    }
    this.emit();
  }

  applyTranscriptChange(filePath: string): void {
    this.readTranscript(filePath);
    this.emit();
  }

  applyStoreChange(): void {
    const { sessions, warnings } = readStore(this.storeRoot);
    this.storeSessions = sessions;
    this.warnings = warnings;
    this.emit();
  }

  /** Re-read a single changed local_*.json and splice it into storeSessions,
   *  replacing the prior row for the same coworkId. Falls back silently if the
   *  file is now unreadable (an unlink will arrive separately and full-rescan). */
  applyStoreFileChange(filePath: string): void {
    const session = readStoreFile(filePath);
    if (!session) return;
    const i = this.storeSessions.findIndex((s) => s.coworkId === session.coworkId);
    if (i >= 0) this.storeSessions[i] = session;
    else this.storeSessions.push(session);
    this.emit();
  }

  private resetEntry(entry: TranscriptEntry, key: string): void {
    entry.offset = 0;
    entry.state = emptyParseState();
    entry.pending = Buffer.alloc(0);
    if (!this.db) return;
    const db = this.db;
    // The old content is gone; its usage rollup is stale. Clear it so the
    // re-accumulation from the new file is authoritative. Also persist the zeroed
    // offset/state immediately: when the recreated file is empty (size 0),
    // readTranscript returns at the `size === entry.offset` guard before reaching
    // persistEntry, which would otherwise leave the DB holding the OLD non-zero
    // offset/state_json and force a redundant reset (+ delete) on every reboot.
    // The callers set entry.ino/birthtimeMs to the current file before resetEntry,
    // so these values are already authoritative here.
    db.transaction(() => {
      db.deleteUsageForSession(key);
      db.saveTranscriptState({
        key,
        filePath: entry.filePath,
        offset: 0,
        ino: entry.ino.toString(),
        birthtimeMs: entry.birthtimeMs,
        stateJson: JSON.stringify(entry.state),
      });
    });
  }

  /** Persist committed offset + parse state + per-day usage for one entry.
   *  The offset (inside stateJson) and the mirrored usage_daily rows commit as a
   *  single transaction so a crash mid-write can never leave usage_daily
   *  diverged from the offset it was derived from. */
  private persistEntry(key: string, entry: TranscriptEntry): void {
    if (!this.db) return;
    const db = this.db;
    const committed = entry.offset - entry.pending.length;
    db.transaction(() => {
      db.saveTranscriptState({
        key,
        filePath: entry.filePath,
        offset: committed,
        ino: entry.ino.toString(),
        birthtimeMs: entry.birthtimeMs,
        stateJson: JSON.stringify(entry.state),
      });
      for (const [day, tok] of Object.entries(entry.state.dayTokens)) {
        db.replaceUsageDay(key, day, tok);
      }
    });
  }

  private readTranscript(filePath: string): void {
    const key = path.basename(filePath, ".jsonl");
    let entry = this.transcripts.get(key);
    const isNewEntry = !entry;
    if (!entry) {
      entry = {
        filePath,
        offset: 0,
        state: emptyParseState(),
        mtimeMs: 0,
        birthtimeMs: 0,
        ino: 0n,
        pending: Buffer.alloc(0),
      };
      this.transcripts.set(key, entry);
    } else if (entry.filePath !== filePath) {
      // Same filename stem under two project dirs (a session resumed from a
      // different cwd). Reading the second from the first's offset would merge
      // two transcripts. Keep the existing path if it still exists; else adopt.
      if (fs.existsSync(entry.filePath)) {
        this.warnings.push(
          `duplicate transcript stem "${key}": keeping ${entry.filePath}, skipping ${filePath}`,
        );
        return;
      }
      entry.filePath = filePath;
      this.resetEntry(entry, key);
    }
    let stat: fs.BigIntStats;
    try {
      stat = fs.statSync(filePath, { bigint: true });
    } catch {
      if (isNewEntry) this.transcripts.delete(key);
      return;
    }
    const size = Number(stat.size);
    const birthtimeMs = Number(stat.birthtimeMs);
    entry.mtimeMs = Number(stat.mtimeMs);
    if (entry.ino === 0n && entry.birthtimeMs === 0) {
      entry.ino = stat.ino;
      entry.birthtimeMs = birthtimeMs;
    } else if (stat.ino !== entry.ino || birthtimeMs !== entry.birthtimeMs) {
      // File recreated (atomic replace / restore), not appended.
      entry.ino = stat.ino;
      entry.birthtimeMs = birthtimeMs;
      this.resetEntry(entry, key);
    }
    if (size < entry.offset) {
      this.resetEntry(entry, key);
    }
    if (size === entry.offset) return;

    let fd: number | undefined;
    let advanced = false;
    try {
      fd = fs.openSync(filePath, "r");
      const chunk = Buffer.alloc(READ_CHUNK_BYTES);
      while (entry.offset < size) {
        const want = Math.min(READ_CHUNK_BYTES, size - entry.offset);
        const got = fs.readSync(fd, chunk, 0, want, entry.offset);
        if (got <= 0) break;
        entry.offset += got;
        advanced = true;
        const combined =
          entry.pending.length > 0
            ? Buffer.concat([entry.pending, chunk.subarray(0, got)])
            : chunk.subarray(0, got);
        const nl = combined.lastIndexOf(0x0a); // "\n"
        if (nl === -1) {
          entry.pending = Buffer.from(combined);
          continue;
        }
        const completeLines = combined.subarray(0, nl + 1).toString("utf8");
        entry.pending = Buffer.from(combined.subarray(nl + 1));
        entry.state = feed(entry.state, completeLines);
      }
    } catch {
      return; // ENOENT/EPERM/EBUSY/EMFILE — keep what we had, never crash
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    if (advanced) this.persistEntry(key, entry);
  }

  /** A transcript file was deleted — drop its board entry + persisted parse
   *  state. Usage history (separate table) is retained. */
  removeTranscript(filePath: string): void {
    const key = path.basename(filePath, ".jsonl");
    const entry = this.transcripts.get(key);
    if (entry && entry.filePath === filePath) {
      this.transcripts.delete(key);
      this.db?.deleteTranscriptState(key);
      this.emit();
    }
  }

  list(): SessionInfo[] {
    const now = this.now();
    const byCli = new Map(
      this.storeSessions.filter((s) => s.cliSessionId).map((s) => [s.cliSessionId as string, s]),
    );
    const out: SessionInfo[] = [];
    const claimed = new Set<string>();

    for (const [key, t] of this.transcripts) {
      const store = byCli.get(key) ?? null;
      if (store) claimed.add(key);
      const last = Math.max(store?.lastActivityAt ?? 0, t.mtimeMs, t.state.lastTimestamp);
      out.push({
        key,
        coworkId: store?.coworkId ?? null,
        title:
          store?.title ??
          (t.state.firstUserText ? t.state.firstUserText.slice(0, TITLE_MAX_CHARS) : key),
        cwd: store?.cwd ?? path.basename(path.dirname(t.filePath)),
        model: store?.model ?? t.state.model,
        effort: store?.effort ?? null,
        permissionMode: store?.permissionMode ?? null,
        isArchived: store?.isArchived ?? false,
        createdAt: store?.createdAt ?? null,
        lastActivityAt: last,
        turns: store?.completedTurns ?? t.state.turns,
        tokens: t.state.tokens,
        status: now - last < RUNNING_WINDOW_MS ? "RUNNING" : "IDLE",
        source: store ? "cowork" : "cli",
      });
    }

    for (const s of this.storeSessions) {
      if (s.cliSessionId && claimed.has(s.cliSessionId)) continue;
      const last = s.lastActivityAt ?? 0;
      out.push({
        key: s.cliSessionId ?? s.coworkId,
        coworkId: s.coworkId,
        title: s.title ?? s.coworkId,
        cwd: s.cwd ?? "",
        model: s.model,
        effort: s.effort,
        permissionMode: s.permissionMode,
        isArchived: s.isArchived,
        createdAt: s.createdAt,
        lastActivityAt: last,
        turns: s.completedTurns ?? 0,
        tokens: emptyTokens(),
        status: now - last < RUNNING_WINDOW_MS ? "RUNNING" : "IDLE",
        source: "cowork",
      });
    }
    return out;
  }
}
