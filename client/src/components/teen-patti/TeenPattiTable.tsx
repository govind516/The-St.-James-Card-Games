import { useEffect, useRef, useState, type FormEvent } from "react";
import { resultHeadline } from "@/lib/teenPattiCopy";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Check,
  Copy,
  Crown,
  Eye,
  Hand,
  LogOut,
  RefreshCw,
  Send,
  ShieldOff,
  Sparkles,
  Swords,
  TrendingUp,
} from "lucide-react";
import type {
  TeenPattiActionRecord,
  TeenPattiActionType,
  TeenPattiPublicPlayer,
  TeenPattiPublicState,
  TeenPattiRoundResult,
} from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";
import { useServerNow } from "@/components/LiveTable";
import { formatChips, formatClock, formatTime } from "@/lib/format";
import StatusStrip from "@/components/ui/StatusStrip";
import ClubButton from "@/components/ui/ClubButton";
import { DrawerTab } from "@/components/ui/SideDrawer";
import ShuffleVeil from "@/components/motion/ShuffleVeil";
import PlayingCard from "@/components/PlayingCard";
import { useConfirmedLeave } from "@/lib/useConfirmedLeave";

function seatStatus(p: TeenPattiPublicPlayer, tp: TeenPattiPublicState): string {
  if (!p.inHand) return p.sittingOut ? "Sitting out" : "Waiting";
  if (p.packed) return "Packed";
  if (tp.phase === "BETTING" && p.isActing) return p.id === tp.yourId ? "Your turn" : "To act";
  if (p.seen) return "Seen";
  return "Blind";
}

function nameOf(players: readonly TeenPattiPublicPlayer[], id: string | null | undefined, yourId?: string): string {
  if (!id) return "Player";
  if (id === yourId) return "You";
  return players.find((p) => p.id === id)?.name ?? "Player";
}

function actionText(
  action: TeenPattiActionRecord | null,
  players: readonly TeenPattiPublicPlayer[],
  yourId: string,
): string {
  if (!action) return "Waiting for the first move";
  const who = nameOf(players, action.playerId, yourId);
  const name = players.find((p) => p.id === action.playerId)?.name ?? "Player";
  const subject = action.playerId === yourId ? "You" : name;
  switch (action.type) {
    case "see":
      return `${subject} saw their cards${action.amount > 0 ? ` (${formatChips(action.amount)})` : ""}`;
    case "chaal":
      return `${subject} paid chaal ${formatChips(action.amount)}`;
    case "raise":
      return `${subject} raised the stake to ${formatChips(action.stakeAfter)} (${formatChips(action.amount)})`;
    case "pack":
      return `${subject} packed`;
    case "sideshow":
      return `${subject} requested a side-show${action.amount > 0 ? ` (${formatChips(action.amount)} in the pot)` : ""}`;
    case "sideshow_accept":
      return `${subject} accepted the side-show`;
    case "sideshow_refuse":
      return action.reason === "timeout"
        ? `${subject} refused the side-show — response clock expired`
        : `${subject} refused the side-show — stake stays in the pot`;
    case "show":
      return `${subject} called for the show`;
    case "timeout":
      return `${subject} ran out of time — packed`;
    case "forced":
      return `${subject} left the table — packed`;
    default:
      return who ? `${subject} acted` : "Waiting for the first move";
  }
}

type PotChip = { value: number; tone: "ink" | "gold" | "wine" | "green" };

/** Small, deterministic clay-chip stack for the centre pot (display only). */
function potChips(pot: number): PotChip[] {
  let left = Math.max(0, Math.floor(pot));
  const chips: PotChip[] = [];
  const denoms: Array<[number, PotChip["tone"]]> = [
    [500, "ink"],
    [100, "gold"],
    [25, "wine"],
    [25, "green"],
    [5, "wine"],
  ];
  for (const [value, tone] of denoms) {
    while (left >= value && chips.length < 7) {
      chips.push({ value, tone });
      left -= value;
    }
  }
  if (left > 0 && chips.length < 8) chips.push({ value: left, tone: "gold" });
  return chips;
}

/** Play-chip amount without the "chips" unit, for tight action labels. */
function chipAmount(amount: number): string {
  return formatChips(amount).replace(/ chips$/, "");
}

