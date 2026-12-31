import type {
  AdminDailyPoint,
  AdminGameStat,
  AdminRecentEvent,
  AdminRecentRoom,
  AdminTodayTotals,
  AdminTotals,
  GameType,
  LedgerHand,
  PublicAction,
  TableState,
  WinnerShare,
} from "@stj/shared";
import type { RoomRuntime } from "../room/types";
import type { AuditEvent } from "../audit";

export interface RepositoryStats {
  totals: AdminTotals;
  today: AdminTodayTotals;
  byGame: Omit<AdminGameStat, "liveRooms">[];
  daily: AdminDailyPoint[];
  recentRooms: AdminRecentRoom[];
  recentEvents: AdminRecentEvent[];
}

export interface HandRepository {
  readonly kind: "memory" | "postgres";
  init(): Promise<void>;
  saveRoomSummary(room: RoomRuntime): Promise<void>;
  syncRoomPlayers(room: RoomRuntime): Promise<void>;
  /** Mark room summaries older than the cutoff as permanently closed. */
  closeStaleRooms(cutoffMs: number): Promise<void>;
  /** `state` is the opaque authoritative game snapshot (poker table, UNO round, …). */
  recordHandStart(room: RoomRuntime, state: unknown): Promise<void>;
  recordHandComplete(room: RoomRuntime, state: unknown): Promise<void>;
  recordAudit(event: AuditEvent): Promise<void>;
  getLedger(roomCode: string): Promise<LedgerHand[]>;
  /** Aggregate totals for the steward's dashboard (all-time + UTC-day + daily series). */
  getStats(input: { now: number; days?: number }): Promise<RepositoryStats>;
  close(): Promise<void>;
}

export const DASHBOARD_GAME_ORDER = ["holdem", "uno", "rummy", "teen-patti", "callbreak"] as const;

