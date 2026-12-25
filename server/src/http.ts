import fs from "node:fs";
import path from "node:path";
import cors from "cors";
import express, { type Express } from "express";
import type { ServerConfig } from "./config";
import type { HandRepository } from "./db/repository";
import type { StateStore } from "./infra/stateStore";
import { checkIpLimit, normalizeIp, type RateLimiter } from "./rateLimit";
import { RoomError, type RoomService } from "./room/RoomService";

export interface HttpDeps {
  config: Pick<ServerConfig, "corsOrigin" | "clientDistDir" | "trustedProxies">;
  store: StateStore;
  repo: HandRepository;
  roomService: RoomService;
  rateLimiter: RateLimiter;
}

export function createHttpApp(deps: HttpDeps): Express {
  const { config, store, repo, roomService, rateLimiter } = deps;
  const enforce = (action: "lookup" | "ledger") => (req: express.Request, res: express.Response, next: express.NextFunction): void => {
    const result = checkIpLimit(rateLimiter, normalizeIp(req.ip ?? req.socket.remoteAddress), action);
    if (result.allowed) return next();
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))));
    res.status(429).json({ ok: false, error: { code: "RATE_LIMITED", message: "Too many requests — please slow down." } });
  };
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustedProxies.length ? config.trustedProxies : false);
  const origin = config.corsOrigin === "*" ? true : config.corsOrigin.split(",").map((s) => s.trim());
  app.use(cors({ origin }));
  app.use(express.json({ limit: "16kb" }));
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.get("/api/health", async (_req, res) => {
    let rooms = 0;
    try {
      rooms = (await store.listRoomCodes()).length;
    } catch {
      /* health should still answer */
    }
    res.json({
      ok: true,
      service: "st-james-card-room",
      time: Date.now(),
      store: store.kind,
      repository: repo.kind,
      rooms,
      game: roomService.gameType,
    });
  });

  app.get("/api/lookup/:roomCode", enforce("lookup"), async (req, res) => {
    try {
      const room = await roomService.lookupRoom(req.params.roomCode);
      res.json({ ok: true, room });
    } catch (err) {
      const known = err instanceof RoomError;
      res.status(known ? 404 : 500).json({
        ok: false,
        error: {
          code: known ? (err as RoomError).code : "INTERNAL",
          message: err instanceof Error ? err.message : "Could not look up room",
        },
      });
    }
  });

  app.get("/api/ledger/:roomCode", enforce("ledger"), async (req, res) => {
    try {
      const hands = await roomService.getLedger(req.params.roomCode);
      res.json({ ok: true, hands });
    } catch (err) {
      const known = err instanceof RoomError;
      res.status(known ? 400 : 500).json({
        ok: false,
        error: {
          code: known ? (err as RoomError).code : "INTERNAL",
          message: err instanceof Error ? err.message : "Could not load ledger",
        },
      });
    }
  });

  // Serve the built client when it exists (production single-origin mode).
  const dist = config.clientDistDir;
  const indexFile = dist ? path.join(dist, "index.html") : null;
  if (dist && indexFile && fs.existsSync(indexFile)) {
    app.use(express.static(dist, { index: false, maxAge: "1h" }));
    app.use((req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") return next();
      if (req.path.startsWith("/api/") || req.path.startsWith("/socket.io")) return next();
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(indexFile);
    });
  }

  return app;
}
