export interface NtfyMessage {
  topic: string;
  title: string;
  /** Vague by policy — session name + reason, never transcript content. */
  message: string;
  /** Optional deep link back into the hub; ntfy renders it as a "Click" action. */
  clickUrl?: string;
}

export interface NtfyOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retries?: number;
  baseUrl?: string;
}

const DEFAULT_RETRIES = 3;
const DEFAULT_BASE = "https://ntfy.sh";

/** Push a notification. Returns true on the first 2xx, false after exhausting
 *  retries, on any error, or when topic/title is empty. Never throws — a dead
 *  push must not break the hub; failures are logged so misconfiguration or an
 *  unreachable ntfy is visible (spec §3: "Failures are logged and never block
 *  the in-hub queue"). */
export async function pushNtfy(msg: NtfyMessage, opts: NtfyOptions = {}): Promise<boolean> {
  if (!msg.topic || !msg.title) return false;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const retries = opts.retries ?? DEFAULT_RETRIES;
  const base = opts.baseUrl ?? DEFAULT_BASE;
  const url = `${base}/${msg.topic}`;

  const headers: Record<string, string> = { Title: msg.title };
  if (msg.clickUrl) headers.Click = msg.clickUrl;

  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await fetchImpl(url, { method: "POST", headers, body: msg.message });
      if (res.ok) return true;
      // Client errors (wrong topic, bad config) can't be fixed by retrying.
      if (res.status >= 400 && res.status < 500) {
        console.error("[hub] ntfy push rejected:", res.status, "— topic:", msg.topic);
        return false;
      }
    } catch {
      // swallow — fall through to backoff/retry
    }
    // Backoff runs for both non-2xx and thrown paths. Wrapped in its own
    // try/catch so an injected sleep that rejects (e.g. a cancellable timeout
    // on shutdown) can never break the never-throws contract.
    if (attempt < retries - 1) {
      try {
        await sleep(500 * 2 ** attempt);
      } catch {
        // swallow — a dead sleep must not break the hub
      }
    }
  }
  console.error("[hub] ntfy push failed after", retries, "attempts — topic:", msg.topic);
  return false;
}
