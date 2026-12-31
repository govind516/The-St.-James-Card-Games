import type { LedgerHand } from "@stj/shared";
import type { RoomRuntime } from "../room/types";
import type { AuditEvent } from "../audit";
import {
  adminDateRange,
  chipStackFor,
  emptyByGameStats,
  ledgerFromAnyState,
  normalizeByGame,
  roundIdOf,
  roundNumberFor,
  utcDayKey,
  type HandRepository,
  type RepositoryStats,
} from "./repository";

export class MemoryRepository implements HandRepository {
  readonly kind = "memory" as const;
  private readonly rooms = new Map<string, Record<string, unknown>>();
  private readonly players = new Map<string, Array<Record<string, unknown>>>();
  private readonly hands = new Map<string, Map<string, LedgerHand>>();
  private readonly audits: AuditEvent[] = [];

  async init(): Promise<void> {
    /* nothing to initialise */
  }

  async saveRoomSummary(room: RoomRuntime): Promise<void> {
    this.rooms.set(room.code, {
      code: room.code,
      gameType: room.gameType,
      game_type: room.gameType,
      hostId: room.hostId,
      status: room.status,
      settings: room.settings,
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
    });
  }

  async syncRoomPlayers(room: RoomRuntime): Promise<void> {
    const players: Array<Record<string, unknown>> = [];
    for (const seat of room.seats) {
      players.push({
        id: seat.id,
        roomCode: room.code,
        gameType: room.gameType,
        name: seat.name,
        seat: seat.seat,
        isHost: seat.isHost,
        chipStack: chipStackFor(room.poker, seat.id),
        isSpectator: false,
        joinedAt: seat.joinedAt,
      });
    }
    for (const spec of room.spectators) {
      players.push({
        id: spec.id,
        roomCode: room.code,
        gameType: room.gameType,
        name: spec.name,
        seat: null,
        isHost: false,
        chipStack: 0,
        isSpectator: true,
        joinedAt: spec.joinedAt,
      });
    }
    this.players.set(room.code, players);
  }

  async closeStaleRooms(cutoffMs: number): Promise<void> {
    for (const [code, room] of this.rooms) {
      if (String(room.status ?? "waiting") === "closed") continue;
      if (Number(room.updatedAt ?? 0) >= cutoffMs) continue;
      room.status = "closed";
      this.players.delete(code);
    }
  }

  async recordHandStart(room: RoomRuntime, state: unknown): Promise<void> {
    let byRoom = this.hands.get(room.code);
    if (!byRoom) {
      byRoom = new Map();
      this.hands.set(room.code, byRoom);
    }
    const handId = roundIdOf(room.code, state);
    byRoom.set(handId, {
      handId,
      roomCode: room.code,
      gameType: room.gameType,
      handNumber: roundNumberFor(room.code, state),
      board: [],
      potTotal: 0,
      winners: [],
      game: null,
      completedAt: null,
      actions: [],
    });
  }

  async recordHandComplete(room: RoomRuntime, state: unknown): Promise<void> {
    let byRoom = this.hands.get(room.code);
    if (!byRoom) {
      byRoom = new Map();
      this.hands.set(room.code, byRoom);
    }
    const ledger = ledgerFromAnyState(room.code, state);
    byRoom.set(ledger.handId, ledger);
  }

  async recordAudit(event: AuditEvent): Promise<void> {
    this.audits.push(event);
    if (this.audits.length > 10_000) this.audits.shift();
  }

  async getLedger(roomCode: string): Promise<LedgerHand[]> {
    const byRoom = this.hands.get(roomCode);
    if (!byRoom) return [];
    return Array.from(byRoom.values())
      .filter((h) => h.completedAt !== null)
      .sort((a, b) => a.handNumber - b.handNumber)
      .map((h) => structuredClone(h));
  }

