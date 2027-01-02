/**
 * Shared domain types for the St. James Card Room.
 * Imported by BOTH the client and the server — there is no second definition
 * of a Card, PlayerState, TableState or GameAction anywhere else.
 */

export type Suit = "c" | "d" | "h" | "s";
export type Rank = "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "T" | "J" | "Q" | "K" | "A";

export interface Card {
  rank: Rank;
  suit: Suit;
}

export type GameType = "holdem" | "uno" | "rummy" | "teen-patti" | "callbreak";

/** Explicit finite state machine for one poker hand. */
export type HandPhase =
  | "WAITING"
  | "PREFLOP"
  | "FLOP"
  | "TURN"
  | "RIVER"
  | "SHOWDOWN"
  | "HAND_COMPLETE";

export type ActionType = "fold" | "check" | "call" | "bet" | "raise" | "allin";

/**
 * A player action submitted to the server. `amount` is only meaningful for
 * bet/raise and means "total chips committed on this street after the action"
 * (i.e. raise-to). The server always re-validates it.
 */
export interface GameAction {
  handId: string;
  type: ActionType;
  amount?: number;
}

export interface RoomSettings {
  /** Starting chip stack / table buy-in (play money). */
  buyIn: number;
  smallBlind: number;
  bigBlind: number;
  maxPlayers: number;
  turnSeconds: number;
  /**
   * Play-money auto re-buy: a seated player at 0 chips is topped back up to
   * `buyIn` before the next hand. When false, busted players are skipped.
   */
  autoRebuy: boolean;
}

export const DEFAULT_SETTINGS: RoomSettings = {
  buyIn: 500,
  smallBlind: 10,
  bigBlind: 20,
  maxPlayers: 6,
  turnSeconds: 30,
  autoRebuy: true,
};

export const SETTING_OPTIONS = {
  buyIns: [200, 500, 1000, 2000],
  blindLevels: [
    { label: "10 / 20", smallBlind: 10, bigBlind: 20 },
    { label: "25 / 50", smallBlind: 25, bigBlind: 50 },
    { label: "50 / 100", smallBlind: 50, bigBlind: 100 },
    { label: "100 / 200", smallBlind: 100, bigBlind: 200 },
  ],
  capacities: [2, 3, 4, 5, 6, 7, 8, 9],
  turnClocks: [15, 30, 45, 60],
} as const;

/** Generic room settings union; use `gameType` to narrow to poker or UNO settings. */
export type AnyRoomSettings = RoomSettings | UnoSettings | RummySettings | TeenPattiSettings | CallbreakSettings;

export const LIMITS = {
  minNameLength: 1,
  maxNameLength: 20,
  maxChatLength: 240,
  minBuyIn: 100,
  maxBuyIn: 100_000,
  minPlayers: 2,
  maxPlayers: 9,
  minTurnSeconds: 5,
  maxTurnSeconds: 120,
  reconnectGraceMs: 60_000,
} as const;

/** Internal (authoritative) state of a seated player in the poker engine. */
export interface PlayerState {
  id: string;
  name: string;
  seat: number;
  chips: number;
  holeCards: Card[];
  folded: boolean;
  allIn: boolean;
  sittingOut: boolean;
  connected: boolean;
  isHost: boolean;
  /** Chips committed on the current street. */
  currentBet: number;
  /** Chips committed across the whole hand (all streets). */
  totalCommitted: number;
  /** Has acted since the last full bet/raise (or start of street). */
  hasActed: boolean;
  /** May this player still make a full bet/raise if action returns to them? */
  raiseRights: boolean;
  revealed: boolean;
  /** Chips won in this hand. */
  winnings: number;
}

export interface Pot {
  amount: number;
  eligiblePlayerIds: string[];
}

export interface WinnerShare {
  playerId: string;
  amount: number;
}

export interface ShowdownPlayer {
  playerId: string;
  holeCards: Card[];
  handName: string;
  handDescription: string;
  bestFive: Card[];
  won: number;
}

export interface ShowdownResult {
  handId: string;
  handNumber: number;
  board: Card[];
  players: ShowdownPlayer[];
  winners: WinnerShare[];
  totalPot: number;
  pots: Pot[];
}

