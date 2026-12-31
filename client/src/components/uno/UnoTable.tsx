import { useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  LogOut,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import {
  UNO_COLORS,
  colorLabel,
  unoCardLabel,
  type UnoAction,
  type UnoActionRecord,
  type UnoCard,
  type UnoColor,
  type UnoPublicPlayer,
  type UnoPublicState,
  type UnoRoundResult,
} from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";
import { useServerNow } from "@/components/LiveTable";
import { formatClock } from "@/lib/format";
import StatusStrip from "@/components/ui/StatusStrip";
import ClubButton from "@/components/ui/ClubButton";
import { DrawerTab } from "@/components/ui/SideDrawer";
import LiveRoomRail, { type RailFeedItem } from "@/components/ui/LiveRoomRail";
import ShuffleVeil from "@/components/motion/ShuffleVeil";
import { useConfirmedLeave } from "@/lib/useConfirmedLeave";

const COLOR_TEST_IDS: Record<UnoColor, string> = {
  red: "uno-color-red",
  yellow: "uno-color-yellow",
  green: "uno-color-green",
  blue: "uno-color-blue",
};

function cardSymbol(card: UnoCard): string {
  switch (card.kind) {
    case "number":
      return String(card.value ?? 0);
    case "skip":
      return "⊘";
    case "reverse":
      return "⇄";
    case "draw_two":
      return "+2";
    case "wild":
      return "W";
    case "wild_draw_four":
      return "+4";
  }
}

function cardShort(card: UnoCard): string {
  switch (card.kind) {
    case "number":
      return String(card.value ?? 0);
    case "skip":
      return "Skip";
    case "reverse":
      return "Rev";
    case "draw_two":
      return "+2";
    case "wild":
      return "Wild";
    case "wild_draw_four":
      return "+4";
  }
}

function CardFace({
  card,
  size = "md",
  layoutId,
  delay = 0,
}: {
  card: UnoCard;
  size?: "sm" | "md" | "lg";
  layoutId?: string;
  delay?: number;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.span
      layoutId={layoutId}
      layout={layoutId ? true : undefined}
      className={`uno-card uno-card--${card.color} uno-card--${size}`}
      data-testid="uno-card"
      data-card-id={card.id}
      aria-label={unoCardLabel(card)}
      initial={reduce ? false : { opacity: 0, y: 24, x: 14, rotateY: 28, rotate: 5, scale: 0.88 }}
      animate={{ opacity: 1, x: 0, y: 0, rotateY: 0, rotate: 0, scale: 1 }}
      transition={{ duration: reduce ? 0 : 0.34, delay: reduce ? 0 : delay, ease: [0.22, 1, 0.36, 1] }}
    >
      <span className="uno-card__corner">{cardShort(card)}</span>
      <span className="uno-card__center">{cardSymbol(card)}</span>
      <span className="uno-card__label">{unoCardLabel(card)}</span>
    </motion.span>
  );
}

function playerStatus(p: UnoPublicPlayer, uno: UnoPublicState): string {
  if (!p.connected) return "Reconnecting";
  if (p.forfeited) return "Forfeited";
  if (p.sittingOut) return "Sitting out";
  if (uno.phase === "AWAITING_UNO_CHALLENGE" && uno.pendingUnoPlayerId === p.id) return "Must call UNO";
  if (p.isActing) return p.id === uno.yourId ? "Your turn" : "To act";
  if (p.isDealer) return "Dealer";
  return "Waiting";
}

function resultHeadline(result: UnoRoundResult, uno: UnoPublicState): string {
  if (result.matchComplete) {
    const winner = uno.players.find((p) => p.id === result.matchWinnerId);
    return `${winner?.name ?? result.winnerName} wins the match`;
  }
  return `${result.winnerName} wins round ${result.roundNumber}`;
}

function unoActionText(action: UnoActionRecord, players: readonly UnoPublicPlayer[], yourId: string): string {
  const p = players.find((x) => x.id === action.playerId);
  const subject = action.playerId === yourId ? "You" : p?.name ?? "Player";
  const card = action.card ? unoCardLabel(action.card) : "a card";
  switch (action.type) {
    case "play":
      return `${subject} played ${card}`;
    case "draw":
      return `${subject} drew ${action.drawCount} card${action.drawCount === 1 ? "" : "s"}`;
    case "pass":
      return `${subject} passed`;
    case "choose_color":
      return `${subject} chose ${action.color ? colorLabel(action.color) : "a color"}`;
    case "call_uno":
      return `${subject} called UNO`;
    case "challenge_uno":
      return `${subject} challenged UNO`;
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
 * UNO live table. Built from the same shared status strip, buttons, panel
 * surfaces and side drawer as the Poker table; only the card felt is UNO's.
 * Everything is UX only — the server engine re-validates every action.
 */
export default function UnoTable() {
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

  const uno = view?.uno ?? null;
  if (!view || !uno) return null;

  const room = view.room;
  const roundId = uno.roundId;
  const active =
    uno.phase === "AWAITING_PLAY" ||
    uno.phase === "AWAITING_WILD_COLOR" ||
    uno.phase === "AWAITING_UNO_CHALLENGE";
  const baseDisabled = pendingAction || !connected || !roundId;
  const legalSet = new Set(uno.legalCardIds);
  const jumpSet = new Set(uno.jumpInCardIds);
  const actor = uno.actingPlayerId ? uno.players.find((p) => p.id === uno.actingPlayerId) : null;
  const current = uno.currentPlayerId ? uno.players.find((p) => p.id === uno.currentPlayerId) : null;
  const pendingUnoPlayer = uno.pendingUnoPlayerId
    ? uno.players.find((p) => p.id === uno.pendingUnoPlayerId)
    : null;
  const deadline = uno.actionDeadline;
  const remainingMs = deadline !== null ? deadline - now : null;
  const yourTurn = uno.actingPlayerId === uno.yourId || uno.pendingWildPlayerId === uno.yourId;
  const result = uno.roundResult;

  const send = async (action: Omit<UnoAction, "roundId">) => {
    if (!roundId || pendingAction) return;
    await submitAction({ ...action, roundId } as UnoAction);
  };

  const turnText = (() => {
    switch (uno.phase) {
      case "AWAITING_PLAY":
        if (uno.actingPlayerId === uno.yourId) return "Your turn to play";
        return `${actor?.name ?? current?.name ?? "Player"}'s turn to play`;
      case "AWAITING_WILD_COLOR":
        if (uno.pendingWildPlayerId === uno.yourId) return "Choose the wild color";
        return `${uno.players.find((p) => p.id === uno.pendingWildPlayerId)?.name ?? "Player"} is choosing a color`;
      case "AWAITING_UNO_CHALLENGE":
        if (uno.canChallengeUno) return "Challenge UNO before the window closes";
        if (uno.pendingUnoPlayerId === uno.yourId) return "You have one card — call UNO now";
        return `${pendingUnoPlayer?.name ?? "Player"} must call UNO`;
      case "ROUND_COMPLETE":
        return result ? resultHeadline(result, uno) : "Round complete";
      default:
        return "Waiting for the host to deal";
    }
  })();

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setToast({ kind: "info", message: `Room code: ${room.code}` });
    }
  };

  const canDealNext =
    room.youAreHost &&
    uno.phase === "ROUND_COMPLETE" &&
    !active &&
    !pendingAction &&
    room.players.filter((p) => p.connected && !p.sittingOut).length >= (room.pause?.minimumPlayers ?? 2) &&
    !!(result ?? null);

  const headerLabel = result && result.matchComplete
    ? "Start new match"
    : result && result.autoNextRound
      ? "Deal next round"
      : "Play another round";

  const currentColorLabel = uno.currentColor ? colorLabel(uno.currentColor) : "None yet";

  const railFeed: RailFeedItem[] = uno.actions.slice(-6).map((action) => ({
    id: action.seq,
    playerId: action.playerId,
    name: uno.players.find((p) => p.id === action.playerId)?.name ?? "Player",
    text: unoActionText(action, uno.players, uno.yourId),
  }));
  const timerPct =
    remainingMs !== null
      ? Math.max(0, Math.min(100, (remainingMs / Math.max(1, uno.settings.turnSeconds * 1000)) * 100))
      : 0;
  const railStatus =
    yourTurn && active ? "Your turn" : actor ? `${actor.name} on the clock` : current ? `${current.name} on the clock` : "Table clock";

  return (
    <section className="uno-table live-uno v3-table" id="uno-table" data-testid="uno-table">
      <h1 className="sr-only">UNO table · Round {uno.roundNumber}</h1>
      <StatusStrip
        testId="uno-turn-indicator"
        live={yourTurn && active}
        turnLabel={turnText}
        turnTestId="uno-turn-status"
        actorLabel={
          active && uno.phase === "AWAITING_PLAY" && current
            ? `Round ${uno.roundNumber} · ${current.name}`
            : active && uno.phase === "AWAITING_WILD_COLOR" && actor
              ? `Round ${uno.roundNumber} · ${actor.name}`
              : `Round ${uno.roundNumber || "—"}`
        }
        timerLabel={remainingMs !== null ? formatClock(remainingMs) : "--:--"}
        timerTestId="uno-turn-timer"
        timerLive={yourTurn && active}
        items={[
          {
            value: (
              <>
                {uno.direction === 1 ? <ArrowDown size={13} /> : <ArrowUp size={13} />}
                {uno.direction === 1 ? "Clockwise" : "Counter-clockwise"}
              </>
            ),
            testId: "uno-direction",
            className: "status-strip__item--direction",
          },
          { label: "Draw pile", value: uno.drawPileCount, testId: "uno-draw-pile-count" },
          { label: "Discard", value: uno.discardCount, testId: "uno-discard-pile-count" },
        ]}
        actions={
          <>
            <DrawerTab label="Table talk" message />
            <ClubButton
              variant="ghost"
              size="sm"
              className="uno-btn uno-btn--ghost"
              data-testid="uno-copy-room-code-btn"
              onClick={() => void handleCopy()}
              icon={copied ? <Check size={14} /> : <Copy size={14} />}
            >
              {copied ? "Copied" : `Code ${room.code}`}
            </ClubButton>
            {room.youAreHost && uno.phase === "ROUND_COMPLETE" && (
              <ClubButton
                variant="primary"
                size="sm"
                className="uno-btn uno-btn--primary"
                data-testid="uno-next-round-btn"
                disabled={!canDealNext}
                onClick={() => void startGame()}
                icon={<RefreshCw size={14} />}
              >
                {room.pause ? `Need ${room.pause.minimumPlayers}+ players` : headerLabel}
              </ClubButton>
            )}
            <ClubButton
              variant="ghost"
              size="sm"
              className="uno-btn uno-btn--ghost"
              data-testid="uno-leave-room-btn"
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
      <div className="uno-table__board ui-felt-panel">
        <div className="uno-felt-mark" aria-hidden="true">
          <Sparkles size={16} />
          <span>STJ · UNO</span>
        </div>
        <div className="uno-piles">
          <div className="uno-pile-block">
            <span className="uno-pile-label">Draw pile</span>
            <button
              type="button"
              className="uno-draw-btn"
              data-testid="uno-draw-pile"
              disabled={!uno.canDraw || baseDisabled}
              onClick={() => void send({ type: "draw" })}
              title={
                uno.canDraw
                  ? uno.pendingDraw > 0
                    ? `Take +${uno.pendingDraw} cards`
                    : "Draw a card"
                  : "You cannot draw right now"
              }
            >
              <motion.span
                className="uno-card uno-card--back uno-card--md"
                key={`draw-pile-${uno.drawPileCount}`}
                initial={reduceMotion ? false : { scale: 0.9, opacity: 0.55 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ duration: reduceMotion ? 0 : 0.2 }}
                aria-hidden="true"
              >
                <span className="uno-card__center">UNO</span>
                <span className="uno-card__label">St. James</span>
              </motion.span>
              <span className="uno-draw-btn__label">
                {uno.pendingDraw > 0 ? `Take +${uno.pendingDraw}` : `Draw (${uno.drawPileCount})`}
              </span>
            </button>
          </div>

          <div className="uno-pile-block uno-pile-block--discard">
            <span className="uno-pile-label">Discard pile</span>
            <div className="uno-discard-pile" data-testid="uno-discard-pile">
              {uno.topCard ? (
                <CardFace key={uno.topCard.id} card={uno.topCard} size="lg" layoutId={`uno-card-${uno.topCard.id}`} />
              ) : (
                <span className="uno-card uno-card--empty uno-card--lg">
                  <span className="uno-card__center">—</span>
                </span>
              )}
            </div>
            <span className="uno-current-color" data-testid="uno-current-color">
              Active color:{" "}
              <strong
                className={uno.currentColor ? `uno-color-text uno-color-text--${uno.currentColor}` : ""}
              >
                {currentColorLabel}
              </strong>
            </span>
            {uno.pendingDraw > 0 && (
              <span className="uno-pending-draw" data-testid="uno-pending-draw">
                Pending draw: +{uno.pendingDraw}
                {uno.pendingDrawType === "wild_draw_four" ? " (Wild Draw Four)" : " (Draw Two)"}
              </span>
            )}
          </div>

          <div className="uno-board-notes">
            <span className="uno-pile-label">House rules</span>
            <span className="uno-rule-chip">{uno.settings.stacking ? "Stacking on" : "Stacking off"}</span>
            <span className="uno-rule-chip">{uno.settings.jumpIn ? "Jump-in on" : "Jump-in off"}</span>
            <span className="uno-rule-chip">{uno.settings.mustCallUno ? "Must-call UNO on" : "Must-call UNO off"}</span>
            {uno.settings.playToPoints && (
              <span className="uno-rule-chip">First to {uno.settings.targetPoints} pts</span>
            )}
          </div>
        </div>

        <AnimatePresence>
          {uno.canChooseColor && (
            <motion.div
              className="uno-color-picker"
              data-testid="uno-color-picker"
              initial={reduceMotion ? false : { opacity: 0, y: 10, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.97 }}
              transition={{ duration: reduceMotion ? 0 : 0.18 }}
            >
              <span>Choose the wild color</span>
              <div className="uno-color-picker__buttons">
                {UNO_COLORS.map((color) => (
                  <ClubButton
                    key={color}
                    variant="ghost"
                    className={`uno-color-btn uno-color-btn--${color}`}
                    data-testid={COLOR_TEST_IDS[color]}
                    disabled={baseDisabled}
                    onClick={() => void send({ type: "choose_color", color })}
                  >
                    {colorLabel(color)}
                  </ClubButton>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        {uno.phase === "AWAITING_WILD_COLOR" && !uno.canChooseColor && (
          <p className="uno-wild-waiting" data-testid="uno-wild-waiting">
            Waiting for{" "}
            {uno.players.find((p) => p.id === uno.pendingWildPlayerId)?.name ?? "the acting player"} to
            choose a color…
          </p>
        )}

        <AnimatePresence>
          {result && (
            <motion.div
              className="uno-result"
              data-testid="uno-round-result"
              role="status"
              initial={reduceMotion ? false : { opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduceMotion ? 0 : 0.24, ease: "easeOut" }}
            >
              <div className="uno-result__copy">
                <p className="uno-kicker">
                  {result.reason === "empty_hand" ? "Empty hand" : "Last player standing"}
                </p>
                <h3>{resultHeadline(result, uno)}</h3>
                <p className="uno-muted">
                  {result.winnerName} scored {result.pointsAwarded} points from the remaining cards.
                  {result.matchComplete
                    ? " Match complete."
                    : result.autoNextRound
                      ? " The host can deal the next round when everyone is ready."
                      : " The host can start another round, or players may leave."}
                </p>
              </div>
              <div className="uno-scores" data-testid="uno-scores">
                {uno.players
                  .slice()
                  .sort((a, b) => a.seat - b.seat)
                  .map((p) => (
                    <span
                      key={p.id}
                      className={
                        p.id === result.matchWinnerId
                          ? "uno-score uno-score--winner"
                          : p.id === result.winnerId
                            ? "uno-score uno-score--round"
                            : "uno-score"
                      }
                    >
                      {p.name}: <strong>{result.scores[p.id] ?? p.score}</strong>
                    </span>
                  ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <div className="uno-players" data-testid="uno-players">
        {uno.players
          .slice()
          .sort((a, b) => a.seat - b.seat)
          .map((p) => (
            <div
              key={p.id}
              className={`uno-player ${p.isActing ? "uno-player--acting" : ""} ${
                p.id === uno.yourId ? "uno-player--you" : ""
              } ${!p.connected ? "uno-player--offline" : ""} ${p.forfeited ? "uno-player--out" : ""}`}
              data-testid="uno-player"
              data-player-id={p.id}
            >
              <span className="uno-player__seat">{p.seat + 1}</span>
              <span className="uno-player__name">
                {p.name}
                {p.id === uno.yourId ? " (you)" : ""}
              </span>
              {p.isDealer && <span className="uno-player__badge">Dealer</span>}
              <span className="uno-player__cards">{p.cardCount} cards</span>
              <span className="uno-player__score">{p.score} pts</span>
              <span className="uno-player__status">{playerStatus(p, uno)}</span>
            </div>
          ))}
      </div>

      <div className="player-dock uno-dock" data-testid="player-dock">
        <div className="uno-hand-wrap ui-dock-panel">
          <div className="uno-hand-heading">
            <span>
              {room.players.some((p) => p.id === room.yourId) ? "Your hand" : "Watching this round"}
            </span>
            <span>{uno.yourHand.length} cards</span>
          </div>
          <div className="uno-hand" tabIndex={0} aria-label="Your cards" data-testid="uno-hand">
            {uno.yourHand.length === 0 ? (
              <p className="uno-muted">No cards in hand.</p>
            ) : (
              uno.yourHand.map((card, index) => {
                const legal = legalSet.has(card.id);
                const jump = jumpSet.has(card.id);
                return (
                  <motion.button
                    key={card.id}
                    type="button"
                    layout={!reduceMotion}
                    className={`uno-hand-card ${legal ? "uno-hand-card--legal" : "uno-hand-card--disabled"} ${
                      jump ? "uno-hand-card--jump" : ""
                    }`}
                    data-testid="uno-hand-card"
                    data-card-id={card.id}
                    data-legal={legal ? "true" : "false"}
                    disabled={!legal || baseDisabled}
                    onClick={() => void send({ type: "play", cardId: card.id })}
                    title={
                      legal
                        ? jump
                          ? `Jump in with ${unoCardLabel(card)}`
                          : `Play ${unoCardLabel(card)}`
                        : `${unoCardLabel(card)} cannot be played now`
                    }
                    initial={reduceMotion ? false : { opacity: 0, y: 28, scale: 0.9 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    whileHover={reduceMotion || !legal ? undefined : { y: -12, rotate: index % 2 ? 2 : -2, scale: 1.055, zIndex: 4 }}
                    whileTap={reduceMotion ? undefined : { scale: 0.94, rotate: index % 2 ? -2 : 2 }}
                    transition={{
                      duration: reduceMotion ? 0 : 0.4,
                      delay: reduceMotion ? 0 : Math.min(index, 7) * 0.06,
                      ease: [0.22, 1, 0.36, 1],
                    }}
                  >
                    <CardFace card={card} size="md" layoutId={`uno-card-${card.id}`} />
                    {jump && <span className="uno-hand-card__tag">Jump-in</span>}
                  </motion.button>
                );
              })
            )}
          </div>
        </div>

        <div className="uno-controls ui-dock-panel" data-testid="uno-controls">
          <div className="uno-controls__buttons">
            <ClubButton
              variant="gold"
              className="uno-btn uno-btn--warn"
              data-testid="uno-call-btn"
              disabled={!uno.canCallUno || baseDisabled}
              onClick={() => void send({ type: "call_uno" })}
              title={
                uno.settings.mustCallUno
                  ? "Call UNO on one remaining card"
                  : "Must-call-UNO is off in this room"
              }
            >
              Call UNO
            </ClubButton>
            <ClubButton
              variant="danger"
              className="uno-btn uno-btn--danger"
              data-testid="uno-challenge-btn"
              disabled={!uno.canChallengeUno || baseDisabled || !uno.pendingUnoPlayerId}
              onClick={() =>
                void send({ type: "challenge_uno", targetId: uno.pendingUnoPlayerId ?? undefined })
              }
            >
              Challenge UNO
            </ClubButton>
            {uno.canPass && (
              <ClubButton
                variant="secondary"
                className="uno-btn uno-btn--primary"
                data-testid="uno-pass-btn"
                disabled={baseDisabled}
                onClick={() => void send({ type: "pass" })}
              >
                Pass turn
              </ClubButton>
            )}
          </div>
          {uno.phase === "AWAITING_UNO_CHALLENGE" && pendingUnoPlayer && (
            <span className="uno-hint">
              {pendingUnoPlayer.name} is down to one card and has not called UNO. Challenge before the
              clock expires to add {uno.settings.unoPenaltyCards} cards.
            </span>
          )}
          {uno.phase === "AWAITING_PLAY" && uno.canPass && (
            <span className="uno-hint">You drew a card — play that card or pass.</span>
          )}
          {uno.phase === "AWAITING_PLAY" &&
            !uno.canPass &&
            uno.legalCardIds.length === 0 &&
            uno.currentPlayerId === uno.yourId && (
              <span className="uno-hint">No playable cards — draw from the pile.</span>
            )}
          {uno.phase === "AWAITING_PLAY" &&
            uno.legalCardIds.length === 0 &&
            uno.currentPlayerId !== uno.yourId && (
              <span className="uno-hint">Waiting for the table to act…</span>
            )}
          {uno.phase === "ROUND_COMPLETE" && !room.youAreHost && result && (
            <span className="uno-hint">The round is settled. The host will check whether everyone wants another.</span>
          )}
        </div>
      </div>
        </div>

        <LiveRoomRail
          gameLabel="UNO"
          handLabel={`Round ${String(uno.roundNumber).padStart(2, "0")}`}
          dealerName={uno.players.find((p) => p.id === uno.dealerId)?.name ?? null}
          seatedCount={uno.players.length}
          players={uno.players}
          statusLabel={railStatus}
          timerLabel={remainingMs !== null ? formatClock(remainingMs) : "--:--"}
          timerPct={timerPct}
          feed={railFeed}
          feedEmpty="The first move of the round will be recorded here."
        />
      </div>

      <ShuffleVeil trigger={uno.roundId} />
    </section>
  );
}
