import path from "node:path";

export interface ServerConfig {
  port: number;
  host: string;
  databaseUrl: string | null;
  redisUrl: string | null;
  reconnectGraceMs: number;
  handDelayMs: number;
  deadlineTickMs: number;
  roomTtlMs: number;
  auditLogDir: string | null;
  auditLogRetentionDays: number;
  clientDistDir: string | null;
  corsOrigin: string;
  /** Explicitly trusted reverse-proxy addresses/CIDRs; empty means trust none. */
  trustedProxies: string[];
  /** When set, enables read-only GET /api/admin/stats + the /admin dashboard. */
  adminToken: string | null;
  nodeEnv: string;
}

function intEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const cwd = process.cwd();
  // `npm --workspace @stj/server` runs scripts from server/, so anchor defaults
  // to the monorepo root rather than whatever directory npm happened to use.
  const root = path.basename(cwd) === "server" ? path.resolve(cwd, "..") : cwd;
  return {
    port: intEnv(env.PORT ?? env.SERVER_PORT, 4000),
    host: env.HOST ?? "0.0.0.0",
    databaseUrl: env.DATABASE_URL && env.DATABASE_URL.trim() ? env.DATABASE_URL.trim() : null,
    redisUrl: env.REDIS_URL && env.REDIS_URL.trim() ? env.REDIS_URL.trim() : null,
    reconnectGraceMs: intEnv(env.RECONNECT_GRACE_MS, 60_000),
    handDelayMs: intEnv(env.HAND_DELAY_MS, 5_000),
    deadlineTickMs: intEnv(env.DEADLINE_TICK_MS, 150),
    roomTtlMs: intEnv(env.ROOM_TTL_MS, 12 * 60 * 60 * 1000),
    auditLogDir:
      env.AUDIT_LOG_DIR === "off"
        ? null
        : env.AUDIT_LOG_DIR && env.AUDIT_LOG_DIR.trim()
          ? path.resolve(env.AUDIT_LOG_DIR.trim())
          : path.resolve(root, "logs"),
    auditLogRetentionDays: Math.max(1, intEnv(env.AUDIT_LOG_RETENTION_DAYS, 30)),
    clientDistDir: env.CLIENT_DIST_DIR
      ? path.resolve(env.CLIENT_DIST_DIR)
      : path.resolve(root, "client", "dist"),
    corsOrigin: env.CORS_ORIGIN ?? "http://localhost:5173,http://127.0.0.1:5173",
    trustedProxies: (env.TRUSTED_PROXIES ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    adminToken: env.ADMIN_TOKEN && env.ADMIN_TOKEN.trim() ? env.ADMIN_TOKEN.trim() : null,
    nodeEnv: env.NODE_ENV ?? "development",
  };
}
