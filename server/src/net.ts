import os from "node:os";

export function isTailscaleIp(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

type IfaceMap = Record<string, Array<{ family: string; address: string }> | undefined>;

export function pickTailscaleIp(ifaces: IfaceMap = os.networkInterfaces() as IfaceMap): string | null {
  for (const list of Object.values(ifaces)) {
    for (const entry of list ?? []) {
      if (entry.family === "IPv4" && isTailscaleIp(entry.address)) return entry.address;
    }
  }
  return null;
}
