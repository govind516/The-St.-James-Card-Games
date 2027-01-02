import {
  cardsFromStrings,
  compareHands,
  createDeck,
  evaluateCards,
  evaluateHoldem,
  pickWinners,
} from "@stj/shared";

const evalStr = (s: string) => evaluateCards(cardsFromStrings(s.split(" ")));

describe("hand evaluator (pokersolver-backed)", () => {
  test("ranks every category in canonical order", () => {
    const hands = [
      evalStr("Ah Kd 9c 5s 3h Qd 8c"), // high card
      evalStr("Ah Ad 9c 5s 3h Qd 8c"), // pair
      evalStr("Ah Ad 9c 9s 3h Qd 8c"), // two pair
      evalStr("Ah Ad Ac 5s 3h Qd 8c"), // trips
      evalStr("9h 8d 7c 6s 5h Qd 2c"), // straight
      evalStr("Ah Kh 9h 5h 3h Qd 8c"), // flush
      evalStr("Ah Ad Ac 5s 5h Qd 8c"), // full house
      evalStr("Ah Ad Ac As 5h Qd 8c"), // quads
      evalStr("9h 8h 7h 6h 5h Qd 2c"), // straight flush
      evalStr("Ah Kh Qh Jh Th 2d 3c"), // royal flush
    ];
    const names = hands.map((h) => h.category);
    expect(names).toEqual([
      "high_card",
      "pair",
      "two_pair",
      "three_of_a_kind",
      "straight",
      "flush",
      "full_house",
      "four_of_a_kind",
      "straight_flush",
      "royal_flush",
    ]);
    for (let i = 1; i < hands.length; i++) {
      expect(compareHands(hands[i]!, hands[i - 1]!)).toBeGreaterThan(0);
    }
  });

  test("wheel straight A-2-3-4-5 is a 5-high straight and loses to 6-high", () => {
    const wheel = evalStr("Ah 2d 3c 4s 5h Kd Qc");
    const sixHigh = evalStr("6h 2d 3c 4s 5h Kd Qc");
    expect(wheel.category).toBe("straight");
    expect(wheel.description).toContain("5 High");
    expect(compareHands(sixHigh, wheel)).toBeGreaterThan(0);
    // Ace plays high in a Broadway straight, not low (pokersolver prints "A High").
    const broadway = evalStr("Ah Kd Qc Js Th 2d 3c");
    expect(broadway.description).toMatch(/A High/i);
    expect(compareHands(broadway, wheel)).toBeGreaterThan(0);
    // Wheel does not count as a flush.
    const wheelFlushDraw = evaluateHoldem(cardsFromStrings(["Ah", "2h"]), cardsFromStrings(["3h", "4h", "5c", "Kd", "Qc"]));
    expect(wheelFlushDraw.category).toBe("straight");
  });

  test("flush tie-breaks go through all five cards and exact ties are recognised", () => {
    const a = evalStr("Ah Kh Qh Jh 9h 2d 3c");
    const b = evalStr("Ad Kd Qd Jd 8d 2c 3s");
    const c = evalStr("Ac Kc Qc Jc 9c 4d 5s");
    expect(compareHands(a, b)).toBeGreaterThan(0);
    expect(compareHands(c, a)).toBe(0); // same ranks, different suits = split
    expect(compareHands(a, c)).toBe(0);
    // Pick winners returns both tied hands.
    expect(
      pickWinners([
        { id: "a", cards: cardsFromStrings("Ah Kh Qh Jh 9h 2d 3c".split(" ")) },
        { id: "b", cards: cardsFromStrings("Ad Kd Qd Jd 8d 2c 3s".split(" ")) },
        { id: "c", cards: cardsFromStrings("Ac Kc Qc Jc 9c 4d 5s".split(" ")) },
      ]).sort(),
    ).toEqual(["a", "c"]);
  });

  test("kicker comparisons for pairs, two pair, trips and quads", () => {
    // Pair of aces: best five is the pair + three kickers (K-Q-J beats K-Q-T).
    expect(compareHands(evalStr("Ah Ad Kc Qs Jh 9d 2c"), evalStr("As Ac Kd Qh Ts 8d 2h"))).toBeGreaterThan(0);
    // In Hold'em the 4th and 5th kickers do not play: pair + K-Q-J is an exact tie.
    expect(compareHands(evalStr("Ah Ad Kc Qs Jh 9d 2c"), evalStr("As Ac Kd Qh Js 8d 2h"))).toBe(0);
    // Two pair: same pairs, higher kicker wins; identical five-card hand ties.
    expect(compareHands(evalStr("Ah Ad Kc Ks Qh 2d 3c"), evalStr("As Ac Kd Kh Js 2c 3d"))).toBeGreaterThan(0);
    expect(compareHands(evalStr("Ah Ad Kc Ks Qh 2d 3c"), evalStr("As Ac Kd Kh Qs 4c 5d"))).toBe(0);
    // Trips: kicker decides; pair in hole does not play.
    expect(compareHands(evalStr("7h 7d 7c As 9d 2c 3h"), evalStr("7s 7c 7d Ah 8s 2d 3c"))).toBeGreaterThan(0);
    // Quads with ace kicker beats quads with king kicker; board quads play the board.
    expect(compareHands(evalStr("4h 4d 4c 4s Ah Kd Qc"), evalStr("4h 4d 4c 4s Kh Qd Jc"))).toBeGreaterThan(0);
    expect(compareHands(evalStr("Kh 2d 4h 4d 4c 4s Qd"), evalStr("Ks 3d 4h 4d 4c 4s Qd"))).toBe(0);
  });

  test("trips beat a pair even when both use the same paired/tripped rank on the board", () => {
    const board = cardsFromStrings(["6h", "6d", "2c", "9s", "4d"]);
    const trips = evaluateHoldem(cardsFromStrings(["6s", "Kc"]), board);
    const pair = evaluateHoldem(cardsFromStrings(["As", "Qc"]), board);
    expect(trips.category).toBe("three_of_a_kind");
    expect(pair.category).toBe("pair");
    expect(compareHands(trips, pair)).toBeGreaterThan(0);
    expect(
      pickWinners([
        { id: "trips", cards: [...cardsFromStrings(["6s", "Kc"]), ...board] },
        { id: "pair", cards: [...cardsFromStrings(["As", "Qc"]), ...board] },
      ]),
    ).toEqual(["trips"]);
  });

  test("full house compares trips first, then pair", () => {
    expect(compareHands(evalStr("Kh Kd Kc 2s 2h Qd Jc"), evalStr("Qh Qd Qc As Ah 2d 3c"))).toBeGreaterThan(0);
    expect(compareHands(evalStr("Kh Kd Kc As Ah 2d 3c"), evalStr("Ks Kc Kd Ad Ac 4d 5c"))).toBe(0);
    // Two trips on a seven-card hand -> higher trip is the full house trip.
    const h = evalStr("Kh Kd Kc Qs Qh Qd 2c");
    expect(h.category).toBe("full_house");
    expect(h.description).toMatch(/K's over Q's/i);
  });

  test("holdem uses best five of seven (hole cards may or may not play)", () => {
    const board = cardsFromStrings(["Ts", "9d", "8c", "7h", "2s"]);
    const withSix = evaluateHoldem(cardsFromStrings(["6h", "Ad"]), board);
    const withJ = evaluateHoldem(cardsFromStrings(["Jh", "Ad"]), board);
    expect(withSix.category).toBe("straight");
    expect(compareHands(withJ, withSix)).toBeGreaterThan(0);
    // Board plays for both players: exact split.
    const boardFlush = cardsFromStrings(["Ah", "Kh", "Qh", "Jh", "9h"]);
    expect(
      pickWinners([
        { id: "p1", cards: [...cardsFromStrings(["2c", "3d"]), ...boardFlush] },
        { id: "p2", cards: [...cardsFromStrings(["4c", "5d"]), ...boardFlush] },
      ]).sort(),
    ).toEqual(["p1", "p2"]);
  });

  test("rejects malformed input", () => {
    expect(() => evaluateCards(cardsFromStrings(["Ah", "Kh", "Qh", "Jh"]))).toThrow();
    expect(() =>
      evaluateCards(cardsFromStrings(["Ah", "Ah", "Qh", "Jh", "Th"])),
    ).toThrow(/duplicate/);
    expect(() => evaluateHoldem(cardsFromStrings(["Ah"]), cardsFromStrings(["2c", "3c", "4c"]))).toThrow();
  });

  test("deck is always the canonical 52 unique cards", () => {
    const deck = createDeck();
    expect(deck).toHaveLength(52);
    expect(new Set(deck.map((c) => `${c.rank}${c.suit}`)).size).toBe(52);
  });
});
