import {
  IllegalActionError,
  LIMITS,
  SettingsError,
  validateNickname,
  type Ack,
  type AnyRoomSettings,
  type ChatKind,
  type ChatMessage,
  type GameRoomContext,
  type GameType,
  type LedgerHand,
  type PokerPublicState,
  type RummyPublicState,
  type RummyCard,
  type RummyState,
  type TeenPattiPublicState,
  type CallbreakPublicState,
  type RoomLookupResult,
  type RoomView,
  type UnoPublicState,
} from "@stj/shared";
import type { AuditLogger } from "../audit";
import type { ServerConfig } from "../config";
import type { HandRepository } from "../db/repository";
import type { GameAdapter, GameEvent } from "../game/adapter";
import type { StateStore } from "../infra/stateStore";
import { logger as rootLogger } from "../logger";
import {
  generateId,
  generateRoomCode,
  generateToken,
  isCurrentToken,
  isValidRoomCode,
  normalizeRoomCode,
} from "./codes";
import type {
  CreateRoomOutcome,
  JoinRoomOutcome,
  RoomEvent,
  RoomRuntime,
  RoomSeat,
  RoomSpectator,
} from "./types";

export class RoomError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "RoomError";
    this.code = code;
  }
}

export interface RoomServiceHooks {
  /** Called whenever a room's public state changed (locally or on another instance). */
  onRoomUpdated?: (code: string) => void | Promise<void>;
  /** Called after a player was kicked, so their sockets can be told and detached. */
  onKicked?: (code: string, playerId: string) => void | Promise<void>;
}

export interface RoomServiceTimers {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface RoomServiceOptions {
  store: StateStore;
  repo: HandRepository;
  audit: AuditLogger;
  /** Legacy single-game wiring (hold'em); equivalent to `adapters: { holdem: adapter }`. */
  adapter?: GameAdapter;
  /** All game implementations available to this service, keyed by `GameType`. */
  adapters?: Partial<Record<GameType, GameAdapter>>;
  config: Pick<ServerConfig, "reconnectGraceMs" | "handDelayMs" | "roomTtlMs" | "deadlineTickMs">;
  clock?: () => number;
  /** Injected so tests can drive the deadline scheduler deterministically. */
  timers?: RoomServiceTimers;
  instanceId?: string;
  /** Available only when the server explicitly starts in test mode. */
  testRummyDealEnabled?: boolean;
  hooks?: RoomServiceHooks;
  /** Injected only so tests can silence/replace the logger. */
  log?: Pick<typeof rootLogger, "info" | "warn" | "error" | "debug">;
}

const defaultTimers: RoomServiceTimers = {
  setTimeout(callback, delayMs) {
    const handle = setTimeout(callback, delayMs);
    handle.unref?.();
    return handle;
  },
  clearTimeout(handle) {
    clearTimeout(handle as NodeJS.Timeout);
  },
};

/** Upper bound for exponential retry backoff after Redis/lock failures. */
const MAX_RETRY_DELAY_MS = 15_000;

type Member = { kind: "seat"; seat: RoomSeat } | { kind: "spectator"; spectator: RoomSpectator };

const SYSTEM_NAME = "St. James";
const DEALER_NAME = "Dealer";
const MAX_CHAT_HISTORY = 200;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Game-agnostic room/lobby service: room codes, seating, host controls,
 * reconnect grace, chat, per-room locks and deadline sweeping. Everything
 * game-specific is behind a registered `GameAdapter` looked up from
 * `room.gameType`, so every game shares the same lobby machinery.
 */
export class RoomService {
  readonly store: StateStore;
  readonly repo: HandRepository;
  readonly audit: AuditLogger;
  readonly instanceId: string;
  readonly clock: () => number;
  hooks: RoomServiceHooks;

  private readonly adapters: Partial<Record<GameType, GameAdapter>>;
  private readonly reconnectGraceMs: number;
  private readonly roomTtlMs: number;
  private readonly deadlineTickMs: number;
  private readonly timers: RoomServiceTimers;
  private readonly log: Pick<typeof rootLogger, "info" | "warn" | "error" | "debug">;
  private readonly testRummyDealEnabled: boolean;

  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly socketIndex = new Map<string, { code: string; playerId: string }>();
  private readonly playerSockets = new Map<string, Set<string>>();

  /** Deadline schedule (epoch ms) per locally known room; empty means no timers. */
  private readonly schedules = new Map<string, number>();
  private readonly scheduleFailures = new Map<string, number>();
  private scheduleTimer: unknown | null = null;
  private scanRetryAt: number | null = null;
  private scanFailures = 0;
  private pumping = false;
  private started = false;
  private closed = false;

  constructor(options: RoomServiceOptions) {
    this.store = options.store;
    this.repo = options.repo;
    this.audit = options.audit;
    this.adapters = { ...(options.adapters ?? {}) };
    if (options.adapter) this.adapters[options.adapter.gameType] = options.adapter;
    if (!Object.values(this.adapters).some(Boolean)) {
      throw new Error("RoomService requires at least one game adapter");
    }
    this.clock = options.clock ?? (() => Date.now());
    this.instanceId = options.instanceId ?? generateId("srv");
    this.hooks = options.hooks ?? {};
    this.reconnectGraceMs = options.config.reconnectGraceMs;
    this.roomTtlMs = options.config.roomTtlMs;
    this.deadlineTickMs = options.config.deadlineTickMs;
    this.timers = options.timers ?? defaultTimers;
    this.log = options.log ?? rootLogger;
    this.testRummyDealEnabled = options.testRummyDealEnabled === true;
  }

  /** Subscribe to cross-instance room events, recover deadlines, and arm the deadline timer. */
  async start(): Promise<void> {
    if (this.started || this.closed) return;
    await this.store.subscribe((event) => this.handleRoomEvent(event));
    this.started = true;
    await this.scanRooms(this.clock());
    this.armTimer();
  }

  async stop(): Promise<void> {
    this.closed = true;
    if (this.scheduleTimer !== null) {
      this.timers.clearTimeout(this.scheduleTimer);
      this.scheduleTimer = null;
    }
  }

  /** Primary game type for health output / legacy single-game callers. */
  get gameType(): GameType {
    if (this.adapters.holdem) return "holdem";
    const first = Object.keys(this.adapters)[0];
    return (first as GameType | undefined) ?? "holdem";
  }

  supportedGameTypes(): GameType[] {
    return Object.keys(this.adapters) as GameType[];
  }

  private adapterFor(gameType: GameType): GameAdapter {
    const adapter = Object.hasOwn(this.adapters, gameType) ? this.adapters[gameType] : undefined;
    if (!adapter) throw new RoomError("UNSUPPORTED_GAME", `Game "${gameType}" is not available on this server.`);
    return adapter;
  }

  private ctx(room: RoomRuntime): GameRoomContext<any> {
    return room as unknown as GameRoomContext<any>;
  }

  private syncGame(room: RoomRuntime, adapter: GameAdapter): void {
    const ctx = this.ctx(room);
    const current = room.poker ?? adapter.createInitial(ctx);
    room.poker = adapter.sync(ctx, current);
  }

  /* ------------------------------------------------------------------ */
  /* Public commands                                                     */
  /* ------------------------------------------------------------------ */

