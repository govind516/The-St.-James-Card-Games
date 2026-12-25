import type { Card, Rank, Suit } from "./types";

export const RANKS: readonly Rank[] = [
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "T",
  "J",
  "Q",
  "K",
  "A",
];
export const SUITS: readonly Suit[] = ["c", "d", "h", "s"];

export const SUIT_SYMBOL: Record<Suit, string> = {
  c: "\u2663",
  d: "\u2666",
  h: "\u2665",
  s: "\u2660",
};

/** UI tone expected by the existing `.playing-card--ink/red` classes. */
export const SUIT_TONE: Record<Suit, "ink" | "red"> = {
  c: "ink",
  s: "ink",
  d: "red",
  h: "red",
};

export type RandomInt = (maxExclusive: number) => number;

/**
 * Unbiased cryptographically secure integer in [0, maxExclusive).
 * Uses Web Crypto (available in Node 19+ and every modern browser) with
 * rejection sampling — never Math.random().
 */
export const secureRandomInt: RandomInt = (maxExclusive: number) => {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new Error(`secureRandomInt: invalid bound ${maxExclusive}`);
  }
  if (maxExclusive === 1) return 0;
  const limit = Math.floor(0x1_0000_0000 / maxExclusive) * maxExclusive;
  const buf = new Uint32Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(buf);
    const value = buf[0]!;
    if (value < limit) return value % maxExclusive;
  }
};

export function createDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({ rank, suit });
    }
  }
  return deck;
}

/** Fisher–Yates shuffle returning a new deck. CSPRNG by default. */
export function shuffleDeck<T extends Card>(deck: readonly T[], randomInt: RandomInt = secureRandomInt): T[] {
  const out = deck.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    if (j < 0 || j > i) throw new Error(`shuffleDeck: randomInt out of range (${j})`);
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

export function cardToString(card: Card): string {
  return `${card.rank}${card.suit}`;
}

export function cardFromString(value: string): Card {
  const s = value.trim();
  if (s.length < 2) throw new Error(`Invalid card "${value}"`);
  let rank = s[0]!.toUpperCase();
  let suit = s[s.length - 1]!.toLowerCase();
  if (rank === "1" && s[1] === "0") {
    rank = "T";
    suit = s[s.length - 1]!.toLowerCase();
  }
  if (!RANKS.includes(rank as Rank)) throw new Error(`Invalid rank in "${value}"`);
  if (!SUITS.includes(suit as Suit)) throw new Error(`Invalid suit in "${value}"`);
  return { rank: rank as Rank, suit: suit as Suit };
}

export function cardsFromStrings(values: readonly string[]): Card[] {
  return values.map(cardFromString);
}

export function deckFromStrings(values: readonly string[]): Card[] {
  return values.map(cardFromString);
}

export function cardKey(card: Card): string {
  return cardToString(card);
}

/** Throws when a deck is not exactly 52 unique, well-formed cards. */
export function assertValidDeck(deck: readonly Card[]): void {
  if (deck.length !== 52) throw new Error(`Invalid deck: expected 52 cards, got ${deck.length}`);
  const seen = new Set<string>();
  for (const card of deck) {
    if (!RANKS.includes(card.rank) || !SUITS.includes(card.suit)) {
      throw new Error(`Invalid deck: bad card ${JSON.stringify(card)}`);
    }
    const key = cardKey(card);
    if (seen.has(key)) throw new Error(`Invalid deck: duplicate card ${key}`);
    seen.add(key);
  }
}

export function rankValue(rank: Rank): number {
  return RANKS.indexOf(rank) + 2;
}
