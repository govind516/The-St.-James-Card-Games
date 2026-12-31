import { useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Check, Copy, Coins, Crown, LogOut, RefreshCw, Sparkles } from "lucide-react";
import {
  callbreakCardKey,
  type CallbreakAction,
  type CallbreakActionRecord,
  type CallbreakCompletedTrick,
  type CallbreakPhase,
  type CallbreakPlayerState,
  type CallbreakPublicPlayer,
  type CallbreakPublicState,
  type CallbreakRoundResult,
  type Card,
  type Rank,
  type Suit,
} from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";
import { useServerNow } from "@/components/LiveTable";
import { formatClock, suitSymbol } from "@/lib/format";
import StatusStrip from "@/components/ui/StatusStrip";
import ClubButton from "@/components/ui/ClubButton";
import { DrawerTab } from "@/components/ui/SideDrawer";
import LiveRoomRail, { type RailFeedItem } from "@/components/ui/LiveRoomRail";
import ShuffleVeil from "@/components/motion/ShuffleVeil";
import PlayingCard from "@/components/PlayingCard";
import { useConfirmedLeave } from "@/lib/useConfirmedLeave";

const SUIT_ORDER: readonly Suit[] = ["c", "d", "h", "s"];
const RANK_ORDER: readonly Rank[] = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"];

function sortHand(hand: readonly Card[]): Card[] {
  return hand.slice().sort((a, b) => {
    const suit = SUIT_ORDER.indexOf(a.suit) - SUIT_ORDER.indexOf(b.suit);
    return suit !== 0 ? suit : RANK_ORDER.indexOf(a.rank) - RANK_ORDER.indexOf(b.rank);
  });
}

function nameOf(players: readonly CallbreakPublicPlayer[], id: string | null | undefined, yourId: string): string {
  if (!id) return "Player";
  if (id === yourId) return "You";
  return players.find((p) => p.id === id)?.name ?? "Player";
}

