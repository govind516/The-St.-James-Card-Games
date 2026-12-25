import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Crown, MessageCircle, ShieldCheck } from "lucide-react";
import type { Card, PokerPublicState, PublicPlayerState, RoomView } from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";
import PlayingCard from "@/components/PlayingCard";
import { DEALER_MARKER, chipToneFor, formatChips, formatClock, seatPosition } from "@/lib/format";

/** Direction a wager slides from its seat toward the pot at the felt centre. */
const BET_FROM: Record<string, { x: number; y: number }> = {
  "seat-top-left": { x: 46, y: 30 },
  "seat-top-center": { x: 0, y: 34 },
  "seat-top-right": { x: -46, y: 30 },
  "seat-upper-right": { x: -40, y: 24 },
  "seat-right": { x: -48, y: 0 },
  "seat-bottom-right": { x: -44, y: -28 },
  "seat-bottom-center": { x: 0, y: -32 },
  "seat-bottom-left": { x: 44, y: -28 },
  "seat-left": { x: 48, y: 0 },
};

function ChipStack({
  tone = "brass",
  label = "100",
  animate = true,
  from,
}: {
  tone?: string;
  label?: string;
  animate?: boolean;
  from?: { x: number; y: number };
}) {
  const reduce = useReducedMotion();
  return (
    <motion.span
      className={`chip chip--${tone}`}
      aria-label={`${label} chip`}
      data-testid={`chip-${label}`}
      initial={
        animate && !reduce
          ? { opacity: 0, x: from?.x ?? 0, y: from ? from.y : -10, scale: 0.72 }
          : false
      }
      animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
      transition={{ duration: reduce ? 0 : 0.26, ease: "easeOut" }}
    >
      {label}
    </motion.span>
  );
}

const PAYOUT_TONES = ["red", "ivory", "forest", "brass"] as const;
const PAYOUT_LABELS = ["25", "100", "500", "10"] as const;

/**
 * Pot distribution at hand end: chips fan out from the centre pot while the
 * settled pot dims. Purely visual; respects reduced motion.
 */
function PotPayout({
  poker,
  players,
}: {
  poker: PokerPublicState;
  players: PublicPlayerState[];
}) {
  const reduce = useReducedMotion();
  if (reduce || poker.phase !== "HAND_COMPLETE" || poker.winners.length === 0) return null;
  const particles: Array<{
    key: string;
    dx: number;
    dy: number;
    delay: number;
    tone: string;
    label: string;
  }> = [];
  poker.winners.forEach((winner, wi) => {
    const name = players.find((p) => p.id === winner.playerId)?.name ?? "Winner";
    const count = Math.min(8, Math.max(4, poker.winners.length > 1 ? 4 : 8));
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + wi * 0.7;
      const radius = 92 + (i % 3) * 34;
      particles.push({
        key: `${winner.playerId}-${i}`,
        dx: Math.round(Math.cos(angle) * radius),
        dy: Math.round(Math.sin(angle) * radius * 0.52),
        delay: wi * 0.05 + i * 0.025,
        tone: PAYOUT_TONES[(i + wi) % PAYOUT_TONES.length]!,
        label: PAYOUT_LABELS[(i + wi) % PAYOUT_LABELS.length]! + ` ${name}`,
      });
    }
  });
  return (
    <div className="pot-payout" data-testid="pot-payout" aria-hidden="true">
      {particles.map((particle) => (
        <motion.span
          key={particle.key}
          className={`chip chip--${particle.tone}`}
          initial={{ opacity: 0, x: 0, y: 0, scale: 0.85 }}
          animate={{ opacity: [0, 1, 0], x: particle.dx, y: particle.dy, scale: 0.55 }}
          transition={{ duration: 0.75, delay: particle.delay, ease: "easeOut" }}
        >
          {particle.label.split(" ")[0]}
        </motion.span>
      ))}
    </div>
  );
}

/** Ticking server-synchronised clock (uses the offset captured from server views). */
export function useServerNow(): number {
  const offset = useRoomStore((s) => s.serverOffset);
  const [now, setNow] = useState(() => Date.now() + offset);
  useEffect(() => {
    setNow(Date.now() + offset);
    const timer = setInterval(() => setNow(Date.now() + offset), 200);
    return () => clearInterval(timer);
  }, [offset]);
  return now;
}

