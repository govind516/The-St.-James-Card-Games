import { secureRandomInt, type RandomInt } from "../deck";
import { UNO_COLORS, type UnoCard, type UnoCardKind, type UnoColor } from "../types";

export const UNO_DECK_SIZE = 108;
export const UNO_HAND_SIZE = 7;

function actionCard(color: UnoColor, kind: UnoCardKind, suffix: string): UnoCard {
  return { id: `${color}-${kind}-${suffix}`, color, kind, value: null };
}

/** Standard 108-card international UNO deck (stable ids for every physical card). */
export function createUnoDeck(): UnoCard[] {
  const deck: UnoCard[] = [];
  for (const color of UNO_COLORS) {
    deck.push({ id: `${color}-0`, color, kind: "number", value: 0 });
    for (let n = 1; n <= 9; n++) {
      deck.push({ id: `${color}-${n}-a`, color, kind: "number", value: n });
      deck.push({ id: `${color}-${n}-b`, color, kind: "number", value: n });
    }
    for (const kind of ["skip", "reverse", "draw_two"] as const) {
      deck.push(actionCard(color, kind, "a"));
      deck.push(actionCard(color, kind, "b"));
    }
  }
  for (let i = 0; i < 4; i++) {
    const suffix = "abcd"[i]!;
    deck.push({ id: `wild-${suffix}`, color: "wild", kind: "wild", value: null });
    deck.push({ id: `wild_draw_four-${suffix}`, color: "wild", kind: "wild_draw_four", value: null });
  }
  return deck;
}

/** Fisher–Yates with the same CSPRNG primitive Poker uses (never Math.random). */
export function shuffleUnoDeck(deck: readonly UnoCard[], randomInt: RandomInt = secureRandomInt): UnoCard[] {
  const out = deck.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    if (j < 0 || j > i) throw new Error(`shuffleUnoDeck: randomInt out of range (${j})`);
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

/** Validates the exact 108-card composition and unique identities. */
export function assertValidUnoDeck(deck: readonly UnoCard[]): void {
  if (deck.length !== UNO_DECK_SIZE) {
    throw new Error(`Invalid UNO deck: expected ${UNO_DECK_SIZE} cards, got ${deck.length}`);
  }
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  for (const card of deck) {
    if (!card || typeof card.id !== "string" || !card.id) throw new Error("Invalid UNO card: missing id");
    if (seen.has(card.id)) throw new Error(`Invalid UNO deck: duplicate card id ${card.id}`);
    seen.add(card.id);
    const key = `${card.color}:${card.kind}:${card.kind === "number" ? card.value : ""}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const expect = (key: string, n: number) => {
    if ((counts.get(key) ?? 0) !== n) {
      throw new Error(`Invalid UNO deck: expected ${n} of ${key}, got ${counts.get(key) ?? 0}`);
    }
  };
  for (const color of UNO_COLORS) {
    expect(`${color}:number:0`, 1);
    for (let n = 1; n <= 9; n++) expect(`${color}:number:${n}`, 2);
    for (const kind of ["skip", "reverse", "draw_two"]) expect(`${color}:${kind}:`, 2);
  }
  expect("wild:wild:", 4);
  expect("wild:wild_draw_four:", 4);
  if (counts.size !== 4 * 13 + 2) throw new Error("Invalid UNO deck: unexpected card variants");
}

/** Standard remaining-card points. */
export function unoCardPoints(card: UnoCard): number {
  if (card.kind === "number") return card.value ?? 0;
  if (card.kind === "wild" || card.kind === "wild_draw_four") return 50;
  return 20;
}

export function unoHandPoints(hand: readonly UnoCard[]): number {
  return hand.reduce((sum, c) => sum + unoCardPoints(c), 0);
}

/** "Jump-in" identity: same printed color and same symbol/number (wilds never qualify). */
export function unoCardsIdentical(a: UnoCard, b: UnoCard): boolean {
  return a.color !== "wild" && b.color !== "wild" && a.color === b.color && a.kind === b.kind && a.value === b.value;
}

export function unoCardLabel(card: UnoCard): string {
  const colorName = card.color === "wild" ? "" : `${card.color[0]!.toUpperCase()}${card.color.slice(1)} `;
  switch (card.kind) {
    case "number":
      return `${colorName}${card.value}`;
    case "skip":
      return `${colorName}Skip`;
    case "reverse":
      return `${colorName}Reverse`;
    case "draw_two":
      return `${colorName}Draw Two`;
    case "wild":
      return "Wild";
    case "wild_draw_four":
      return "Wild Draw Four";
  }
}

export function colorLabel(color: UnoColor): string {
  return `${color[0]!.toUpperCase()}${color.slice(1)}`;
}
