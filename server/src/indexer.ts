import fs from "node:fs";
import path from "node:path";
import { readStore, type CoworkSession } from "./cowork-store.js";
import { emptyParseState, feed, type ParseState } from "./transcript.js";
import type { SessionInfo } from "./types.js";
import { emptyTokens } from "./types.js";

const RUNNING_WINDOW_MS = 120_000;

interface TranscriptEntry {
  filePath: string;
  offset: number;
  state: ParseState;
  mtimeMs: number;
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

  private readTranscript(filePath: string): void {
    const key = path.basename(filePath, ".jsonl");
    let entry = this.transcripts.get(key);
    if (!entry) {
      entry = { filePath, offset: 0, state: emptyParseState(), mtimeMs: 0 };
      this.transcripts.set(key, entry);
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      return; // deleted mid-read — keep what we had
    }
    entry.mtimeMs = stat.mtimeMs;
    if (stat.size < entry.offset) {
      // file shrank (rotated/rewritten) — start over
      entry.offset = 0;
      entry.state = emptyParseState();
    }
    if (stat.size === entry.offset) return;

    let fd: number | undefined;
    try {
      fd = fs.openSync(filePath, "r");
      const buf = Buffer.alloc(stat.size - entry.offset);
      fs.readSync(fd, buf, 0, buf.length, entry.offset);
      entry.state = feed(entry.state, buf.toString("utf8"));
      entry.offset = stat.size;
    } catch {
      return; // open/read raced a delete (ENOENT), AV lock (EPERM/EBUSY),
      // or fd exhaustion (EMFILE) — keep what we had, never crash the watcher
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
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
          (t.state.firstUserText ? t.state.firstUserText.slice(0, 60) : key),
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