export type ActionKind = ActionType | "timeout" | "auto" | "forced";

export interface ActionRecord {
  seq: number;
  handId: string;
  playerId: string;
  type: ActionKind;
  /** Chips actually committed by this action (0 for fold/check). */
  amount: number;
  /** Chips put in on this street after the action (for bet/raise: raise-to). */
  streetTotal: number;
  street: HandPhase;
  timestamp: number;
}

/**
 * Authoritative table state. `deck` / `deckOrder` / `actions` must NEVER be
 * sent to clients — use `buildPokerView` for the personalized projection.
 */
export interface TableState {
  roomCode: string;
  gameType: GameType;
  handId: string | null;
  handNumber: number;
  phase: HandPhase;
  deck: Card[];
  /** Full shuffled deck at hand start, retained privately for audit replay. */
  deckOrder: Card[];
  board: Card[];
  players: PlayerState[];
  dealerId: string | null;
  smallBlindId: string | null;
  bigBlindId: string | null;
  /** Highest amount committed on the current street. */
  currentBet: number;
  /** Minimum full raise increment; equals the last full bet/raise size. */
  lastRaiseSize: number;
  actingPlayerId: string | null;
  actionDeadline: number | null;
  turnSeq: number;
  actionSeq: number;
  /** Total chips committed by all players in this hand. */
  pot: number;
  pots: Pot[];
  winners: WinnerShare[];
  showdown: ShowdownResult | null;
  lastAction: ActionRecord | null;
  actions: ActionRecord[];
  settings: RoomSettings;
  startedAt: number;
  completedAt: number | null;
}

export interface RaiseBounds {
  /** Minimum legal "raise to" / "bet" total on this street. */
  min: number;
  /** Maximum legal "raise to" total (all-in). */
  max: number;
}

export type LegalAction =
  | { type: "fold" }
  | { type: "check" }
  | { type: "call"; amount: number }
  | { type: "bet"; min: number; max: number }
  | { type: "raise"; min: number; max: number }
  | { type: "allin"; amount: number };

/* ------------------------------------------------------------------ */
/* Public (server -> client) projections                               */
/* ------------------------------------------------------------------ */

export interface PublicPlayerState {
  id: string;
  name: string;
  seat: number;
  chips: number;
  currentBet: number;
  totalCommitted: number;
  folded: boolean;
  allIn: boolean;
  sittingOut: boolean;
  connected: boolean;
  isHost: boolean;
  /** Only the viewer's own cards, or cards revealed at showdown. Otherwise null. */
  holeCards: Card[] | null;
  revealed: boolean;
  handName: string | null;
  handDescription: string | null;
  winnings: number;
  hasActed: boolean;
  isDealer: boolean;
  isSmallBlind: boolean;
  isBigBlind: boolean;
  isActing: boolean;
}

export interface PublicAction {
  seq: number;
  playerId: string;
  type: ActionKind;
  amount: number;
  streetTotal: number;
  street: HandPhase;
  timestamp: number;
}

/** The personalized poker state sent to one client. */
export interface PokerPublicState {
  roomCode: string;
  gameType: GameType;
  handId: string | null;
  handNumber: number;
  phase: HandPhase;
  board: Card[];
  players: PublicPlayerState[];
  dealerId: string | null;
  smallBlindId: string | null;
  bigBlindId: string | null;
  currentBet: number;
  pot: number;
  pots: Pot[];
  winners: WinnerShare[];
  showdown: ShowdownResult | null;
  actingPlayerId: string | null;
  actionDeadline: number | null;
  turnSeq: number;
  minRaiseTo: number | null;
  lastAction: PublicAction | null;
  actions: PublicAction[];
  /** Viewer-only helpers. */
  yourId: string;
  yourCards: Card[];
  toCall: number;
  raiseBounds: RaiseBounds | null;
  legalActions: LegalAction[];
  settings: RoomSettings;
  startedAt: number;
}

/* ------------------------------------------------------------------ */
/* UNO (second game implementation)                                    */
/* ------------------------------------------------------------------ */

