import crypto from "node:crypto";
import type { HubDb } from "./db.js";
import { deriveWaiting, type ParseState } from "./transcript.js";
import { composeHandoff, gitDiffStat as defaultGitDiffStat } from "./compose.js";
import type { SessionInfo } from "./types.js";

export interface RelayItem {
  handoffId: string;
  pairId: string;
  direction: "coder_to_supervisor" | "supervisor_to_coder";
  fromKey: string;
  fromTitle: string;
  toKey: string;
  toTitle: string;
  text: string;
  rounds: number;
  pingPong: boolean;
  createdAt: number;
  status: "pending" | "sent";
}

export interface RelayOptions {
  db: HubDb;
  getState: (key: string) => ParseState | null;
  now: number;
  notify: (item: RelayItem) => Promise<boolean>;
  gitDiffStat?: (cwd: string) => string;
  genId?: () => string;
  pingPongThreshold?: number;
}

const DEFAULT_PING_PONG = 4;

/** Detect finished (non-question) turns on active pairs, create one handoff per
 *  turn, bump rounds, push once. Returns the current PENDING handoffs (for the
 *  snapshot). Idempotent: a turn already handed off (same marker) is not redone. */
export async function computeRelay(sessions: SessionInfo[], opts: RelayOptions): Promise<RelayItem[]> {
  const genId = opts.genId ?? (() => crypto.randomUUID());
  const threshold = opts.pingPongThreshold ?? DEFAULT_PING_PONG;
  const diffStatOf = opts.gitDiffStat ?? defaultGitDiffStat;
  const byKey = new Map(sessions.map((s) => [s.key, s]));
  const titleOf = (k: string) => byKey.get(k)?.title ?? k;

  for (const pair of opts.db.listRelayPairs()) {
    if (!pair.active) continue;
    const legs: Array<{ from: string; to: string; dir: RelayItem["direction"] }> = [
      { from: pair.coderKey, to: pair.supervisorKey, dir: "coder_to_supervisor" },
      { from: pair.supervisorKey, to: pair.coderKey, dir: "supervisor_to_coder" },
    ];
    // Carry the round count across BOTH legs of this pass: if the coder and the
    // supervisor each hand off in the same pass, the counter must increment
    // twice, not overwrite (both legs read the same stale pair.rounds otherwise).
    let rounds = pair.rounds;
    for (const leg of legs) {
      const sess = byKey.get(leg.from);
      if (!sess || sess.status === "RUNNING") continue; // still working
      const state = opts.getState(leg.from);
      if (!state || state.turns === 0) continue;
      if (deriveWaiting(state)) continue; // question turn -> Needs You, not relay
      // Marker = per-turn identity. message.id when present; else timestamp+turn
      // counter, which is monotonic per session so distinct turns never collide
      // (plain String(timestamp) could collide for same-ms id-less turns).
      const marker = state.lastAssistantId ?? `${state.lastTimestamp}:${state.turns}`;
      if (opts.db.hasHandoffForMarker(pair.id, marker)) continue; // already relayed this turn

      const diff = pair.gitDiff ? diffStatOf(sess.cwd) : null;
      const text = composeHandoff({ finalMessage: state.lastAssistantText, template: pair.template, diffStat: diff });
      const id = genId();
      opts.db.insertRelayHandoff({ id, pairId: pair.id, direction: leg.dir, sourceKey: leg.from, marker, text, createdAt: opts.now });
      rounds += 1;
      opts.db.updateRelayPair(pair.id, { rounds });
      void opts.notify({
        handoffId: id, pairId: pair.id, direction: leg.dir, fromKey: leg.from, fromTitle: titleOf(leg.from),
        toKey: leg.to, toTitle: titleOf(leg.to), text, rounds, pingPong: rounds > threshold, createdAt: opts.now, status: "pending",
      });
    }
  }

  // Collect current pending handoffs across all pairs for the snapshot.
  const pairById = new Map(opts.db.listRelayPairs().map((p) => [p.id, p]));
  const out: RelayItem[] = [];
  for (const h of opts.db.listHandoffs()) {
    if (h.status !== "pending") continue;
    const pair = pairById.get(h.pairId);
    if (!pair) continue;
    const toKey = h.direction === "coder_to_supervisor" ? pair.supervisorKey : pair.coderKey;
    out.push({
      handoffId: h.id, pairId: h.pairId, direction: h.direction, fromKey: h.sourceKey, fromTitle: titleOf(h.sourceKey),
      toKey, toTitle: titleOf(toKey), text: h.text, rounds: pair.rounds, pingPong: pair.rounds > threshold,
      createdAt: h.createdAt, status: "pending",
    });
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}