function seatStatus(p: PublicPlayerState, poker: PokerPublicState, isYou: boolean): string {
  if (poker.phase === "WAITING" || poker.phase === "HAND_COMPLETE") {
    if (poker.phase === "HAND_COMPLETE" && p.winnings > 0) return "WINNER";
    if (p.sittingOut) return "SITTING OUT";
    if (!p.connected) return "RECONNECTING";
    if (p.isDealer && poker.phase === "HAND_COMPLETE") return "DEALER";
    return p.isHost ? "HOST" : "SEATED";
  }
  if (p.folded) return "FOLDED";
  if (p.allIn) return "ALL IN";
  if (p.isActing) return isYou ? "YOUR TURN" : "TO ACT";
  if (p.sittingOut) return "SITTING OUT";
  if (!p.connected) return "RECONNECTING";
  if (p.revealed && p.handName) return p.handName.toUpperCase();
  return p.isHost ? "HOST" : "SEATED";
}

interface LiveTableProps {
  view: RoomView | null;
  fallbackSettings: { smallBlind: number; bigBlind: number };
  /**
   * `preview` is the original landing specimen (includes hole cards + footer
   * strip). `live` is the in-hand arena where the status strip, docked hole
   * cards and action console live outside the table so everything fits on a
   * laptop viewport without scrolling.
   */
  mode?: "preview" | "live";
}

/**
 * The baize: room members rendered onto the original six oval seat positions
 * (plus three additional flagged positions for 7–9 handed tables), with the
 * pot, board, dealer button and absolute turn clock.
 */
