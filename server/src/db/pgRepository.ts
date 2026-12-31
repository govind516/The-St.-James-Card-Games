import { Pool, type PoolClient } from "pg";
import type { Card, LedgerHand, PublicAction, WinnerShare } from "@stj/shared";
import type { RoomRuntime } from "../room/types";
import type { AuditEvent } from "../audit";
import { SCHEMA_SQL } from "./schema";
import {
  adminDateRange,
  chipStackFor,
  emptyByGameStats,
  ledgerFromAnyState,
  normalizeByGame,
  roundIdOf,
  roundNumberFor,
  type HandRepository,
  type RepositoryStats,
} from "./repository";

/**
 * PostgreSQL persistence: rooms, room_players, hands, hand_actions, audit_log.
 * Every write mirrors the in-memory audit trail; failures are surfaced to the
 * caller (the room service logs them without interrupting play).
 */
export class PgRepository implements HandRepository {
  readonly kind = "postgres" as const;
  private readonly pool: Pool;
  private readonly auditRetentionDays: number;
  private lastAuditPruneAt = 0;

  constructor(connectionString: string, auditRetentionDays = 30) {
    this.auditRetentionDays = Math.max(1, Math.floor(auditRetentionDays));
    this.pool = new Pool({
      connectionString,
      max: 5,
      connectionTimeoutMillis: 2000,
      idleTimeoutMillis: 10_000,
    });
    this.pool.on("error", () => {
      /* handled per-query; keep process alive */
    });
  }

  async init(): Promise<void> {
    await this.pool.query("SELECT 1");
    await this.pool.query(SCHEMA_SQL);
    await this.pruneAuditLog();
  }

  private async pruneAuditLog(): Promise<void> {
    await this.pool.query("DELETE FROM audit_log WHERE created_at < NOW() - ($1 * INTERVAL '1 day')", [this.auditRetentionDays]);
    this.lastAuditPruneAt = Date.now();
  }

  async saveRoomSummary(room: RoomRuntime): Promise<void> {
    await this.pool.query(
      `INSERT INTO rooms (code, game_type, host_id, status, settings, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, to_timestamp($6 / 1000.0), to_timestamp($7 / 1000.0))
       ON CONFLICT (code) DO UPDATE SET
         host_id = EXCLUDED.host_id,
         status = EXCLUDED.status,
         settings = EXCLUDED.settings,
         updated_at = EXCLUDED.updated_at`,
      [
        room.code,
        room.gameType,
        room.hostId,
        room.status,
        JSON.stringify(room.settings),
        room.createdAt,
        room.updatedAt,
      ],
    );
  }

