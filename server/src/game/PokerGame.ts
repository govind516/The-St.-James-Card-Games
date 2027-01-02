import {
  DEFAULT_SETTINGS,
  IllegalActionError,
  IllegalStartError,
  PokerEngine,
  SETTING_OPTIONS,
  SettingsError,
  validateSettings,
  type ActionKind,
  type Card,
  type GameAction,
  type LegalAction,
  type RoomSettings,
  type TableState,
  buildPokerView,
  showdownTiebreak,
} from "@stj/shared";
import type {
  GameAdapter,
  GameEvent,
  GameForceOutcome,
  GameRoomContext,
  GameStartOutcome,
  GameTimeoutOutcome,
  RoundResult,
} from "./adapter";

const SUIT_SYMBOL: Record<string, string> = { c: "\u2663", d: "\u2666", h: "\u2665", s: "\u2660" };

function cardText(card: Card): string {
  return `${card.rank}${SUIT_SYMBOL[card.suit] ?? card.suit}`;
}

function isActionType(value: unknown): value is GameAction["type"] {
  return (
    value === "fold" ||
    value === "check" ||
    value === "call" ||
    value === "bet" ||
    value === "raise" ||
    value === "allin"
  );
}

function normalizeAction(raw: unknown): GameAction {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new IllegalActionError("INVALID_ACTION", "Malformed action");
  }
  const rec = raw as Record<string, unknown>;
  const type = rec.type;
  if (typeof type !== "string" || !isActionType(type)) {
    throw new IllegalActionError("INVALID_ACTION", `Unknown action type "${String(type)}"`);
  }
  if (typeof rec.handId !== "string") {
    throw new IllegalActionError("INVALID_ACTION", "Action is missing its hand id");
  }
  const action: GameAction = { handId: rec.handId, type };
  if (rec.amount !== undefined && rec.amount !== null) action.amount = rec.amount as number;
  return action;
}

/**
 * Texas Hold'em implementation of the generic GameAdapter. All rules and
 * validation live in the shared PokerEngine; this class only translates
 * between the room layer and the engine and produces dealer announcements.
 */
export class PokerGameAdapter implements GameAdapter {
  readonly gameType = "holdem" as const;
  readonly displayName = "Texas Hold'em";

  defaultSettings(): RoomSettings {
    return { ...DEFAULT_SETTINGS };
  }

  validateSettings(patch: unknown, base?: RoomSettings): RoomSettings {
    try {
      return validateSettings(patch as Partial<RoomSettings> | undefined | null, base ?? DEFAULT_SETTINGS);
    } catch (err) {
      if (err instanceof SettingsError) throw err;
      throw new SettingsError(err instanceof Error ? err.message : "Invalid settings");
    }
  }

  // Referenced so the shared setting choices stay documented on the adapter.
  static readonly settingOptions = SETTING_OPTIONS;

  createInitial(room: GameRoomContext<RoomSettings>): TableState {
    const engine = new PokerEngine({
      roomCode: room.code,
      settings: room.settings,
      players: [],
    });
    return engine.getState();
  }

  sync(room: GameRoomContext<RoomSettings>, state: unknown): TableState {
    const current = state as TableState;
    const engine = PokerEngine.fromState(current);
    if (engine.isHandActive()) return current;

    const seats = room.seats.slice().sort((a, b) => a.seat - b.seat);
    const seatIds = new Set(seats.map((s) => s.id));
    for (const p of engine.getPlayers().slice()) {
      if (!seatIds.has(p.id)) engine.removePlayer(p.id);
    }

    const settingsChanged =
      current.settings.buyIn !== room.settings.buyIn ||
      current.settings.smallBlind !== room.settings.smallBlind ||
      current.settings.bigBlind !== room.settings.bigBlind ||
      current.settings.maxPlayers !== room.settings.maxPlayers ||
      current.settings.turnSeconds !== room.settings.turnSeconds ||
      current.settings.autoRebuy !== room.settings.autoRebuy;
    if (settingsChanged) engine.updateSettings(room.settings, current.handNumber === 0);

    for (const seat of seats) {
      const existing = engine.getPlayer(seat.id);
      engine.upsertPlayer({
        id: seat.id,
        name: seat.name,
        seat: seat.seat,
        chips: existing ? existing.chips : room.settings.buyIn,
        isHost: seat.isHost,
        connected: seat.connected,
        sittingOut: seat.sittingOut || !seat.connected,
      });
    }
    return engine.getState();
  }

