import crypto from "node:crypto";
import express, { type Express, type Request, type Response } from "express";
import type http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { authMiddleware, checkToken } from "./auth.js";
import type { SessionIndex } from "./indexer.js";
import type { SessionInfo } from "./types.js";
import type { HubDb, ProjectRow } from "./db.js";
import { resolveAssignments } from "./projects.js";
import { aggregateUsage } from "./usage.js";
import { computeAttention, type AttentionItem } from "./attention.js";
import { pushNtfy } from "./ntfy.js";

const WS_COALESCE_MS = 500;
const LIVENESS_INTERVAL_MS = 30_000;
const HEARTBEAT_MS = 60_000;

export interface ServerConfig {
  token: string;
  webDist: string | null;
  db: HubDb;
  now?: () => number;
}

function sorted(list: SessionInfo[]): SessionInfo[] {
  return [...list].sort((a, b) => {
    if (a.status !== b.status) return a.status === "RUNNING" ? -1 : 1;
    return b.lastActivityAt - a.lastActivityAt;
  });
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export function createServer(index: SessionIndex, cfg: ServerConfig) {
  const app: Express = express();
  const db = cfg.db;
  const now = cfg.now ?? (() => Date.now());

  let currentAttention: AttentionItem[] = [];
  // Set by attachWs once a WS server exists; before that, a no-op.
  let pushSnapshot: () => void = () => {};

  const hubTitle = (): string => db.getMeta("hub_title") ?? "Claude Hub";

  const notify = (item: AttentionItem): Promise<boolean> =>
    pushNtfy({
      topic: db.getMeta("ntfy_topic") ?? "",
      title: hubTitle(),
      message: `${item.title} — ${item.reason === "question" ? "needs your answer" : "waiting for permission"}`,
      clickUrl: db.getMeta("hub_url") ?? undefined,
    });

  // Side-effecting pass: records first-seen + fires ntfy once per (session,turn).
  // Idempotent — safe to call on every tick and after mutations.
  async function recompute(): Promise<void> {
    currentAttention = await computeAttention(sorted(index.list()), {
      db,
      getState: (k) => index.getState(k),
      now: now(),
      notify,
    });
  }

  function buildState() {
    const sessions = sorted(index.list());
    const projects = db.listProjects();
    const assign = resolveAssignments(sessions, projects, db.listOverrides());
    const usage = aggregateUsage(db.listUsageRows(), assign, now());
    return {
      sessions,
      warnings: index.warnings,
      assignments: Object.fromEntries(assign),
      projects,
      attention: currentAttention,
      usage,
      config: { ntfyConfigured: !!db.getMeta("ntfy_topic"), title: hubTitle() },
    };
  }

  // --- REST (Bearer-only) ---
  app.use("/api", authMiddleware(cfg.token));
  app.use("/api", express.json({ limit: "64kb" }));

  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.get("/api/sessions", (_req, res) => res.json(buildState()));

  app.post("/api/projects", (req: Request, res: Response) => {
    const b = req.body ?? {};
    if (typeof b.name !== "string" || !b.name.trim()) {
      return res.status(400).json({ error: "name required" });
    }
    const project: ProjectRow = {
      id: crypto.randomUUID(),
      name: b.name.trim(),
      color: typeof b.color === "string" ? b.color : "#5b8def",
      sortOrder: typeof b.sortOrder === "number" ? b.sortOrder : db.listProjects().length + 1,
      cwdGlobs: asStringArray(b.cwdGlobs),
      titleKeywords: asStringArray(b.titleKeywords),
      createdAt: now(),
    };
    db.insertProject(project);
    pushSnapshot();
    res.status(201).json(project);
  });

  app.patch("/api/projects/:id", (req: Request, res: Response) => {
    const b = req.body ?? {};
    const patch: Record<string, unknown> = {};
    if (typeof b.name === "string") patch.name = b.name.trim();
    if (typeof b.color === "string") patch.color = b.color;
    if (typeof b.sortOrder === "number") patch.sortOrder = b.sortOrder;
    if (Array.isArray(b.cwdGlobs)) patch.cwdGlobs = asStringArray(b.cwdGlobs);
    if (Array.isArray(b.titleKeywords)) patch.titleKeywords = asStringArray(b.titleKeywords);
    const ok = db.updateProject(req.params.id, patch);
    if (!ok) return res.status(404).json({ error: "not found" });
    pushSnapshot();
    res.json(db.listProjects().find((p) => p.id === req.params.id));
  });

  app.delete("/api/projects/:id", (req: Request, res: Response) => {
    db.deleteProject(req.params.id);
    db.clearOverridesForProject(req.params.id); // dangling overrides revert to auto-match
    pushSnapshot();
    res.status(204).end();
  });

  // Set or clear a session's project override. body { projectId: string|null|"auto" }
  app.post("/api/sessions/:key/project", (req: Request, res: Response) => {
    const v = (req.body ?? {}).projectId;
    if (v === undefined || v === "auto") db.deleteOverride(req.params.key);
    else if (v === null || typeof v === "string") db.setOverride(req.params.key, v);
    else return res.status(400).json({ error: "projectId must be a string, null, or 'auto'" });
    pushSnapshot();
    res.json({ sessionKey: req.params.key, override: db.getOverride(req.params.key) });
  });

  app.post("/api/attention/:key/:marker/dismiss", async (req: Request, res: Response) => {
    db.dismissAttention(req.params.key, req.params.marker, now());
    await recompute();
    pushSnapshot();
    res.status(204).end();
  });

  app.get("/api/config", (_req: Request, res: Response) => {
    res.json({ ntfyTopic: db.getMeta("ntfy_topic") ?? "", title: hubTitle(), hubUrl: db.getMeta("hub_url") ?? "" });
  });

  app.patch("/api/config", (req: Request, res: Response) => {
    const b = req.body ?? {};
    if (typeof b.ntfyTopic === "string") db.setMeta("ntfy_topic", b.ntfyTopic.trim());
    if (typeof b.title === "string" && b.title.trim()) db.setMeta("hub_title", b.title.trim());
    pushSnapshot();
    res.json({ ntfyTopic: db.getMeta("ntfy_topic") ?? "", title: hubTitle() });
  });

  if (cfg.webDist) app.use(express.static(cfg.webDist));

  function attachWs(server: http.Server): void {
    const wss = new WebSocketServer({ noServer: true });

    server.on("upgrade", (req, socket, head) => {
      const onSocketError = (err: Error) =>
        console.error("[hub] ws upgrade socket error:", err.message);
      socket.on("error", onSocketError);
      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://localhost");
      } catch {
        socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
        socket.destroy();
        return;
      }
      if (url.pathname !== "/ws" || !checkToken(url.searchParams.get("token") ?? undefined, cfg.token)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        socket.removeListener("error", onSocketError);
        wss.emit("connection", ws, req);
      });
    });

    const snapshot = () => JSON.stringify({ type: "sessions", ...buildState() });

    function broadcast(msg: string): void {
      for (const client of wss.clients) {
        if (client.readyState === WebSocket.OPEN) client.send(msg);
      }
    }
    pushSnapshot = () => broadcast(snapshot());

    type LiveSocket = WebSocket & { isAlive?: boolean };

    wss.on("connection", (ws: LiveSocket) => {
      ws.on("error", (err) => console.error("[hub] ws connection error:", err.message));
      ws.isAlive = true;
      ws.on("pong", () => {
        ws.isAlive = true;
      });
      ws.send(snapshot());
    });

    let pending: NodeJS.Timeout | null = null;
    index.onUpdate(() => {
      if (pending) return;
      pending = setTimeout(() => {
        pending = null;
        void recompute().then(() => {
          broadcast(snapshot());
          lastBroadcastStatuses = statusSignature();
          lastSnapshotAt = Date.now();
        });
      }, WS_COALESCE_MS);
    });

    const statusSignature = (): string =>
      index
        .list()
        .map((s) => `${s.key}:${s.status}`)
        .sort()
        .join("|");

    let lastBroadcastStatuses = statusSignature();
    let lastSnapshotAt = Date.now();

    const liveness = setInterval(() => {
      for (const client of wss.clients as Set<LiveSocket>) {
        if (client.isAlive === false) {
          client.terminate();
          continue;
        }
        client.isAlive = false;
        client.ping();
      }
      const tick = Date.now();
      const sig = statusSignature();
      if (sig !== lastBroadcastStatuses || tick - lastSnapshotAt >= HEARTBEAT_MS) {
        void recompute().then(() => {
          broadcast(snapshot());
          lastBroadcastStatuses = sig;
          lastSnapshotAt = tick;
        });
      }
    }, LIVENESS_INTERVAL_MS);
    liveness.unref();
    wss.on("close", () => clearInterval(liveness));

    // Initial attention pass so the first snapshot already reflects waiting work.
    void recompute();
  }

  return { app, attachWs };
}