  async syncRoomPlayers(room: RoomRuntime): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM room_players WHERE room_code = $1", [room.code]);
      for (const seat of room.seats) {
        const chips = chipStackFor(room.poker, seat.id);
        await client.query(
          `INSERT INTO room_players (id, room_code, name, seat, is_host, chip_stack, is_spectator, joined_at)
           VALUES ($1, $2, $3, $4, $5, $6, FALSE, to_timestamp($7 / 1000.0))`,
          [seat.id, room.code, seat.name, seat.seat, seat.isHost, chips, seat.joinedAt],
        );
      }
      for (const spec of room.spectators) {
        await client.query(
          `INSERT INTO room_players (id, room_code, name, seat, is_host, chip_stack, is_spectator, joined_at)
           VALUES ($1, $2, $3, NULL, FALSE, 0, TRUE, to_timestamp($4 / 1000.0))`,
          [spec.id, room.code, spec.name, spec.joinedAt],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async closeStaleRooms(cutoffMs: number): Promise<void> {
    await this.pool.query(
      `WITH stale AS (
         UPDATE rooms SET status = 'closed'
         WHERE status <> 'closed' AND updated_at < to_timestamp($1::double precision / 1000.0)
         RETURNING code
       )
       DELETE FROM room_players WHERE room_code IN (SELECT code FROM stale)`,
      [cutoffMs],
    );
  }

  async recordHandStart(room: RoomRuntime, state: unknown): Promise<void> {
    const handId = roundIdOf(room.code, state);
    const startedAt = (state as { startedAt?: number } | null)?.startedAt || Date.now();
    await this.pool.query(
      `INSERT INTO hands (id, room_code, hand_number, board_cards, pot_total, winners, game_type, game_details, started_at)
       VALUES ($1, $2, $3, '[]'::jsonb, 0, '[]'::jsonb, $4, '{}'::jsonb, to_timestamp($5 / 1000.0))
       ON CONFLICT (id) DO NOTHING`,
      [handId, room.code, roundNumberFor(room.code, state), room.gameType, startedAt],
    );
  }

  async recordHandComplete(room: RoomRuntime, state: unknown): Promise<void> {
    const ledger = ledgerFromAnyState(room.code, state);
    const raw = state as { startedAt?: number; completedAt?: number | null; players?: Array<{ id: string; name: string }>; actions?: Array<Record<string, any>> };
    const actionNames = new Map((raw.players ?? []).map((p) => [p.id, p.name]));
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO hands (id, room_code, hand_number, board_cards, pot_total, winners, game_type, game_details, started_at, completed_at)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6::jsonb, $7, $8::jsonb, to_timestamp($9 / 1000.0), to_timestamp($10 / 1000.0))
         ON CONFLICT (id) DO UPDATE SET
           board_cards = EXCLUDED.board_cards,
           pot_total = EXCLUDED.pot_total,
           winners = EXCLUDED.winners,
           game_type = EXCLUDED.game_type,
           game_details = EXCLUDED.game_details,
           completed_at = EXCLUDED.completed_at`,
        [
          ledger.handId,
          room.code,
          ledger.handNumber,
          JSON.stringify(ledger.board),
          ledger.potTotal,
          JSON.stringify(ledger.winners),
          ledger.gameType,
          JSON.stringify(ledger.game ?? {}),
          raw.startedAt || Date.now(),
          raw.completedAt ?? Date.now(),
        ],
      );
      await client.query("DELETE FROM hand_actions WHERE hand_id = $1", [ledger.handId]);
      const nameById = actionNames;
      for (const action of raw.actions ?? []) {
        const playerId = String(action.playerId ?? "");
        await client.query(
          `INSERT INTO hand_actions
             (hand_id, room_code, hand_number, player_id, player_name, action_type, amount, street, street_total, sequence, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, to_timestamp($11 / 1000.0))`,
          [
            ledger.handId,
            room.code,
            ledger.handNumber,
            playerId || null,
            nameById.get(playerId) ?? null,
            String(action.type ?? "action"),
            Number(action.amount ?? 0),
            action.street ?? action.color ?? null,
            Number(action.streetTotal ?? 0),
            Number(action.seq ?? 0),
            Number(action.timestamp ?? Date.now()),
          ],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async recordAudit(event: AuditEvent): Promise<void> {
    if (Date.now() - this.lastAuditPruneAt >= 24 * 60 * 60 * 1000) await this.pruneAuditLog();
    const data = event.data ?? {};
    const actionType = typeof data.action === "object" && data.action !== null
      ? String((data.action as Record<string, unknown>).type ?? "")
      : typeof data.actionType === "string"
        ? data.actionType
        : null;
    const rawAmount = typeof data.amount === "number" ? data.amount : null;
    await this.pool.query(
      `INSERT INTO audit_log (event_id, room_code, hand_id, player_id, event_type, action_type, amount, payload, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, to_timestamp($9 / 1000.0))`,
      [
        event.id,
        event.roomCode,
        event.handId,
        event.playerId,
        event.type,
        actionType,
        rawAmount,
        JSON.stringify(data),
        event.ts,
      ],
    );
  }

  async getStats(input: { now: number; days?: number }): Promise<RepositoryStats> {
    const { dayStartMs, dailyStartMs, dates } = adminDateRange(input.now, input.days ?? 14);
    const dayStart = [dayStartMs];
    const dailyStart = [dailyStartMs];
    const [
      roomsAgg,
      handsAgg,
      actionsAgg,
      auditAgg,
      playersAgg,
      roomsByGame,
      handsByGame,
      playersByGame,
      dailyRooms,
      dailyHands,
      recentRooms,
      recentEvents,
    ] = await Promise.all([
      this.pool.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE created_at >= to_timestamp($1::double precision / 1000.0))::int AS today
         FROM rooms`,
        dayStart,
      ),
      this.pool.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE completed_at >= to_timestamp($1::double precision / 1000.0))::int AS today,
                COALESCE(SUM(pot_total), 0)::bigint AS pot,
                COALESCE(SUM(pot_total) FILTER (WHERE completed_at >= to_timestamp($1::double precision / 1000.0)), 0)::bigint AS today_pot
         FROM hands
         WHERE completed_at IS NOT NULL`,
        dayStart,
      ),
      this.pool.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE created_at >= to_timestamp($1::double precision / 1000.0))::int AS today
         FROM hand_actions`,
        dayStart,
      ),
      this.pool.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE created_at >= to_timestamp($1::double precision / 1000.0))::int AS today
         FROM audit_log`,
        dayStart,
      ),
      this.pool.query(
        `SELECT COUNT(DISTINCT payload->>'name')::int AS total,
                COUNT(DISTINCT payload->>'name') FILTER (WHERE created_at >= to_timestamp($1::double precision / 1000.0))::int AS today
         FROM audit_log
         WHERE event_type IN ('room_created', 'room_joined') AND payload->>'name' IS NOT NULL`,
        dayStart,
      ),
      this.pool.query(`SELECT game_type, COUNT(*)::int AS n FROM rooms GROUP BY game_type`),
      this.pool.query(
        `SELECT game_type, COUNT(*)::int AS n, COALESCE(SUM(pot_total), 0)::bigint AS pot
         FROM hands WHERE completed_at IS NOT NULL GROUP BY game_type`,
      ),
      this.pool.query(
        `SELECT r.game_type AS game_type, COUNT(DISTINCT a.payload->>'name')::int AS n
         FROM audit_log a
         JOIN rooms r ON r.code = a.room_code
         WHERE a.event_type IN ('room_created', 'room_joined') AND a.payload->>'name' IS NOT NULL
         GROUP BY r.game_type`,
      ),
      this.pool.query(
        `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, COUNT(*)::int AS n
         FROM rooms WHERE created_at >= to_timestamp($1::double precision / 1000.0) GROUP BY 1`,
        dailyStart,
      ),
      this.pool.query(
        `SELECT to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, COUNT(*)::int AS n
         FROM hands WHERE completed_at IS NOT NULL AND completed_at >= to_timestamp($1::double precision / 1000.0) GROUP BY 1`,
        dailyStart,
      ),
      this.pool.query(
        `SELECT r.code, r.game_type, r.status, r.created_at, r.updated_at,
                COALESCE(rp.n, 0)::int AS players,
                COALESCE(h.n, 0)::int AS hands
         FROM rooms r
         LEFT JOIN (SELECT room_code, COUNT(*) FILTER (WHERE is_spectator = FALSE)::int AS n FROM room_players GROUP BY room_code) rp ON rp.room_code = r.code
         LEFT JOIN (SELECT room_code, COUNT(*)::int AS n FROM hands WHERE completed_at IS NOT NULL GROUP BY room_code) h ON h.room_code = r.code
         ORDER BY r.updated_at DESC
         LIMIT 10`,
      ),
      this.pool.query(
        `SELECT event_type, room_code, created_at FROM audit_log ORDER BY created_at DESC, id DESC LIMIT 12`,
      ),
    ]);

    const r = (result: { rows: unknown[] }) => (result.rows[0] ?? {}) as Record<string, unknown>;
    const num = (value: unknown) => Number(value ?? 0);
    const time = (value: unknown) => (value instanceof Date ? value.getTime() : new Date(String(value)).getTime());

    const roomsRow = r(roomsAgg);
    const handsRow = r(handsAgg);
    const actionsRow = r(actionsAgg);
    const auditRow = r(auditAgg);
    const playersRow = r(playersAgg);

    const byGame = new Map(emptyByGameStats().map((g) => [g.gameType, { ...g }]));
    const gameStat = (gameType: string) => {
      let stat = byGame.get(gameType);
      if (!stat) {
        stat = { gameType, rooms: 0, hands: 0, players: 0, potTotal: 0 };
        byGame.set(gameType, stat);
      }
      return stat;
    };
    for (const row of roomsByGame.rows as Array<Record<string, unknown>>) {
      gameStat(String(row.game_type ?? "holdem")).rooms = num(row.n);
    }
    for (const row of handsByGame.rows as Array<Record<string, unknown>>) {
      const stat = gameStat(String(row.game_type ?? "holdem"));
      stat.hands = num(row.n);
      stat.potTotal = num(row.pot);
    }
    for (const row of playersByGame.rows as Array<Record<string, unknown>>) {
      gameStat(String(row.game_type ?? "holdem")).players = num(row.n);
    }

    const roomsByDay = new Map<string, number>();
    for (const row of dailyRooms.rows as Array<Record<string, unknown>>) {
      if (row.day) roomsByDay.set(String(row.day), num(row.n));
    }
    const handsByDay = new Map<string, number>();
    for (const row of dailyHands.rows as Array<Record<string, unknown>>) {
      if (row.day) handsByDay.set(String(row.day), num(row.n));
    }

    return {
      totals: {
        rooms: num(roomsRow.total),
        handsPlayed: num(handsRow.total),
        actions: num(actionsRow.total),
        players: num(playersRow.total),
        auditEvents: num(auditRow.total),
        potTotal: num(handsRow.pot),
      },
      today: {
        rooms: num(roomsRow.today),
        hands: num(handsRow.today),
        actions: num(actionsRow.today),
        players: num(playersRow.today),
        potTotal: num(handsRow.today_pot),
      },
      byGame: normalizeByGame(byGame),
      daily: dates.map((date) => ({
        date,
        rooms: roomsByDay.get(date) ?? 0,
        hands: handsByDay.get(date) ?? 0,
      })),
      recentRooms: (recentRooms.rows as Array<Record<string, unknown>>).map((row) => ({
        code: String(row.code),
        gameType: String(row.game_type),
        status: String(row.status),
        players: num(row.players),
        hands: num(row.hands),
        createdAt: time(row.created_at),
        updatedAt: time(row.updated_at),
      })),
      recentEvents: (recentEvents.rows as Array<Record<string, unknown>>).map((row) => ({
        type: String(row.event_type),
        roomCode: row.room_code === null || row.room_code === undefined ? null : String(row.room_code),
        createdAt: time(row.created_at),
      })),
    };
  }

  async getLedger(roomCode: string): Promise<LedgerHand[]> {
    const hands = await this.pool.query(
      `SELECT id, hand_number, board_cards, pot_total, winners, game_type, game_details, completed_at
       FROM hands WHERE room_code = $1 AND completed_at IS NOT NULL
       ORDER BY hand_number ASC`,
      [roomCode],
    );
    if (hands.rows.length === 0) return [];
    const actions = await this.pool.query(
      `SELECT hand_id, sequence, player_id, action_type, amount, street, street_total, created_at
       FROM hand_actions WHERE room_code = $1 ORDER BY hand_id, sequence ASC`,
      [roomCode],
    );
    const byHand = new Map<string, PublicAction[]>();
    for (const row of actions.rows) {
      const list = byHand.get(row.hand_id) ?? [];
      list.push({
        seq: Number(row.sequence ?? 0),
        playerId: String(row.player_id ?? ""),
        type: row.action_type,
        amount: Number(row.amount ?? 0),
        streetTotal: Number(row.street_total ?? 0),
        street: row.street,
        timestamp: row.created_at ? new Date(row.created_at).getTime() : 0,
      });
      byHand.set(row.hand_id, list);
    }
    return hands.rows.map((row) => ({
      handId: row.id,
      roomCode,
      gameType: row.game_type,
      handNumber: row.hand_number,
      board: (row.board_cards ?? []) as Card[],
      potTotal: row.pot_total,
      winners: (row.winners ?? []) as WinnerShare[],
      game: (row.game_details ?? null) as Record<string, unknown> | null,
      completedAt: row.completed_at ? new Date(row.completed_at).getTime() : null,
      actions: byHand.get(row.id) ?? [],
    }));
  }

  async close(): Promise<void> {
    await this.pool.end().catch(() => undefined);
  }
}