  async createRoom(input: {
    name?: unknown;
    gameType?: unknown;
    settings?: unknown;
  }): Promise<CreateRoomOutcome> {
    const name = this.requireName(input?.name);
    const requestedGameType: unknown =
      input?.gameType === undefined || input?.gameType === null || input?.gameType === ""
        ? "holdem"
        : input.gameType;
    if (typeof requestedGameType !== "string") throw new RoomError("UNSUPPORTED_GAME", "Choose an available game.");
    const gameType = requestedGameType as GameType;
    const adapter = this.adapterFor(gameType);
    let settings: AnyRoomSettings;
    try {
      settings = adapter.validateSettings(input?.settings ?? undefined) as AnyRoomSettings;
    } catch (err) {
      throw this.fromSettingsError(err);
    }
    const now = this.clock();
    for (let attempt = 0; attempt < 25; attempt++) {
      const code = generateRoomCode();
      const lockKey = `room:${code}`;
      const lockToken = generateToken();
      const locked = await this.store.acquireLock(lockKey, 5000, lockToken);
      if (!locked) continue;
      try {
        const existing = await this.store.getRoom(code);
        if (existing) continue;
        const playerId = generateId("p");
        const playerToken = generateToken();
        const room: RoomRuntime = {
          code,
          gameType,
          hostId: playerId,
          status: "waiting",
          settings,
          createdAt: now,
          updatedAt: now,
          version: 0,
          seats: [
            {
              id: playerId,
              name,
              seat: 0,
              token: playerToken,
              isHost: true,
              connected: true,
              sittingOut: false,
              joinedAt: now,
              disconnectedAt: null,
              graceUntil: null,
              socketId: null,
            },
          ],
          spectators: [],
          chat: [],
          poker: null,
          nextHandAt: null,
          pendingRemovals: [],
          lastFinalizedHandId: null,
          lastActivityAt: now,
          closed: false,
        };
        this.syncGame(room, adapter);
        this.pushChat(room, {
          text: `Room ${code} opened. Share the code to invite players.`,
          kind: "system",
          timestamp: now,
        });
        this.audit.log({
          roomCode: code,
          handId: null,
          playerId,
          type: "room_created",
          ts: now,
          data: { name, settings, gameType },
        });
        await this.persistRoom(room, { lobby: true, broadcast: false });
        return { room, playerId, token: playerToken };
      } finally {
        await this.store.releaseLock(lockKey, lockToken).catch(() => undefined);
      }
    }
    throw new RoomError("ROOM_CODE_EXHAUSTED", "Could not allocate a room code — please try again.");
  }

  /** Resolve a room code to its game type so joiners land on the right table. */
  async lookupRoom(codeRaw: unknown): Promise<RoomLookupResult> {
    const code = normalizeRoomCode(codeRaw);
    if (!isValidRoomCode(code)) throw new RoomError("ROOM_NOT_FOUND", "Enter a valid 6-character room code.");
    const room = await this.store.getRoom(code);
    if (!room || room.closed) throw new RoomError("ROOM_NOT_FOUND", "That room does not exist or has expired.");
    return { code: room.code, gameType: room.gameType, status: room.status };
  }

  async joinRoom(input: { code?: unknown; name?: unknown }): Promise<JoinRoomOutcome> {
    const code = normalizeRoomCode(input?.code);
    if (!isValidRoomCode(code)) throw new RoomError("ROOM_NOT_FOUND", "Enter a valid 6-character room code.");
    const name = this.requireName(input?.name);
    return this.withRoom(code, async (room) => {
      if (this.nameTaken(room, name)) {
        throw new RoomError("NAME_TAKEN", `"${name}" is already in this room — pick another nickname.`);
      }
      const adapter = this.adapterFor(room.gameType);
      const now = this.clock();
      const playerId = generateId("p");
      const token = generateToken();
      const active = adapter.isRoundActive(room.poker);
      let seatNo = active ? null : this.nextFreeSeat(room);
      if (!active && seatNo === null && this.reclaimExpiredSeat(room, name, adapter, now)) seatNo = this.nextFreeSeat(room);
      let spectator = false;
      if (seatNo !== null) {
        room.seats.push({
          id: playerId,
          name,
          seat: seatNo,
          token,
          isHost: false,
          connected: true,
          sittingOut: false,
          joinedAt: now,
          disconnectedAt: null,
          graceUntil: null,
          socketId: null,
        });
        this.pushChat(room, { text: `${name} takes seat ${seatNo + 1}.`, kind: "system", timestamp: now });
      } else {
        spectator = true;
        room.spectators.push({
          id: playerId,
          name,
          token,
          joinedAt: now,
          connected: true,
          disconnectedAt: null,
          graceUntil: null,
          socketId: null,
        });
        this.pushChat(room, {
          text: active
            ? `${name} is watching this round and will be seated at the next available seat.`
            : `${name} is on the waiting list for the next open seat.`,
          kind: "system",
          timestamp: now,
        });
      }
      this.audit.log({
        roomCode: room.code,
        handId: null,
        playerId,
        type: "room_joined",
        ts: now,
        data: { name, spectator, seat: seatNo, gameType: room.gameType },
      });
      this.syncGame(room, adapter);
      await this.persistRoom(room, { lobby: true });
      return { room, playerId, token, spectator };
    });
  }

  async resumeRoom(input: {
    code?: unknown;
    playerToken?: unknown;
  }): Promise<{ room: RoomRuntime; playerId: string; spectator: boolean; wasDisconnected: boolean }> {
    const code = normalizeRoomCode(input?.code);
    const token = typeof input?.playerToken === "string" ? input.playerToken : "";
    if (!isValidRoomCode(code)) throw new RoomError("ROOM_NOT_FOUND", "That room code is not valid.");
    if (!token) throw new RoomError("INVALID_TOKEN", "Missing seat token.");
    if (!isCurrentToken(token)) throw new RoomError("INVALID_TOKEN", "That seat is no longer available in this room.");
    return this.withRoom(code, async (room) => {
      const member = this.findMemberByToken(room, token);
      if (!member) throw new RoomError("INVALID_TOKEN", "That seat is no longer available in this room.");
      const adapter = this.adapterFor(room.gameType);
      const now = this.clock();
      const record = member.kind === "seat" ? member.seat : member.spectator;
      const wasDisconnected = !record.connected;
      record.connected = true;
      record.disconnectedAt = null;
      record.graceUntil = null;
      if (member.kind === "seat") {
        member.seat.sittingOut = false;
        if (room.poker) room.poker = adapter.setConnected(room.poker, record.id, true);
        if (wasDisconnected) {
          this.pushChat(room, { text: `${member.seat.name} is back at the table.`, kind: "system", timestamp: now });
        }
      }
      const resumeRoundId = room.poker ? adapter.getRoundId(room.poker) : null;
      this.promoteSpectators(room, now);
      this.syncGame(room, adapter);
      this.audit.log({
        roomCode: room.code,
        handId: resumeRoundId,
        playerId: record.id,
        type: "room_resumed",
        ts: now,
        data: { name: record.name, wasDisconnected, gameType: room.gameType },
      });
      await this.persistRoom(room, { lobby: wasDisconnected });
      const stillSeated = room.seats.some((s) => s.id === record.id);
      return { room, playerId: record.id, spectator: !stillSeated, wasDisconnected };
    });
  }

  async updateSettings(input: {
    code?: unknown;
    playerId: string;
    settings?: unknown;
  }): Promise<RoomRuntime> {
    const code = normalizeRoomCode(input?.code);
    return this.withRoom(code, async (room) => {
      this.requireHost(room, input.playerId);
      const adapter = this.adapterFor(room.gameType);
      const game = this.game(room);
      if (adapter.isRoundActive(game) || room.status !== "waiting" || adapter.getRoundNumber(game) > 0) {
        throw new RoomError("SETTINGS_LOCKED", "Settings can only be changed before the first hand is dealt.");
      }
      let next: AnyRoomSettings;
      try {
        next = adapter.validateSettings(input?.settings, room.settings) as AnyRoomSettings;
      } catch (err) {
        throw this.fromSettingsError(err);
      }
      if (next.maxPlayers < room.seats.length) {
        throw new RoomError(
          "INVALID_SETTINGS",
          `Capacity cannot be lower than the ${room.seats.length} seated player${room.seats.length === 1 ? "" : "s"}.`,
        );
      }
      const now = this.clock();
      room.settings = next;
      this.syncGame(room, adapter);
      this.promoteSpectators(room, now);
      this.syncGame(room, adapter);
      this.pushChat(room, {
        text: this.describeSettings(room.gameType, next),
        kind: "system",
        timestamp: now,
      });
      this.audit.log({
        roomCode: room.code,
        handId: null,
        playerId: input.playerId,
        type: "settings_updated",
        ts: now,
        data: { settings: next, gameType: room.gameType },
      });
      await this.persistRoom(room, { lobby: true });
      return room;
    });
  }

