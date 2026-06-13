// server/test/ntfy.test.ts
import { describe, it, expect, vi } from "vitest";
import { pushNtfy } from "../src/ntfy.js";

describe("pushNtfy", () => {
  it("POSTs to the topic url with title header and returns true on 2xx", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { ok: true, status: 200 } as Response;
    });
    const ok = await pushNtfy(
      { topic: "secret-topic", title: "Coach", message: "Coder finished — handoff ready" },
      { fetchImpl: fakeFetch as unknown as typeof fetch, sleep: async () => {} },
    );
    expect(ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://ntfy.sh/secret-topic");
    expect(calls[0].init.method).toBe("POST");
    expect((calls[0].init.headers as Record<string, string>).Title).toBe("Coach");
    expect(calls[0].init.body).toBe("Coder finished — handoff ready");
  });

  it("retries up to 3 times then returns false", async () => {
    let n = 0;
    const fakeFetch = vi.fn(async () => {
      n++;
      return { ok: false, status: 503 } as Response;
    });
    const ok = await pushNtfy(
      { topic: "t", title: "x", message: "y" },
      { fetchImpl: fakeFetch as unknown as typeof fetch, sleep: async () => {}, retries: 3 },
    );
    expect(ok).toBe(false);
    expect(n).toBe(3);
  });

  it("returns false (never throws) when fetch rejects every time", async () => {
    const fakeFetch = vi.fn(async () => {
      throw new Error("network down");
    });
    const ok = await pushNtfy(
      { topic: "t", title: "x", message: "y" },
      { fetchImpl: fakeFetch as unknown as typeof fetch, sleep: async () => {}, retries: 2 },
    );
    expect(ok).toBe(false);
  });

  it("no-ops (returns false) when topic is empty", async () => {
    const fakeFetch = vi.fn();
    const ok = await pushNtfy(
      { topic: "", title: "x", message: "y" },
      { fetchImpl: fakeFetch as unknown as typeof fetch, sleep: async () => {} },
    );
    expect(ok).toBe(false);
    expect(fakeFetch).not.toHaveBeenCalled();
  });
});
