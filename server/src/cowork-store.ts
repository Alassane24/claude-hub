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

/** Map a raw parsed local_*.json object to a CoworkSession, applying per-field
 *  type tolerance. coworkId falls back to the file's basename when sessionId is
 *  absent, so callers pass the file's full path (path.basename strips dirs). The
 *  single source of truth for the field mapping shared by readStore() and
 *  readStoreFile() — add new CoworkSession fields here only. */
function parseRawSession(raw: Record<string, unknown>, filePath: string): CoworkSession {
  return {
    coworkId: str(raw.sessionId) ?? path.basename(filePath, ".json"),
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
  };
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
          sessions.push(parseRawSession(raw, full));
        } catch {
          warnings.push(`unreadable session file: ${full}`);
        }
      }
    }
  }
  return { sessions, warnings };
}

/** Parse one local_*.json. Returns null on missing/corrupt file (caller decides
 *  whether to warn). Mirrors the per-field tolerance of readStore() by sharing
 *  parseRawSession(). */
export function readStoreFile(filePath: string): CoworkSession | null {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    return parseRawSession(raw, filePath);
  } catch {
    return null;
  }
}
