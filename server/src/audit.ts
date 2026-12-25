import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { logger } from "./logger";

/**
 * Audit events are the replayable ground truth for a room/hand. Every event
 * carries room id, hand id (when known), action, and timestamp, and is
 * appended as one JSON line to logs/audit-YYYY-MM-DD.jsonl so a bug report
 * can be replayed from disk — no guesswork.
 */
export interface AuditEvent {
  id: string;
  ts: number;
  iso: string;
  roomCode: string | null;
  handId: string | null;
  playerId: string | null;
  type: string;
  data?: Record<string, unknown>;
}

export type AuditInput = Omit<AuditEvent, "id" | "ts" | "iso"> & Partial<Pick<AuditEvent, "id" | "ts" | "iso">>;

export type AuditSink = (event: AuditEvent) => void;

export class AuditLogger {
  private readonly dir: string | null;
  private readonly sinks: AuditSink[] = [];
  private readonly ring: AuditEvent[] = [];
  private readonly ringLimit = 5_000;
  private stream: fs.WriteStream | null = null;
  private streamDay = "";
  private lastPruneAt = 0;
  private readonly retentionDays: number;

  constructor(options: { dir?: string | null; sinks?: AuditSink[]; retentionDays?: number }) {
    this.dir = options.dir ?? null;
    this.retentionDays = Math.max(1, Math.floor(options.retentionDays ?? 30));
    if (options.sinks) this.sinks.push(...options.sinks);
    if (this.dir) {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      fs.chmodSync(this.dir, 0o700);
      this.pruneExpiredFiles(Date.now());
    }
  }

  addSink(sink: AuditSink): void {
    this.sinks.push(sink);
  }

  private streamFor(ts: number): fs.WriteStream | null {
    if (!this.dir) return null;
    if (Date.now() - this.lastPruneAt >= 24 * 60 * 60 * 1000) this.pruneExpiredFiles(Date.now());
    const day = new Date(ts).toISOString().slice(0, 10);
    if (this.stream && this.streamDay === day) return this.stream;
    this.stream?.end();
    const file = path.join(this.dir, `audit-${day}.jsonl`);
    if (fs.existsSync(file)) fs.chmodSync(file, 0o600);
    this.stream = fs.createWriteStream(file, { flags: "a", mode: 0o600 });
    this.stream.on("open", (fd) => fs.fchmodSync(fd, 0o600));
    this.stream.on("error", (err) => logger.error("audit stream error", { error: String(err), file }));
    this.streamDay = day;
    return this.stream;
  }

  private pruneExpiredFiles(now: number): void {
    if (!this.dir) return;
    const cutoff = now - this.retentionDays * 24 * 60 * 60 * 1000;
    for (const name of fs.readdirSync(this.dir)) {
      if (!/^audit-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)) continue;
      const file = path.join(this.dir, name);
      try {
        if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
      } catch (err) {
        logger.warn("audit retention cleanup failed", { file, error: String(err) });
      }
    }
    this.lastPruneAt = now;
  }

  log(input: AuditInput): AuditEvent {
    const ts = input.ts ?? Date.now();
    const event: AuditEvent = {
      id: input.id ?? randomUUID(),
      ts,
      iso: new Date(ts).toISOString(),
      roomCode: input.roomCode,
      handId: input.handId,
      playerId: input.playerId ?? null,
      type: input.type,
      ...(input.data && input.type !== "chat" ? { data: input.data } : {}),
    };
    this.ring.push(event);
    if (this.ring.length > this.ringLimit) this.ring.shift();
    const stream = this.streamFor(ts);
    if (stream) stream.write(`${JSON.stringify(event)}\n`);
    for (const sink of this.sinks) {
      try {
        sink(event);
      } catch (err) {
        logger.warn("audit sink failed", { error: String(err) });
      }
    }
    logger.debug("audit", { type: event.type, room: event.roomCode, hand: event.handId });
    return event;
  }

  /** In-memory view of recent events (used by tests and the replay tool). */
  recent(filter?: { roomCode?: string; handId?: string }): AuditEvent[] {
    return this.ring.filter(
      (e) =>
        (!filter?.roomCode || e.roomCode === filter.roomCode) &&
        (!filter?.handId || e.handId === filter.handId),
    );
  }

  async close(): Promise<void> {
    if (!this.stream) return;
    await new Promise<void>((resolve) => {
      this.stream!.end(() => resolve());
    });
    this.stream = null;
  }
}

/** Read events from a JSONL audit file (used by the replay CLI). */
export function readAuditFile(file: string): AuditEvent[] {
  const raw = fs.readFileSync(file, "utf8");
  return raw
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as AuditEvent);
}
