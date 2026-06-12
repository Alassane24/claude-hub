import fs from "node:fs";
import path from "node:path";

export interface CoworkSession {
  coworkId: string;
  cliSessionId: string | null;
  title: string | null;
  cwd: string | null;
  model: string | null;
  effort: string | null;
  permissionMode: string | null;
  isArchived: boolean;
  createdAt: number | null;
  lastActivityAt: number | null;
  completedTurns: number | null;
}

export interface StoreResult {
  sessions: CoworkSession[];
  warnings: string[];
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}
function num(v: unknown): number | null {
  return typeof v === "number" ? v : null;
}

function listDirs(p: string): string[] {
  try {
    return fs
      .readdirSync(p, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(p, d.name));
  } catch {
    return [];
  }
}

export function readStore(storeRoot: string): StoreResult {
  const sessions: CoworkSession[] = [];
  const warnings: string[] = [];
  for (const orgDir of listDirs(storeRoot)) {
    for (const userDir of listDirs(orgDir)) {
      let files: string[];
      try {
        files = fs
          .readdirSync(userDir)
          .filter((f) => f.startsWith("local_") && f.endsWith(".json"));
      } catch {
        continue;
      }
      for (const f of files) {
        const full = path.join(userDir, f);
        try {
          const raw = JSON.parse(fs.readFileSync(full, "utf8")) as Record<string, unknown>;
          sessions.push({
            coworkId: str(raw.sessionId) ?? path.basename(f, ".json"),
            cliSessionId: str(raw.cliSessionId),
            title: str(raw.title),
            cwd: str(raw.cwd),
            model: str(raw.model),
            effort: str(raw.effort),
            permissionMode: str(raw.permissionMode),
            isArchived: raw.isArchived === true,
            createdAt: num(raw.createdAt),
            lastActivityAt: num(raw.lastActivityAt),
            completedTurns: num(raw.completedTurns),
          });
        } catch {
          warnings.push(`unreadable session file: ${full}`);
        }
      }
    }
  }
  return { sessions, warnings };
}