  setConnected(state: unknown, playerId: string, connected: boolean): TableState {
    const engine = PokerEngine.fromState(state as TableState);
    engine.setConnected(playerId, connected);
    return engine.getState();
  }

  setSittingOut(state: unknown, playerId: string, sittingOut: boolean): TableState {
    const engine = PokerEngine.fromState(state as TableState);
    engine.setSittingOut(playerId, sittingOut);
    return engine.getState();
  }

  setHost(state: unknown, playerId: string): TableState {
    const engine = PokerEngine.fromState(state as TableState);
    engine.setHost(playerId, true);
    return engine.getState();
  }

  forceFold(state: unknown, playerId: string, now: number): GameForceOutcome<TableState, GameEvent> {
    const before = state as TableState;
    const engine = PokerEngine.fromState(before);
    let changed = false;
    if (engine.getPlayer(playerId)) {
      if (engine.isHandActive()) {
        const record = engine.forceFold(playerId, now);
        if (record) changed = true;
        else engine.setSittingOut(playerId, true);
      } else {
        engine.setSittingOut(playerId, true);
        changed = true;
      }
    }
    const after = engine.getState();
    return {
      state: after,
      changed: changed || after.phase !== before.phase,
      events: changed ? this.describeProgress(before, after) : [],
    };
  }

  /**
   * Simulation/test hook: return a fixed deck for the next hand only. The
   * shipped adapter always lets the engine shuffle its own CSPRNG deck.
   */
  protected forcedDeckForNextHand(): readonly Card[] | undefined {
    return undefined;
  }

  startRound(room: GameRoomContext<RoomSettings>, state: unknown, now: number): GameStartOutcome<TableState, GameEvent> {
    const synced = this.sync(room, state);
    const engine = PokerEngine.fromState(synced);
    if (engine.isHandActive()) {
      return { state: synced, started: false, reason: "A hand is already in progress.", events: [] };
    }

    const before = engine.getState();
    const autoRebuy = room.settings.autoRebuy !== false;
    const active = engine.getPlayers().filter((p) => p.connected && !p.sittingOut);
    const fundedActive = active.filter((p) => p.chips > 0);
    // Only hand out re-buys when a hand will actually be dealt: two funded,
    // active players (with auto re-buy on, every active busted seat is funded).
    const willDeal = autoRebuy ? active.length >= 2 : fundedActive.length >= 2;

    const rebuyEvents: GameEvent[] = [];
    if (willDeal && autoRebuy) {
      for (const p of active) {
        if (p.chips !== 0) continue;
        engine.topUpChips(p.id, room.settings.buyIn);
        rebuyEvents.push({ kind: "dealer", text: `${p.name} re-buys for ${room.settings.buyIn}.` });
      }
    }

    const started = engine.startHand(now, { forcedDeck: this.forcedDeckForNextHand() });
    const after = engine.getState();
    if (!started) {
      return {
        state: after,
        started: false,
        reason: autoRebuy
          ? "At least two connected players are needed to deal a hand."
          : "Not enough players with chips to deal a hand — auto re-buy is off.",
        events: [],
      };
    }
    return { state: after, started: true, events: [...rebuyEvents, ...this.describeProgress(before, after)] };
  }