export type UnoColor = "red" | "yellow" | "green" | "blue";
export type UnoCardColor = UnoColor | "wild";
export type UnoCardKind = "number" | "skip" | "reverse" | "draw_two" | "wild" | "wild_draw_four";
export type UnoPhase =
  | "WAITING"
  | "DEALING"
  | "AWAITING_PLAY"
  | "AWAITING_WILD_COLOR"
  | "AWAITING_UNO_CHALLENGE"
  | "ROUND_COMPLETE";
export type UnoActionType = "play" | "draw" | "pass" | "choose_color" | "call_uno" | "challenge_uno";

export const UNO_COLORS: readonly UnoColor[] = ["red", "yellow", "green", "blue"];

export interface UnoCard {
  /** Stable unique identity across the 108-card deck (e.g. `red-7-a`). */
  id: string;
  color: UnoCardColor;
  kind: UnoCardKind;
  /** 0–9 for number cards, null for action/wild cards. */
  value: number | null;
}

export interface UnoSettings {
  /** Stack Draw Two on Draw Two and Wild Draw Four on Wild Draw Four. */
  stacking: boolean;
  /** Allow playing an identical card out of turn. */
  jumpIn: boolean;
  /** Enforce calling UNO when playing down to one card. */
  mustCallUno: boolean;
  /** Penalty cards drawn when a missed UNO call is challenged. */
  unoPenaltyCards: number;
  /** Seconds other players have to challenge a missed UNO call. */
  unoChallengeSeconds: number;
  maxPlayers: number;
  turnSeconds: number;
  /** Play to N points across rounds instead of ending after one round. */
  playToPoints: boolean;
  targetPoints: number;
}

export type RummyVariant = "basic" | "indian";
export interface RummySettings {
  variant: RummyVariant;
  maxPlayers: number;
  turnSeconds: number;
}
export const DEFAULT_RUMMY_SETTINGS: RummySettings = { variant: "basic", maxPlayers: 6, turnSeconds: 45 };
export interface RummyCard extends Card { id: string; }
export type RummyPhase = "WAITING" | "DRAW" | "DISCARD" | "ROUND_COMPLETE";
export interface RummyAction {
  roundId: string;
  type: "draw" | "discard" | "declare";
  cardId?: string;
  source?: "deck" | "discard";
}
export interface RummyPublicPlayer {
  id: string; name: string; seat: number; connected: boolean; isHost: boolean;
  sittingOut: boolean; cardCount: number; isActing: boolean;
}
export interface RummyActionRecord {
  seq: number; roundId: string; playerId: string; type: RummyAction["type"] | "timeout" | "forced";
  card: RummyCard | null; timestamp: number;
}
export interface RummyPublicState {
  roomCode: string; gameType: "rummy"; variant: RummyVariant; roundId: string | null;
  roundNumber: number; phase: RummyPhase; settings: RummySettings; players: RummyPublicPlayer[];
  yourId: string; yourHand: RummyCard[]; topCard: RummyCard | null; drawPileCount: number;
  actingPlayerId: string | null; actionDeadline: number | null; canDraw: boolean;
  canDiscard: boolean; canDeclare: boolean; winnerId: string | null;
  lastAction: RummyActionRecord | null; actions: RummyActionRecord[]; startedAt: number;
}
export interface RummyPlayerState {
  id: string; name: string; seat: number; connected: boolean; isHost: boolean; sittingOut: boolean;
  forfeited: boolean; hand: RummyCard[];
}
export interface RummyState {
  roomCode: string; gameType: "rummy"; variant: RummyVariant; roundId: string | null;
  roundNumber: number; phase: RummyPhase; settings: RummySettings; deck: RummyCard[];
  deckOrder: RummyCard[]; discard: RummyCard[]; players: RummyPlayerState[];
  actingPlayerId: string | null; actionDeadline: number | null; turnSeq: number; actionSeq: number;
  /** Private marker: a discard-pile draw cannot be returned to discard this turn. */
  discardDrawnCardId?: string | null;
  winnerId: string | null; lastAction: RummyActionRecord | null; actions: RummyActionRecord[]; startedAt: number; completedAt: number | null;
}

export interface UnoAction {
  roundId: string;
  type: UnoActionType;
  /** Required for `play`. */
  cardId?: string;
  /** Required for `choose_color`. */
  color?: UnoColor;
  /** Optional expected target for `challenge_uno`; must match the pending player. */
  targetId?: string;
}

