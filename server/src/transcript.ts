import { emptyTokens, type TokenTotals } from "./types.js";

export interface ParseState {
  carry: string;
  turns: number;
  tokens: TokenTotals;
  /** ms epoch of the latest event timestamp seen (max, not last). */
  lastTimestamp: number;
  firstUserText: string | null;
  model: string | null;
}

export function emptyParseState(): ParseState {
  return {
    carry: "",
    turns: 0,
    tokens: emptyTokens(),
    lastTimestamp: 0,
    firstUserText: null,
    model: null,
  };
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

export function feed(state: ParseState, chunk: string): ParseState {
  const s: ParseState = { ...state, tokens: { ...state.tokens } };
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
      const usage = message.usage as Record<string, number> | undefined;
      if (usage) {
        s.turns += 1;
        s.tokens.input += usage.input_tokens ?? 0;
        s.tokens.output += usage.output_tokens ?? 0;
        s.tokens.cacheWrite += usage.cache_creation_input_tokens ?? 0;
        s.tokens.cacheRead += usage.cache_read_input_tokens ?? 0;
      }
      if (typeof message.model === "string") s.model = message.model;
    } else if (ev.type === "user" && message && s.firstUserText === null) {
      s.firstUserText = userText(message.content);
    }
  }
  return s;
}
