import express, { type Express } from "express";
import type http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { authMiddleware, checkToken } from "./auth.js";
import type { SessionIndex } from "./indexer.js";
import type { SessionInfo } from "./types.js";

/** Coalesce a burst of index updates into a single broadcast after this delay.
 *  NOTE: server/test/server.test.ts waits ~600ms for the rebroadcast — keep
 *  that test margin above this value if you change it. */
const WS_COALESCE_MS = 500;
/** Liveness tick: recompute statuses, ping clients, and reap dead ones. */
const LIVENESS_INTERVAL_MS = 30_000;
/** Send a full snapshot at least this often regardless of activity — doubles as
 *  an application-level heartbeat so a frozen board self-corrects and clients
 *  can detect a stalled stream. */
const HEARTBEAT_MS = 60_000;

export interface ServerConfig {
  token: string;
  /** Absolute path to web/dist, or null when not serving the UI (tests). */
  webDist: string | null;
}

function sorted(list: SessionInfo[]): SessionInfo[] {
  return [...list].sort((a, b) => {
    if (a.status !== b.status) return a.status === "RUNNING" ? -1 : 1;
    return b.lastActivityAt - a.lastActivityAt;
  });
}

export function createServer(index: SessionIndex, cfg: ServerConfig) {
  const app: Express = express();

  app.use("/api", authMiddleware(cfg.token));
  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.get("/api/sessions", (_req, res) =>
    res.json({ sessions: sorted(index.list()), warnings: index.warnings }),
  );
  if (cfg.webDist) {
    app.use(express.static(cfg.webDist));
  }

  function attachWs(server: http.Server): void {
    const wss = new WebSocketServer({ noServer: true });

    server.on("upgrade", (req, socket, head) => {
      // The raw net.Socket has no 'error' listener between 'upgrade' and
      // handshake completion (and during the 401 write below). A client reset
      // (ECONNRESET) in that window would otherwise be an uncaught exception
      // that crashes the hub. Attach a log-and-continue handler now; ws takes
      // over the socket's error handling once handleUpgrade completes.
      const onSocketError = (err: Error) =>
        console.error("[hub] ws upgrade socket error:", err.message);
      socket.on("error", onSocketError);

      // A malformed request target (e.g. "//[") makes new URL() throw
      // synchronously. That throw would escape this 'upgrade' listener as an
      // uncaughtException and crash the hub, so parse defensively and treat a
      // parse failure as an unauthorized reject.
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

    const snapshot = () =>
      JSON.stringify({ type: "sessions", sessions: sorted(index.list()), warnings: index.warnings });

    function broadcast(msg: string): void {
      for (const client of wss.clients) {
        if (client.readyState === WebSocket.OPEN) client.send(msg);
      }
    }

    // Per-client liveness flag for the ws ping/pong heartbeat (#19).
    type LiveSocket = WebSocket & { isAlive?: boolean };

    wss.on("connection", (ws: LiveSocket) => {
      // ws re-emits Receiver protocol errors (invalid/unmasked frame, bad UTF-8,
      // oversized payload) as 'error' on the established socket. With no listener
      // Node turns that into an uncaughtException that crashes the hub — the same
      // crash class the upgrade-window handler already guards. A buggy/flaky
      // authenticated client (e.g. a phone dropping mid-frame through a mangling
      // proxy) can trigger it, so log and let ws close the connection.
      ws.on("error", (err) => console.error("[hub] ws connection error:", err.message));
      ws.isAlive = true;
      ws.on("pong", () => {
        ws.isAlive = true;
      });
      ws.send(snapshot());
    });

    let pending: NodeJS.Timeout | null = null;
    index.onUpdate(() => {
      if (pending) return; // coalesce bursts
      pending = setTimeout(() => {
        pending = null;
        broadcast(snapshot());
        lastBroadcastStatuses = statusSignature();
        lastSnapshotAt = Date.now();
      }, WS_COALESCE_MS);
    });

    // Compact signature of every session's status, used to detect status flips
    // (e.g. RUNNING -> IDLE) that are driven only by the passage of time and so
    // never produce an fs event / index update.
    const statusSignature = (): string =>
      index
        .list()
        .map((s) => `${s.key}:${s.status}`)
        .sort()
        .join("|");

    let lastBroadcastStatuses = statusSignature();
    let lastSnapshotAt = Date.now();

    // Liveness/heartbeat interval (#11, #19). Recompute statuses and rebroadcast
    // when any flipped (otherwise RUNNING never decays to IDLE on a quiet box);
    // send a snapshot unconditionally every HEARTBEAT_MS as an app-level
    // heartbeat; and ping/pong-reap clients whose connection went half-open.
    const liveness = setInterval(() => {
      // Reap dead clients first: a client that didn't answer the previous ping
      // is gone (half-open TCP over Tailscale sleep/wake). Terminate it so it
      // stops counting toward broadcasts.
      for (const client of wss.clients as Set<LiveSocket>) {
        if (client.isAlive === false) {
          client.terminate();
          continue;
        }
        client.isAlive = false;
        client.ping();
      }

      const now = Date.now();
      const sig = statusSignature();
      if (sig !== lastBroadcastStatuses || now - lastSnapshotAt >= HEARTBEAT_MS) {
        broadcast(snapshot());
        lastBroadcastStatuses = sig;
        lastSnapshotAt = now;
      }
    }, LIVENESS_INTERVAL_MS);
    liveness.unref();

    wss.on("close", () => clearInterval(liveness));
  }

  return { app, attachWs };
}
