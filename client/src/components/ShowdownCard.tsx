import { showdownTiebreak, summarizeShowdown } from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";
import { formatChips } from "@/lib/format";

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "The table";
  if (names.length === 2) return `${names[0]} & ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}

/**
 * The reckoning card. Shows the most recent settled hand (even after the next
 * hand is dealt) and a quiet placeholder before the first result exists.
 */
export default function ShowdownCard() {
  const result = useRoomStore((s) => s.lastResult);

  if (!result) {
    return (
      <div className="showdown-card" data-testid="showdown-overlay">
        <div className="showdown-card__ribbon">The reckoning</div>
        <div className="showdown-card__content">
          <span className="showdown-card__kicker">Awaiting the first hand</span>
          <h3 data-testid="winner-announcement-banner">The table awaits its reckoning</h3>
          <div className="winning-hand" data-testid="winning-hand-highlight">
            <span className="winning-hand__mark">♠</span>
            <span>
              <small>Winning hand</small>
              <strong>Not yet decided</strong>
            </span>
            <span className="winning-hand__amount">—</span>
          </div>
        </div>
      </div>
    );
  }

  const winners = result.winners.slice().sort((a, b) => b.amount - a.amount);
  const winnersById = new Map(winners.map((w) => [w.playerId, w]));
  const summary = summarizeShowdown(
    result.showdown,
    winners.map((w) => w.playerId),
  );
  const primary =
    (summary.primaryWinnerId ? winnersById.get(summary.primaryWinnerId) : undefined) ?? winners[0]!;
  const split = summary.split;
  const splitNames = split
    ? summary.splitWinnerIds
        .map((id) => winnersById.get(id)?.name)
        .filter((name): name is string => Boolean(name))
    : [];
  const tiebreak =
    !split && summary.primaryWinnerId === primary.playerId ? showdownTiebreak(result.showdown) : null;
  const banner = split
    ? `${joinNames(splitNames.length > 0 ? splitNames : winners.map((w) => w.name))} split the pot`
    : tiebreak
      ? `${primary.name} takes the pot on a tie-breaker`
      : `${primary.name} takes the pot`;
  const primaryShowdown = result.showdown?.players.find((p) => p.playerId === primary.playerId) ?? null;
  const handName = primaryShowdown?.handName ?? null;
  const handDescription = primaryShowdown?.handDescription ?? null;
  const mark = primary.name[0]?.toUpperCase() ?? "♠";

  return (
    <div className="showdown-card" data-testid="showdown-overlay">
      <div className="showdown-card__ribbon">The reckoning</div>
      <div className="showdown-card__content">
        <span className="showdown-card__kicker">
          Hand {result.handNumber} · Pot {formatChips(result.totalPot)}
          {result.board.length === 5 ? " · Showdown" : " · Fold"}
        </span>
        <h3 data-testid="winner-announcement-banner">{banner}</h3>
        <div className="winning-hand" data-testid="winning-hand-highlight">
          <span className="winning-hand__mark">{mark}</span>
          <span>
            <small>{split ? "Winning hands" : "Winning hand"}</small>
            <strong>
              {handName ? (
                handDescription && handDescription !== handName ? handDescription : handName
              ) : (
                <em>Everyone else folded</em>
              )}
            </strong>
            {tiebreak && (
              <small className="winning-hand__tiebreak" data-testid="winning-hand-tiebreak">
                {tiebreak.detail}
              </small>
            )}
          </span>
          <span className="winning-hand__amount">+{formatChips(primary.amount)}</span>
        </div>
      </div>
    </div>
  );
}
