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

  const notify = (item: AttentionItem): Promise<boolean> => {
    // SECURITY: for CLI-only sessions the title is a 60-char slice of the user's
    // first prompt (indexer.ts derives it from firstUserText). The ntfy body is
    // POSTed to a public-by-knowledge third-party endpoint, and the spec §Security
    // requires push bodies to carry no transcript content. Substitute a generic
    // label for transcript-derived titles; the in-hub snapshot still shows the
    // full title. Cowork sessions use the store-provided title, which is safe.
    const label = item.source === "cli" ? "A CLI session" : item.title;
    return pushNtfy({
      topic: db.getMeta("ntfy_topic") ?? "",
      title: hubTitle(),
      message: `${label} — ${item.reason === "question" ? "needs your answer" : "waiting for permission"}`,
      clickUrl: db.getMeta("hub_url") ?? undefined,
    });
  };

  // Side-effecting pass: records first-seen + fires ntfy once per (session,turn).
  // Idempotent — safe to call on every tick and after mutations.
  // recompute() runs concurrently from three paths (onUpdate coalesce, liveness
  // tick, dismiss handler). Chain them so a later-resolving recompute can't
  // clobber `currentAttention` with stale data — invocations queue, not race.
  let recomputeChain: Promise<unknown> = Promise.resolve();
  function recompute(): Promise<void> {
    // Run after whatever is currently queued (settled either way, so a prior
    // rejection can't poison the chain), then return THIS run's promise so the
    // caller still sees its own failure (e.g. the dismiss handler's .catch(next)).
    const run = recomputeChain.then(async () => {
      currentAttention = await computeAttention(sorted(index.list()), {
        db,
        getState: (k) => index.getState(k),
        now: now(),
        notify,
      });
    });
    recomputeChain = run.catch(() => {}); // tail never stays rejected
    return run;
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
    res.json(db.getProject(req.params.id));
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

  app.post("/api/attention/:key/:marker/dismiss", (req: Request, res: Response, next) => {
    // Express 4 does NOT forward async-handler rejections to error middleware, so
    // an uncaught rejection here would become a process-killing unhandledRejection.
    // Keep the handler sync and route any recompute() failure through next(err).
    db.dismissAttention(req.params.key, req.params.marker, now());
    recompute()
      .then(() => {
        pushSnapshot();
        res.status(204).end();
      })
      .catch(next);
  });

  app.get("/api/config", (_req: Request, res: Response) => {
    res.json({ ntfyTopic: db.getMeta("ntfy_topic") ?? "", title: hubTitle(), hubUrl: db.getMeta("hub_url") ?? "" });
  });

  app.patch("/api/config", (req: Request, res: Response) => {
    const b = req.body ?? {};
    if (typeof b.ntfyTopic === "string") db.setMeta("ntfy_topic", b.ntfyTopic.trim());
    if (typeof b.title === "string" && b.title.trim()) db.setMeta("hub_title", b.title.trim());
    pushSnapshot();
    // Return the full config (incl. hubUrl) so PATCH matches GET — callers don't
    // need a follow-up GET to get a consistent picture.
    res.json({ ntfyTopic: db.getMeta("ntfy_topic") ?? "", title: hubTitle(), hubUrl: db.getMeta("hub_url") ?? "" });
  });

  if (cfg.webDist) app.use(express.static(cfg.webDist));

  function attachWs(server: http.Server): void {
    const wss = new WebSocketServer({ noServer: true });

    server.on("upgrade", (req, socket, head) => {
      // ECONNRESET on the raw socket before handshake completion crashes the
      // process without this log-and-continue guard; ws takes over after upgrade.
      const onSocketError = (err: Error) =>
        console.error("[hub] ws upgrade socket error:", err.message);
      socket.on("error", onSocketError);
      // new URL() throws synchronously on a malformed target (e.g. "//[") — it
      // would escape this listener as an uncaughtException, so reject instead.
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
      // ws re-emits Receiver protocol errors (unmasked frame, bad UTF-8) here;
      // without this listener Node turns them into a process-killing uncaughtException.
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