export default function LiveTable({ view, fallbackSettings, mode = "preview" }: LiveTableProps) {
  const now = useServerNow();
  const setDrawerOpen = useRoomStore((s) => s.setDrawerOpen);
  const reduceMotion = useReducedMotion();
  const poker = view?.poker ?? null;
  const board: Card[] = poker?.board ?? [];
  const communitySlots: Array<Card | null> = Array.from({ length: 5 }, (_, i) => board[i] ?? null);

  const players: PublicPlayerState[] = poker?.players ?? [];
  const displayPlayers = players.slice().sort((a, b) => a.seat - b.seat);
  const count = displayPlayers.length;
  const dealer = poker?.dealerId ? displayPlayers.find((p) => p.id === poker.dealerId) : undefined;
  const dealerPosition = dealer
    ? seatPosition(displayPlayers.findIndex((p) => p.id === dealer.id), count)
    : null;
  const marker = dealerPosition ? DEALER_MARKER[dealerPosition] : null;

  const isMyTurn = !!poker && !!view && poker.actingPlayerId === view.room.yourId;
  const actor = poker?.actingPlayerId ? displayPlayers.find((p) => p.id === poker.actingPlayerId) : undefined;
  const deadline = poker?.actionDeadline ?? null;
  const nextHandAt = view?.room.nextHandAt ?? null;

  let footerStatus: string;
  if (!view) {
    footerStatus = "Waiting for a table";
  } else if (!poker || poker.phase === "WAITING") {
    if (view.room.youAreHost) footerStatus = "Set the terms and deal the first hand";
    else footerStatus = "Waiting for the host to deal";
  } else if (poker.phase === "HAND_COMPLETE") {
    footerStatus = nextHandAt ? `Host deal pending · ${formatClock(nextHandAt - now)}` : "Hand settled · host decides when to deal";
  } else if (isMyTurn && deadline !== null) {
    footerStatus = `Your turn · ${formatClock(deadline - now)}`;
  } else if (actor && deadline !== null) {
    footerStatus = `${actor.name}'s turn · ${formatClock(deadline - now)}`;
  } else {
    footerStatus = "Hand in progress";
  }

  const blinds = poker?.settings ?? fallbackSettings;
  const potTotal = poker?.pot ?? 0;
  const handId = poker?.handId ?? null;
  const live = mode === "live";

  return (
    <div className={`entry-art${live ? " entry-art--live" : ""}`} id="table-preview" data-testid="table-preview">
      {!live && (
        <div className="art-annotation art-annotation--top" data-testid="table-art-annotation">
          <span className="art-annotation__rule" />
          {view ? `Table ${view.room.code}` : "Tonight's table"}
          <span className="art-annotation__rule" />
        </div>
      )}
      <div className="mini-table" data-testid="poker-table-surface">
        <div className="mini-table__inner">
          <div className="mini-table__crest">
            <Crown size={19} strokeWidth={1.2} />
            <span>STJ</span>
          </div>
          <div className="mini-table__pot" data-testid="pot-total-display">
            <span className="mini-table__pot-label">Pot total</span>
            <motion.strong
              key={`pot-${potTotal}`}
              initial={reduceMotion ? false : { scale: 1.14, opacity: 0.65 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ duration: reduceMotion ? 0 : 0.26, ease: "easeOut" }}
            >
              {formatChips(potTotal)}
            </motion.strong>
            {potTotal > 0 ? (
              <span className="mini-table__chips" key={`pot-chips-${potTotal}`}>
                <ChipStack tone="red" label="25" animate={false} />
                <ChipStack tone="ivory" label="100" animate={false} />
                <ChipStack tone="forest" label="500" animate={false} />
              </span>
            ) : (
              <span className="mini-table__chips">
                <ChipStack tone="brass" label="10" animate={false} />
              </span>
            )}
            {poker && poker.pots.length > 1 && (
              <span className="mini-table__pot-note">{poker.pots.length} pots</span>
            )}
          </div>
          <div className="community-cards" data-testid="community-cards-container">
            {communitySlots.map((card, i) =>
              card ? (
                <motion.div
                  key={`${handId ?? "hand"}-${card.rank}${card.suit}-${i}`}
                  className="card-slot-motion"
                  initial={reduceMotion ? false : { opacity: 0, y: -24, rotateY: 28, rotateX: 6, scale: 0.9 }}
                  animate={{ opacity: 1, y: 0, rotateY: 0, rotateX: 0, scale: 1 }}
                  transition={{
                    duration: reduceMotion ? 0 : 0.34,
                    delay: reduceMotion ? 0 : i * 0.105,
                    ease: [0.22, 1, 0.36, 1],
                  }}
                >
                  <PlayingCard card={card} />
                </motion.div>
              ) : (
                <PlayingCard key={`empty-${i}`} card={null} empty />
              ),
            )}
          </div>
          <div
            className={`mini-table__dealer ${marker ? "" : "mini-table__dealer--idle"}`}
            data-testid="dealer-button"
            title={dealer ? `Dealer: ${dealer.name}` : "Dealer button"}
            style={marker ? { left: marker.left, top: marker.top } : undefined}
          >
            D
          </div>
          {displayPlayers.map((p, index) => {
            const position = seatPosition(index, count);
            const isYou = p.id === view?.room.yourId;
            const status = seatStatus(p, poker!, isYou);
            const active = p.isActing && poker?.phase !== "WAITING" && poker?.phase !== "HAND_COMPLETE";
            const winner = poker?.phase === "HAND_COMPLETE" && p.winnings > 0;
            return (
              <div
                className={`table-seat ${position} ${active ? "table-seat--active" : ""} ${
                  p.folded ? "table-seat--folded" : ""
                } ${!p.connected ? "table-seat--offline" : ""} ${winner ? "table-seat--winner" : ""}`}
                key={p.id}
                data-testid="player-seat"
                data-player-id={p.id}
              >
                <div className="table-seat__plaque">
                  <span className="table-seat__initial">{p.name[0]?.toUpperCase() ?? "?"}</span>
                  <span className="table-seat__details">
                    <strong>{p.name}</strong>
                    <small>{status}</small>
                  </span>
                </div>
                <span className="table-seat__chips" data-testid={`chip-count-${p.name.toLowerCase()}`}>
                  {formatChips(p.chips)}
                </span>
                {isYou && (
                  <span className="table-seat__bet" data-testid="current-player-bet">
                    {p.currentBet > 0 && (
                      <ChipStack
                        key={`bet-${p.id}-${p.currentBet}`}
                        tone={chipToneFor(p.currentBet)}
                        label={String(p.currentBet)}
                        from={BET_FROM[position]}
                      />
                    )}
                  </span>
                )}
                {!isYou && p.currentBet > 0 && (
                  <span className="table-seat__bet table-seat__bet--other">
                    <ChipStack
                      key={`bet-${p.id}-${p.currentBet}`}
                      tone={chipToneFor(p.currentBet)}
                      label={String(p.currentBet)}
                      from={BET_FROM[position]}
                    />
                  </span>
                )}
                {p.revealed && p.holeCards && (
                  <span className="table-seat__reveal">
                    {p.holeCards.map((c, ci) => (
                      <motion.span
                        key={`${p.id}-${c.rank}${c.suit}`}
                        initial={reduceMotion ? false : { rotateY: 90, opacity: 0 }}
                        animate={{ rotateY: 0, opacity: 1 }}
                        transition={{ duration: reduceMotion ? 0 : 0.2, delay: reduceMotion ? 0 : ci * 0.06 }}
                      >
                        <PlayingCard card={c} />
                      </motion.span>
                    ))}
                  </span>
                )}
              </div>
            );
          })}
          {poker && <PotPayout poker={poker} players={displayPlayers} />}
        </div>
      </div>
      {!live && (
        <div className="hole-card-wrap" data-testid="current-player-hole-cards">
          <span className="hole-card-wrap__label">
            {view && poker && poker.phase !== "WAITING" && (poker.yourCards?.length ?? 0) === 0
              ? "Watching this hand"
              : "Your hand"}
          </span>
          <div className="hole-cards">
            {poker?.yourCards.length === 2 ? (
              poker.yourCards.map((c, i) => (
                <motion.div
                  key={`${handId ?? "hand"}-${c.rank}${c.suit}-${i}`}
                  initial={reduceMotion ? false : { opacity: 0, x: 52, y: -46, rotate: 10, rotateY: 28, scale: 0.86 }}
                  animate={{ opacity: 1, x: 0, y: 0, rotate: 0, rotateY: 0, scale: 1 }}
                  transition={{ duration: reduceMotion ? 0 : 0.34, delay: reduceMotion ? 0 : i * 0.08, ease: [0.22, 1, 0.36, 1] }}
                >
                  <PlayingCard card={c} large />
                </motion.div>
              ))
            ) : (
              <>
                <PlayingCard large empty />
                <PlayingCard large empty />
              </>
            )}
          </div>
        </div>
      )}
      {!live && (
        <div className="table-footer-strip" data-testid="table-footer-status">
          <span className={`turn-status ${isMyTurn ? "turn-status--live" : ""}`}>
            <span className="turn-status__dot" /> {footerStatus}
          </span>
          <span className="table-footer-strip__note">
            Hold'em · {blinds.smallBlind} / {blinds.bigBlind} blinds
            {view ? ` · ${view.room.code}` : ""}
          </span>
          <button
            className="chat-toggle"
            type="button"
            aria-label="Open parlor log"
            data-testid="chat-panel-toggle-btn"
            onClick={() => setDrawerOpen(true)}
          >
            <MessageCircle size={15} /> Parlor log
          </button>
        </div>
      )}
      {view && view.room.spectators.length > 0 && (
        <div className="spectator-strip" data-testid="spectator-list">
          <ShieldCheck size={13} />
          <span>
            Waiting: {view.room.spectators.map((s) => s.name).join(", ")}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * The player's own hole cards, docked beside the action bar in the live
 * layout. Deals animate in from the table with a short stagger.
 */
export function PlayerHoleCards() {
  const view = useRoomStore((s) => s.view);
  const reduceMotion = useReducedMotion();
  const poker = view?.poker ?? null;
  const cards = poker?.yourCards ?? [];
  const handId = poker?.handId ?? null;
  const label =
    view && poker && poker.phase !== "WAITING" && cards.length === 0 ? "Watching this hand" : "Your hand";

  return (
    <div className="hole-card-wrap hole-card-wrap--dock" data-testid="current-player-hole-cards">
      <span className="hole-card-wrap__label">{label}</span>
      <div className="hole-cards">
        {cards.length === 2 ? (
          cards.map((c, i) => (
            <motion.div
              key={`${handId ?? "hand"}-${c.rank}${c.suit}-${i}`}
              className="hole-card-motion"
              initial={reduceMotion ? false : { opacity: 0, x: 50, y: -42, rotate: 9, rotateY: 28, scale: 0.86 }}
              animate={{ opacity: 1, x: 0, y: 0, rotate: 0, rotateY: 0, scale: 1 }}
              transition={{ duration: reduceMotion ? 0 : 0.34, delay: reduceMotion ? 0 : i * 0.08, ease: [0.22, 1, 0.36, 1] }}
            >
              <PlayingCard card={c} large />
            </motion.div>
          ))
        ) : (
          <>
            <PlayingCard large empty />
            <PlayingCard large empty />
          </>
        )}
      </div>
    </div>
  );
}