export interface UnoPlayerState {
  id: string;
  name: string;
  seat: number;
  connected: boolean;
  isHost: boolean;
  sittingOut: boolean;
  /** Forfeited this round (left / grace expired); skipped in turn order. */
  forfeited: boolean;
  /** Dealt into the current round. */
  inRound: boolean;
  hand: UnoCard[];
  /** Match score accumulated across rounds (0 when not playing to points). */
  score: number;
}

export interface UnoActionRecord {
  seq: number;
  roundId: string;
  playerId: string;
  type: UnoActionType | "timeout" | "auto" | "forced";
  /** Played card (public) for `play` actions; null otherwise (never leaks drawn cards). */
  card: UnoCard | null;
  color: UnoColor | null;
  /** Number of cards drawn (private card values are never recorded here). */
  drawCount: number;
  /** Player who drew cards as a penalty, if any. */
  penaltyTargetId: string | null;
  phaseBefore: UnoPhase;
  phaseAfter: UnoPhase;
  timestamp: number;
}

export interface UnoRoundResult {
  roundId: string;
  roundNumber: number;
  winnerId: string;
  winnerName: string;
  pointsAwarded: number;
  scores: Record<string, number>;
  matchWinnerId: string | null;
  matchComplete: boolean;
  autoNextRound: boolean;
  reason: "empty_hand" | "last_player";
  completedAt: number | null;
}

export interface UnoPublicPlayer {
  id: string;
  name: string;
  seat: number;
  connected: boolean;
  isHost: boolean;
  sittingOut: boolean;
  forfeited: boolean;
  inRound: boolean;
  cardCount: number;
  score: number;
  isDealer: boolean;
  isActing: boolean;
}

/** Personalized UNO state sent to one client. */
export interface UnoPublicState {
  roomCode: string;
  gameType: "uno";
  roundId: string | null;
  roundNumber: number;
  phase: UnoPhase;
  settings: UnoSettings;
  players: UnoPublicPlayer[];
  yourId: string;
  yourHand: UnoCard[];
  topCard: UnoCard | null;
  currentColor: UnoColor | null;
  discardCount: number;
  drawPileCount: number;
  direction: 1 | -1;
  dealerId: string | null;
  currentPlayerId: string | null;
  actingPlayerId: string | null;
  actionDeadline: number | null;
  pendingWildPlayerId: string | null;
  pendingUnoPlayerId: string | null;
  unoCalled: boolean;
  pendingDraw: number;
  pendingDrawType: "draw_two" | "wild_draw_four" | null;
  drawnCardId: string | null;
  canDraw: boolean;
  canPass: boolean;
  canCallUno: boolean;
  canChallengeUno: boolean;
  canChooseColor: boolean;
  /** Card ids the viewer may legally play right now (includes jump-in cards). */
  legalCardIds: string[];
  jumpInCardIds: string[];
  roundResult: UnoRoundResult | null;
  matchWinnerId: string | null;
  lastAction: UnoActionRecord | null;
  actions: UnoActionRecord[];
  startedAt: number;
}

/** Authoritative UNO state — deck, discard pile and all hands never leave the server. */
export interface UnoState {
  roomCode: string;
  gameType: "uno";
  roundId: string | null;
  roundNumber: number;
  phase: UnoPhase;
  settings: UnoSettings;
  deck: UnoCard[];
  /** Initial shuffled order at round start, retained privately for audit. */
  deckOrder: UnoCard[];
  /** Discard pile; the last element is the top card. */
  discard: UnoCard[];
  currentColor: UnoColor | null;
  direction: 1 | -1;
  players: UnoPlayerState[];
  dealerId: string | null;
  currentPlayerId: string | null;
  actingPlayerId: string | null;
  pendingWildPlayerId: string | null;
  /** True when the turned-up starting card was a Wild (first player picks color first). */
  initialWild: boolean;
  pendingUnoPlayerId: string | null;
  unoCalled: boolean;
  drawnCardId: string | null;
  /** True after a normal draw action until the player plays or passes. */
  drewThisTurn: boolean;
  pendingDraw: number;
  pendingDrawType: "draw_two" | "wild_draw_four" | null;
  actionDeadline: number | null;
  turnSeq: number;
  actionSeq: number;
  lastAction: UnoActionRecord | null;
  actions: UnoActionRecord[];
  roundResult: UnoRoundResult | null;
  matchWinnerId: string | null;
  roundStartScores: Record<string, number>;
  startedAt: number;
  completedAt: number | null;
  /** Total reshuffles performed in this round (telemetry / simulation). */
  reshuffleCount: number;
}

