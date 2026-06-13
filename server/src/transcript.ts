import { emptyTokens, type TokenTotals } from "./types.js";

/** Local-time day key — his "today", not UTC. */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const LAST_TEXT_CAP = 500;
const RING_MAX = 20;
const RING_TEXT_CAP = 200;

export interface RecentTurn {
  ts: number;
  text: string;
}

export interface WaitingSignal {
  reason: "question" | "permission";
  tool: string | null;
}

/** Strip trailing whitespace and markdown trailers (**, _, `, ), ], }, ", ')
 *  so "proceed?**" still reads as a question. */
function endsWithQuestion(text: string): boolean {
  return /\?[\s*_`)\]}"']*$/.test(text);
}

/** All token fields are exactly zero. */
function isZeroTotals(t: TokenTotals): boolean {
  return t.input === 0 && t.output === 0 && t.cacheWrite === 0 && t.cacheRead === 0;
}

/** The WAITING heuristic (spec §Attention engine): only meaningful when the
 *  session is IDLE — the caller (indexer) checks status/archived; this checks
 *  the transcript-side signal. */
export function deriveWaiting(state: ParseState): WaitingSignal | null {
  if (state.lastEventType !== "assistant") return null;
  if (state.pendingToolUse !== null) {
    return {
      reason: state.pendingToolUse === "AskUserQuestion" ? "question" : "permission",
      tool: state.pendingToolUse,
    };
  }
  if (endsWithQuestion(state.lastAssistantText)) return { reason: "question", tool: null };
  return null;
}

export interface ParseState {
  carry: string;
  turns: number;
  tokens: TokenTotals;
  /** ms epoch of the latest event timestamp seen (max, not last). */
  lastTimestamp: number;
  firstUserText: string | null;
  model: string | null;
  /**
   * Dedup state for the last assistant `message.id`. Claude Code writes one
   * `type:"assistant"` JSONL line per content block of a single API response;
   * every line carries the same message.id and a (usually identical) copy of
   * message.usage. Naively summing per line triple-counts tokens and turns.
   * We track only the LAST id and the usage contribution it added, so a repeat
   * REPLACES that contribution (subtract previous, add latest) instead of
   * adding again. Repeats are always consecutive in real transcripts, so a
   * single last-id slot keeps this O(1) in memory.
   */
  lastAssistantId: string | null;
  lastAssistantUsage: TokenTotals;
  /** Cumulative tokens per local day (dayKey), same dedupe semantics as
   *  `tokens`: a repeated message.id REPLACES its prior contribution, even
   *  across a midnight boundary (subtract from lastAssistantDay, add to the
   *  repeat line's day). */
  dayTokens: Record<string, TokenTotals>;
  lastAssistantDay: string | null;
  /** Last MESSAGE line type (assistant/user). Housekeeping line types
   *  (system, attachment, queue-operation, last-prompt, custom-title, mode)
   *  never touch this — they trail real turns and would corrupt the
   *  "last event is an assistant message" attention check. */
  lastEventType: "assistant" | "user" | null;
  /** Concatenated text blocks of the latest assistant message (cap 500). */
  lastAssistantText: string;
  /** Tool name of the latest assistant tool_use block; cleared by any
   *  subsequent user message line (tool results arrive as type:"user"). */
  pendingToolUse: string | null;
  /** One entry per assistant message.id, newest last, max RING_MAX. */
  recentTurns: RecentTurn[];
}

export function emptyParseState(): ParseState {
  return {
    carry: "",
    turns: 0,
    tokens: emptyTokens(),
    lastTimestamp: 0,
    firstUserText: null,
    model: null,
    lastAssistantId: null,
    lastAssistantUsage: emptyTokens(),
    dayTokens: {},
    lastAssistantDay: null,
    lastEventType: null,
    lastAssistantText: "",
    pendingToolUse: null,
    recentTurns: [],
  };
}

/** Coerce an unknown usage field to a finite number, else 0. Guards against
 *  schema-drifted / crafted lines whose usage values are strings or objects,
 *  which would otherwise concatenate into the token accumulators forever. */
function finiteNum(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function bumpDay(map: Record<string, TokenTotals>, day: string, delta: TokenTotals): void {
  const cur = map[day] ?? { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  map[day] = {
    input: cur.input + delta.input,
    output: cur.output + delta.output,
    cacheWrite: cur.cacheWrite + delta.cacheWrite,
    cacheRead: cur.cacheRead + delta.cacheRead,
  };
}
function negate(t: TokenTotals): TokenTotals {
  return { input: -t.input, output: -t.output, cacheWrite: -t.cacheWrite, cacheRead: -t.cacheRead };
}

function userText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const block = content.find(
      (b) => b && typeof b === "object" && (b as { type?: string }).type === "text",
    ) as { text?: string } | undefined;
    if (block && typeof block.text === "string") return block.text;
  }
  return null;
}

/** Synthetic/junk first-user candidates: slash-command wrappers (<command-…>,
 *  <local-command-…>) and caveat preambles. These are not real prompts and make
 *  poor card titles, so skip them and keep waiting for the first real user text. */
function isJunkUserText(text: string): boolean {
  const t = text.trimStart();
  return t.startsWith("<") || t.startsWith("Caveat:");
}

export function feed(state: ParseState, chunk: string): ParseState {
  const s: ParseState = {
    ...state,
    tokens: { ...state.tokens },
    lastAssistantUsage: { ...state.lastAssistantUsage },
    dayTokens: Object.fromEntries(
      Object.entries(state.dayTokens).map(([d, t]) => [d, { ...t }]),
    ),
    recentTurns: state.recentTurns.map((t) => ({ ...t })),
  };
  const text = s.carry + chunk;
  const lines = text.split("\n");
  s.carry = lines.pop() ?? "";

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      continue; // malformed line — skip, never crash
    }
    if (typeof ev !== "object" || ev === null) continue; // skip JSON primitives (null, true, 42)
    const ts = typeof ev.timestamp === "string" ? Date.parse(ev.timestamp) : NaN;
    if (!Number.isNaN(ts) && ts > s.lastTimestamp) s.lastTimestamp = ts;

    const message = ev.message as Record<string, unknown> | undefined;
    if (ev.type === "assistant" && message) {
      const id = typeof message.id === "string" ? message.id : null;
      const isRepeat = id !== null && id === s.lastAssistantId;
      const usage = message.usage as Record<string, unknown> | undefined;
      if (usage) {
        const next: TokenTotals = {
          input: finiteNum(usage.input_tokens),
          output: finiteNum(usage.output_tokens),
          cacheWrite: finiteNum(usage.cache_creation_input_tokens),
          cacheRead: finiteNum(usage.cache_read_input_tokens),
        };
        // Day attribution: the line's own timestamp, falling back to the max
        // seen so far. Assistant lines always carry timestamps in practice.
        const lineDay = dayKey(!Number.isNaN(ts) ? ts : s.lastTimestamp || Date.now());
        if (isRepeat) {
          // Same response, another content-block line: REPLACE the previous
          // contribution rather than adding it again. No new turn.
          s.tokens.input += next.input - s.lastAssistantUsage.input;
          s.tokens.output += next.output - s.lastAssistantUsage.output;
          s.tokens.cacheWrite += next.cacheWrite - s.lastAssistantUsage.cacheWrite;
          s.tokens.cacheRead += next.cacheRead - s.lastAssistantUsage.cacheRead;
          if (s.lastAssistantDay !== null) {
            bumpDay(s.dayTokens, s.lastAssistantDay, negate(s.lastAssistantUsage));
            // Midnight straddle: subtracting the old contribution can zero out the
            // pre-midnight bucket. Drop the all-zero key so the indexer doesn't
            // mirror a no-op zero row into usage_daily (REPLACE = subtract+add).
            if (lineDay !== s.lastAssistantDay && isZeroTotals(s.dayTokens[s.lastAssistantDay]))
              delete s.dayTokens[s.lastAssistantDay];
          }
          bumpDay(s.dayTokens, lineDay, next);
        } else {
          // New assistant response (new id, or a line with no id we can't dedup).
          s.turns += 1;
          s.tokens.input += next.input;
          s.tokens.output += next.output;
          s.tokens.cacheWrite += next.cacheWrite;
          s.tokens.cacheRead += next.cacheRead;
          bumpDay(s.dayTokens, lineDay, next);
        }
        s.lastAssistantDay = lineDay;
        s.lastAssistantId = id;
        s.lastAssistantUsage = next;
      }
      if (typeof message.model === "string") s.model = message.model;

      // Content blocks: one per line in real transcripts, but iterate defensively.
      const blocks = Array.isArray(message.content) ? message.content : [];
      if (!isRepeat) {
        s.lastAssistantText = "";
        const tsForRing = !Number.isNaN(ts) ? ts : s.lastTimestamp || Date.now();
        s.recentTurns.push({ ts: tsForRing, text: "" });
        if (s.recentTurns.length > RING_MAX) s.recentTurns.splice(0, s.recentTurns.length - RING_MAX);
      }
      for (const b of blocks) {
        if (!b || typeof b !== "object") continue;
        const block = b as { type?: string; text?: string; name?: string };
        if (block.type === "text" && typeof block.text === "string") {
          const joined = s.lastAssistantText === "" ? block.text : `${s.lastAssistantText} ${block.text}`;
          s.lastAssistantText = joined.slice(0, LAST_TEXT_CAP);
          const last = s.recentTurns[s.recentTurns.length - 1];
          if (last) last.text = s.lastAssistantText.slice(0, RING_TEXT_CAP);
        } else if (block.type === "tool_use" && typeof block.name === "string") {
          s.pendingToolUse = block.name;
        }
      }
      s.lastEventType = "assistant";
    } else if (ev.type === "user" && message) {
      s.lastEventType = "user";
      s.pendingToolUse = null; // tool results come back as user lines
      if (s.firstUserText === null) {
        const candidate = userText(message.content);
        if (candidate !== null && !isJunkUserText(candidate)) s.firstUserText = candidate;
      }
    }
  }
  return s;
}
