import type { HubDb } from "./db.js";
import { deriveWaiting, type ParseState } from "./transcript.js";
import type { SessionInfo } from "./types.js";

export interface AttentionItem {
  sessionKey: string;
  title: string;
  reason: "question" | "permission";
  tool: string | null;
  /** Per-turn identity (assistant message id, or last timestamp fallback). */
  marker: string;
  firstSeen: number;
  lastActivityAt: number;
  /** Mirrors SessionInfo.source. "cli" titles are transcript-derived, so the
   *  ntfy push must scrub them (see server.ts notify). */
  source: "cowork" | "cli";
}

export interface AttentionOptions {
  db: HubDb;
  getState: (key: string) => ParseState | null;
  now: number;
  /** Fire-and-forget push; injected so the engine stays testable/offline. */
  notify: (item: AttentionItem) => Promise<boolean>;
}

/** Recompute the active "Needs You" set. Side effects: records first-seen,
 *  pushes ntfy once per (session, marker), honors per-marker dismissals. */
export async function computeAttention(
  sessions: SessionInfo[],
  opts: AttentionOptions,
): Promise<AttentionItem[]> {
  const items: AttentionItem[] = [];
  for (const s of sessions) {
    if (s.status === "RUNNING" || s.isArchived) continue;
    const state = opts.getState(s.key);
    if (!state) continue;
    const waiting = deriveWaiting(state);
    if (!waiting) continue;

    const marker = state.lastAssistantId ?? String(state.lastTimestamp);
    const existing = opts.db.getAttention(s.key, marker);
    if (existing?.dismissedAt != null) continue; // dismissed this turn — stay hidden

    const row = opts.db.upsertAttentionFirstSeen(s.key, marker, opts.now);
    const item: AttentionItem = {
      sessionKey: s.key,
      title: s.title,
      reason: waiting.reason,
      tool: waiting.tool,
      marker,
      firstSeen: row.firstSeen,
      lastActivityAt: s.lastActivityAt,
      source: s.source,
    };

    if (row.notifiedAt == null) {
      opts.db.markAttentionNotified(s.key, marker, opts.now);
      // Don't await-block the whole recompute on the network; the push retries
      // internally and never throws. Mark-notified already persisted above, so a
      // failed push won't re-fire (acceptable: spec says failures drop, queue
      // keeps the item).
      void opts.notify(item);
    }
    items.push(item);
  }
  return items.sort((a, b) => a.firstSeen - b.firstSeen);
}