/* ------------------------------------------------------------------ */
/* Teen Patti (3-card game)                                            */
/* ------------------------------------------------------------------ */

export interface TeenPattiSettings {
  /** Boot (ante) posted by every player each hand; also the opening blind stake. */
  boot: number;
  /** Starting / auto top-up stack (play chips). */
  buyIn: number;
  /** Maximum chaal (blind stake unit); raises double the stake up to this cap. */
  chaalLimit: number;
  maxPlayers: number;
  turnSeconds: number;
}
export const DEFAULT_TEEN_PATTI_SETTINGS: TeenPattiSettings = {
  boot: 10,
  buyIn: 500,
  chaalLimit: 160,
  maxPlayers: 6,
  turnSeconds: 30,
};

export type TeenPattiPhase = "WAITING" | "BETTING" | "HAND_COMPLETE";
export type TeenPattiActionType =
  | "see"
  | "chaal"
  | "raise"
  | "pack"
  | "sideshow"
  | "sideshow_accept"
  | "sideshow_refuse"
  | "show";

export interface TeenPattiAction {
  handId: string;
  type: TeenPattiActionType;
}

export interface TeenPattiPlayerState {
  id: string;
  name: string;
  seat: number;
  connected: boolean;
  isHost: boolean;
  sittingOut: boolean;
  /** Chips available in the stack (outside the pot). */
  chips: number;
  inHand: boolean;
  packed: boolean;
  seen: boolean;
  cards: Card[];
  /** Chips this player has put into the current hand's pot (boot + all stakes). */
  committed: number;
}

export interface TeenPattiActionRecord {
  seq: number;
  handId: string;
  playerId: string;
  type: TeenPattiActionType | "timeout" | "forced";
  /** Chips actually paid into the pot by this action. */
  amount: number;
  /** Blind stake unit after this action. */
  stakeAfter: number;
  seenAfter: boolean;
  timestamp: number;
  /** Why a side-show request ended without a comparison. */
  reason?: "declined" | "timeout";
}

export interface TeenPattiHandResult {
  playerId: string;
  playerName: string;
  cards: Card[];
  handName: string;
  handDescription: string;
}

export interface TeenPattiShowdown {
  hands: TeenPattiHandResult[];
  winners: Array<{ playerId: string; amount: number }>;
  tie: boolean;
}

/** A pending side-show challenge awaiting the defender's accept/refuse answer. */
export interface TeenPattiSideShowRequest {
  challengerId: string;
  defenderId: string;
  /** Chips the challenger paid into the pot when requesting (2 × stake at request time). */
  amount: number;
  requestedAt: number;
}

/** A resolved side-show after the defender accepted. */
export interface TeenPattiSideShow {
  challengerId: string;
  defenderId: string;
  winnerId: string;
  loserId: string;
  challengerCards: Card[];
  defenderCards: Card[];
  /** True when the challenger's hand tied and therefore lost the side-show. */
  tie: boolean;
  timestamp: number;
}

export interface TeenPattiRoundResult {
  handId: string;
  handNumber: number;
  winners: Array<{ playerId: string; name: string; amount: number; handName: string | null }>;
  totalPot: number;
  reason: "showdown" | "showdown_tie" | "sideshow" | "last_player";
  showdown: boolean;
  tie: boolean;
  completedAt: number | null;
}

export interface TeenPattiPublicPlayer {
  id: string;
  name: string;
  seat: number;
  connected: boolean;
  isHost: boolean;
  sittingOut: boolean;
  chips: number;
  inHand: boolean;
  packed: boolean;
  seen: boolean;
  committed: number;
  isDealer: boolean;
  isActing: boolean;
  /** Viewer's own cards, or cards revealed at showdown / to side-show participants. */
  cards: Card[] | null;
  handName: string | null;
}