  async kick(input: { code?: unknown; playerId: string; targetId?: unknown }): Promise<{ closed: boolean; targetId: string; room: RoomRuntime | null }> {
    const code = normalizeRoomCode(input?.code);
    const targetId = typeof input.targetId === "string" ? input.targetId : "";
    return this.withRoom(code, async (room) => {
      this.requireHost(room, input.playerId);
      if (targetId === room.hostId) {
        throw new RoomError("CANNOT_KICK_HOST", "The host cannot remove themselves — leave the room instead.");
      }
      const adapter = this.adapterFor(room.gameType);
      if (adapter.isRoundActive(room.poker)) {
        throw new RoomError("GAME_IN_PROGRESS", "Players can only be removed between rounds.");
      }
      const now = this.clock();
      const { closed } = await this.removeMember(room, targetId, "kicked", input.playerId, now);
      if (closed) return { closed: true, targetId, room: null };
      await Promise.resolve(this.hooks.onKicked?.(room.code, targetId)).catch(() => undefined);
      await this.persistRoom(room, { lobby: true });
      return { closed: false, targetId, room };
    });
  }

  async leave(input: { code?: unknown; playerId: string }): Promise<{ closed: boolean }> {
    const code = normalizeRoomCode(input?.code);
    return this.withRoom(code, async (room) => {
      const now = this.clock();
      const { closed } = await this.removeMember(room, input.playerId, "left", input.playerId, now);
      if (closed) return { closed: true };
      await this.persistRoom(room, { lobby: true });
      return { closed: false };
    });
  }

  async sendChat(input: { code?: unknown; playerId: string; text?: unknown }): Promise<ChatMessage> {
    const code = normalizeRoomCode(input?.code);
    return this.withRoom(code, async (room) => {
      const member = this.findMember(room, input.playerId);
      if (!member) throw new RoomError("NOT_IN_ROOM", "You are not a member of this room.");
      const raw = typeof input.text === "string" ? input.text : "";
      if (raw.length > LIMITS.maxChatLength) {
        throw new RoomError("INVALID_MESSAGE", `Messages are limited to ${LIMITS.maxChatLength} characters.`);
      }
      const text = raw
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (!text) throw new RoomError("INVALID_MESSAGE", "Message cannot be empty.");
      const name = member.kind === "seat" ? member.seat.name : member.spectator.name;
      const now = this.clock();
      const message = this.pushChat(room, { playerId: input.playerId, name, text, kind: "chat", timestamp: now });
      this.audit.log({
        roomCode: room.code,
        handId: null,
        playerId: input.playerId,
        type: "chat",
        ts: now,
        data: { text },
      });
      await this.persistRoom(room);
      return message;
    });
  }

  /** Host presses "Deal" / "Start game". */
  async startGame(input: { code?: unknown; playerId: string }): Promise<{ room: RoomRuntime }> {
    const code = normalizeRoomCode(input?.code);
    return this.withRoom(code, async (room) => {
      this.requireHost(room, input.playerId);
      const adapter = this.adapterFor(room.gameType);
      if (adapter.isRoundActive(room.poker)) {
        throw new RoomError("ALREADY_RUNNING", "A hand is already in progress.");
      }
      const now = this.clock();
      const outcome = await this.dealNextHand(room, now);
      if (!outcome.started) {
        throw new RoomError("NOT_ENOUGH_PLAYERS", outcome.reason ?? "At least two connected players are needed.");
      }
      await this.persistRoom(room, { lobby: true });
      return { room };
    });
  }

  /** Test-only fixture: arrange the host's cards so a browser can declare a known winner. */
  async arrangeKnownRummyWinnerForTest(codeValue: string): Promise<{ drawCard: RummyCard; winnerId: string }> {
    if (!this.testRummyDealEnabled) throw new RoomError("TEST_HOOK_DISABLED", "Rummy test deals are disabled.");
    const code = normalizeRoomCode(codeValue);
    return this.withRoom(code, async (room) => {
      if (room.gameType !== "rummy" || !room.poker || (room.poker as RummyState).phase !== "DRAW") {
        throw new RoomError("TEST_HOOK_INVALID_STATE", "Start a Rummy round before arranging its test deal.");
      }
      const state = room.poker as RummyState;
      const winner = state.players.find((player) => player.id === room.hostId);
      if (!winner) throw new RoomError("TEST_HOOK_INVALID_STATE", "The Rummy host has no seat.");
      const handSize = state.variant === "indian" ? 13 : 7;
      const requested = state.variant === "indian"
        ? [["c", "2"], ["c", "3"], ["c", "4"], ["d", "5"], ["d", "6"], ["d", "7"], ["c", "9"], ["d", "9"], ["h", "9"], ["s", "9"], ["s", "T"], ["s", "J"], ["s", "Q"]]
        : [["c", "2"], ["c", "3"], ["c", "4"], ["c", "7"], ["d", "7"], ["h", "7"], ["s", "7"]];
      const used = new Set<string>();
      const winningHand: RummyCard[] = requested.map(([suit, rank]) => {
        const found = state.deckOrder.find((card) => card.suit === suit && card.rank === rank && !used.has(card.id));
        if (!found) throw new RoomError("TEST_HOOK_INVALID_STATE", "Could not build the known Rummy winning hand.");
        used.add(found.id);
        return { ...found };
      });
      if (winningHand.length !== handSize) throw new RoomError("TEST_HOOK_INVALID_STATE", "The known Rummy hand has the wrong size.");
      const selected = new Set(winningHand.map((card) => card.id));
      const pool = state.deckOrder.filter((card) => !selected.has(card.id));
      // Ace of hearts is absent from both hands and has no matching rank or
      // adjacent hearts in either fixture, so the other 13 cards cannot win.
      const drawIndex = pool.findIndex((card) => card.suit === "h" && card.rank === "A");
      const drawCard = drawIndex >= 0 ? pool.splice(drawIndex, 1)[0] : undefined;
      const topDiscard = pool.pop();
      if (!drawCard || !topDiscard) throw new RoomError("TEST_HOOK_INVALID_STATE", "The Rummy deck is incomplete.");
      let cursor = 0;
      for (const player of state.players) {
        if (player.id === winner.id) player.hand = winningHand.map((card) => ({ ...card }));
        else {
          player.hand = pool.slice(cursor, cursor + handSize).map((card) => ({ ...card }));
          cursor += handSize;
        }
        player.forfeited = false;
      }
      state.deck = pool.slice(cursor).map((card) => ({ ...card }));
      state.deck.push({ ...drawCard });
      state.discard = [{ ...topDiscard }];
      state.actingPlayerId = winner.id;
      state.phase = "DRAW";
      state.actionDeadline = this.clock() + state.settings.turnSeconds * 1000;
      state.discardDrawnCardId = null;
      state.winnerId = null;
      state.lastAction = null;
      state.actions = [];
      room.poker = state;
      await this.persistRoom(room);
      return { drawCard: { ...drawCard }, winnerId: winner.id };
    });
  }

