import os from "node:os";

export function isTailscaleIp(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

type IfaceMap = Record<string, Array<{ family: string; address: string }> | undefined>;

function firstIpv4(list: Array<{ family: string; address: string }> | undefined): string | null {
  for (const entry of list ?? []) {
    if (entry.family === "IPv4") return entry.address;
  }
  return null;
}

/** The hub_url meta value for a given Tailscale IP. A null IP (Tailscale fully
 *  disconnected) maps to "" so any consumer reading hub_url — e.g. the ntfy
 *  deep-link in server.ts, read live per push — gets a cleared value instead of
 *  a stale, unreachable address. pushNtfy treats "" as "no Click header". */
export function hubUrlFor(ip: string | null, port: number): string {
  return ip ? `http://${ip}:${port}` : "";
}

export function pickTailscaleIp(ifaces: IfaceMap = os.networkInterfaces() as IfaceMap): string | null {
  // Prefer an interface whose NAME identifies it as Tailscale (e.g. "Tailscale"
  // on Windows, "tailscale0" on Linux). The CGNAT range 100.64.0.0/10 is shared
  // with Cloudflare WARP, Netbird, and carrier-grade NAT, so the IP heuristic
  // alone can bind a non-tailnet interface or miss the real Tailscale IP when a
  // foreign CGNAT address enumerates first.
  for (const [name, list] of Object.entries(ifaces)) {
    if (/tailscale/i.test(name)) {
      const ip = firstIpv4(list);
      if (ip) return ip;
    }
  }
  // Fallback: no interface is named tailscale — use the CGNAT-range heuristic
  // across all interfaces (e.g. a renamed adapter or an unusual driver).
  for (const list of Object.values(ifaces)) {
    for (const entry of list ?? []) {
      if (entry.family === "IPv4" && isTailscaleIp(entry.address)) return entry.address;
    }
  }
  return null;
}
