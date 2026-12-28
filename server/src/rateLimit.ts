/**
 * Token-bucket abuse controls for the socket and HTTP transports (H-02).
 *
 * Every action has its own buckets: one per live socket (bursts from a single
 * connection) and one per remote IP (floods spread across reconnects). A
 * request is only processed when every applicable bucket has a token left, so
 * a refused request never consumes budget from the other bucket.
 */

export interface RateRule {
  /** Maximum burst allowed at once. */
  capacity: number;
  /** Tokens replenished per second. */
  refillPerSecond: number;
}

export interface RateLimitActionRules {
  socket?: RateRule;
  ip?: RateRule;
}

/**
 * Per-action limits. Room creation, joining and looking up codes are the
 * code-guessing / room-flooding surfaces; chat and actions guard per-table
 * flooding and audit-log amplification. Normal play stays far below these.
 */
export const RATE_RULES = {
  create: { socket: { capacity: 5, refillPerSecond: 5 / 60 }, ip: { capacity: 20, refillPerSecond: 20 / 60 } },
  join: { socket: { capacity: 10, refillPerSecond: 10 / 60 }, ip: { capacity: 30, refillPerSecond: 30 / 60 } },
  lookup: { socket: { capacity: 20, refillPerSecond: 20 / 60 }, ip: { capacity: 30, refillPerSecond: 30 / 60 } },
  ledger: { ip: { capacity: 30, refillPerSecond: 30 / 60 } },
  chat: { socket: { capacity: 5, refillPerSecond: 1 }, ip: { capacity: 20, refillPerSecond: 4 } },
  action: { socket: { capacity: 20, refillPerSecond: 10 }, ip: { capacity: 80, refillPerSecond: 40 } },
  resume: { socket: { capacity: 8, refillPerSecond: 1 }, ip: { capacity: 80, refillPerSecond: 40 } },
  sync: { socket: { capacity: 60, refillPerSecond: 30 }, ip: { capacity: 300, refillPerSecond: 150 } },
  // Admin token guesses are slow: 15 burst attempts then 15/min per resolved IP.
  admin: { ip: { capacity: 15, refillPerSecond: 15 / 60 } },
} as const satisfies Record<string, RateLimitActionRules>;

export type RateLimitAction = keyof typeof RATE_RULES;

/** Application-level cap for one decoded socket event payload. */
export const MAX_SOCKET_EVENT_BYTES = 4 * 1024;

/** Transport-level cap for one Socket.IO packet (engine.io `maxHttpBufferSize`). */
export const MAX_SOCKET_FRAME_BYTES = 16 * 1024;

export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; updatedAt: number }>();
  private lastPrune = 0;

  constructor(private readonly clock: () => number, private readonly maxBuckets = 20_000) {}

  get size(): number {
    return this.buckets.size;
  }

  /** Check all buckets first; consume one token from each only if every bucket allows it. */
  allow(
    entries: ReadonlyArray<{ key: string; rule: RateRule }>,
    now: number = this.clock(),
  ): { allowed: boolean; retryAfterMs: number } {
    let retryAfterMs = 0;
    const states: Array<{ key: string; tokens: number }> = [];
    for (const { key, rule } of entries) {
      const bucket = this.buckets.get(key);
      const elapsed = bucket ? Math.max(0, now - bucket.updatedAt) / 1000 : 0;
      const tokens = bucket ? Math.min(rule.capacity, bucket.tokens + elapsed * rule.refillPerSecond) : rule.capacity;
      if (tokens < 1) {
        const wait = rule.refillPerSecond > 0 ? Math.ceil((1 - tokens) / rule.refillPerSecond) * 1000 : 60_000;
        retryAfterMs = Math.max(retryAfterMs, wait);
      }
      states.push({ key, tokens });
    }
    if (retryAfterMs > 0) return { allowed: false, retryAfterMs };
    for (const state of states) {
      this.buckets.set(state.key, { tokens: state.tokens - 1, updatedAt: now });
    }
    this.prune(now);
    return { allowed: true, retryAfterMs: 0 };
  }

  /** Drop stale/overflow buckets so the map cannot grow without bound. */
  private prune(now: number): void {
    if (this.buckets.size < this.maxBuckets && now - this.lastPrune < 60_000) return;
    this.lastPrune = now;
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.updatedAt > 10 * 60_000) this.buckets.delete(key);
    }
    if (this.buckets.size >= this.maxBuckets) {
      const oldest = [...this.buckets.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt);
      for (const [key] of oldest.slice(0, Math.ceil(oldest.length / 2))) this.buckets.delete(key);
    }
  }
}

/** Normalise IPv4-mapped IPv6 addresses so HTTP and socket buckets share one key per host. */
export function normalizeIp(raw: string | undefined | null): string {
  const value = (raw ?? "").trim();
  return value.startsWith("::ffff:") ? value.slice("::ffff:".length) : value;
}

export function checkSocketLimit(
  limiter: RateLimiter,
  socketId: string,
  ip: string,
  action: RateLimitAction,
): { allowed: boolean; retryAfterMs: number } {
  const rules: RateLimitActionRules = RATE_RULES[action];
  const entries: Array<{ key: string; rule: RateRule }> = [];
  if (rules.socket) entries.push({ key: `socket:${socketId}:${action}`, rule: rules.socket });
  if (rules.ip) entries.push({ key: `ip:${ip || "unknown"}:${action}`, rule: rules.ip });
  return limiter.allow(entries);
}

export function checkIpLimit(
  limiter: RateLimiter,
  ip: string,
  action: RateLimitAction,
): { allowed: boolean; retryAfterMs: number } {
  const rule = RATE_RULES[action].ip;
  if (!rule) return { allowed: true, retryAfterMs: 0 };
  return limiter.allow([{ key: `ip:${ip || "unknown"}:${action}`, rule }]);
}