  /** A seated player submits a game action. Everything is re-validated by the engine. */
  async submitAction(input: { code?: unknown; playerId: string; action?: unknown }): Promise<RoomRuntime> {
    const code = normalizeRoomCode(input?.code);
    return this.withRoom(code, async (room) => {
      const now = this.clock();
      const adapter = this.adapterFor(room.gameType);
      const game = this.game(room);
      const seat = room.seats.find((s) => s.id === input.playerId);
      if (!seat) {
        throw new RoomError("NOT_SEATED", "You are watching this round — you will be seated at the next round.");
      }
      const raw = (input.action && typeof input.action === "object" ? input.action : {}) as Record<string, unknown>;
      const actionForAudit = compactAction(raw);
      const roundIdBefore = adapter.getRoundId(game);
      if (!adapter.isRoundActive(game)) {
        this.audit.log({
          roomCode: room.code,
          handId: roundIdBefore,
          playerId: seat.id,
          type: "action_rejected",
          ts: now,
          data: { action: actionForAudit, code: "NO_ACTIVE_HAND", message: "No hand is in progress" },
        });
        throw new RoomError("NO_ACTIVE_HAND", "There is no hand in progress.");
      }
      let next: unknown;
      try {
        next = adapter.applyAction(game, seat.id, input.action, now);
      } catch (err) {
        const codeStr = err instanceof IllegalActionError ? err.code : "INVALID_ACTION";
        const message = err instanceof Error ? err.message : "Illegal action";
        this.audit.log({
          roomCode: room.code,
          handId: roundIdBefore,
          playerId: seat.id,
          type: "action_rejected",
          ts: now,
          data: { action: actionForAudit, code: codeStr, message },
        });
        if (err instanceof IllegalActionError) throw new RoomError(err.code, err.message);
        this.log.warn("unexpected action error", { room: room.code, error: String(err) });
        throw new RoomError(codeStr, message);
      }
      room.poker = next;
      const applied = this.game(room);
      this.pushEvents(room, adapter.describeProgress(game, applied), now);
      this.audit.log({
        roomCode: room.code,
        handId: adapter.getRoundId(applied) ?? roundIdBefore,
        playerId: seat.id,
        type: "action",
        ts: now,
        data: {
          accepted: true,
          gameType: room.gameType,
          handNumber: adapter.getRoundNumber(applied),
          action: actionForAudit,
          record: adapter.getLastActionRecord(applied),
        },
      });
      await this.settleCompletedHand(room, now);
      await this.persistRoom(room, { summary: true });
      return room;
    });
  }

  /** Attach a live socket to a member; returns a previous socket that should be replaced. */
  async attachSocket(code: string, playerId: string, socketId: string): Promise<{ replacedSocketId: string | null }> {
    const key = `${code}:${playerId}`;
    const sockets = this.playerSockets.get(key) ?? new Set<string>();
    let replaced: string | null = null;
    for (const existing of sockets) {
      if (existing !== socketId) {
        replaced = existing;
        break;
      }
    }
    sockets.add(socketId);
    this.playerSockets.set(key, sockets);
    this.socketIndex.set(socketId, { code, playerId });
    return { replacedSocketId: replaced };
  }

  /** Drop a socket's mapping without starting reconnect grace (leave / kick / replaced). */
  releaseSocket(socketId: string): void {
    const loc = this.socketIndex.get(socketId);
    if (!loc) return;
    this.socketIndex.delete(socketId);
    const key = `${loc.code}:${loc.playerId}`;
    const sockets = this.playerSockets.get(key);
    sockets?.delete(socketId);
    if (sockets && sockets.size === 0) this.playerSockets.delete(key);
  }

  /** Socket disconnected: after the last socket for a member closes, start grace. */
  async detachSocket(socketId: string): Promise<void> {
    const loc = this.socketIndex.get(socketId);
    if (!loc) return;
    this.socketIndex.delete(socketId);
    const key = `${loc.code}:${loc.playerId}`;
    const sockets = this.playerSockets.get(key);
    sockets?.delete(socketId);
    if (sockets && sockets.size > 0) return; // another live socket for the same player
    this.playerSockets.delete(key);
    try {
      await this.withRoom(loc.code, async (room) => {
        const member = this.findMember(room, loc.playerId);
        if (!member) return;
        const record = member.kind === "seat" ? member.seat : member.spectator;
        if (!record.connected) return;
        const adapter = this.adapterFor(room.gameType);
        const now = this.clock();
        const activeRoundId = room.poker ? adapter.getRoundId(room.poker) : null;
        record.connected = false;
        record.disconnectedAt = now;
        record.graceUntil = now + this.reconnectGraceMs;
        if (member.kind === "seat") {
          room.poker = adapter.setConnected(room.poker, loc.playerId, false);
        }
        const graceSeconds = Math.max(1, Math.round(this.reconnectGraceMs / 1000));
        this.pushChat(room, {
          text: `${record.name} lost connection — seat held for ${graceSeconds}s.`,
          kind: "system",
          timestamp: now,
        });
        this.audit.log({
          roomCode: room.code,
          handId: activeRoundId,
          playerId: loc.playerId,
          type: "player_disconnected",
          ts: now,
          data: {
            name: record.name,
            graceUntil: record.graceUntil,
            reconnectGraceMs: this.reconnectGraceMs,
            gameType: room.gameType,
          },
        });
        await this.persistRoom(room);
      });
    } catch (err) {
      if (!(err instanceof RoomError && (err.code === "ROOM_NOT_FOUND" || err.code === "ROOM_CLOSED"))) {
        this.log.warn("detachSocket failed", { error: String(err), room: loc.code });
      }
    }
  }

  /** Personalized room snapshot for one member, or null if they are not (or no longer) in the room. */
  async getRoomView(code: string, viewerId: string): Promise<RoomView | null> {
    const room = await this.store.getRoom(code);
    if (!room) return null;
    return this.buildRoomView(room, viewerId);
  }

  /**
   * Personalized snapshots for several viewers from a single stored room read.
   * Every view is still built per viewer, so hidden-card visibility is unchanged.
   */
  async getRoomViews(code: string, viewerIds: string[]): Promise<Map<string, RoomView | null>> {
    const room = await this.store.getRoom(code);
    const views = new Map<string, RoomView | null>();
    for (const viewerId of new Set(viewerIds)) {
      views.set(viewerId, room ? this.buildRoomView(room, viewerId) : null);
    }
    return views;
  }

  private buildRoomView(room: RoomRuntime, viewerId: string): RoomView | null {
    if (room.closed) return null;
    const member = this.findMember(room, viewerId);
    if (!member) return null;
    const adapter = this.adapterFor(room.gameType);
    const token = member.kind === "seat" ? member.seat.token : member.spectator.token;
    const rawGameView = room.poker ? adapter.getView(room.poker, viewerId) : null;
    const readyPlayers = adapter.countEligible(this.ctx(room), room.poker);
    const roundComplete = !!room.poker && !adapter.isRoundActive(room.poker) && (
      adapter.getRoundResult(room.poker) !== null || adapter.isRoundVoided?.(room.poker) === true
    );
    const minimumPlayers = adapter.minimumPlayersToStart();
    const pause = roundComplete && readyPlayers < minimumPlayers
      ? { reason: "insufficient_players" as const, minimumPlayers, readyPlayers }
      : null;
    return {
      room: {
        code: room.code,
        gameType: room.gameType,
        hostId: room.hostId,
        status: room.status,
        settings: { ...room.settings },
        players: room.seats
          .slice()
          .sort((a, b) => a.seat - b.seat)
          .map((s) => ({
            id: s.id,
            name: s.name,
            seat: s.seat,
            isHost: s.isHost,
            connected: s.connected,
            sittingOut: s.sittingOut,
            joinedAt: s.joinedAt,
            graceUntil: s.graceUntil,
          })),
        spectators: room.spectators.map((s) => ({
          id: s.id,
          name: s.name,
          joinedAt: s.joinedAt,
          connected: s.connected,
        })),
        createdAt: room.createdAt,
        version: room.version,
        yourId: viewerId,
        youAreHost: room.hostId === viewerId,
        yourToken: token,
        nextHandAt: room.nextHandAt,
        pause,
      },
      poker: room.gameType === "holdem" ? (rawGameView as PokerPublicState | null) : null,
      uno: room.gameType === "uno" ? (rawGameView as UnoPublicState | null) : null,
      rummy: room.gameType === "rummy" ? (rawGameView as RummyPublicState | null) : null,
      teenPatti: room.gameType === "teen-patti" ? (rawGameView as TeenPattiPublicState | null) : null,
      callbreak: room.gameType === "callbreak" ? (rawGameView as CallbreakPublicState | null) : null,
      chat: room.chat.map((m) => ({ ...m })),
      serverTime: this.clock(),
    };
  }