/** Personalized Teen Patti state sent to one client. */
export interface TeenPattiPublicState {
  roomCode: string;
  gameType: "teen-patti";
  handId: string | null;
  handNumber: number;
  phase: TeenPattiPhase;
  settings: TeenPattiSettings;
  players: TeenPattiPublicPlayer[];
  yourId: string;
  yourCards: Card[];
  yourHandName: string | null;
  yourHandDescription: string | null;
  dealerId: string | null;
  actingPlayerId: string | null;
  actionDeadline: number | null;
  stake: number;
  /** What a chaal costs the viewer right now (blind = stake, seen = 2× stake). */
  chaalCost: number | null;
  seeCost: number | null;
  raiseTo: number | null;
  raisesRemaining: number;
  canSee: boolean;
  canChaal: boolean;
  canRaise: boolean;
  canPack: boolean;
  canSideshow: boolean;
  sideShowTargetId: string | null;
  /** True only for the challenged defender while a side-show request is pending. */
  canAcceptSideshow: boolean;
  canRefuseSideshow: boolean;
  /** Pending side-show request, if any (never contains cards). */
  sideShowRequest: TeenPattiSideShowRequest | null;
  canShow: boolean;
  pot: number;
  lastAction: TeenPattiActionRecord | null;
  actions: TeenPattiActionRecord[];
  showdown: TeenPattiShowdown | null;
  sideShow: TeenPattiSideShow | null;
  roundResult: TeenPattiRoundResult | null;
  startedAt: number;
}

/** Authoritative Teen Patti state — deck and other hands never leave the server. */
export interface TeenPattiState {
  roomCode: string;
  gameType: "teen-patti";
  handId: string | null;
  handNumber: number;
  phase: TeenPattiPhase;
  settings: TeenPattiSettings;
  deck: Card[];
  /** Initial shuffled order at hand start, retained privately for audit replay. */
  deckOrder: Card[];
  players: TeenPattiPlayerState[];
  dealerId: string | null;
  actingPlayerId: string | null;
  actionDeadline: number | null;
  /** Current blind stake unit (starts at `boot`). */
  stake: number;
  raisesUsed: number;
  /** Number of paid chaal/raise turns so far (used to open side-shows after one cycle). */
  chaalsPlayed: number;
  handPlayerCount: number;
  pot: number;
  turnSeq: number;
  actionSeq: number;
  lastAction: TeenPattiActionRecord | null;
  actions: TeenPattiActionRecord[];
  showdown: TeenPattiShowdown | null;
  sideShowRequest: TeenPattiSideShowRequest | null;
  sideShow: TeenPattiSideShow | null;
  roundResult: TeenPattiRoundResult | null;
  startedAt: number;
  completedAt: number | null;
}

/* ------------------------------------------------------------------ */
/* Callbreak (4-player trick-taking)                                   */
/* ------------------------------------------------------------------ */

export interface CallbreakSettings {
  /** Number of deals in a match. */
  deals: number;
  /** Callbreak is strictly a four-seat game. */
  maxPlayers: number;
  turnSeconds: number;
}
export const DEFAULT_CALLBREAK_SETTINGS: CallbreakSettings = { deals: 5, maxPlayers: 4, turnSeconds: 30 };

export type CallbreakPhase = "WAITING" | "BIDDING" | "PLAYING" | "DEAL_VOID" | "DEAL_COMPLETE" | "MATCH_COMPLETE";
export type CallbreakActionType = "bid" | "play";

export interface CallbreakAction {
  dealId: string;
  type: CallbreakActionType;
  /** 1–13 for `bid`. */
  bid?: number;
  /** Card to play for `play` (e.g. `{ rank: "A", suit: "s" }` or card key `"As"`). */
  card?: Card;
}

export interface CallbreakPlayerState {
  id: string;
  name: string;
  seat: number;
  connected: boolean;
  isHost: boolean;
  sittingOut: boolean;
  /** Forfeited this deal (left / grace expired): house auto-bids 1 and auto-plays their cards. */
  forfeited: boolean;
  /** Dealt into the current deal. */
  inDeal: boolean;
  hand: Card[];
  bid: number | null;
  tricksWon: number;
  /** Cumulative match score in tenths (1 unit = 0.1 point) to avoid float drift. */
  scoreTenths: number;
  /** Score earned on the most recent completed deal, in tenths. */
  lastDealTenths: number;
}

