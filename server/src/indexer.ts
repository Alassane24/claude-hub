import fs from "node:fs";
import path from "node:path";
import { readStore, type CoworkSession } from "./cowork-store.js";
import { emptyParseState, feed, type ParseState } from "./transcript.js";
import type { SessionInfo } from "./types.js";
import { emptyTokens } from "./types.js";

/** A session is RUNNING if its last activity is within this window, else IDLE. */
const RUNNING_WINDOW_MS = 120_000;
/** Tail-read deltas in chunks of at most this many bytes so a huge first scan
 *  (or a giant delta) never allocates the whole region in one Buffer. 4 MiB. */
const READ_CHUNK_BYTES = 4 * 1024 * 1024;
/** Title is the firstUserText truncated to this many chars on CLI-only cards. */
const TITLE_MAX_CHARS = 60;

interface TranscriptEntry {
  filePath: string;
  offset: number;
  state: ParseState;
  mtimeMs: number;
  /** Identity of the underlying file: birthtime + NTFS/inode file index. If
   *  either changes, the file was recreated (not appended) — reset offset/state
   *  even when the new size is >= the old offset. birthtime alone is unreliable
   *  on Windows because NTFS "file system tunneling" preserves the creation time
   *  when a file is deleted and recreated at the same path within ~15s; the file
   *  index (ino, read with bigint precision) still changes, so we track both. */
  birthtimeMs: number;
  ino: bigint;
  /** Unconsumed trailing bytes from the last read (a line not yet \n-terminated,
   *  possibly splitting a multibyte UTF-8 char). Kept as BYTES, never decoded
   *  until a complete line is available, so a char split across two reads stays
   *  intact. */
  pending: Buffer;
}

export interface IndexOptions {
  storeRoot: string;
  projectsRoot: string;
  now?: () => number;
}

export class SessionIndex {
  private opts: Required<IndexOptions>;
  private transcripts = new Map<string, TranscriptEntry>(); // key = cliSessionId
  private storeSessions: CoworkSession[] = [];
  private listeners: Array<() => void> = [];
  warnings: string[] = [];

  constructor(opts: IndexOptions) {
    this.opts = { now: () => Date.now(), ...opts };
  }

  onUpdate(cb: () => void): void {
    this.listeners.push(cb);
  }

  private emit(): void {
    for (const cb of this.listeners) cb();
  }

  scan(): void {
    const { sessions, warnings } = readStore(this.opts.storeRoot);
    this.storeSessions = sessions;
    this.warnings = warnings;

    let projDirs: string[] = [];
    try {
      projDirs = fs
        .readdirSync(this.opts.projectsRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => path.join(this.opts.projectsRoot, d.name));
    } catch {
      /* projects root missing — empty index */
    }
    for (const dir of projDirs) {
      let files: string[] = [];
      try {
        files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
      } catch {
        continue;
      }
      for (const f of files) this.readTranscript(path.join(dir, f));
    }
    this.emit();
  }

  /** Tail-read a transcript from its stored offset (0 if new). */
  applyTranscriptChange(filePath: string): void {
    this.readTranscript(filePath);
    this.emit();
  }

  applyStoreChange(): void {
    const { sessions, warnings } = readStore(this.opts.storeRoot);
    this.storeSessions = sessions;
    this.warnings = warnings;
    this.emit();
  }

  private resetEntry(entry: TranscriptEntry): void {
    entry.offset = 0;
    entry.state = emptyParseState();
    entry.pending = Buffer.alloc(0);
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
      // different cwd). Reading the second file from the first file's offset
      // would feed garbage mid-line and merge two transcripts. If the existing
      // path still exists, keep it and warn; otherwise the old file is gone, so
      // adopt the new path and reset.
      if (fs.existsSync(entry.filePath)) {
        this.warnings.push(
          `duplicate transcript stem "${key}": keeping ${entry.filePath}, skipping ${filePath}`,
        );
        return;
      }
      entry.filePath = filePath;
      this.resetEntry(entry);
    }
    let stat: fs.BigIntStats;
    try {
      stat = fs.statSync(filePath, { bigint: true });
    } catch {
      // ENOENT: a debounced change can fire just after an unlink. If we only
      // just created this entry, drop it so we don't leave an empty ghost
      // (the unlink handler already removed the real one). For a pre-existing
      // entry, keep what we had — a transient stat race shouldn't lose state.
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
      // File was recreated (atomic replace / restore / delete+recreate), not
      // appended — its content is unrelated to our accumulated state even if
      // size grew. ino catches same-path recreates that tunnel birthtime.
      entry.ino = stat.ino;
      entry.birthtimeMs = birthtimeMs;
      this.resetEntry(entry);
    }
    if (size < entry.offset) {
      // file shrank (rotated/rewritten) — start over
      this.resetEntry(entry);
    }
    if (size === entry.offset) return;

    let fd: number | undefined;
    try {
      fd = fs.openSync(filePath, "r");
      // Read the delta in bounded chunks so we never alloc the whole region.
      const chunk = Buffer.alloc(READ_CHUNK_BYTES);
      while (entry.offset < size) {
        const want = Math.min(READ_CHUNK_BYTES, size - entry.offset);
        const got = fs.readSync(fd, chunk, 0, want, entry.offset);
        if (got <= 0) break;
        entry.offset += got;
        // Join leftover bytes with the fresh ones and split at the LAST newline
        // byte. Only the complete-line prefix is decoded (so a multibyte char
        // split across the boundary is never half-decoded into U+FFFD); the
        // remainder is carried forward as raw bytes.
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
      return; // open/read raced a delete (ENOENT), AV lock (EPERM/EBUSY),
      // or fd exhaustion (EMFILE) — keep what we had, never crash the watcher
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  /** A transcript file was deleted — drop its entry so the ghost session
   *  disappears from the board. Tolerant of being called for an unknown stem. */
  removeTranscript(filePath: string): void {
    const key = path.basename(filePath, ".jsonl");
    const entry = this.transcripts.get(key);
    // Only remove if this is the path we were tracking (a duplicate-stem file
    // being deleted must not evict the entry we actually own).
    if (entry && entry.filePath === filePath) {
      this.transcripts.delete(key);
      this.emit();
    }
  }

  list(): SessionInfo[] {
    const now = this.opts.now();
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

    // store sessions whose transcript file wasn't found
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