  async getLedger(codeRaw: unknown): Promise<LedgerHand[]> {
    const code = normalizeRoomCode(codeRaw);
    if (!isValidRoomCode(code)) throw new RoomError("ROOM_NOT_FOUND", "Enter a valid 6-character room code.");
    const hands = await this.repo.getLedger(code);
    if (hands.length === 0 && !(await this.store.getRoom(code))) {
      throw new RoomError("ROOM_NOT_FOUND", "That room has no public ledger.");
    }
    return hands;
  }

  /**
   * Process rooms whose scheduled deadline is due at `now` (defaults to the
   * clock). Normal operation fires these from the deadline timer; tests and
   * maintenance callers can also invoke this directly. Never scans the store.
   */
  async sweep(now: number = this.clock()): Promise<void> {
    if (this.closed || this.pumping) return;
    this.pumping = true;
    try {
      for (;;) {
        if (this.closed) break;
        let nextCode: string | null = null;
        let nextAt = Infinity;
        for (const [code, at] of this.schedules) {
          if (at <= now && at < nextAt) {
            nextAt = at;
            nextCode = code;
          }
        }
        if (!nextCode) break;
        await this.runScheduledRoom(nextCode, now);
      }
    } finally {
      this.pumping = false;
      if (!this.closed && this.started) this.armTimer();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Deadline scheduling                                                 */
  /* ------------------------------------------------------------------ */

  private handleRoomEvent(event: RoomEvent): void {
    if (event.origin === this.instanceId) return;
    if (this.started) {
      if (event.type === "room_deleted") {
        this.removeRoomSchedule(event.code);
      } else if (event.dueAt !== undefined) {
        this.setRoomSchedule(event.code, event.dueAt);
      }
    }
    void Promise.resolve(this.hooks.onRoomUpdated?.(event.code)).catch((err) =>
      this.log.warn("external room update failed", { error: String(err), room: event.code }),
    );
  }

  private nextDeadlineFor(room: RoomRuntime): number | null {
    if (room.closed) return null;
    let next: number | null = null;
    const consider = (value: number | null | undefined): void => {
      if (typeof value === "number" && Number.isFinite(value) && (next === null || value < next)) next = value;
    };
    const adapter = Object.hasOwn(this.adapters, room.gameType) ? this.adapters[room.gameType] : undefined;
    if (adapter && room.poker && adapter.isRoundActive(room.poker)) {
      consider(adapter.getDeadline(room.poker));
    }
    for (const seat of room.seats) {
      if (!seat.connected && seat.graceUntil !== null) consider(seat.graceUntil);
    }
    for (const spec of room.spectators) {
      if (!spec.connected && spec.graceUntil !== null) consider(spec.graceUntil);
    }
    return next;
  }

  private retryDelay(attempt: number): number {
    const base = Math.max(1, this.deadlineTickMs);
    const exponent = Math.min(Math.max(0, attempt - 1), 10);
    return Math.min(MAX_RETRY_DELAY_MS, base * 2 ** exponent);
  }

  private setRoomSchedule(code: string, dueAt: number | null): void {
    this.scheduleFailures.delete(code);
    if (dueAt === null) this.schedules.delete(code);
    else this.schedules.set(code, dueAt);
    this.requestPump();
  }

  private removeRoomSchedule(code: string): void {
    this.scheduleFailures.delete(code);
    this.schedules.delete(code);
    this.requestPump();
  }

  private scheduleRoomFailure(code: string, now: number, err: unknown): void {
    const attempt = (this.scheduleFailures.get(code) ?? 0) + 1;
    this.scheduleFailures.set(code, attempt);
    const retryInMs = this.retryDelay(attempt);
    this.schedules.set(code, now + retryInMs);
    this.log.warn("scheduled room sweep failed — will retry", {
      room: code,
      attempt,
      retryInMs,
      error: err instanceof Error ? err.message : String(err),
    });
    this.requestPump();
  }

  private requestPump(): void {
    if (this.closed || !this.started || this.pumping) return;
    this.armTimer();
  }

  private armTimer(): void {
    if (this.closed || !this.started || this.pumping) return;
    if (this.scheduleTimer !== null) {
      this.timers.clearTimeout(this.scheduleTimer);
      this.scheduleTimer = null;
    }
    let earliest: number | null = null;
    for (const at of this.schedules.values()) {
      if (earliest === null || at < earliest) earliest = at;
    }
    if (this.scanRetryAt !== null && (earliest === null || this.scanRetryAt < earliest)) {
      earliest = this.scanRetryAt;
    }
    if (earliest === null) return;
    const delayMs = Math.max(0, earliest - this.clock());
    this.scheduleTimer = this.timers.setTimeout(() => {
      this.scheduleTimer = null;
      void this.pump();
    }, delayMs);
  }

  private async pump(): Promise<void> {
    if (this.closed || !this.started || this.pumping) return;
    this.pumping = true;
    try {
      for (;;) {
        if (this.closed) break;
        const now = this.clock();
        if (this.scanRetryAt !== null && this.scanRetryAt <= now) {
          this.scanRetryAt = null;
          await this.scanRooms(now);
          continue;
        }
        let nextCode: string | null = null;
        let nextAt = Infinity;
        for (const [code, at] of this.schedules) {
          if (at <= now && at < nextAt) {
            nextAt = at;
            nextCode = code;
          }
        }
        if (!nextCode) break;
        await this.runScheduledRoom(nextCode, now);
      }
    } catch (err) {
      this.log.error("deadline scheduler failed", { error: err instanceof Error ? err.message : String(err) });
    } finally {
      this.pumping = false;
      if (!this.closed && this.started) this.armTimer();
    }
  }

  /** One-time startup scan: load persisted rooms and schedule their pending deadlines. */
  private async scanRooms(now: number): Promise<void> {
    let codes: string[];
    try {
      codes = await this.store.listRoomCodes();
    } catch (err) {
      this.scanFailures += 1;
      const retryInMs = this.retryDelay(this.scanFailures);
      this.scanRetryAt = now + retryInMs;
      this.log.warn("room scan failed — will retry", {
        attempt: this.scanFailures,
        retryInMs,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    this.scanFailures = 0;
    this.scanRetryAt = null;
    for (const code of codes) {
      try {
        const room = await this.store.getRoom(code);
        if (!room || room.closed) {
          this.removeRoomSchedule(code);
          continue;
        }
        if (!this.hasLiveMembers(room, now)) {
          await this.closeRoom(room, now, "abandoned", null);
          continue;
        }
        this.setRoomSchedule(code, this.nextDeadlineFor(room));
      } catch (err) {
        this.scheduleRoomFailure(code, now, err);
      }
    }
  }

  private async runScheduledRoom(code: string, now: number): Promise<void> {
    try {
      await this.withRoom(
        code,
        async (room) => {
          if (!this.needsSweep(room, now)) {
            this.setRoomSchedule(code, this.nextDeadlineFor(room));
            return;
          }
          const changed = await this.sweepRoom(room, now);
          if (room.closed) {
            this.removeRoomSchedule(code);
            return;
          }
          if (changed) {
            await this.persistRoom(room, { lobby: false, summary: true });
            return;
          }
          if (this.needsSweep(room, now)) {
            this.scheduleRoomFailure(code, now, new Error("room is still due after sweep"));
            return;
          }
          this.setRoomSchedule(code, this.nextDeadlineFor(room));
        },
        { lockWaitMs: 0 },
      );
    } catch (err) {
      if (err instanceof RoomError && (err.code === "ROOM_NOT_FOUND" || err.code === "ROOM_CLOSED")) {
        this.removeRoomSchedule(code);
        return;
      }
      this.scheduleRoomFailure(code, now, err);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Internals                                                           */
  /* ------------------------------------------------------------------ */

  private game(room: RoomRuntime): any {
    if (!room.poker) throw new RoomError("GAME_NOT_READY", "The table is not ready yet.");
    return room.poker;
  }

  private requireName(input: unknown): string {
    const result = validateNickname(input);
    if (!result.valid && result.reason === "required") throw new RoomError("INVALID_NAME", "Please enter a nickname.");
    if (!result.valid) {
      throw new RoomError("INVALID_NAME", `Nicknames are limited to ${LIMITS.maxNameLength} characters.`);
    }
    return result.value;
  }

  private fromSettingsError(err: unknown): unknown {
    if (err instanceof SettingsError) return new RoomError("INVALID_SETTINGS", err.message);
    return err;
  }

  private describeSettings(gameType: GameType, settings: AnyRoomSettings): string {
    if (gameType === "rummy") {
      const s = settings as import("@stj/shared").RummySettings;
      return `Host set up ${s.variant === "indian" ? "Indian" : "Basic"} Rummy for ${s.maxPlayers} players with a ${s.turnSeconds}s clock.`;
    }
    if (gameType === "teen-patti") {
      const s = settings as import("@stj/shared").TeenPattiSettings;
      return `Host set Teen Patti: boot ${s.boot}, buy-in ${s.buyIn}, chaal limit ${s.chaalLimit}, ${s.maxPlayers} seats, ${s.turnSeconds}s clock.`;
    }
    if (gameType === "callbreak") {
      const s = settings as import("@stj/shared").CallbreakSettings;
      return `Host set Callbreak: ${s.deals} deal${s.deals === 1 ? "" : "s"} per match, 4 seats, ${s.turnSeconds}s clock.`;
    }
    if (gameType === "uno") {
      const s = settings as import("@stj/shared").UnoSettings;
      return `Host updated the UNO charter: ${s.maxPlayers} seats, ${s.turnSeconds}s clock, stacking ${s.stacking ? "on" : "off"}, jump-in ${s.jumpIn ? "on" : "off"}, must-call-UNO ${s.mustCallUno ? "on" : "off"}.`;
    }
    const s = settings as import("@stj/shared").RoomSettings;
    return `Host set ${s.maxPlayers} seats, blinds ${s.smallBlind}/${s.bigBlind}, ${s.turnSeconds}s clock, ${s.buyIn} buy-in, auto re-buy ${s.autoRebuy !== false ? "on" : "off"}.`;
  }

  private requireHost(room: RoomRuntime, playerId: string): void {
    if (!playerId || room.hostId !== playerId) {
      throw new RoomError("NOT_HOST", "Only the host can do that.");
    }
  }

  private findMember(room: RoomRuntime, playerId: string): Member | null {
    const seat = room.seats.find((s) => s.id === playerId);
    if (seat) return { kind: "seat", seat };
    const spectator = room.spectators.find((s) => s.id === playerId);
    if (spectator) return { kind: "spectator", spectator };
    return null;
  }

  private findMemberByToken(room: RoomRuntime, token: string): Member | null {
    const seat = room.seats.find((s) => s.token === token);
    if (seat) return { kind: "seat", seat };
    const spectator = room.spectators.find((s) => s.token === token);
    if (spectator) return { kind: "spectator", spectator };
    return null;
  }

  private nameTaken(room: RoomRuntime, name: string): boolean {
    const lower = name.toLowerCase();
    return [...room.seats, ...room.spectators].some((m) => m.name.toLowerCase() === lower);
  }

  private nextFreeSeat(room: RoomRuntime): number | null {
    if (room.seats.length >= room.settings.maxPlayers) return null;
    const used = new Set(room.seats.map((s) => s.seat));
    for (let i = 0; i < room.settings.maxPlayers; i++) {
      if (!used.has(i)) return i;
    }
    return null;
  }

  private pushChat(
    room: RoomRuntime,
    msg: { playerId?: string | null; name?: string; text: string; kind: ChatKind; timestamp?: number },
  ): ChatMessage {
    const message: ChatMessage = {
      id: generateId("m"),
      roomCode: room.code,
      playerId: msg.playerId ?? null,
      name: msg.name ?? (msg.kind === "dealer" ? DEALER_NAME : SYSTEM_NAME),
      text: msg.text,
      timestamp: msg.timestamp ?? this.clock(),
      kind: msg.kind,
    };
    room.chat.push(message);
    if (room.chat.length > MAX_CHAT_HISTORY) room.chat.splice(0, room.chat.length - MAX_CHAT_HISTORY);
    return message;
  }

  private pushEvents(room: RoomRuntime, events: GameEvent[], now: number): void {
    for (const event of events) {
      this.pushChat(room, {
        text: event.text,
        kind: event.kind === "dealer" ? "dealer" : "system",
        timestamp: now,
      });
    }
  }

  /**
   * Per-room serialization: an in-process promise chain plus a Redis/memory
   * lock so two server instances cannot mutate the same room concurrently.
   */
  private withRoom<T>(
    code: string,
    fn: (room: RoomRuntime) => Promise<T> | T,
    options: { lockWaitMs?: number } = {},
  ): Promise<T> {
    const lockWaitMs = options.lockWaitMs ?? 5000;
    const previous = this.queues.get(code) ?? Promise.resolve();
    const run = async (): Promise<T> => {
      const lockKey = `room:${code}`;
      const lockToken = generateToken();
      const startedAt = Date.now();
      for (;;) {
        if (await this.store.acquireLock(lockKey, 5000, lockToken)) break;
        if (lockWaitMs <= 0 || Date.now() - startedAt > lockWaitMs) {
          throw new RoomError("BUSY", "That table is busy — please try again.");
        }
        await sleep(8);
      }
      try {
        const room = await this.store.getRoom(code);
        if (!room) throw new RoomError("ROOM_NOT_FOUND", "That room does not exist or has expired.");
        if (room.closed) throw new RoomError("ROOM_CLOSED", "That room is closed.");
        return await fn(room);
      } finally {
        await this.store.releaseLock(lockKey, lockToken).catch(() => undefined);
      }
    };
    const next = previous.then(run, run);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(code, settled);
    void settled.then(() => {
      if (this.queues.get(code) === settled) this.queues.delete(code);
    });
    return next;
  }

  private async persistRoom(
    room: RoomRuntime,
    opts: { broadcast?: boolean; lobby?: boolean; summary?: boolean } = {},
  ): Promise<void> {
    const now = this.clock();
    room.updatedAt = now;
    room.lastActivityAt = now;
    room.version += 1;
    await this.store.saveRoom(room, this.roomTtlMs);
    const dueAt = this.nextDeadlineFor(room);
    this.setRoomSchedule(room.code, dueAt);
    if (opts.lobby || opts.summary) {
      await this.repo.saveRoomSummary(room).catch((err) =>
        this.log.warn("room summary persist failed", { room: room.code, error: String(err) }),
      );
      if (opts.lobby) {
        await this.repo.syncRoomPlayers(room).catch((err) =>
          this.log.warn("room players persist failed", { room: room.code, error: String(err) }),
        );
      }
    }
    await this.store
      .publish({ type: "room_updated", code: room.code, version: room.version, origin: this.instanceId, dueAt })
      .catch((err) => this.log.warn("room publish failed", { room: room.code, error: String(err) }));
    if (opts.broadcast !== false) {
      await Promise.resolve(this.hooks.onRoomUpdated?.(room.code)).catch((err) =>
        this.log.warn("room broadcast failed", { room: room.code, error: String(err) }),
      );
    }
  }

  /** Move connected spectators into free seats. Returns true if anyone was seated. */
  private promoteSpectators(room: RoomRuntime, now: number): boolean {
    let moved = false;
    for (const spec of room.spectators.slice()) {
      if (!spec.connected) continue;
      let seatNo = this.nextFreeSeat(room);
      if (seatNo === null && this.reclaimExpiredSeat(room, spec.name, this.adapterFor(room.gameType), now)) {
        seatNo = this.nextFreeSeat(room);
      }
      if (seatNo === null) break;
      room.spectators = room.spectators.filter((s) => s.id !== spec.id);
      room.seats.push({
        id: spec.id,
        name: spec.name,
        seat: seatNo,
        token: spec.token,
        isHost: false,
        connected: true,
        sittingOut: false,
        joinedAt: spec.joinedAt,
        disconnectedAt: null,
        graceUntil: null,
        socketId: spec.socketId,
      });
      this.pushChat(room, { text: `${spec.name} takes seat ${seatNo + 1}.`, kind: "system", timestamp: now });
      this.audit.log({
        roomCode: room.code,
        handId: null,
        playerId: spec.id,
        type: "spectator_seated",
        ts: now,
        data: { name: spec.name, seat: seatNo },
      });
      moved = true;
    }
    return moved;
  }

  private reclaimExpiredSeat(room: RoomRuntime, assignedTo: string, adapter: GameAdapter, now: number): boolean {
    const index = room.seats.findIndex(
      (seat) => !seat.connected && seat.sittingOut && seat.graceUntil === null && seat.id !== room.hostId,
    );
    if (index < 0) return false;
    const released = room.seats.splice(index, 1)[0]!;
    this.pushChat(room, { text: `${released.name}'s expired seat was released for ${assignedTo}.`, kind: "system", timestamp: now });
    this.audit.log({
      roomCode: room.code,
      handId: adapter.getRoundId(room.poker),
      playerId: released.id,
      type: "seat_reclaimed",
      ts: now,
      data: { name: released.name, assignedTo, gameType: room.gameType },
    });
    return true;
  }

  private async dealNextHand(room: RoomRuntime, now: number): Promise<{ started: boolean; reason?: string }> {
    const adapter = this.adapterFor(room.gameType);
    if (adapter.isRoundActive(room.poker)) return { started: false, reason: "A round is already in progress." };
    this.promoteSpectators(room, now);
    this.syncGame(room, adapter);
    const outcome = adapter.startRound(this.ctx(room), room.poker, now);
    room.poker = outcome.state;
    if (!outcome.started) {
      room.nextHandAt = null;
      room.status = "waiting";
      return { started: false, reason: outcome.reason };
    }
    room.status = "in_progress";
    room.nextHandAt = null;
    this.pushEvents(room, outcome.events, now);
    const snapshot = adapter.auditSnapshot(room.poker);
    const handId = String(snapshot.handId ?? adapter.getRoundId(room.poker) ?? "");
    this.audit.log({
      roomCode: room.code,
      handId,
      playerId: null,
      type: "hand_start",
      ts: now,
      data: { ...snapshot, gameType: room.gameType },
    });
    await this.repo.recordHandStart(room, room.poker).catch((err) =>
      this.log.warn("hand start persist failed", { room: room.code, error: String(err) }),
    );
    // Everyone can be all-in from the blinds, in which case the hand is already over.
    await this.settleCompletedHand(room, now);
    return { started: true };
  }

  /**
   * If the current round just completed, persist it, audit it, announce the
   * result and leave the table waiting for a host decision. Idempotent per round id.
   */
  private async settleCompletedHand(room: RoomRuntime, now: number): Promise<boolean> {
    const adapter = this.adapterFor(room.gameType);
    const state = this.game(room);
    if (adapter.isRoundVoided?.(state)) {
      if (room.pendingRemovals.length > 0) {
        room.pendingRemovals = [];
        this.syncGame(room, adapter);
      }
      room.nextHandAt = null;
      room.status = "waiting";
      return false;
    }
    const result = adapter.getRoundResult(state);
    if (!result || room.lastFinalizedHandId === result.handId) return false;
    room.lastFinalizedHandId = result.handId;

    // Drop players who left during the round and tell the engine about seating changes.
    if (room.pendingRemovals.length > 0) {
      room.pendingRemovals = [];
      this.syncGame(room, adapter);
    }

    await this.repo.recordHandComplete(room, state).catch((err) =>
      this.log.warn("hand complete persist failed", { room: room.code, handId: result.handId, error: String(err) }),
    );
    this.audit.log({
      roomCode: room.code,
      handId: result.handId,
      playerId: null,
      type: "hand_complete",
      ts: now,
      data: {
        gameType: room.gameType,
        handId: result.handId,
        handNumber: result.handNumber,
        board: result.board,
        pots: result.pots,
        winners: result.winners,
        totalPot: result.totalPot,
        showdown: result.showdown,
        actions: result.actions,
        game: result.game ?? null,
      },
    });

    // Seat spectators after the round settles so a waiting invitee can satisfy
    // the minimum without requiring a deal action that is disabled meanwhile.
    if (this.promoteSpectators(room, now)) this.syncGame(room, adapter);

    // Completed hands/rounds remain settled until the host explicitly deals
    // again. Never queue a timer here: players need a chance to leave first.
    room.nextHandAt = null;
    room.status = "waiting";
    return true;
  }

  /** Drop phantom connection flags left over from a previous server process. */
  private async reconcilePersistedConnections(room: RoomRuntime, now: number): Promise<boolean> {
    let changed = false;
    for (const seat of room.seats) {
      if (!seat.connected) continue;
      if (seat.socketId && this.socketIndex.has(seat.socketId)) continue;
      seat.connected = false;
      seat.socketId = null;
      seat.disconnectedAt = now;
      seat.graceUntil = now + this.reconnectGraceMs;
      changed = true;
    }
    for (const spec of room.spectators) {
      if (!spec.connected) continue;
      if (spec.socketId && this.socketIndex.has(spec.socketId)) continue;
      spec.connected = false;
      spec.socketId = null;
      spec.disconnectedAt = now;
      spec.graceUntil = now + this.reconnectGraceMs;
      changed = true;
    }
    return changed;
  }

  /** True when someone is connected or still inside their reconnect grace window. */
  private hasLiveMembers(room: RoomRuntime, now: number): boolean {
    for (const seat of room.seats) {
      if (seat.connected) return true;
      if (seat.graceUntil !== null && seat.graceUntil > now) return true;
    }
    for (const spec of room.spectators) {
      if (spec.connected) return true;
      if (spec.graceUntil !== null && spec.graceUntil > now) return true;
    }
    return false;
  }

  /** Permanently close a room, clearing its live state and recording a closed summary. */
  private async closeRoom(
    room: RoomRuntime,
    now: number,
    reason: string,
    playerId: string | null,
  ): Promise<void> {
    if (room.closed) return;
    room.closed = true;
    room.status = "closed";
    room.nextHandAt = null;
    room.seats = [];
    room.spectators = [];
    this.audit.log({
      roomCode: room.code,
      handId: null,
      playerId,
      type: "room_closed",
      ts: now,
      data: { reason },
    });
    await this.repo.saveRoomSummary(room).catch(() => undefined);
    await this.repo.syncRoomPlayers(room).catch(() => undefined);
    await this.store.deleteRoom(room.code);
    this.removeRoomSchedule(room.code);
    await this.store
      .publish({ type: "room_deleted", code: room.code, version: room.version + 1, origin: this.instanceId, dueAt: null })
      .catch(() => undefined);
    this.queues.delete(room.code);
    await Promise.resolve(this.hooks.onRoomUpdated?.(room.code)).catch(() => undefined);
  }

  private async removeMember(
    room: RoomRuntime,
    targetId: string,
    reason: "left" | "kicked",
    actorId: string | null,
    now: number,
  ): Promise<{ closed: boolean }> {
    const member = this.findMember(room, targetId);
    if (!member) throw new RoomError("NOT_IN_ROOM", "That player is not in this room.");
    const adapter = this.adapterFor(room.gameType);
    const wasSeated = member.kind === "seat";
    const name = wasSeated ? member.seat.name : member.spectator.name;
    const wasHost = room.hostId === targetId;
    const activeBefore = adapter.isRoundActive(room.poker);

    if (wasSeated && member.kind === "seat") {
      room.seats = room.seats.filter((s) => s.id !== targetId);
      if (activeBefore) {
        room.pendingRemovals.push(targetId);
        const folded = adapter.forceFold(room.poker, targetId, now);
        room.poker = folded.state;
        this.pushEvents(room, folded.events, now);
        if (folded.changed) {
          this.audit.log({
            roomCode: room.code,
            handId: adapter.getRoundId(room.poker),
            playerId: targetId,
            type: "forced_fold",
            ts: now,
            data: {
              gameType: room.gameType,
              reason: reason === "kicked" ? "removed_by_host" : "left_table",
              handNumber: adapter.getRoundNumber(room.poker),
            },
          });
          if (adapter.isRoundVoided?.(room.poker)) {
            this.audit.log({
              roomCode: room.code,
              handId: adapter.getRoundId(room.poker),
              playerId: targetId,
              type: "round_voided",
              ts: now,
              data: { gameType: room.gameType, reason: reason === "kicked" ? "removed_by_host" : "left_table", scoreAwarded: false },
            });
          }
        }
      }
    } else if (member.kind === "spectator") {
      room.spectators = room.spectators.filter((s) => s.id !== targetId);
    }

    // Host hand-off to the next connected seat (or the next seat, or nobody).
    if (wasHost && room.seats.length > 0) {
      const ordered = room.seats.slice().sort((a, b) => a.seat - b.seat);
      const nextHost = ordered.find((s) => s.connected) ?? ordered[0]!;
      room.hostId = nextHost.id;
      for (const s of room.seats) s.isHost = s.id === nextHost.id;
      room.poker = adapter.setHost(room.poker, nextHost.id);
      this.pushChat(room, { text: `${nextHost.name} is now the host.`, kind: "system", timestamp: now });
    }

    const text =
      reason === "kicked"
        ? `Host removed ${name} from the room.`
        : `${name} ${wasSeated ? "left the table" : "left the room"}.`;
    this.pushChat(room, { text, kind: "system", timestamp: now });
    this.audit.log({
      roomCode: room.code,
      handId: null,
      playerId: targetId,
      type: reason === "kicked" ? "player_kicked" : "room_left",
      ts: now,
      data: { name, by: actorId, wasSeated, wasHost, newHostId: room.hostId },
    });

    if (room.seats.length === 0 || !this.hasLiveMembers(room, now)) {
      // Last player left (or every remaining seat is an expired ghost): close for good.
      await this.closeRoom(room, now, "empty", targetId);
      return { closed: true };
    }

    if (activeBefore && adapter.isRoundActive(room.poker)) {
      // Round continues without them; everything else settles when it ends.
      return { closed: false };
    }

    // No round running (or the forfeit just ended it): settle it, then seat waiters.
    await this.settleCompletedHand(room, now);
    this.promoteSpectators(room, now);
    this.syncGame(room, adapter);
    return { closed: false };
  }

  private needsSweep(room: RoomRuntime, now: number): boolean {
    if (room.poker) {
      const adapter = this.adapterFor(room.gameType);
      if (adapter.isRoundActive(room.poker)) {
        const deadline = adapter.getDeadline(room.poker);
        if (deadline !== null && deadline <= now) return true;
      }
    }
    for (const s of room.seats) {
      if (!s.connected && s.graceUntil !== null && s.graceUntil <= now) return true;
    }
    for (const s of room.spectators) {
      if (!s.connected && s.graceUntil !== null && s.graceUntil <= now) return true;
    }
    return false;
  }

  private async sweepRoom(room: RoomRuntime, now: number): Promise<boolean> {
    const adapter = this.adapterFor(room.gameType);
    let changed = false;

    // 1. Reconnect grace expired → sit out + auto-forfeit (if a round is live).
    if (await this.processGraceExpiry(room, now)) {
      changed = true;
      if (!this.hasLiveMembers(room, now)) {
        await this.closeRoom(room, now, "abandoned", null);
        return changed;
      }
      await this.settleCompletedHand(room, now);
    }

    // 2. Turn clock / challenge window expired → engine decides the auto action.
    if (room.poker && adapter.isRoundActive(room.poker)) {
      const deadline = adapter.getDeadline(room.poker);
      if (deadline !== null && deadline <= now) {
        const before = this.game(room);
        const roundId = adapter.getRoundId(before);
        const roundNumber = adapter.getRoundNumber(before);
        try {
          const outcome = adapter.applyTimeout(room.poker, now);
          room.poker = outcome.state;
          const after = this.game(room);
          this.pushEvents(room, outcome.events, now);
          this.audit.log({
            roomCode: room.code,
            handId: roundId ?? adapter.getRoundId(after),
            playerId: outcome.playerId || null,
            type: "timeout",
            ts: now,
            data: {
              gameType: room.gameType,
              handNumber: roundNumber,
              autoAction: outcome.autoAction,
              autoAmount: outcome.autoAmount ?? 0,
              deadline,
            },
          });
          await this.settleCompletedHand(room, now);
          changed = true;
        } catch (err) {
          this.log.warn("timeout apply failed", { room: room.code, error: String(err) });
        }
      }
    }

    return changed;
  }

  private async processGraceExpiry(room: RoomRuntime, now: number): Promise<boolean> {
    const adapter = this.adapterFor(room.gameType);
    let changed = false;
    for (const seat of room.seats) {
      if (seat.connected || seat.graceUntil === null || seat.graceUntil > now) continue;
      seat.graceUntil = null;
      const active = adapter.isRoundActive(room.poker);
      if (active) {
        const folded = adapter.forceFold(room.poker, seat.id, now);
        room.poker = folded.state;
        this.pushEvents(room, folded.events, now);
        if (folded.changed) {
          this.audit.log({
            roomCode: room.code,
            handId: adapter.getRoundId(room.poker),
            playerId: seat.id,
            type: "forced_fold",
            ts: now,
            data: {
              gameType: room.gameType,
              reason: "reconnect_grace_expired",
              handNumber: adapter.getRoundNumber(room.poker),
            },
          });
          if (adapter.isRoundVoided?.(room.poker)) {
            this.audit.log({
              roomCode: room.code,
              handId: adapter.getRoundId(room.poker),
              playerId: seat.id,
              type: "round_voided",
              ts: now,
              data: { gameType: room.gameType, reason: "reconnect_grace_expired", scoreAwarded: false },
            });
          }
        }
      } else {
        this.syncGame(room, adapter);
        room.poker = adapter.setSittingOut(room.poker, seat.id, true);
      }
      seat.sittingOut = true;
      if (room.hostId === seat.id) {
        const nextHost = room.seats
          .filter((candidate) => candidate.id !== seat.id)
          .sort((a, b) => a.seat - b.seat)
          .find((candidate) => candidate.connected && !candidate.sittingOut);
        if (nextHost) {
          room.hostId = nextHost.id;
          for (const candidate of room.seats) candidate.isHost = candidate.id === nextHost.id;
          room.poker = adapter.setHost(room.poker, nextHost.id);
          this.pushChat(room, { text: `${nextHost.name} is now the host.`, kind: "system", timestamp: now });
          this.audit.log({ roomCode: room.code, handId: adapter.getRoundId(room.poker), playerId: nextHost.id, type: "host_migrated", ts: now, data: { previousHostId: seat.id, gameType: room.gameType, reason: "host_reconnect_grace_expired" } });
        }
      }
      this.pushChat(room, {
        text: `${seat.name} missed their reconnect window and is sitting out.`,
        kind: "system",
        timestamp: now,
      });
      this.audit.log({
        roomCode: room.code,
        handId: room.poker ? adapter.getRoundId(room.poker) : null,
        playerId: seat.id,
        type: "grace_expired",
        ts: now,
        data: { name: seat.name, sittingOut: true, folded: active, gameType: room.gameType },
      });
      changed = true;
    }
    for (const spec of room.spectators.slice()) {
      if (spec.connected || spec.graceUntil === null || spec.graceUntil > now) continue;
      room.spectators = room.spectators.filter((s) => s.id !== spec.id);
      this.pushChat(room, { text: `${spec.name} left the room.`, kind: "system", timestamp: now });
      this.audit.log({
        roomCode: room.code,
        handId: null,
        playerId: spec.id,
        type: "grace_expired",
        ts: now,
        data: { name: spec.name, removed: true },
      });
      changed = true;
    }
    if (changed) {
      await this.settleCompletedHand(room, now);
    }
    return changed;
  }
}

/** Copy only the known action fields into audit logs (untrusted payloads stay bounded). */
function compactAction(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ["type", "amount", "handId", "cardId", "color", "roundId", "targetId", "dealId", "bid", "card"] as const) {
    if (raw[key] !== undefined) out[key] = raw[key];
  }
  return out;
}

export type { Ack };
