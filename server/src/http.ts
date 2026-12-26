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

export function corsOrigins(value: string): string[] {
  return value.split(",").map((origin) => origin.trim()).filter((origin) => origin.length > 0 && origin !== "*");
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
  const origins = corsOrigins(config.corsOrigin);
  app.use(cors({ origin: origins }));
  const socketSources = origins.flatMap((origin) => {
    try {
      const url = new URL(origin);
      const ws = url.protocol === "https:" ? "wss:" : "ws:";
      return [url.origin, `${ws}//${url.host}`];
    } catch { return []; }
  });
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "media-src 'self'",
    `connect-src 'self' ${socketSources.join(" ")}`,
  ].join("; ");
  app.use((_req, res, next) => {
    res.setHeader("Content-Security-Policy", csp);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    // Private staging must stay out of search indexes even if a crawler finds
    // an origin path directly; client HTML also carries a noindex meta tag.
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
    next();
  });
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
      const status = known ? ((err as RoomError).code === "ROOM_NOT_FOUND" ? 404 : 400) : 500;
      res.status(status).json({
        ok: false,
        error: {
          code: known ? (err as RoomError).code : "INTERNAL",
          message: err instanceof Error ? err.message : "Could not load ledger",
        },
      });
    }
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ ok: false, error: { code: "NOT_FOUND", message: "API endpoint not found" } });
  });

  // Serve the built client when it exists (production single-origin mode).
  const dist = config.clientDistDir;
  const indexFile = dist ? path.join(dist, "index.html") : null;
  if (dist && indexFile && fs.existsSync(indexFile)) {
    app.use(express.static(dist, { index: false, maxAge: "1h" }));
    app.use((req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") return next();
      if (req.path.startsWith("/api/") || req.path === "/api" || req.path.startsWith("/socket.io")) return next();
      res.setHeader("Cache-Control", "no-cache");
      const spaPaths = new Set([
        "/", "/poker", "/uno", "/rummy", "/teen-patti", "/callbreak",
        "/terms", "/privacy", "/contact", "/responsible-play", "/house-rules",
      ]);
      res.status(spaPaths.has(req.path) ? 200 : 404).sendFile(indexFile);
    });
  }

  return app;
}
