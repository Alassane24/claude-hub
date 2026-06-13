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
 *  retries or on any error. Never throws — a dead push must not break the hub. */
export async function pushNtfy(msg: NtfyMessage, opts: NtfyOptions = {}): Promise<boolean> {
  if (!msg.topic) return false;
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
    } catch {
      // swallow — fall through to backoff/retry
    }
    if (attempt < retries - 1) await sleep(500 * 2 ** attempt);
  }
  return false;
}
