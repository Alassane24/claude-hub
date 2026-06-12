import { emptyTokens, type TokenTotals } from "./types.js";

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
  };
}

/** Coerce an unknown usage field to a finite number, else 0. Guards against
 *  schema-drifted / crafted lines whose usage values are strings or objects,
 *  which would otherwise concatenate into the token accumulators forever. */
function finiteNum(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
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
      const usage = message.usage as Record<string, unknown> | undefined;
      if (usage) {
        const id = typeof message.id === "string" ? message.id : null;
        const next: TokenTotals = {
          input: finiteNum(usage.input_tokens),
          output: finiteNum(usage.output_tokens),
          cacheWrite: finiteNum(usage.cache_creation_input_tokens),
          cacheRead: finiteNum(usage.cache_read_input_tokens),
        };
        if (id !== null && id === s.lastAssistantId) {
          // Same response, another content-block line: REPLACE the previous
          // contribution rather than adding it again. No new turn.
          s.tokens.input += next.input - s.lastAssistantUsage.input;
          s.tokens.output += next.output - s.lastAssistantUsage.output;
          s.tokens.cacheWrite += next.cacheWrite - s.lastAssistantUsage.cacheWrite;
          s.tokens.cacheRead += next.cacheRead - s.lastAssistantUsage.cacheRead;
        } else {
          // New assistant response (new id, or a line with no id we can't dedup).
          s.turns += 1;
          s.tokens.input += next.input;
          s.tokens.output += next.output;
          s.tokens.cacheWrite += next.cacheWrite;
          s.tokens.cacheRead += next.cacheRead;
        }
        s.lastAssistantId = id;
        s.lastAssistantUsage = next;
      }
      if (typeof message.model === "string") s.model = message.model;
    } else if (ev.type === "user" && message && s.firstUserText === null) {
      const candidate = userText(message.content);
      if (candidate !== null && !isJunkUserText(candidate)) s.firstUserText = candidate;
    }
  }
  return s;
}
