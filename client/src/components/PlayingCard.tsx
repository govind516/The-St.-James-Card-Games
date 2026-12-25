import type { Card } from "@stj/shared";
import { cardTone, rankLabel, suitSymbol } from "@/lib/format";

interface PlayingCardProps {
  card?: Card | null;
  large?: boolean;
  /** Adds a subtle placeholder look for undealt board slots. */
  empty?: boolean;
}

/** Visual card. `data-testid` matches the original specimen convention (`playing-card-A-♠`). */
export default function PlayingCard({ card, large = false, empty = false }: PlayingCardProps) {
  if (!card || empty) {
    return (
      <div
        className={`playing-card playing-card--empty ${large ? "playing-card--large" : ""}`}
        data-testid="playing-card-empty"
        aria-hidden="true"
      >
        <span className="playing-card__rank">·</span>
      </div>
    );
  }
  const tone = cardTone(card.suit);
  const rank = rankLabel(card.rank);
  const suit = suitSymbol(card.suit);
  return (
    <div
      className={`playing-card playing-card--${tone} ${large ? "playing-card--large" : ""}`}
      data-testid={`playing-card-${rank}-${suit}`}
      aria-label={`${rank} of ${suit}`}
    >
      <span className="playing-card__rank">{rank}</span>
      <span className="playing-card__suit">{suit}</span>
      <span className="playing-card__corner" aria-hidden="true">
        {suit}
      </span>
    </div>
  );
}