  validateAction(state: unknown, playerId: string, rawAction: unknown, now: number): GameAction {
    const probe = PokerEngine.fromState(state as TableState);
    const action = normalizeAction(rawAction);
    probe.applyAction(playerId, action, now);
    return action;
  }

  applyAction(state: unknown, playerId: string, rawAction: unknown, now: number): TableState {
    const engine = PokerEngine.fromState(state as TableState);
    const action = normalizeAction(rawAction);
    engine.applyAction(playerId, action, now);
    return engine.getState();
  }

  applyTimeout(state: unknown, now: number): GameTimeoutOutcome<TableState, GameEvent> {
    const before = state as TableState;
    const engine = PokerEngine.fromState(before);
    const playerId = before.actingPlayerId ?? "";
    const actor = before.players.find((p) => p.id === playerId);
    const autoAction = actor && actor.currentBet < before.currentBet ? "fold" : "check";
    engine.applyTimeout(now);
    const after = engine.getState();
    return {
      state: after,
      playerId,
      events: this.describeProgress(before, after),
      autoAction,
      autoAmount: autoAction === "check" ? 0 : (after.lastAction?.amount ?? 0),
    };
  }

  isRoundActive(state: unknown): boolean {
    const phase = (state as TableState | null)?.phase;
    return phase === "PREFLOP" || phase === "FLOP" || phase === "TURN" || phase === "RIVER";
  }

  getDeadline(state: unknown): number | null {
    const s = state as TableState | null;
    if (!s || !this.isRoundActive(s)) return null;
    return s.actionDeadline;
  }

  shouldAutoAdvance(_state: unknown): boolean {
    return true;
  }

  getActingPlayerId(state: unknown): string | null {
    const s = state as TableState | null;
    if (!s || !this.isRoundActive(s)) return null;
    return s.actingPlayerId;
  }

  getRoundResult(state: unknown): RoundResult | null {
    const s = state as TableState;
    if (!s || s.phase !== "HAND_COMPLETE" || !s.handId) return null;
    return {
      handId: s.handId,
      handNumber: s.handNumber,
      board: s.board.map((c) => ({ ...c })),
      pots: s.pots.map((p) => ({ ...p, eligiblePlayerIds: [...p.eligiblePlayerIds] })),
      winners: s.winners.map((w) => ({ ...w })),
      showdown: s.showdown
        ? {
            ...s.showdown,
            board: s.showdown.board.map((c) => ({ ...c })),
            players: s.showdown.players.map((p) => ({
              ...p,
              holeCards: p.holeCards.map((c) => ({ ...c })),
              bestFive: p.bestFive.map((c) => ({ ...c })),
            })),
            winners: s.showdown.winners.map((w) => ({ ...w })),
            pots: s.showdown.pots.map((p) => ({ ...p, eligiblePlayerIds: [...p.eligiblePlayerIds] })),
          }
        : null,
      totalPot: s.pots.reduce((sum, p) => sum + p.amount, 0),
      actions: s.actions.map((a) => ({
        seq: a.seq,
        playerId: a.playerId,
        type: a.type,
        amount: a.amount,
        streetTotal: a.streetTotal,
        street: a.street,
        timestamp: a.timestamp,
      })),
      completedAt: s.completedAt,
    };
  }

  countEligible(room: GameRoomContext<RoomSettings>, state: unknown): number {
    const s = state as TableState | null;
    const chipsById = new Map((s?.players ?? []).map((p) => [p.id, p.chips]));
    const autoRebuy = room.settings.autoRebuy !== false;
    return room.seats.filter((seat) => {
      if (!seat.connected || seat.sittingOut) return false;
      // With auto re-buy on, a busted seat will be topped up before the next hand;
      // with it off, only players who still have chips can be dealt in.
      return autoRebuy || (chipsById.get(seat.id) ?? 0) > 0;
    }).length;
  }

  minimumPlayersToStart(): number { return 2; }

  getRoundId(state: unknown): string | null {
    return (state as TableState | null)?.handId ?? null;
  }