export interface CallbreakTrickPlay {
  playerId: string;
  card: Card;
}

export interface CallbreakCompletedTrick {
  trickNumber: number;
  ledSuit: Suit;
  plays: CallbreakTrickPlay[];
  winnerId: string;
}

export interface CallbreakActionRecord {
  seq: number;
  dealId: string;
  playerId: string;
  type: CallbreakActionType | "timeout" | "auto" | "forced";
  /** Bid value for `bid`, null otherwise. */
  bid: number | null;
  /** Card for `play` actions, null otherwise. */
  card: Card | null;
  trickNumber: number;
  timestamp: number;
}

export interface CallbreakRoundResult {
  dealId: string;
  dealNumber: number;
  matchNumber: number;
  matchDeal: number;
  dealsTotal: number;
  bids: Record<string, number | null>;
  tricks: Record<string, number>;
  dealScores: Record<string, number>;
  dealScoresTenths: Record<string, number>;
  scores: Record<string, number>;
  scoresTenths: Record<string, number>;
  /** Winners of this deal (highest deal score, ties shared). */
  dealWinnerIds: string[];
  /** Highest cumulative score across the match (ties shared). */
  leadersIds: string[];
  matchComplete: boolean;
  matchWinnerIds: string[] | null;
  forfeitedIds: string[];
  completedAt: number | null;
}

export interface CallbreakPublicPlayer {
  id: string;
  name: string;
  seat: number;
  connected: boolean;
  isHost: boolean;
  sittingOut: boolean;
  forfeited: boolean;
  inDeal: boolean;
  cardCount: number;
  bid: number | null;
  tricksWon: number;
  score: number;
  scoreTenths: number;
  lastDealScore: number;
  isDealer: boolean;
  isActing: boolean;
}

/** Personalized Callbreak state sent to one client. */
export interface CallbreakPublicState {
  roomCode: string;
  gameType: "callbreak";
  dealId: string | null;
  dealNumber: number;
  matchNumber: number;
  matchDeal: number;
  phase: CallbreakPhase;
  settings: CallbreakSettings;
  players: CallbreakPublicPlayer[];
  yourId: string;
  yourHand: Card[];
  yourBid: number | null;
  dealerId: string | null;
  currentPlayerId: string | null;
  actingPlayerId: string | null;
  actionDeadline: number | null;
  /** 1-based index of the trick being played (or the completed trick count once the deal is over). */
  trickNumber: number;
  currentTrick: CallbreakTrickPlay[];
  ledSuit: Suit | null;
  /** Viewer must follow this suit (null when free to play anything). */
  mustFollowSuit: Suit | null;
  lastTrick: CallbreakCompletedTrick | null;
  canBid: boolean;
  canPlay: boolean;
  /** Card keys (`"As"`) the viewer may legally play right now. */
  legalCardKeys: string[];
  roundResult: CallbreakRoundResult | null;
  matchWinnerIds: string[] | null;
  lastAction: CallbreakActionRecord | null;
  actions: CallbreakActionRecord[];
  startedAt: number;
}

/** Authoritative Callbreak state — deck and other hands never leave the server. */
export interface CallbreakState {
  roomCode: string;
  gameType: "callbreak";
  dealId: string | null;
  /** Monotonic deals dealt in this room (used for unique round ids). */
  dealNumber: number;
  matchNumber: number;
  /** 1-based position of this deal within the current match. */
  matchDeal: number;
  phase: CallbreakPhase;
  settings: CallbreakSettings;
  deck: Card[];
  deckOrder: Card[];
  players: CallbreakPlayerState[];
  dealerId: string | null;
  currentPlayerId: string | null;
  actingPlayerId: string | null;
  actionDeadline: number | null;
  trickNumber: number;
  currentTrick: CallbreakTrickPlay[];
  ledSuit: Suit | null;
  lastTrick: CallbreakCompletedTrick | null;
  turnSeq: number;
  actionSeq: number;
  lastAction: CallbreakActionRecord | null;
  actions: CallbreakActionRecord[];
  roundResult: CallbreakRoundResult | null;
  matchWinnerIds: string[] | null;
  startedAt: number;
  completedAt: number | null;
}

