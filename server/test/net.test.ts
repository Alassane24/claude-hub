// server/test/net.test.ts
import { describe, it, expect } from "vitest";
import { isTailscaleIp, pickTailscaleIp, hubUrlFor } from "../src/net.js";

describe("tailscale detection", () => {
  it("matches the 100.64.0.0/10 CGNAT range only", () => {
    expect(isTailscaleIp("100.69.165.27")).toBe(true);
    expect(isTailscaleIp("100.64.0.1")).toBe(true);
    expect(isTailscaleIp("100.127.255.254")).toBe(true);
    expect(isTailscaleIp("100.128.0.1")).toBe(false); // past the /10
    expect(isTailscaleIp("100.63.255.255")).toBe(false); // before the /10
    expect(isTailscaleIp("10.200.187.124")).toBe(false); // apartment LAN
    expect(isTailscaleIp("192.168.1.5")).toBe(false);
  });

  it("picks the first tailscale address from interface data", () => {
    const ifaces = {
      Ethernet: [{ family: "IPv4", address: "10.200.187.124" }],
      Tailscale: [{ family: "IPv4", address: "100.69.165.27" }],
    };
    expect(pickTailscaleIp(ifaces as never)).toBe("100.69.165.27");
    expect(pickTailscaleIp({ Eth: [{ family: "IPv4", address: "192.168.0.2" }] } as never)).toBeNull();
  });

  it("prefers the interface NAMED tailscale over an earlier CGNAT address elsewhere", () => {
    // WARP/Netbird/CGNAT can hand a foreign adapter a 100.64/10 address that
    // enumerates first. The interface named "Tailscale" must still win.
    const ifaces = {
      WARP: [{ family: "IPv4", address: "100.96.0.42" }], // CGNAT but NOT tailscale
      Tailscale: [{ family: "IPv4", address: "100.69.165.27" }],
    };
    expect(pickTailscaleIp(ifaces as never)).toBe("100.69.165.27");
  });

  it("matches the tailscale interface name case-insensitively (e.g. tailscale0)", () => {
    const ifaces = {
      eth0: [{ family: "IPv4", address: "192.168.1.5" }],
      tailscale0: [{ family: "IPv4", address: "100.100.100.100" }],
    };
    expect(pickTailscaleIp(ifaces as never)).toBe("100.100.100.100");
  });

  it("falls back to the CGNAT heuristic when no interface is named tailscale", () => {
    const ifaces = {
      Ethernet: [{ family: "IPv4", address: "10.200.187.124" }],
      // a renamed/unusual adapter carrying the real tailnet IP, no "tailscale" name
      utun3: [{ family: "IPv4", address: "100.69.165.27" }],
    };
    expect(pickTailscaleIp(ifaces as never)).toBe("100.69.165.27");
  });
});

describe("hubUrlFor", () => {
  it("builds the hub URL from a live Tailscale IP", () => {
    expect(hubUrlFor("100.69.165.27", 8787)).toBe("http://100.69.165.27:8787");
  });

  it("returns an empty string when the IP is null (Tailscale disconnected)", () => {
    // Regression: a null IP must clear hub_url, not leave a stale address in the
    // meta table that ntfy would deep-link to after a Tailscale drop.
    expect(hubUrlFor(null, 8787)).toBe("");
  });
});