/** Every supported game starts at zero so the dashboard always has a stable shape. */
export function emptyByGameStats(): Omit<AdminGameStat, "liveRooms">[] {
  return DASHBOARD_GAME_ORDER.map((gameType) => ({ gameType, rooms: 0, hands: 0, players: 0, potTotal: 0 }));
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * UTC boundaries for the dashboard: `dayStartMs` is today 00:00 UTC; `dates`
 * lists the last `days` UTC dates ending today. Using UTC keeps the numbers
 * consistent with PostgreSQL `to_timestamp(...)` persistence and independent
 * of the host's local timezone.
 */
export function adminDateRange(now: number, days = 14): { dayStartMs: number; dailyStartMs: number; dates: string[] } {
  const span = Math.max(1, Math.floor(days));
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  const dayStartMs = dayStart.getTime();
  const dates: string[] = [];
  for (let i = span - 1; i >= 0; i--) {
    dates.push(new Date(dayStartMs - i * DAY_MS).toISOString().slice(0, 10));
  }
  return { dayStartMs, dailyStartMs: dayStartMs - (span - 1) * DAY_MS, dates };
}

export function utcDayKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

/** Add unknown game types (future games) after the known five without dropping rows. */
export function normalizeByGame(rows: Map<string, Omit<AdminGameStat, "liveRooms">>): Omit<AdminGameStat, "liveRooms">[] {
  const ordered = emptyByGameStats();
  const seen = new Set(ordered.map((g) => g.gameType));
  for (const gameType of DASHBOARD_GAME_ORDER) {
    const merged = rows.get(gameType);
    const target = ordered.find((g) => g.gameType === gameType)!;
    if (merged) Object.assign(target, merged);
  }
  for (const [gameType, stat] of rows) {
    if (!seen.has(gameType)) ordered.push({ ...stat, gameType });
  }
  return ordered;
}

export function toPublicActions(state: TableState): PublicAction[] {
  return state.actions.map((a) => ({
    seq: a.seq,
    playerId: a.playerId,
    type: a.type,
    amount: a.amount,
    streetTotal: a.streetTotal,
    street: a.street,
    timestamp: a.timestamp,
  }));
}

const pick = (value: Record<string, any>, keys: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(keys.filter((key) => value[key] !== undefined).map((key) => [key, value[key]]));

function publicPokerShowdown(value: any): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return {
    handId: value.handId,
    handNumber: value.handNumber,
    board: Array.isArray(value.board) ? value.board.map((c: any) => pick(c, ["rank", "suit"])) : [],
    winners: Array.isArray(value.winners) ? value.winners.map((w: any) => pick(w, ["playerId", "amount"])) : [],
    totalPot: value.totalPot,
    pots: Array.isArray(value.pots) ? value.pots.map((p: any) => pick(p, ["amount", "eligiblePlayerIds", "contributions"])) : [],
    players: Array.isArray(value.players) ? value.players.map((p: any) => pick(p, ["playerId", "handName", "handDescription", "won"])) : [],
  };
}

export function ledgerFromState(roomCode: string, state: TableState): LedgerHand {
  const winners: WinnerShare[] = state.winners.map((w) => ({ ...w }));
  const game = {
    gameType: "holdem",
    handId: state.handId ?? `${roomCode}-H${state.handNumber}`,
    handNumber: state.handNumber,
    board: state.board.map((c) => ({ ...c })),
    pots: state.pots.map((p) => pick(p as unknown as Record<string, any>, ["amount", "eligiblePlayerIds", "contributions"])),
    showdown: publicPokerShowdown(state.showdown),
    actions: toPublicActions(state),
  };
  return {
    handId: state.handId ?? `${roomCode}-H${state.handNumber}`,
    roomCode,
    gameType: "holdem",
    handNumber: state.handNumber,
    board: state.board.map((c) => ({ ...c })),
    potTotal: state.pot,
    winners,
    game,
    completedAt: state.completedAt,
    actions: toPublicActions(state),
  };
}

/** Extract the round id from any game's persisted snapshot. */
export function roundIdOf(roomCode: string, state: unknown): string {
  const s = (state ?? {}) as Record<string, unknown>;
  if (typeof s.handId === "string" && s.handId) return s.handId;
  if (typeof s.roundId === "string" && s.roundId) return s.roundId;
  if (typeof s.dealId === "string" && s.dealId) return s.dealId;
  const n = typeof s.handNumber === "number" ? s.handNumber : typeof s.roundNumber === "number" ? s.roundNumber : 0;
  return `${roomCode}-R${String(n).padStart(4, "0")}`;
}

export function roundNumberFor(roomCode: string, state: unknown): number {
  const s = (state ?? {}) as Record<string, unknown>;
  if (typeof s.handNumber === "number") return s.handNumber;
  if (typeof s.roundNumber === "number") return s.roundNumber;
  if (typeof s.dealNumber === "number") return s.dealNumber;
  const match = roundIdOf(roomCode, state).match(/^.*-H(\d+)$/);
  return match ? Number(match[1]) : 0;
}

function isPokerState(state: unknown): state is TableState {
  const s = state as TableState | null;
  return Boolean(s && typeof s === "object" && s.gameType === "holdem" && Array.isArray(s.board) && Array.isArray(s.pots));
}

/** Chip stack for the room_players summary (0 for games without chips). */
export function chipStackFor(state: unknown, playerId: string): number {
  const s = state as { players?: Array<{ id: string; chips?: number; score?: number }> } | null;
  const p = s?.players?.find((x) => x.id === playerId);
  return typeof p?.chips === "number" ? p.chips : 0;
}

export function ledgerFromAnyState(roomCode: string, state: unknown): LedgerHand {
  if (isPokerState(state)) return ledgerFromState(roomCode, state);
  const s = (state ?? {}) as Record<string, any>;
  const gameType = s.gameType as GameType;
  const result = s.roundResult ?? null;
  let winners: WinnerShare[] = Array.isArray(result?.winners)
    ? result.winners.map((w: WinnerShare) => ({ playerId: w.playerId, amount: w.amount ?? 0 }))
    : result?.winnerId
      ? [{ playerId: result.winnerId, amount: result.pointsAwarded ?? 0 }]
      : Array.isArray(result?.dealWinnerIds)
        ? result.dealWinnerIds.map((playerId: string) => ({ playerId, amount: 0 }))
        : Array.isArray(s.winners)
          ? s.winners.map((w: WinnerShare) => ({ ...w }))
          : [];
  if (gameType === "rummy" && typeof s.winnerId === "string") {
    winners = [{ playerId: s.winnerId, amount: 0 }];
  }
  if (gameType === "callbreak" && result) {
    const scoreByPlayer: Record<string, number> = result.dealScores ?? {};
    winners = (Array.isArray(result.dealWinnerIds) ? result.dealWinnerIds : []).map((playerId: string) => ({
      playerId,
      amount: Number(scoreByPlayer[playerId] ?? ((result.dealScoresTenths?.[playerId] ?? 0) / 10)),
    }));
  }
  const actions: PublicAction[] = Array.isArray(s.actions)
    ? s.actions.map((a: Record<string, any>) => ({
        seq: Number(a.seq ?? 0),
        playerId: String(a.playerId ?? ""),
        type: String(a.type ?? "action") as PublicAction["type"],
        amount: Number(a.amount ?? 0),
        streetTotal: Number(a.streetTotal ?? 0),
        street: (a.street ?? a.color ?? null) as PublicAction["street"],
        timestamp: Number(a.timestamp ?? 0),
      }))
    : [];
  return {
    handId: roundIdOf(roomCode, state),
    roomCode,
    gameType,
    handNumber: roundNumberFor(roomCode, state),
    board: [],
    potTotal: typeof result?.totalPot === "number" ? result.totalPot : (result?.pointsAwarded ?? 0),
    winners,
    game: gameType === "rummy"
      ? {
          gameType,
          roundId: s.roundId ?? null,
          roundNumber: s.roundNumber ?? 0,
          variant: s.variant,
          phase: s.phase,
          winnerId: s.winnerId ?? null,
          actionTypes: (Array.isArray(s.actions) ? s.actions : []).map((a: Record<string, unknown>) => ({ seq: a.seq, playerId: a.playerId, type: a.type, timestamp: a.timestamp })),
        }
      : gameType === "callbreak"
        ? { gameType, ...pick(result ?? {}, ["dealId", "dealNumber", "matchNumber", "matchDeal", "dealsTotal", "bids", "tricks", "dealScores", "dealScoresTenths", "scores", "scoresTenths", "dealWinnerIds", "leadersIds", "matchComplete", "matchWinnerIds", "forfeitedIds", "completedAt"]) }
        : gameType === "teen-patti"
          ? {
              gameType,
              ...pick(result ?? {}, ["handId", "handNumber", "totalPot", "reason", "showdown", "tie", "completedAt"]),
              winners: Array.isArray(result?.winners) ? result.winners.map((w: any) => pick(w, ["playerId", "name", "amount", "handName"])) : [],
              showdown: s.showdown ? { tie: s.showdown.tie, winners: Array.isArray(s.showdown.winners) ? s.showdown.winners.map((w: any) => pick(w, ["playerId", "amount"])) : [] } : null,
            }
          : gameType === "uno"
            ? { gameType, ...pick(result ?? {}, ["roundId", "roundNumber", "winnerId", "winnerName", "pointsAwarded", "scores", "matchWinnerId", "matchComplete", "autoNextRound", "reason", "completedAt"]) }
            : { gameType },
    completedAt: typeof result?.completedAt === "number" ? result.completedAt : typeof s.completedAt === "number" ? s.completedAt : null,
    actions,
  };
}
