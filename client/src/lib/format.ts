import type { Card, Suit } from "@stj/shared";

/** Play-chip formatting used across the table (`1,450 chips`). */
export function formatChips(amount: number): string {
  const rounded = Math.round(Number.isFinite(amount) ? amount : 0);
  return `${rounded.toLocaleString("en-US")} chips`;
}

/** Milliseconds → `mm:ss`, clamped at zero. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  } catch {
    return "";
  }
}

export function suitSymbol(suit: Suit): string {
  switch (suit) {
    case "h":
      return "♥";
    case "d":
      return "♦";
    case "c":
      return "♣";
    default:
      return "♠";
  }
}

export function cardTone(suit: Suit): "red" | "ink" {
  return suit === "h" || suit === "d" ? "red" : "ink";
}

export function rankLabel(rank: Card["rank"]): string {
  return rank === "T" ? "10" : rank;
}

export function cardKey(card: Card): string {
  return `${card.rank}${card.suit}`;
}

/** Map a seat index + table size onto the oval's CSS position classes. */
export function seatPosition(index: number, count: number): string {
  const six = ["seat-top-left", "seat-top-right", "seat-right", "seat-bottom-right", "seat-bottom-left", "seat-left"];
  const eight = [
    "seat-top-left",
    "seat-top-center",
    "seat-top-right",
    "seat-right",
    "seat-bottom-right",
    "seat-bottom-center",
    "seat-bottom-left",
    "seat-left",
  ];
  const nine = [
    "seat-top-left",
    "seat-top-center",
    "seat-top-right",
    "seat-upper-right",
    "seat-right",
    "seat-bottom-right",
    "seat-bottom-center",
    "seat-bottom-left",
    "seat-left",
  ];
  if (count <= 6) return six[index] ?? six[six.length - 1]!;
  if (count === 7) return eight.filter((_, i) => i !== 1)[index] ?? "seat-left";
  if (count === 8) return eight[index] ?? "seat-left";
  return nine[index] ?? "seat-left";
}

/** Where to float the dealer button for each seat position (percentages of the felt). */
export const DEALER_MARKER: Record<string, { left: string; top: string }> = {
  "seat-top-left": { left: "31%", top: "24%" },
  "seat-top-center": { left: "47%", top: "21%" },
  "seat-top-right": { left: "62%", top: "24%" },
  "seat-upper-right": { left: "70%", top: "34%" },
  "seat-right": { left: "72%", top: "47%" },
  "seat-bottom-right": { left: "62%", top: "68%" },
  "seat-bottom-center": { left: "48%", top: "72%" },
  "seat-bottom-left": { left: "32%", top: "68%" },
  "seat-left": { left: "25%", top: "47%" },
};

/** Chip styling by wager amount. */
export function chipToneFor(amount: number): string {
  if (amount >= 500) return "forest";
  if (amount >= 100) return "ivory";
  if (amount >= 25) return "red";
  return "brass";
}

/** Safe suffix for `chip-count-<name>` style test ids. */
export function testIdName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "-");
}