function score1(tenths: number | undefined): string {
  if (tenths === undefined) return "0.0";
  const value = tenths / 10;
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}`;
}

function total1(tenths: number): string {
  return (tenths / 10).toFixed(1);
}

function playerBadge(p: CallbreakPublicPlayer, cb: CallbreakPublicState): string {
  if (p.forfeited) return "Forfeited · house plays";
  if (!p.inDeal || p.cardCount === 0) {
    if (cb.phase === "DEAL_COMPLETE" || cb.phase === "MATCH_COMPLETE") return "Deal complete";
    return p.sittingOut ? "Sitting out" : "Waiting";
  }
  if (cb.phase === "BIDDING") {
    if (p.isActing) return p.id === cb.yourId ? "Your bid" : "To bid";
    return p.bid !== null ? `Bid ${p.bid}` : "Waiting";
  }
  if (cb.phase === "PLAYING") {
    if (p.isActing) return p.id === cb.yourId ? "Your play" : "To play";
    return p.bid !== null ? `Bid ${p.bid}` : "Playing";
  }
  return p.bid !== null ? `Bid ${p.bid}` : "Waiting";
}

function resultHeadline(result: CallbreakRoundResult, cb: CallbreakPublicState): string {
  const players = cb.players;
  if (result.matchComplete) {
    const winners = (result.matchWinnerIds ?? []).map((id) => nameOf(players, id, cb.yourId));
    const top = result.matchWinnerIds?.[0];
    const topScore = top ? result.scoresTenths[top] ?? 0 : 0;
    if (winners.length > 1) return `Match tied — ${winners.join(" & ")} at ${total1(topScore)}`;
    return `${winners[0] ?? "Player"} wins the match with ${total1(topScore)}`;
  }
  const winners = result.dealWinnerIds.map((id) => nameOf(players, id, cb.yourId));
  const top = result.dealWinnerIds[0];
  const topScore = top ? result.dealScoresTenths[top] ?? 0 : 0;
  if (winners.length > 1) return `Deal shared — ${winners.join(" & ")} at ${score1(topScore)}`;
  return `${winners[0] ?? "Player"} tops deal ${result.matchDeal} at ${score1(topScore)}`;
}

function trickSummary(trick: CallbreakCompletedTrick, cb: CallbreakPublicState): string {
  return `Trick ${trick.trickNumber} · ${nameOf(cb.players, trick.winnerId, cb.yourId)} won with ${suitSymbol(trick.ledSuit)} led`;
}

function cbActionText(action: CallbreakActionRecord, players: readonly CallbreakPublicPlayer[], yourId: string): string {
  const p = players.find((x) => x.id === action.playerId);
  const subject = action.playerId === yourId ? "You" : p?.name ?? "Player";
  switch (action.type) {
    case "bid":
      return `${subject} bid ${action.bid ?? "—"}`;
    case "play":
      return action.card
        ? `${subject} played ${action.card.rank}${suitSymbol(action.card.suit)}`
        : `${subject} played a card`;
    case "timeout":
      return `${subject} ran out of time`;
    case "auto":
      return `${subject} auto-played`;
    case "forced":
      return `${subject} left the table`;
    default:
      return `${subject} acted`;
  }
}

/**
 * Callbreak live table: a four-seat trick board with the shared status strip,
 * clickable legal-card hand dock and a bidding / contract control panel.
 * All rules (follow suit, permanent spades, scoring) are enforced server-side.
 */
export default function CallbreakTable() {
  const view = useRoomStore((s) => s.view);
  const pendingAction = useRoomStore((s) => s.pendingAction);
  const connected = useRoomStore((s) => s.connected);
  const submitAction = useRoomStore((s) => s.submitAction);
  const startGame = useRoomStore((s) => s.startGame);
  const leaveRoom = useConfirmedLeave();
  const setToast = useRoomStore((s) => s.setToast);
  const now = useServerNow();
  const reduceMotion = useReducedMotion();
  const [copied, setCopied] = useState(false);

  const cb = view?.callbreak ?? null;
  if (!view || !cb) return null;

  const room = view.room;
  const dealId = cb.dealId;
  const baseDisabled = pendingAction || !connected || !dealId;
  const players = cb.players.slice().sort((a, b) => a.seat - b.seat);
  const actor = cb.actingPlayerId ? players.find((p) => p.id === cb.actingPlayerId) ?? null : null;
  const me = players.find((p) => p.id === cb.yourId) ?? null;
  const active = cb.phase === "BIDDING" || cb.phase === "PLAYING";
  const yourTurn =
    (cb.phase === "BIDDING" && cb.actingPlayerId === cb.yourId) ||
    (cb.phase === "PLAYING" && cb.actingPlayerId === cb.yourId);
  const deadline = cb.actionDeadline;
  const remainingMs = deadline !== null ? deadline - now : null;
  const legalSet = new Set(cb.legalCardKeys);
  const hand = sortHand(cb.yourHand);
  const result = cb.roundResult;
  const voided = cb.phase === "DEAL_VOID";
  const terminal = cb.phase === "DEAL_COMPLETE" || cb.phase === "MATCH_COMPLETE" || voided;
  const readyPlayers = room.players.filter((p) => p.connected && !p.sittingOut).length;
  const minimumPlayers = room.pause?.minimumPlayers ?? 4;
  const canDealNext =
    room.youAreHost && terminal && !pendingAction && readyPlayers >= minimumPlayers;

  // Seat places: rotate the table so the viewer sits at the bottom.
  const sortedIndex = Math.max(0, players.findIndex((p) => p.id === cb.yourId));
  const seatSlots = new Map<string, number>();
  players.forEach((p, idx) => {
    seatSlots.set(p.id, (idx - sortedIndex + players.length) % players.length);
  });
  const slotClass = (slot: number): string => {
    switch (slot) {
      case 0:
        return "cb-seat--bottom";
      case 1:
        return "cb-seat--left";
      case 2:
        return "cb-seat--top";
      default:
        return "cb-seat--right";
    }
  };

  const send = (action: Omit<CallbreakAction, "dealId">) => {
    if (!dealId || pendingAction) return;
    void submitAction({ ...action, dealId });
  };

  const turnText = (() => {
    switch (cb.phase) {
      case "BIDDING":
        if (cb.actingPlayerId === cb.yourId) return "Your turn to bid";
        return `${actor?.name ?? "Player"} is bidding`;
      case "PLAYING":
        if (cb.actingPlayerId === cb.yourId) {
          return cb.ledSuit ? `Your turn to follow ${suitSymbol(cb.ledSuit)}` : "Your turn to lead";
        }
        return `${actor?.name ?? "Player"} is playing`;
      case "DEAL_COMPLETE":
        return "Deal complete · waiting for the host";
      case "DEAL_VOID":
        return "Deal voided · no points awarded";
      case "MATCH_COMPLETE": {
        const winners = (cb.matchWinnerIds ?? []).map((id) => nameOf(players, id, cb.yourId));
        if (winners.includes("You")) return winners.length > 1 ? "You share the match" : "You win the match";
        return `${winners.join(" & ") || "Player"} win${winners.length === 1 ? "s" : ""} the match`;
      }
      default:
        return "Waiting for the host to deal";
    }
  })();

  const actorLabel = (() => {
    if (terminal) return `Deal ${Math.min(cb.matchDeal || 1, cb.settings.deals)} of ${cb.settings.deals} · Match #${cb.matchNumber}`;
    if (cb.phase === "BIDDING") return `Deal ${Math.min(cb.matchDeal || 1, cb.settings.deals)} of ${cb.settings.deals} · Bidding · Match #${cb.matchNumber}`;
    if (cb.phase === "PLAYING") return `Deal ${Math.min(cb.matchDeal || 1, cb.settings.deals)} of ${cb.settings.deals} · Trick ${cb.trickNumber} of 13`;
    return `Match #${cb.matchNumber}`;
  })();

  const trickLabel =
    cb.phase === "BIDDING"
      ? "Bidding"
      : `${Math.min(13, Math.max(0, cb.trickNumber))} / 13`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setToast({ kind: "info", message: `Room code: ${room.code}` });
    }
  };

  const bidHint = (() => {
    if (cb.phase === "BIDDING") {
      if (cb.canBid) return "Call the number of tricks you will win this deal (1–13). Spades are permanent trump.";
      return actor ? `Waiting for ${actor.name} to bid…` : "Waiting for bids…";
    }
    if (cb.phase === "PLAYING") {
      if (cb.canPlay) {
        if (cb.mustFollowSuit) {
          return `You hold ${suitSymbol(cb.mustFollowSuit)} — you must follow suit. Trumps are never forced.`;
        }
        if (cb.ledSuit) {
          return `${suitSymbol(cb.ledSuit)} was led and you are void — play any card. Spades are permanent trump.`;
        }
        return "You won the last trick — lead any card. Spades are permanent trump.";
      }
      return actor ? `Waiting for ${actor.name} to play…` : "Waiting for the table…";
    }
    if (cb.phase === "DEAL_COMPLETE") {
      return room.youAreHost
        ? `Deal ${Math.min(cb.matchDeal, cb.settings.deals)} of ${cb.settings.deals} is settled. Deal the next one when the table is ready.`
        : "The deal is settled. The host starts the next deal.";
    }
    if (cb.phase === "MATCH_COMPLETE") {
      return room.youAreHost
        ? "Match complete. Start a new match — scores reset and the dealer rotates."
        : "Match complete. The host starts the next match.";
    }
    if (voided) return "The deal was voided because a player left. No points were awarded. The host can deal again when four players are ready.";
    return "Waiting for the host to deal the first hand.";
  })();

  const currentTrick = cb.currentTrick;
  const lastTrick = cb.lastTrick;
  const railFeed: RailFeedItem[] = cb.actions.slice(-6).map((action) => ({
    id: action.seq,
    playerId: action.playerId,
    name: players.find((p) => p.id === action.playerId)?.name ?? "Player",
    text: cbActionText(action, players, cb.yourId),
  }));
  const timerPct =
    remainingMs !== null
      ? Math.max(0, Math.min(100, (remainingMs / Math.max(1, cb.settings.turnSeconds * 1000)) * 100))
      : 0;
  const railStatus = yourTurn ? "Your turn" : actor ? `${actor.name} on the clock` : "Table clock";

  return (
    <section className="cb-table live-cb v3-table" id="cb-table" data-testid="cb-table">
      <h1 className="sr-only">Callbreak table · Deal {cb.matchDeal} of {cb.settings.deals}</h1>
      <StatusStrip
        testId="cb-turn-indicator"
        live={yourTurn}
        turnLabel={turnText}
        turnTestId="cb-turn-status"
        actorLabel={actorLabel}
        timerLabel={remainingMs !== null ? formatClock(remainingMs) : "--:--"}
        timerTestId="cb-turn-timer"
        timerLive={yourTurn}
        items={[
          { label: "Deal", value: `${Math.max(1, Math.min(cb.matchDeal || 1, cb.settings.deals))} / ${cb.settings.deals}`, testId: "cb-status-deal" },
          { label: "Trick", value: trickLabel, testId: "cb-status-trick" },
          { label: "Trump", value: "♠ Spades", testId: "cb-status-trump" },
          { label: "Match", value: `#${cb.matchNumber}`, testId: "cb-status-match" },
        ]}
        actions={
          <>
            <DrawerTab label="Table talk" message />
            <ClubButton
              variant="ghost"
              size="sm"
              data-testid="cb-copy-room-code-btn"
              onClick={() => void handleCopy()}
              icon={copied ? <Check size={14} /> : <Copy size={14} />}
            >
              {copied ? "Copied" : `Code ${room.code}`}
            </ClubButton>
            {room.youAreHost && terminal && (
              <ClubButton
                variant="gold"
                size="sm"
                data-testid="cb-next-deal-btn"
                disabled={!canDealNext}
                onClick={() => void startGame()}
                icon={<RefreshCw size={14} />}
              >
                {room.pause
                  ? `Need ${room.pause.minimumPlayers}+ players`
                  : cb.phase === "MATCH_COMPLETE"
                    ? "Start new match"
                    : voided ? "Deal again" : "Deal next deal"}
              </ClubButton>
            )}
            <ClubButton
              variant="ghost"
              size="sm"
              data-testid="cb-leave-room-btn"
              onClick={() => void leaveRoom()}
              icon={<LogOut size={14} />}
            >
              Leave
            </ClubButton>
          </>
        }
      />

      <div className="tp-room-layout">
        <div className="tp-play">
      <div className="cb-table__board ui-felt-panel">
        <div className="cb-felt-mark" aria-hidden="true">
          <Sparkles size={16} />
          <span>STJ · CALLBREAK</span>
        </div>

        <div className="cb-seats" data-testid="cb-seats">
          {players.map((p) => {
            const slot = seatSlots.get(p.id) ?? 0;
            const isYou = p.id === cb.yourId;
            const acting = active && p.isActing;
            const played =
              currentTrick.find((play) => play.playerId === p.id) ??
              (currentTrick.length === 0 ? lastTrick?.plays.find((play) => play.playerId === p.id) : undefined);
            const showingLast = currentTrick.length === 0 && !!lastTrick && !!played;
            const wonLast = showingLast && lastTrick?.winnerId === p.id;
            return (
              <motion.div
                layout={!reduceMotion}
                key={p.id}
                className={`cb-seat ${slotClass(slot)}${acting ? " cb-seat--acting" : ""}${
                  isYou ? " cb-seat--you" : ""
                }${p.forfeited ? " cb-seat--forfeited" : ""}${!p.connected ? " cb-seat--offline" : ""}${
                  !p.inDeal || p.sittingOut ? " cb-seat--out" : ""
                }${wonLast ? " cb-seat--trick-winner" : ""}`}
                data-testid="cb-player"
                data-player-id={p.id}
              >
                <div className="cb-seat__head">
                  <span className="cb-seat__avatar" aria-hidden="true">
                    {p.name[0]?.toUpperCase() ?? "?"}
                  </span>
                  <span className="cb-seat__name">
                    {p.name}
                    {isYou ? " (you)" : ""}
                  </span>
                  {p.isDealer && (
                    <span className="cb-seat__badge cb-seat__badge--dealer">
                      <Crown size={10} /> Dealer
                    </span>
                  )}
                </div>
                <div className="cb-seat__meta">
                  <span className="cb-seat__status">{playerBadge(p, cb)}</span>
                  <span className="cb-seat__contract">
                    Bid <strong>{p.bid ?? "—"}</strong> · Tricks <strong>{p.tricksWon}</strong>
                  </span>
                  <span className="cb-seat__score" title="Cumulative match score">
                    {total1(p.scoreTenths)} pts
                  </span>
                </div>
                <div className="cb-seat__foot">
                  <span className="cb-seat__cards">{p.cardCount} cards</span>
                  {p.scoreTenths !== 0 && p.lastDealScore !== 0 && (
                    <span className={`cb-seat__delta${p.lastDealScore > 0 ? " cb-seat__delta--plus" : " cb-seat__delta--minus"}`}>
                      deal {score1(Math.round(p.lastDealScore * 10))}
                    </span>
                  )}
                </div>
                {played && (
                  <motion.div
                    className={`cb-seat__played${wonLast ? " cb-seat__played--winner" : ""}`}
                    data-testid="cb-played-card"
                    initial={reduceMotion ? false : { opacity: 0, scale: 0.86, y: 6 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    transition={{ duration: reduceMotion ? 0 : 0.18 }}
                  >
                    <PlayingCard card={played.card} />
                    {wonLast && <span>Won trick</span>}
                  </motion.div>
                )}
              </motion.div>
            );
          })}

          <div className="cb-trick-area" data-testid="cb-trick-area">
            <AnimatePresence mode="wait">
              {voided ? (
                <motion.div
                  key={`cb-void-${cb.dealId}`}
                  className="cb-result cb-result--voided"
                  data-testid="cb-voided-notice"
                  role="status"
                  initial={reduceMotion ? false : { opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reduceMotion ? 0 : 0.2 }}
                >
                  <p className="cb-result__kicker">Deal voided</p>
                  <h3>No points were awarded</h3>
                  <p className="cb-result__note">A player left during the deal. The host can deal again when four players are ready.</p>
                </motion.div>
              ) : terminal && result ? (
                <motion.div
                  key={`cb-result-${result.dealId}-${cb.phase}`}
                  className="cb-result"
                  data-testid="cb-result"
                  role="status"
                  initial={reduceMotion ? false : { opacity: 0, y: 12, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reduceMotion ? 0 : 0.22, ease: "easeOut" }}
                >
                  <p className="cb-result__kicker">
                    {cb.phase === "MATCH_COMPLETE"
                      ? `Match ${result.matchNumber} complete`
                      : `Deal ${result.matchDeal} of ${result.dealsTotal} complete`}
                  </p>
                  <h3>{resultHeadline(result, cb)}</h3>
                  <div className="cb-scores" data-testid="cb-scores">
                    {players.map((p) => {
                      const winnerIds = cb.phase === "MATCH_COMPLETE" ? result.matchWinnerIds ?? [] : result.dealWinnerIds;
                      const won = winnerIds.includes(p.id);
                      return (
                        <span key={p.id} className={`cb-score${won ? " cb-score--winner" : ""}`}>
                          <strong>{nameOf(players, p.id, cb.yourId)}</strong>
                          <em>b {result.bids[p.id] ?? "—"}</em>
                          <em>t {result.tricks[p.id] ?? 0}</em>
                          <em className={(result.dealScoresTenths[p.id] ?? 0) >= 0 ? "cb-score__plus" : "cb-score__minus"}>
                            deal {score1(result.dealScoresTenths[p.id])}
                          </em>
                          <span>total {total1(result.scoresTenths[p.id] ?? 0)}</span>
                        </span>
                      );
                    })}
                  </div>
                  {result.forfeitedIds.length > 0 && (
                    <p className="cb-result__note" data-testid="cb-forfeited-note">
                      House auto-played for {result.forfeitedIds.map((id) => nameOf(players, id, cb.yourId)).join(", ")}.
                    </p>
                  )}
                </motion.div>
              ) : (
                <motion.div
                  key={`cb-trick-${cb.dealId}-${cb.phase}-${cb.trickNumber}`}
                  className="cb-trick-copy"
                  initial={reduceMotion ? false : { opacity: 0.4 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reduceMotion ? 0 : 0.16 }}
                >
                  <span className="cb-trick-copy__label" data-testid="cb-trick-label">
                    {cb.phase === "BIDDING"
                      ? "Bidding phase"
                      : `Trick ${Math.min(13, Math.max(1, cb.trickNumber))} of 13`}
                  </span>
                  <strong className="cb-trick-copy__title">
                    {cb.phase === "BIDDING"
                      ? "Call your tricks"
                      : cb.ledSuit
                        ? `Led suit ${suitSymbol(cb.ledSuit)}${cb.ledSuit === "s" ? " · trump" : ""}`
                        : "Opening lead"}
                  </strong>
                  <span className="cb-trick-copy__note">
                    {cb.phase === "BIDDING"
                      ? `${players.filter((p) => p.bid !== null && p.inDeal).length} of ${players.filter((p) => p.inDeal).length} bids in · spades trump`
                      : currentTrick.length > 0
                        ? lastTrick
                          ? trickSummary(lastTrick, cb)
                          : "Highest trump or highest led-suit card takes the trick"
                        : lastTrick
                          ? trickSummary(lastTrick, cb)
                          : "Spades are permanent trump"}
                  </span>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      <div className="player-dock cb-dock" data-testid="player-dock">
        <div className="cb-hand-wrap ui-dock-panel" data-testid="cb-hand">
          <div className="cb-hand-heading">
            <span>
              {me?.inDeal
                ? me.forfeited
                  ? "Your hand · forfeited (house auto-plays)"
                  : "Your hand"
                : "Watching this deal"}
            </span>
            <span>
              {cb.yourBid !== null ? `Bid ${cb.yourBid}` : "No bid yet"}
              {me?.inDeal ? ` · ${me.tricksWon} trick${me.tricksWon === 1 ? "" : "s"}` : ""}
              {cb.mustFollowSuit && cb.canPlay ? ` · follow ${suitSymbol(cb.mustFollowSuit)}` : ""}
            </span>
          </div>
          <div className="cb-hand" tabIndex={0} aria-label="Your cards" data-testid="cb-hand-cards">
            {hand.length === 0 ? (
              <p className="cb-hand__empty">
                {terminal || cb.phase === "WAITING"
                      ? voided ? "The deal was voided — no points were awarded." : "No cards — the deal is complete."
                  : "No cards dealt to you this deal."}
              </p>
            ) : (
              hand.map((card, index) => {
                const key = callbreakCardKey(card);
                const legal = cb.canPlay && cb.legalCardKeys.length > 0 && legalSet.has(key);
                const playable = legal && !baseDisabled;
                const muted = cb.canPlay && !legal;
                return (
                  <motion.button
                    key={`${cb.dealId ?? "deal"}-${key}`}
                    type="button"
                    className={`cb-card${legal ? " cb-card--legal" : ""}${muted ? " cb-card--muted" : ""}${
                      cb.mustFollowSuit === card.suit && cb.canPlay ? " cb-card--follow" : ""
                    }`}
                    data-testid="cb-hand-card"
                    data-card-key={key}
                    data-legal={legal ? "true" : "false"}
                    disabled={!playable}
                    onClick={() => send({ type: "play", card })}
                    aria-label={`${card.rank} of ${suitSymbol(card.suit)}${legal ? " — legal play" : ""}`}
                    initial={reduceMotion ? false : { opacity: 0, y: 22, scale: 0.92 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    whileHover={reduceMotion || !playable ? undefined : { y: -8, scale: 1.04 }}
                    whileTap={reduceMotion || !playable ? undefined : { scale: 0.95 }}
                    transition={{
                      duration: reduceMotion ? 0 : 0.3,
                      delay: reduceMotion ? 0 : Math.min(index, 9) * 0.025,
                      ease: [0.22, 1, 0.36, 1],
                    }}
                  >
                    <PlayingCard card={card} />
                  </motion.button>
                );
              })
            )}
          </div>
        </div>

        <div className="cb-controls ui-dock-panel" data-testid="cb-controls">
          {cb.phase === "BIDDING" && (
            <>
              <div className="cb-controls__head">
                <span>
                  <Coins size={13} /> Bid your tricks
                </span>
                <small>{cb.canBid ? "1 – 13" : "Waiting"}</small>
              </div>
              <div className="cb-bid-grid" data-testid="cb-bid-buttons">
                {Array.from({ length: 13 }, (_, i) => i + 1).map((n) => (
                  <ClubButton
                    key={n}
                    variant="secondary"
                    size="sm"
                    className="cb-bid-btn"
                    data-testid={`cb-bid-${n}`}
                    disabled={!cb.canBid || baseDisabled}
                    onClick={() => send({ type: "bid", bid: n })}
                    aria-label={`Bid ${n} tricks`}
                  >
                    {n}
                  </ClubButton>
                ))}
              </div>
            </>
          )}
          {cb.phase === "PLAYING" && (
            <div className="cb-contract" data-testid="cb-contract">
              <span className="cb-controls__label">Your contract</span>
              <div className="cb-contract__grid">
                <span>
                  <em>Bid</em>
                  <strong>{me?.bid ?? "—"}</strong>
                </span>
                <span>
                  <em>Won</em>
                  <strong>{me?.tricksWon ?? 0}</strong>
                </span>
                <span>
                  <em>Score</em>
                  <strong>{total1(me?.scoreTenths ?? 0)}</strong>
                </span>
                <span>
                  <em>Cards</em>
                  <strong>{hand.length}</strong>
                </span>
              </div>
            </div>
          )}
          {terminal && result && (
            <div className="cb-contract cb-contract--done" data-testid="cb-contract">
              <span className="cb-controls__label">
                {cb.phase === "MATCH_COMPLETE" ? "Match settled" : "Deal settled"}
              </span>
              <div className="cb-contract__grid">
                {(cb.phase === "MATCH_COMPLETE" ? players : players.slice().sort((a, b) => (result.scoresTenths[b.id] ?? 0) - (result.scoresTenths[a.id] ?? 0))).map((p) => (
                  <span key={p.id}>
                    <em>{nameOf(players, p.id, cb.yourId)}</em>
                    <strong>{total1(result.scoresTenths[p.id] ?? 0)}</strong>
                  </span>
                ))}
              </div>
              {room.youAreHost ? (
                <ClubButton
                  variant="gold"
                  size="sm"
                  block
                  data-testid="cb-dock-next-deal-btn"
                  disabled={!canDealNext}
                  onClick={() => void startGame()}
                  icon={<RefreshCw size={13} />}
                >
                  {cb.phase === "MATCH_COMPLETE" ? "Start new match" : "Deal next deal"}
                </ClubButton>
              ) : (
                <span className="cb-hint">Waiting for the host to deal…</span>
              )}
            </div>
          )}
          {voided && (
            <div className="cb-contract cb-contract--done" data-testid="cb-contract-voided">
              <span className="cb-controls__label">Deal voided · no score</span>
              <span className="cb-hint">The host can deal again once four players are ready.</span>
              {room.youAreHost && <ClubButton variant="gold" size="sm" block data-testid="cb-dock-next-deal-btn" disabled={!canDealNext} onClick={() => void startGame()} icon={<RefreshCw size={13} />}>
                {room.pause ? `Need ${room.pause.minimumPlayers}+ players` : "Deal again"}
              </ClubButton>}
            </div>
          )}
          {cb.phase === "WAITING" && (
            <div className="cb-contract cb-contract--done">
              <span className="cb-controls__label">Table waiting</span>
              <span className="cb-hint">The host deals the first hand once four players are ready.</span>
            </div>
          )}
          {cb.phase !== "WAITING" && (
            <span className="cb-hint" data-testid="cb-action-hint">
              {bidHint}
            </span>
          )}
        </div>
      </div>
        </div>

        <LiveRoomRail
          gameLabel="Callbreak"
          handLabel={`Deal ${Math.max(1, Math.min(cb.matchDeal || 1, cb.settings.deals))} of ${cb.settings.deals}`}
          dealerName={players.find((p) => p.isDealer)?.name ?? null}
          seatedCount={players.length}
          players={players}
          statusLabel={railStatus}
          timerLabel={remainingMs !== null ? formatClock(remainingMs) : "--:--"}
          timerPct={timerPct}
          feed={railFeed}
          feedEmpty="The first bid or card play will be recorded here."
        />
      </div>

      <ShuffleVeil trigger={dealId} />
    </section>
  );
}
