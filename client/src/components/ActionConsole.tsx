import { useEffect, useState } from "react";
import { Check, Clock3, SlidersHorizontal } from "lucide-react";
import { useRoomStore } from "@/store/roomStore";
import { useServerNow } from "@/components/LiveTable";
import { formatChips, formatClock } from "@/lib/format";
import ClubButton from "@/components/ui/ClubButton";

/**
 * The action console: wager display + range slider bounded by the server's
 * raise bounds, and the four table actions. Everything here is UX only —
 * the server re-validates every submission.
 */
export default function ActionConsole() {
  const view = useRoomStore((s) => s.view);
  const pendingAction = useRoomStore((s) => s.pendingAction);
  const connected = useRoomStore((s) => s.connected);
  const submitAction = useRoomStore((s) => s.submitAction);
  const now = useServerNow();

  const poker = view?.poker ?? null;
  const phase = poker?.phase ?? "WAITING";
  const legal = poker?.legalActions ?? [];
  const yourId = view?.room.yourId ?? null;
  const isMyTurn = !!poker && !!yourId && poker.actingPlayerId === yourId;
  const seated = !!view && !!yourId && view.room.players.some((p) => p.id === yourId);

  const fold = legal.find((a) => a.type === "fold");
  const check = legal.find((a) => a.type === "check");
  const call = legal.find((a) => a.type === "call");
  const bet = legal.find((a) => a.type === "bet");
  const raise = legal.find((a) => a.type === "raise");
  const allin = legal.find((a) => a.type === "allin");
  const aggressive = raise ?? bet;
  const bounds =
    aggressive && (aggressive.type === "raise" || aggressive.type === "bet")
      ? { min: aggressive.min, max: aggressive.max, type: aggressive.type }
      : null;
  const allInOnly = !bounds && allin ? { amount: allin.amount } : null;

  const [betAmount, setBetAmount] = useState(0);
  useEffect(() => {
    setBetAmount(bounds ? bounds.min : 0);
    // Reset the slider at the start of each turn / hand, not while dragging.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poker?.handId, poker?.turnSeq, bounds?.min, bounds?.max]);

  const clamped = bounds ? Math.min(bounds.max, Math.max(bounds.min, betAmount)) : 0;
  const shownWager = bounds
    ? clamped
    : call && isMyTurn
      ? call.amount
      : allInOnly && isMyTurn
        ? allInOnly.amount
        : 0;
  const pct = bounds && bounds.max > bounds.min ? ((clamped - bounds.min) / (bounds.max - bounds.min)) * 100 : 0;

  const deadline = poker?.actionDeadline ?? null;
  const disabledBase = pendingAction || !connected || !view || !poker?.handId;

  const actorName = (() => {
    if (!poker?.actingPlayerId || !view) return null;
    return view.poker?.players.find((p) => p.id === poker.actingPlayerId)?.name ?? "Player";
  })();

  const send = async (type: "fold" | "check" | "call" | "bet" | "raise" | "allin", amount?: number) => {
    if (!poker?.handId) return;
    const action: { handId: string; type: typeof type; amount?: number } = { handId: poker.handId, type };
    if (amount !== undefined) action.amount = amount;
    await submitAction(action);
  };

  const hint = (() => {
    if (!view) return "Open or join a table to take a seat.";
    if (!connected) return "Offline — actions pause until the connection returns.";
    if (pendingAction) return "Sending to the dealer…";
    if (!poker || phase === "WAITING") {
      return view.room.youAreHost
        ? "Start the game once at least two players are seated."
        : "Waiting for the host to deal.";
    }
    if (!seated) return "You're watching this hand — actions unlock next hand.";
    if (phase === "HAND_COMPLETE") {
      return "Hand settled — the host will check whether everyone wants another.";
    }
    if (isMyTurn) return "Your move. The clock is ticking.";
    if (actorName) return `${actorName} is considering the wager.`;
    return "Waiting for the next action.";
  })();

  return (
    <div className="console-card" data-testid="action-console">
      <div className="console-card__heading">
        <span className="console-card__kicker">
          The high baize · {poker && poker.handNumber > 0 ? `hand ${poker.handNumber}` : "waiting"}
        </span>
        <span className={`console-card__timer ${isMyTurn && deadline !== null ? "console-card__timer--live" : ""}`}>
          <Clock3 size={14} /> {deadline !== null ? formatClock(deadline - now) : "--:--"}
        </span>
      </div>
      <div className="console-card__bet-row">
        <div>
          <span className="console-card__label">{bounds ? "Your wager" : "To call"}</span>
          <strong data-testid="bet-amount-input">{formatChips(shownWager)}</strong>
        </div>
        <div className="console-card__slider-meta">
          <span>Min {bounds ? formatChips(bounds.min) : "—"}</span>
          <span>Pot {formatChips(poker?.pot ?? 0)}</span>
        </div>
      </div>
      <div className="bet-slider">
        <span className="bet-slider__fill" style={{ width: `${pct}%` }} />
        <span className="bet-slider__thumb" style={{ left: `${pct}%` }} />
        <input
          type="range"
          className="bet-slider__input"
          data-testid="bet-slider"
          min={bounds?.min ?? 0}
          max={bounds?.max ?? 1}
          step={1}
          value={bounds ? clamped : 0}
          disabled={!bounds || disabledBase}
          aria-label="Bet or raise amount"
          aria-valuetext={bounds ? formatChips(clamped) : "No raise available"}
          onChange={(e) => setBetAmount(Number(e.target.value))}
        />
      </div>
      <div className="console-actions" data-testid="action-buttons">
        <ClubButton
          variant="danger"
          className="console-button console-button--fold"
          data-testid="action-btn-fold"
          disabled={!fold || disabledBase}
          onClick={() => void send("fold")}
        >
          Fold
        </ClubButton>
        <ClubButton
          variant="quiet"
          className="console-button console-button--quiet"
          data-testid="action-btn-check"
          disabled={!check || disabledBase}
          icon={<Check size={15} />}
          onClick={() => void send("check")}
        >
          Check
        </ClubButton>
        <ClubButton
          variant="quiet"
          className="console-button console-button--quiet"
          data-testid="action-btn-call"
          disabled={!call || disabledBase}
          onClick={() => void send("call")}
        >
          {call ? `Call ${formatChips(call.amount)}` : "Call"}
        </ClubButton>
        <ClubButton
          variant="gold"
          className="console-button console-button--raise"
          data-testid="action-btn-raise"
          disabled={(!bounds && !allInOnly) || disabledBase}
          icon={<SlidersHorizontal size={14} />}
          onClick={() => {
            if (bounds) void send(bounds.type, clamped);
            else if (allInOnly) void send("allin", allInOnly.amount);
          }}
        >
          {bounds ? (bounds.type === "raise" ? "Raise" : "Bet") : allInOnly ? "All in" : "Raise"}
        </ClubButton>
      </div>
      <div className="console-hint" data-testid="action-hint">
        {hint}
      </div>
    </div>
  );
}