  async getStats(input: { now: number; days?: number }): Promise<RepositoryStats> {
    const { dayStartMs, dailyStartMs, dates } = adminDateRange(input.now, input.days ?? 14);
    const byGame = new Map(emptyByGameStats().map((g) => [g.gameType, { ...g }]));
    const gameStat = (gameType: string) => {
      let stat = byGame.get(gameType);
      if (!stat) {
        stat = { gameType, rooms: 0, hands: 0, players: 0, potTotal: 0 };
        byGame.set(gameType, stat);
      }
      return stat;
    };

    const today = { rooms: 0, hands: 0, actions: 0, players: 0, potTotal: 0 };
    const dailyRooms = new Map<string, number>();
    const dailyHands = new Map<string, number>();

    for (const room of this.rooms.values()) {
      const gameType = String(room.gameType ?? room.game_type ?? "holdem");
      const createdAt = Number(room.createdAt ?? 0);
      gameStat(gameType).rooms += 1;
      if (createdAt >= dayStartMs) today.rooms += 1;
      if (createdAt >= dailyStartMs) {
        const day = utcDayKey(createdAt);
        dailyRooms.set(day, (dailyRooms.get(day) ?? 0) + 1);
      }
    }

    let handsPlayed = 0;
    let actions = 0;
    let potTotal = 0;
    for (const [roomCode, byRoom] of this.hands) {
      const room = this.rooms.get(roomCode);
      const roomGame = String(room?.gameType ?? room?.game_type ?? "holdem");
      for (const hand of byRoom.values()) {
        if (hand.completedAt === null) continue;
        handsPlayed += 1;
        actions += hand.actions.length;
        potTotal += hand.potTotal;
        const stat = gameStat(hand.gameType || roomGame);
        stat.hands += 1;
        stat.potTotal += hand.potTotal;
        if (hand.completedAt >= dayStartMs) {
          today.hands += 1;
          today.potTotal += hand.potTotal;
        }
        if (hand.completedAt >= dailyStartMs) {
          const day = utcDayKey(hand.completedAt);
          dailyHands.set(day, (dailyHands.get(day) ?? 0) + 1);
        }
        for (const action of hand.actions) {
          if (action.timestamp >= dayStartMs) today.actions += 1;
        }
      }
    }

    const allPlayers = new Set<string>();
    const todayPlayers = new Set<string>();
    const playersByGame = new Map<string, Set<string>>();
    for (const event of this.audits) {
      if (event.type !== "room_created" && event.type !== "room_joined") continue;
      const name = typeof event.data?.name === "string" ? event.data.name : "";
      if (!name) continue;
      allPlayers.add(name);
      if (event.ts >= dayStartMs) todayPlayers.add(name);
      const room = event.roomCode ? this.rooms.get(event.roomCode) : undefined;
      const gameType = String(
        room?.gameType ?? room?.game_type ?? event.data?.gameType ?? "holdem",
      );
      let names = playersByGame.get(gameType);
      if (!names) {
        names = new Set();
        playersByGame.set(gameType, names);
      }
      names.add(name);
    }
    for (const [gameType, names] of playersByGame) gameStat(gameType).players = names.size;

    const daily = dates.map((date) => ({
      date,
      rooms: dailyRooms.get(date) ?? 0,
      hands: dailyHands.get(date) ?? 0,
    }));

    const recentRooms = Array.from(this.rooms.values())
      .map((room) => {
        const code = String(room.code);
        const byRoom = this.hands.get(code);
        let hands = 0;
        if (byRoom) {
          for (const hand of byRoom.values()) if (hand.completedAt !== null) hands += 1;
        }
        const members = this.players.get(code);
        return {
          code,
          gameType: String(room.gameType ?? room.game_type ?? "holdem"),
          status: String(room.status ?? "waiting"),
          players: members ? members.filter((p) => !p.isSpectator).length : 0,
          hands,
          createdAt: Number(room.createdAt ?? 0),
          updatedAt: Number(room.updatedAt ?? 0),
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 10);

    const recentEvents = this.audits
      .slice(-12)
      .reverse()
      .map((event) => ({ type: event.type, roomCode: event.roomCode, createdAt: event.ts }));

    return {
      totals: {
        rooms: this.rooms.size,
        handsPlayed,
        actions,
        players: allPlayers.size,
        auditEvents: this.audits.length,
        potTotal,
      },
      today: { ...today, players: todayPlayers.size },
      byGame: normalizeByGame(byGame),
      daily,
      recentRooms,
      recentEvents,
    };
  }

  /** Test helper: inspect persisted summaries. */
  peekRoom(code: string): Record<string, unknown> | undefined {
    return this.rooms.get(code);
  }

  getAudits(): AuditEvent[] {
    return this.audits.slice();
  }

  async close(): Promise<void> {
    /* no connections */
  }
}