  getRoundNumber(state: unknown): number {
    return (state as TableState | null)?.handNumber ?? 0;
  }

  getLastActionRecord(state: unknown): unknown {
    return (state as TableState | null)?.lastAction ?? null;
  }

  getView(state: unknown, viewerId: string): unknown {
    return buildPokerView(state as TableState, viewerId);
  }

  auditSnapshot(state: unknown): Record<string, unknown> {
    const s = state as TableState;
    const stacks: Record<string, number> = {};
    for (const p of s.players) stacks[p.id] = p.chips + p.totalCommitted;
    return {
      handId: s.handId,
      handNumber: s.handNumber,
      dealerId: s.dealerId,
      smallBlindId: s.smallBlindId,
      bigBlindId: s.bigBlindId,
      settings: { ...s.settings },
      deckOrder: s.deckOrder.map((c) => ({ ...c })),
      stacks,
      players: s.players.map((p) => ({ id: p.id, name: p.name, seat: p.seat, folded: p.folded })),
    };
  }

  describeProgress(beforeRaw: unknown, afterRaw: unknown): GameEvent[] {
    const before = beforeRaw as TableState;
    const after = afterRaw as TableState;
    const events: GameEvent[] = [];
    const nameOf = (id: string | null) => after.players.find((p) => p.id === id)?.name ?? "Player";

    if (after.handId && after.handId !== before.handId) {
      const dealer = nameOf(after.dealerId);
      const sb = nameOf(after.smallBlindId);
      const bb = nameOf(after.bigBlindId);
      events.push({
        kind: "dealer",
        text: `Hand #${after.handNumber} — ${dealer} on the button. ${sb} posts ${after.settings.smallBlind}, ${bb} posts ${after.settings.bigBlind}.`,
      });
    } else if (after.handId === before.handId && after.handId) {
      // Street announcements when the board grows.
      if (after.board.length > before.board.length) {
        if (after.board.length === 3) {
          events.push({ kind: "dealer", text: `Flop: ${after.board.map(cardText).join(" ")}` });
        } else if (after.board.length === 4) {
          events.push({ kind: "dealer", text: `Turn: ${cardText(after.board[3]!)}` });
        } else if (after.board.length === 5) {
          events.push({ kind: "dealer", text: `River: ${cardText(after.board[4]!)}` });
        }
      }
    }

    if (after.phase === "HAND_COMPLETE" && before.phase !== "HAND_COMPLETE" && after.handId) {
      events.push({ kind: "dealer", text: this.summarizeResult(after) });
    }
    return events;
  }

  private summarizeResult(state: TableState): string {
    const nameOf = (id: string) => state.players.find((p) => p.id === id)?.name ?? "Player";
    const descOf = (id: string) => state.showdown?.players.find((p) => p.playerId === id)?.handDescription ?? null;
    const shares = state.winners.filter((w) => w.amount > 0);
    if (shares.length === 0) return "Hand complete.";
    if (shares.length === 1) {
      const w = shares[0]!;
      const desc = descOf(w.playerId);
      if (state.showdown && desc) {
        const tiebreak = showdownTiebreak(state.showdown);
        const tiebreakNote = tiebreak && tiebreak.winnerId === w.playerId ? ` — ${tiebreak.detail}` : "";
        return `${nameOf(w.playerId)} wins ${w.amount} with ${desc}${tiebreakNote}.`;
      }
      return `${nameOf(w.playerId)} wins ${w.amount} — everyone else folded.`;
    }
    const parts = shares.map((w) => `${nameOf(w.playerId)} ${w.amount}`);
    const first = shares[0]!;
    const desc = descOf(first.playerId);
    const prefix = state.showdown && desc ? `Split pot (${desc})` : "Split pot";
    return `${prefix}: ${parts.join(", ")}.`;
  }
}

export type { ActionKind, LegalAction };
export { IllegalActionError, IllegalStartError };