/* ------------------------------------------------------------------ */
/* Room / lobby (game-agnostic) types                                  */
/* ------------------------------------------------------------------ */

export type RoomStatus = "waiting" | "in_progress" | "closed";

export interface RoomPublicPlayer {
  id: string;
  name: string;
  seat: number;
  isHost: boolean;
  connected: boolean;
  sittingOut: boolean;
  joinedAt: number;
  graceUntil: number | null;
}

export interface RoomPublicSpectator {
  id: string;
  name: string;
  joinedAt: number;
  connected: boolean;
}

export interface RoomPublicState {
  code: string;
  gameType: GameType;
  hostId: string;
  status: RoomStatus;
  settings: AnyRoomSettings;
  players: RoomPublicPlayer[];
  spectators: RoomPublicSpectator[];
  createdAt: number;
  version: number;
  yourId: string;
  youAreHost: boolean;
  yourToken?: string;
  /** Deprecated. Always null; the host explicitly starts each next round. */
  nextHandAt: number | null;
  /** Non-null after a completed round when too few ready seats remain to deal. */
  pause: { reason: "insufficient_players"; minimumPlayers: number; readyPlayers: number } | null;
}

export type ChatKind = "chat" | "dealer" | "system";

export interface ChatMessage {
  id: string;
  roomCode: string;
  playerId: string | null;
  name: string;
  text: string;
  timestamp: number;
  kind: ChatKind;
}

/** Full personalized snapshot of a room. */
export interface RoomView {
  room: RoomPublicState;
  /** Personalized poker projection (null in non-poker rooms). */
  poker: PokerPublicState | null;
  /** Personalized UNO projection (null in non-UNO rooms). */
  uno: UnoPublicState | null;
  rummy: RummyPublicState | null;
  teenPatti: TeenPattiPublicState | null;
  callbreak: CallbreakPublicState | null;
  chat: ChatMessage[];
  serverTime: number;
}

export interface ApiError {
  code: string;
  message: string;
}

export type Ack<T = undefined> = T extends undefined
  ? { ok: true } | { ok: false; error: ApiError }
  : { ok: true; data: T } | { ok: false; error: ApiError };

/* Socket.IO event payloads (client -> server, all with ack) */
export interface CreateRoomPayload {
  name: string;
  /** Which game's engine owns the room. Defaults to hold'em for older clients. */
  gameType?: GameType;
  settings?: Partial<RoomSettings> | Partial<UnoSettings> | Partial<RummySettings> | Partial<TeenPattiSettings> | Partial<CallbreakSettings>;
}
export interface CreateRoomResult {
  code: string;
  playerId: string;
  playerToken: string;
  room: RoomView;
}
export interface JoinRoomPayload {
  code: string;
  name: string;
}
export interface JoinRoomResult {
  code: string;
  playerId: string;
  playerToken: string;
  spectator: boolean;
  room: RoomView;
}
export interface ResumeRoomPayload {
  code: string;
  playerToken: string;
}
export interface RoomActionPayload {
  code: string;
}
export interface UpdateSettingsPayload {
  code: string;
  settings: Partial<RoomSettings> | Partial<UnoSettings> | Partial<RummySettings> | Partial<TeenPattiSettings> | Partial<CallbreakSettings>;
}
export interface KickPlayerPayload {
  code: string;
  playerId: string;
}
export interface GameActionPayload {
  code: string;
  action: GameAction | UnoAction | RummyAction | TeenPattiAction | CallbreakAction;
}
export interface ChatPayload {
  code: string;
  text: string;
}

export interface RoomLookupResult {
  code: string;
  gameType: GameType;
  status: RoomStatus;
}

export interface LedgerHand {
  handId: string;
  roomCode: string;
  gameType: GameType;
  handNumber: number;
  board: Card[];
  potTotal: number;
  winners: WinnerShare[];
  /** Completed game's score/result snapshot, without private in-hand material. */
  game: Record<string, unknown> | null;
  completedAt: number | null;
  actions: PublicAction[];
}