function avatarTone(index: number): string {
  if (index < 0) return "";
  return ["", " avatar--green", " avatar--slate"][index % 3] ?? "";
}

const REASON_LABEL: Record<TeenPattiRoundResult["reason"], string> = {
  showdown: "Showdown",
  showdown_tie: "Showdown tie",
  sideshow: "Side-show",
  last_player: "Last player standing",
};

/**
 * Teen Patti live table. Built from the shared Phase 3 chrome: persistent
 * status strip, felt board, hand + action dock, drawer tab and shuffle veil.
 * Every action is validated by the server engine; this is presentation only.
 */
export default function TeenPattiTable() {
  const view = useRoomStore((s) => s.view);
  const pendingAction = useRoomStore((s) => s.pendingAction);
  const connected = useRoomStore((s) => s.connected);
  const submitAction = useRoomStore((s) => s.submitAction);
  const startGame = useRoomStore((s) => s.startGame);
  const leaveRoom = useConfirmedLeave();
  const setToast = useRoomStore((s) => s.setToast);
  const sendChat = useRoomStore((s) => s.sendChat);
  const now = useServerNow();
  const reduceMotion = useReducedMotion();
  const [copied, setCopied] = useState(false);
  const [chatDraft, setChatDraft] = useState("");
  const [sendingChat, setSendingChat] = useState(false);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const chatRef = useRef<HTMLDivElement | null>(null);
  const actionCount = view?.teenPatti?.actions.length ?? 0;
  const chatCount = view?.chat.length ?? 0;
  // Keep the newest table-log line and chat message in view inside the rail.
  useEffect(() => {
    const el = feedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [actionCount]);
  useEffect(() => {
    const el = chatRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatCount]);

  const tp = view?.teenPatti ?? null;
  if (!view || !tp) return null;

  const room = view.room;
  const handId = tp.handId;
  const baseDisabled = pendingAction || !connected || !handId;
  const players = tp.players.slice().sort((a, b) => a.seat - b.seat);
  const actor = tp.actingPlayerId ? players.find((p) => p.id === tp.actingPlayerId) ?? null : null;
  const you = players.find((p) => p.id === tp.yourId) ?? null;
  const youIndex = players.findIndex((p) => p.id === tp.yourId);
  // Seat pods run clockwise from the viewer around the oval; the viewer sits bottom-centre.
  const orderedOpponents = youIndex >= 0
    ? [...players.slice(youIndex + 1), ...players.slice(0, youIndex)]
    : players.slice();
  const opponentSlot = new Map(orderedOpponents.map((p, index) => [p.id, index]));
  const recentActions = tp.actions.slice(-6);
  const recentChat = view.chat.filter((m) => m.kind === "chat" || m.kind === "dealer").slice(-3);
  const inHand = !!you?.inHand;
  const activeCount = players.filter((p) => p.inHand && !p.packed).length;
  const deadline = tp.actionDeadline;
  const remainingMs = deadline !== null ? deadline - now : null;
  const turnSecondsMs = Math.max(1, tp.settings.turnSeconds * 1000);
  const timerPct = remainingMs !== null ? Math.max(0, Math.min(100, (remainingMs / turnSecondsMs) * 100)) : 0;
  const yourTurn = tp.phase === "BETTING" && tp.actingPlayerId === tp.yourId;
  const result = tp.roundResult;
  const sideShow = tp.sideShow;
  const sideShowRequest = tp.sideShowRequest;
  const readyPlayers = room.players.filter((p) => p.connected && !p.sittingOut).length;
  const canDealNext =
    room.youAreHost &&
    tp.phase === "HAND_COMPLETE" &&
    !pendingAction &&
    readyPlayers >= (room.pause?.minimumPlayers ?? 2);

  const send = (type: TeenPattiActionType) => {
    if (!handId || pendingAction) return;
    void submitAction({ handId, type });
  };

  const turnText = (() => {
    if (tp.phase === "HAND_COMPLETE") {
      if (result?.winners.some((w) => w.playerId === tp.yourId)) return "You take the pot";
      return "Hand settled · waiting for the host";
    }
    if (tp.phase === "BETTING") {
      if (tp.canAcceptSideshow || tp.canRefuseSideshow) return "Answer the side-show: accept or refuse";
      if (yourTurn) return "Your turn to act";
      if (sideShowRequest && actor) return `${actor.name} is deciding on the side-show`;
      if (actor) return `${actor.name} is on the clock`;
    }
    return "Waiting for the next hand";
  })();

  const actorLabel =
    tp.phase === "HAND_COMPLETE"
      ? room.youAreHost
        ? "Deal the next hand when everyone is ready"
        : "The host deals the next hand"
      : actor
        ? `Hand #${tp.handNumber} · ${activeCount} in hand`
        : `Hand #${tp.handNumber}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setToast({ kind: "info", message: `Room code: ${room.code}` });
    }
  };

  const handleChat = async (e: FormEvent) => {
    e.preventDefault();
    const text = chatDraft.trim();
    if (!text || sendingChat || !connected) return;
    setSendingChat(true);
    const ok = await sendChat(text);
    setSendingChat(false);
    if (ok) setChatDraft("");
  };

  const lastText = actionText(tp.lastAction, players, tp.yourId);
  const sideShowChallenger = sideShow ? nameOf(players, sideShow.challengerId, tp.yourId) : "";
  const sideShowDefender = sideShow ? nameOf(players, sideShow.defenderId, tp.yourId) : "";
  const sideShowWinner = sideShow ? nameOf(players, sideShow.winnerId, tp.yourId) : "";
  const sideShowTarget = tp.sideShowTargetId
    ? players.find((p) => p.id === tp.sideShowTargetId)?.name ?? "target"
    : null;
  const sideShowRequestChallenger = sideShowRequest
    ? nameOf(players, sideShowRequest.challengerId, tp.yourId)
    : "";
  const sideShowRequestDefender = sideShowRequest
    ? nameOf(players, sideShowRequest.defenderId, tp.yourId)
    : "";

  const actionHint = (() => {
    if (tp.phase === "HAND_COMPLETE") {
      return room.youAreHost
        ? "Hand settled. Deal the next hand when the table is ready."
        : "Hand settled. Wait for the host to deal the next hand.";
    }
    if (!inHand) return "You're watching this hand — you'll be dealt in on the next hand.";
    if (you?.packed) return "You packed this hand. The next deal is yours.";
    if (sideShowRequest) {
      const amount = formatChips(sideShowRequest.amount);
      if (tp.canAcceptSideshow || tp.canRefuseSideshow) {
        return `${sideShowRequestChallenger} paid ${amount} into the pot for a side-show. Accept to compare hands — you win ties. Refuse to leave the stake in the pot and pass the turn.`;
      }
      return `${sideShowRequestChallenger} challenged ${sideShowRequestDefender} to a side-show (${amount} in the pot). Waiting for ${sideShowRequestDefender} to accept or refuse.`;
    }
    if (tp.canShow) return "Only two players remain — call Show to reveal the winner.";
    if (tp.canSideshow && sideShowTarget) {
      return `Side-show against ${sideShowTarget} costs ${formatChips(tp.stake * 2)} into the pot now. They accept or refuse; the challenger loses ties.`;
    }
    if (yourTurn && !you?.seen) return "You're blind: chaal costs the stake, or See to look at your cards.";
    if (yourTurn && tp.raisesRemaining > 0) {
      return `Raises left this hand: ${tp.raisesRemaining}. Raise doubles the stake up to ${formatChips(tp.settings.chaalLimit)}.`;
    }
    if (yourTurn) return "Raise limit reached — chaal, side-show, show or pack.";
    return "Waiting for the table to act…";
  })();

  return (
    <section className="tp-table live-tp" id="tp-table" data-testid="tp-table">
      <h1 className="sr-only">Teen Patti table · Hand {tp.handNumber}</h1>
      <StatusStrip
        testId="tp-turn-indicator"
        className="status-strip--compact-mobile"
        live={yourTurn}
        turnLabel={turnText}
        turnTestId="tp-turn-status"
        actorLabel={actorLabel}
        timerLabel={remainingMs !== null ? formatClock(remainingMs) : "--:--"}
        timerTestId="tp-turn-timer"
        timerLive={yourTurn}
        items={[
          { label: "Pot", value: formatChips(tp.pot), testId: "tp-status-pot" },
          { label: "Stake", value: formatChips(tp.stake), testId: "tp-status-stake", className: "status-strip__item--mobile-optional" },
          { label: "Boot", value: formatChips(tp.settings.boot), testId: "tp-status-boot", className: "status-strip__item--mobile-optional" },
          { label: "Hand", value: `#${tp.handNumber}`, testId: "tp-status-hand", className: "status-strip__item--mobile-optional" },
        ]}
        actions={
          <>
            <DrawerTab label="Table talk" message />
            <ClubButton
              variant="ghost"
              size="sm"
              data-testid="tp-copy-room-code-btn"
              onClick={() => void handleCopy()}
              icon={copied ? <Check size={14} /> : <Copy size={14} />}
            >
              {copied ? "Copied" : `Code ${room.code}`}
            </ClubButton>
            {room.youAreHost && tp.phase === "HAND_COMPLETE" && (
              <ClubButton
                variant="gold"
                size="sm"
                data-testid="tp-next-hand-btn"
                disabled={!canDealNext}
                onClick={() => void startGame()}
                icon={<RefreshCw size={14} />}
              >
                {room.pause ? `Need ${room.pause.minimumPlayers}+ players` : "Deal next hand"}
              </ClubButton>
            )}
            <ClubButton
              variant="ghost"
              size="sm"
              className="tp-strip-leave"
              data-testid="tp-leave-room-btn"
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
          <div className="tp-table__board ui-felt-panel">
            <div className="tp-oval" aria-hidden="true">
              <div className="tp-oval__rail" />
              <div className="tp-oval__felt">
                <div className="tp-oval__ring" />
                <div className="tp-oval__mark">
                  <Sparkles size={16} />
                  <span>The St. James · Est. 1894</span>
                </div>
                <div className="tp-oval__mono">STJ</div>
              </div>
            </div>
            <div className="tp-felt-mark" aria-hidden="true">
              <Sparkles size={16} />
              <span>STJ · TEEN PATTI</span>
            </div>

            <div className="tp-board-top">
              <div className="tp-stake-block">
                <span className="tp-board-label">Blind stake</span>
                <strong>{formatChips(tp.stake)}</strong>
                <small>Chaal limit {formatChips(tp.settings.chaalLimit)}</small>
              </div>
              <div className="tp-boot-block">
                <span className="tp-board-label">Boot</span>
                <strong>{formatChips(tp.settings.boot)}</strong>
                <small>Raises left {tp.raisesRemaining} / 3</small>
              </div>
              <div className="tp-last-action" data-testid="tp-last-action">
                <span className="tp-board-label">Latest move</span>
                <span>{lastText}</span>
              </div>
            </div>

            <div className="tp-pot-center">
              <span className="tp-pot-label">In the pot</span>
              <motion.strong
                key={`tp-pot-${tp.pot}`}
                data-testid="tp-pot-display"
                initial={reduceMotion ? false : { scale: 1.14, opacity: 0.7 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ duration: reduceMotion ? 0 : 0.24, ease: "easeOut" }}
              >
                {formatChips(tp.pot)}
              </motion.strong>
              <span className="tp-pot-unit">Chips</span>
              <div className="tp-pot-chips" aria-hidden="true">
                {potChips(tp.pot).map((chip, i) => (
                  <span key={`${chip.tone}-${chip.value}-${i}`} className={`chip chip--${chip.tone}`}>
                    {chip.value}
                  </span>
                ))}
              </div>
            </div>

            <div className="tp-seats" data-testid="tp-seats" data-opponents={orderedOpponents.length}>
              {players.map((p) => {
                const isYou = p.id === tp.yourId;
                const acting = tp.phase === "BETTING" && p.isActing;
                const status = seatStatus(p, tp);
                const showCards = p.cards !== null && p.cards.length === 3;
                const slot = opponentSlot.get(p.id);
                const playerIndex = players.findIndex((x) => x.id === p.id);
                const showBacks = !isYou && p.inHand && !p.packed && !showCards;
                return (
                  <motion.div
                    layout={!reduceMotion}
                    key={p.id}
                    className={`tp-seat${isYou ? " tp-seat--you" : ` tp-seat--slot-${slot ?? 0}`}${
                      acting ? " tp-seat--acting" : ""
                    }${p.packed ? " tp-seat--packed" : ""}${!p.connected ? " tp-seat--offline" : ""}${
                      !p.inHand ? " tp-seat--out" : ""
                    }`}
                    data-testid="tp-player"
                    data-player-id={p.id}
                  >
                    <span className={`tp-seat__avatar${isYou ? " tp-seat__avatar--you" : avatarTone(playerIndex)}`} aria-hidden="true">
                      {p.name[0]?.toUpperCase() ?? "?"}
                      {p.isDealer && (
                        <i className="tp-seat__dealer" title="Dealer">
                          <Crown size={11} />
                        </i>
                      )}
                    </span>
                    <div className="tp-seat__main">
                      <div className="tp-seat__top">
                        <strong>
                          {p.name}
                          {isYou ? " (you)" : ""}
                        </strong>
                        {p.isDealer && (
                          <span className="tp-seat__tag tp-seat__tag--dealer">
                            <Crown size={10} /> Dealer
                          </span>
                        )}
                        {p.inHand && !p.packed && (
                          <span className={`tp-seat__tag${p.seen ? " tp-seat__tag--seen" : ""}`}>
                            {p.seen ? "Seen" : "Blind"}
                          </span>
                        )}
                        {acting && isYou && <span className="tp-seat__tag tp-seat__tag--turn">Your turn</span>}
                        {p.packed && <span className="tp-seat__tag tp-seat__tag--quiet">Packed</span>}
                      </div>
                      <div className="tp-seat__meta">
                        <span className={`tp-seat__status${acting ? " tp-seat__status--live" : ""}`}>{status}</span>
                        <span><b>{formatChips(p.chips)}</b> chips</span>
                        {p.committed > 0 && (
                          <span className="tp-seat__in"><i className="mini-chip" aria-hidden="true" />{formatChips(p.committed)} in</span>
                        )}
                      </div>
                      {isYou && tp.yourHandName && you?.seen && (
                        <div className="tp-seat__note">{tp.yourHandName}</div>
                      )}
                      {showCards && p.cards && (
                        <div className="tp-seat__cards">
                          {p.cards.map((c, ci) => (
                            <motion.span
                              key={`${p.id}-${c.rank}${c.suit}-${ci}`}
                              className="tp-seat__card"
                              initial={reduceMotion ? false : { rotateY: 90, opacity: 0 }}
                              animate={{ rotateY: 0, opacity: 1 }}
                              transition={{ duration: reduceMotion ? 0 : 0.22, delay: reduceMotion ? 0 : ci * 0.05 }}
                            >
                              <PlayingCard card={c} />
                            </motion.span>
                          ))}
                        </div>
                      )}
                    </div>
                    {showBacks && (
                      <span className="tp-seat__backs" aria-hidden="true"><i /><i /><i /></span>
                    )}
                  </motion.div>
                );
              })}
            </div>

            <AnimatePresence>
              {sideShowRequest && !result && (
                <motion.div
                  className="tp-sideshow tp-sideshow--pending"
                  data-testid="tp-sideshow-request"
                  initial={reduceMotion ? false : { opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reduceMotion ? 0 : 0.22 }}
                >
                  <span className="tp-board-label">Side-show request</span>
                  <strong>
                    {sideShowRequestChallenger} challenged {sideShowRequestDefender}
                  </strong>
                  <small>
                    {formatChips(sideShowRequest.amount)} is in the pot · {sideShowRequestDefender} must accept or refuse
                  </small>
                </motion.div>
              )}
              {sideShow && !result && (
                <motion.div
                  className="tp-sideshow"
                  data-testid="tp-sideshow-result"
                  initial={reduceMotion ? false : { opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reduceMotion ? 0 : 0.22 }}
                >
                  <span className="tp-board-label">Side-show</span>
                  <strong>
                    {sideShowWinner} {sideShow.tie ? "survives — the challenger loses ties" : "wins the side-show"}
                  </strong>
                  <small>
                    {sideShowChallenger} challenged {sideShowDefender}
                  </small>
                </motion.div>
              )}
            </AnimatePresence>

            <AnimatePresence>
              {result && (
                <motion.div
                  className="tp-result"
                  data-testid="tp-result"
                  role="status"
                  initial={reduceMotion ? false : { opacity: 0, y: 14, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reduceMotion ? 0 : 0.24, ease: "easeOut" }}
                >
                  <div className="tp-result__copy">
                    <p className="tp-result__kicker">{REASON_LABEL[result.reason]}</p>
                    <h3>{resultHeadline(result, tp.yourId)}</h3>
                    <div className="tp-result__winners">
                      {result.winners.map((w) => (
                        <span key={w.playerId} className="tp-result__winner">
                          {w.playerId === tp.yourId ? "You" : w.name} · {formatChips(w.amount)}
                          {w.handName ? ` · ${w.handName}` : ""}
                        </span>
                      ))}
                    </div>
                    {sideShow && (
                      <p className="tp-result__note" data-testid="tp-sideshow-result">
                        Side-show: {sideShowChallenger} vs {sideShowDefender} — {sideShowWinner} won
                        {sideShow.tie ? " (ties go to the defender)" : ""}.
                      </p>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="player-dock tp-dock" data-testid="player-dock">
            <div className="tp-hand-wrap ui-dock-panel" data-testid="tp-hand">
              <div className="tp-hand-heading">
                <span>{inHand ? (you?.seen ? "Your hand" : "Your hand · blind") : "Watching"}</span>
                <span>
                  {you?.seen && tp.yourHandName
                    ? tp.yourHandName
                    : inHand
                      ? "Unseen"
                      : "Next deal"}
                </span>
              </div>
              <div className="tp-hand">
                {tp.yourCards.length === 3 ? (
                  tp.yourCards.map((c, i) => (
                    <motion.div
                      key={`${handId ?? "hand"}-${c.rank}${c.suit}-${i}`}
                      className="tp-hand-card"
                      data-testid="tp-hand-card"
                      initial={reduceMotion ? false : { opacity: 0, y: 26, rotateY: 32, rotate: i % 2 ? 3 : -3, scale: 0.9 }}
                      animate={{ opacity: 1, y: 0, rotateY: 0, rotate: 0, scale: 1 }}
                      transition={{ duration: reduceMotion ? 0 : 0.32, delay: reduceMotion ? 0 : i * 0.07, ease: [0.22, 1, 0.36, 1] }}
                    >
                      <PlayingCard card={c} large />
                    </motion.div>
                  ))
                ) : (
                  [0, 1, 2].map((i) => (
                    <span key={`tp-back-${i}`} className={`tp-card-back${!inHand ? " tp-card-back--out" : ""}`} aria-hidden="true">
                      <span>STJ</span>
                    </span>
                  ))
                )}
              </div>
            </div>

            <div className="tp-controls ui-dock-panel" data-testid="tp-controls">
              <span className="tp-hint" data-testid="tp-action-hint">
                {actionHint}
              </span>
              <div className="tp-controls__buttons">
                {sideShowRequest ? (
                  <>
                    <ClubButton
                      variant="gold"
                      size="sm"
                      className="tp-action-btn tp-action--gold"
                      data-testid="tp-sideshow-accept-btn"
                      data-sub="Compare hands now · you win ties"
                      disabled={!tp.canAcceptSideshow || baseDisabled}
                      onClick={() => send("sideshow_accept")}
                      icon={<Check size={17} />}
                      title={
                        tp.canAcceptSideshow
                          ? "Compare hands now — you win ties as the defender"
                          : "Only the challenged defender can answer this side-show"
                      }
                    >
                      Accept side-show
                    </ClubButton>
                    <ClubButton
                      variant="secondary"
                      size="sm"
                      className="tp-action-btn tp-action--quiet"
                      data-testid="tp-sideshow-refuse-btn"
                      data-sub="Stake stays in the pot · play goes on"
                      disabled={!tp.canRefuseSideshow || baseDisabled}
                      onClick={() => send("sideshow_refuse")}
                      icon={<ShieldOff size={17} />}
                      title={
                        tp.canRefuseSideshow
                          ? "Refuse the side-show — the challenger's stake stays in the pot and the turn passes on"
                          : "Only the challenged defender can answer this side-show"
                      }
                    >
                      Refuse · stake stays
                    </ClubButton>
                  </>
                ) : (
                  <>
                    <ClubButton
                      variant="primary"
                      size="sm"
                      className="tp-action-btn tp-action--gold"
                      data-testid="tp-chaal-btn"
                      data-sub={
                        tp.canChaal && tp.chaalCost !== null
                          ? `Pays ${formatChips(tp.chaalCost)} · stays in`
                          : "Not available right now"
                      }
                      disabled={!tp.canChaal || baseDisabled}
                      onClick={() => send("chaal")}
                      icon={<Hand size={17} />}
                    >
                      {tp.canChaal && tp.chaalCost !== null ? `Chaal · ${chipAmount(tp.chaalCost)}` : "Chaal"}
                    </ClubButton>
                    <ClubButton
                      variant="danger"
                      size="sm"
                      className="tp-action-btn tp-action--wine"
                      data-testid="tp-raise-btn"
                      data-sub={
                        tp.canRaise && tp.raiseTo !== null
                          ? `Pays ${formatChips(tp.raiseTo * 2)} into pot`
                          : "See your cards first"
                      }
                      disabled={!tp.canRaise || baseDisabled}
                      onClick={() => send("raise")}
                      icon={<TrendingUp size={17} />}
                      title={tp.canRaise && tp.raiseTo !== null ? `Raise stake to ${formatChips(tp.raiseTo)} — pays ${formatChips(tp.raiseTo * 2)}` : "See your cards first; up to 3 raises per hand"}
                    >
                      {tp.canRaise && tp.raiseTo !== null ? `Raise to ${chipAmount(tp.raiseTo)}` : "Raise"}
                    </ClubButton>
                    <ClubButton
                      variant="secondary"
                      size="sm"
                      className="tp-action-btn tp-action--green"
                      data-testid="tp-sideshow-btn"
                      data-sub={
                        tp.canSideshow && sideShowTarget
                          ? `${sideShowTarget} accepts or refuses`
                          : `After a full round · pays ${chipAmount(tp.stake * 2)}`
                      }
                      disabled={!tp.canSideshow || baseDisabled}
                      onClick={() => send("sideshow")}
                      icon={<Swords size={17} />}
                      title={
                        tp.canSideshow && sideShowTarget
                          ? `Challenge ${sideShowTarget} — pay ${formatChips(tp.stake * 2)} into the pot now. They accept or refuse; you lose ties.`
                          : `Available after a full round of paid chaals against a seen player — costs ${formatChips(tp.stake * 2)} (2× stake)`
                      }
                    >
                      Side-show
                    </ClubButton>
                    <ClubButton
                      variant="secondary"
                      size="sm"
                      className="tp-action-btn tp-action--off"
                      data-testid="tp-see-btn"
                      data-sub={tp.canSee && tp.seeCost !== null ? `Pays ${formatChips(tp.seeCost)} to look` : "Cards already seen"}
                      disabled={!tp.canSee || baseDisabled}
                      onClick={() => send("see")}
                      icon={<Eye size={17} />}
                    >
                      {tp.canSee && tp.seeCost !== null ? `See · ${chipAmount(tp.seeCost)}` : "See"}
                    </ClubButton>
                    <ClubButton
                      variant="secondary"
                      size="sm"
                      className="tp-action-btn tp-action--off"
                      data-testid="tp-show-btn"
                      data-sub={tp.canShow ? `Pays ${formatChips(tp.stake * 2)} to reveal` : "Heads-up only"}
                      disabled={!tp.canShow || baseDisabled}
                      onClick={() => send("show")}
                      icon={<Sparkles size={17} />}
                      title={tp.canShow ? `Reveal the hands — pays ${formatChips(tp.stake * 2)}` : "Heads-up with two players left"}
                    >
                      {tp.canShow ? `Show · ${chipAmount(tp.stake * 2)}` : "Show"}
                    </ClubButton>
                    <ClubButton
                      variant="quiet"
                      size="sm"
                      className="tp-action-btn tp-action--quiet"
                      data-testid="tp-pack-btn"
                      data-sub="Forfeit this hand"
                      disabled={!tp.canPack || baseDisabled}
                      onClick={() => send("pack")}
                      icon={<ShieldOff size={17} />}
                    >
                      Pack
                    </ClubButton>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        <aside className="tp-rail" aria-label="Private table, table log and chat">
          <section className="tp-rail-panel tp-rail-room">
            <div className="tp-rail-head">
              <span className="tp-dock-title">Private table</span>
              <span className="tp-rail-tag tp-rail-tag--live"><i />{players.length} seated</span>
            </div>
            <div className="tp-rail-code">
              <strong>{room.code}</strong>
              <button type="button" className="icon-btn" aria-label="Copy room code" onClick={() => void handleCopy()}>
                {copied ? <Check size={19} /> : <Copy size={19} />}
              </button>
            </div>
            <p className="tp-rail-sub">
              <b>Teen Patti</b> · Hand {String(tp.handNumber).padStart(2, "0")}
              {tp.dealerId ? ` · Dealer ${nameOf(players, tp.dealerId, tp.yourId)}` : ""}
            </p>
            <div className="tp-rail-timer">
              <div className="tp-rail-timer__row">
                <span>{yourTurn ? "Your turn" : actor ? `${actor.name} on the clock` : "Table clock"}</span>
                <strong>{remainingMs !== null ? formatClock(remainingMs) : "--:--"}</strong>
              </div>
              <div className="tp-rail-timer__bar"><i style={{ width: `${timerPct}%` }} /></div>
            </div>
          </section>

          <section className="tp-rail-panel tp-rail-log">
            <div className="tp-rail-head">
              <span className="tp-dock-title">At the table</span>
              <span className="tp-rail-tag">Hand {String(tp.handNumber).padStart(2, "0")}</span>
            </div>
            <div className="tp-rail-feed" ref={feedRef}>
              {recentActions.length === 0 ? (
                <p className="tp-rail-empty">The first move of the hand will be recorded here.</p>
              ) : (
                recentActions.map((action, i) => {
                  const pIndex = players.findIndex((p) => p.id === action.playerId);
                  const p = players[pIndex];
                  const isNew = i === recentActions.length - 1;
                  return (
                    <div key={action.seq} className={`tp-rail-item${isNew ? " tp-rail-item--new" : ""}`}>
                      <span className={`avatar avatar--sm${p?.id === tp.yourId ? " avatar--gold" : avatarTone(pIndex)}`} aria-hidden="true">
                        {(p?.name ?? "?").slice(0, 1).toUpperCase()}
                      </span>
                      <div>
                        <p>{actionText(action, players, tp.yourId)}</p>
                        {isNew && <small>Just now</small>}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          <section className="tp-rail-panel tp-rail-chat">
            <div className="tp-rail-head">
              <span className="tp-dock-title">The parlour</span>
              <span className="tp-rail-uppercase">Table chat</span>
            </div>
            <div className="tp-rail-chat-list" ref={chatRef}>
              {recentChat.length === 0 ? (
                <p className="tp-rail-empty">The table is quiet. Say hello to your opponents.</p>
              ) : (
                recentChat.map((m) => {
                  const pIndex = players.findIndex((p) => p.id === m.playerId);
                  return (
                    <div className="tp-rail-chat-msg" key={m.id}>
                      <span className={`avatar avatar--sm${pIndex < 0 ? " avatar--slate" : avatarTone(pIndex)}`} aria-hidden="true">
                        {m.kind === "dealer" ? "D" : (m.name.trim()[0] ?? "?").toUpperCase()}
                      </span>
                      <div>
                        <div className="tp-rail-chat-meta">
                          <strong>{m.kind === "dealer" ? "House dealer" : m.name}</strong>
                          <small>{formatTime(m.timestamp)}</small>
                        </div>
                        <p>{m.text}</p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            <form className="tp-rail-chat-form" onSubmit={handleChat}>
              <input
                type="text"
                value={chatDraft}
                onChange={(e) => setChatDraft(e.target.value)}
                maxLength={240}
                placeholder={connected ? "Say something to the table…" : "Reconnecting…"}
                aria-label="Chat message"
                disabled={!connected || sendingChat}
              />
              <button type="submit" className="icon-btn" aria-label="Send message" disabled={!connected || sendingChat || !chatDraft.trim()}>
                <Send size={18} />
              </button>
            </form>
          </section>
        </aside>
      </div>

      <ShuffleVeil trigger={handId} />
    </section>
  );
}
