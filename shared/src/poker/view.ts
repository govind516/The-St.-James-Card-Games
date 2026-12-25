import type {
  Card,
  PokerPublicState,
  PublicAction,
  PublicPlayerState,
  TableState,
} from "../types";
import { isBettingPhase } from "./stateMachine";
import { legalActionsForState, raiseBoundsForState } from "./engine";

/**
 * Personalized projection of authoritative table state for one viewer.
 * - Only the viewer's own hole cards are included while the hand is live.
 * - Other players' cards appear only if they were revealed at showdown.
 * - The deck, deck order, and internal action log never leave the server.
 */
export function buildPokerView(state: TableState, viewerId: string): PokerPublicState {
  const yourPlayer = state.players.find((p) => p.id === viewerId);
  const showdownById = new Map((state.showdown?.players ?? []).map((p) => [p.playerId, p]));
  const acting = isBettingPhase(state.phase) && state.actingPlayerId !== null;

  const players: PublicPlayerState[] = state.players
    .slice()
    .sort((a, b) => a.seat - b.seat)
    .map((p) => {
      const isSelf = p.id === viewerId;
      const showdownInfo = p.revealed ? showdownById.get(p.id) : undefined;
      let holeCards: Card[] | null = null;
      if (p.holeCards.length > 0 && (isSelf || (p.revealed && state.phase !== "HAND_COMPLETE" ? true : p.revealed))) {
        // Self always sees own cards; everyone sees cards marked revealed at showdown.
        holeCards = p.holeCards.map((c) => ({ ...c }));
      }
      return {
        id: p.id,
        name: p.name,
        seat: p.seat,
        chips: p.chips,
        currentBet: p.currentBet,
        totalCommitted: p.totalCommitted,
        folded: p.folded,
        allIn: p.allIn,
        sittingOut: p.sittingOut,
        connected: p.connected,
        isHost: p.isHost,
        holeCards,
        revealed: p.revealed,
        handName: showdownInfo?.handName ?? null,
        handDescription: showdownInfo?.handDescription ?? null,
        winnings: p.winnings,
        hasActed: p.hasActed,
        isDealer: state.dealerId === p.id,
        isSmallBlind: state.smallBlindId === p.id,
        isBigBlind: state.bigBlindId === p.id,
        isActing: acting && state.actingPlayerId === p.id,
      };
    });

  const yourCards = yourPlayer && yourPlayer.holeCards.length > 0
    ? yourPlayer.holeCards.map((c) => ({ ...c }))
    : [];
  const toCall =
    yourPlayer && acting && state.actingPlayerId === viewerId
      ? Math.max(0, state.currentBet - yourPlayer.currentBet)
      : 0;
  const legalActions = legalActionsForState(state, viewerId);
  const raiseBounds = raiseBoundsForState(state, viewerId);

  const actions: PublicAction[] = state.actions.map((a) => ({
    seq: a.seq,
    playerId: a.playerId,
    type: a.type,
    amount: a.amount,
    streetTotal: a.streetTotal,
    street: a.street,
    timestamp: a.timestamp,
  }));

  return {
    roomCode: state.roomCode,
    gameType: state.gameType,
    handId: state.handId,
    handNumber: state.handNumber,
    phase: state.phase,
    board: state.board.map((c) => ({ ...c })),
    players,
    dealerId: state.dealerId,
    smallBlindId: state.smallBlindId,
    bigBlindId: state.bigBlindId,
    currentBet: state.currentBet,
    pot: state.pot,
    pots: state.pots.map((p) => ({ ...p, eligiblePlayerIds: [...p.eligiblePlayerIds] })),
    winners: state.winners.map((w) => ({ ...w })),
    showdown: state.showdown
      ? {
          ...state.showdown,
          board: state.showdown.board.map((c) => ({ ...c })),
          players: state.showdown.players.map((p) => ({
            ...p,
            holeCards: p.holeCards.map((c) => ({ ...c })),
            bestFive: p.bestFive.map((c) => ({ ...c })),
          })),
          winners: state.showdown.winners.map((w) => ({ ...w })),
          pots: state.showdown.pots.map((p) => ({ ...p, eligiblePlayerIds: [...p.eligiblePlayerIds] })),
        }
      : null,
    actingPlayerId: acting ? state.actingPlayerId : null,
    actionDeadline: acting ? state.actionDeadline : null,
    turnSeq: state.turnSeq,
    minRaiseTo: raiseBounds?.min ?? null,
    lastAction: state.lastAction
      ? {
          seq: state.lastAction.seq,
          playerId: state.lastAction.playerId,
          type: state.lastAction.type,
          amount: state.lastAction.amount,
          streetTotal: state.lastAction.streetTotal,
          street: state.lastAction.street,
          timestamp: state.lastAction.timestamp,
        }
      : null,
    actions,
    yourId: viewerId,
    yourCards,
    toCall,
    raiseBounds,
    legalActions,
    settings: { ...state.settings },
    startedAt: state.startedAt,
  };
}
