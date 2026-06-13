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
    // No clickUrl provided → no Click header.
    expect((calls[0].init.headers as Record<string, string>).Click).toBeUndefined();
  });

  it("sets the Click header when clickUrl is provided", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { ok: true, status: 200 } as Response;
    });
    const ok = await pushNtfy(
      { topic: "t", title: "x", message: "y", clickUrl: "https://hub.local" },
      { fetchImpl: fakeFetch as unknown as typeof fetch, sleep: async () => {} },
    );
    expect(ok).toBe(true);
    expect((calls[0].init.headers as Record<string, string>).Click).toBe("https://hub.local");
  });

  it("retries up to 3 times then returns false, with exponential backoff and a logged failure", async () => {
    let n = 0;
    const fakeFetch = vi.fn(async () => {
      n++;
      return { ok: false, status: 503 } as Response;
    });
    const sleepMock = vi.fn(async (_ms: number) => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const ok = await pushNtfy(
        { topic: "t", title: "x", message: "y" },
        { fetchImpl: fakeFetch as unknown as typeof fetch, sleep: sleepMock, retries: 3 },
      );
      expect(ok).toBe(false);
      expect(n).toBe(3);
      // sleep fires after attempts 0 and 1, but is suppressed after the last attempt.
      expect(sleepMock).toHaveBeenCalledTimes(2);
      expect(sleepMock.mock.calls[0][0]).toBe(500); // 500 * 2 ** 0
      expect(sleepMock.mock.calls[1][0]).toBe(1000); // 500 * 2 ** 1
      // Spec §3: failures are logged.
      expect(errSpy).toHaveBeenCalledWith(
        "[hub] ntfy push failed after",
        3,
        "attempts — topic:",
        "t",
      );
    } finally {
      errSpy.mockRestore();
    }
  });

  it("does not retry on a 4xx client error (returns false after one attempt)", async () => {
    let n = 0;
    const fakeFetch = vi.fn(async () => {
      n++;
      return { ok: false, status: 404 } as Response;
    });
    const sleepMock = vi.fn(async (_ms: number) => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const ok = await pushNtfy(
        { topic: "t", title: "x", message: "y" },
        { fetchImpl: fakeFetch as unknown as typeof fetch, sleep: sleepMock, retries: 3 },
      );
      expect(ok).toBe(false);
      expect(n).toBe(1); // no retry on permanent client error
      expect(sleepMock).not.toHaveBeenCalled();
      expect(errSpy).toHaveBeenCalledWith("[hub] ntfy push rejected:", 404, "— topic:", "t");
    } finally {
      errSpy.mockRestore();
    }
  });

  it("returns false (never throws) when the injected sleep rejects", async () => {
    const fakeFetch = vi.fn(async () => ({ ok: false, status: 503 }) as Response);
    const ok = await pushNtfy(
      { topic: "t", title: "x", message: "y" },
      {
        fetchImpl: fakeFetch as unknown as typeof fetch,
        sleep: async () => {
          throw new Error("sleep cancelled");
        },
        retries: 3,
      },
    );
    expect(ok).toBe(false);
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

  it("no-ops (returns false) when title is empty — avoids a bare 'Title:' header", async () => {
    const fakeFetch = vi.fn();
    const ok = await pushNtfy(
      { topic: "t", title: "", message: "y" },
      { fetchImpl: fakeFetch as unknown as typeof fetch, sleep: async () => {} },
    );
    expect(ok).toBe(false);
    expect(fakeFetch).not.toHaveBeenCalled();
  });
});
