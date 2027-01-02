import {
  cardsFromStrings,
  showdownTiebreak,
  summarizeShowdown,
  type ShowdownResult,
} from "@stj/shared";

const board = cardsFromStrings(["6h", "6d", "2c", "9s", "4d"]);

function showdown(overrides: Partial<ShowdownResult>): ShowdownResult {
  return {
    handId: "TEST01-H0001",
    handNumber: 1,
    board,
    players: [
      {
        playerId: "a",
        holeCards: cardsFromStrings(["6s", "Kc"]),
        handName: "Three of a Kind",
        handDescription: "Three of a Kind, 6's",
        bestFive: cardsFromStrings(["6s", "6h", "6d", "Kc", "9s"]),
        won: 0,
      },
      {
        playerId: "b",
        holeCards: cardsFromStrings(["As", "Qc"]),
        handName: "Pair",
        handDescription: "Pair, 6's",
        bestFive: cardsFromStrings(["As", "Qc", "6h", "6d", "9s"]),
        won: 0,
      },
    ],
    winners: [],
    totalPot: 0,
    pots: [],
    ...overrides,
  };
}

describe("poker showdown summary", () => {
  test("returned uncalled excess does not turn a clear winner into a split pot", () => {
    const result = showdown({
      players: [
        {
          playerId: "a",
          holeCards: cardsFromStrings(["6s", "Kc"]),
          handName: "Three of a Kind",
          handDescription: "Three of a Kind, 6's",
          bestFive: cardsFromStrings(["6s", "6h", "6d", "Kc", "9s"]),
          won: 200,
        },
        {
          playerId: "b",
          holeCards: cardsFromStrings(["As", "Qc"]),
          handName: "Pair",
          handDescription: "Pair, 6's",
          bestFive: cardsFromStrings(["As", "Qc", "6h", "6d", "9s"]),
          won: 800,
        },
      ],
      winners: [
        { playerId: "b", amount: 800 },
        { playerId: "a", amount: 200 },
      ],
      totalPot: 1000,
      pots: [
        { amount: 200, eligiblePlayerIds: ["a", "b"] },
        { amount: 800, eligiblePlayerIds: ["b"] },
      ],
    });

    expect(summarizeShowdown(result, ["b", "a"])).toEqual({
      split: false,
      splitWinnerIds: [],
      potWinnerIds: ["a"],
      primaryWinnerId: "a",
    });
  });

  test("an exact tie shares the pot and is reported as a split", () => {
    const royal = cardsFromStrings(["Ah", "Kh", "Qh", "Jh", "Th"]);
    const result = showdown({
      board: royal,
      players: [
        {
          playerId: "a",
          holeCards: cardsFromStrings(["2c", "3d"]),
          handName: "Straight Flush",
          handDescription: "Royal Flush",
          bestFive: royal,
          won: 60,
        },
        {
          playerId: "b",
          holeCards: cardsFromStrings(["4c", "5d"]),
          handName: "Straight Flush",
          handDescription: "Royal Flush",
          bestFive: royal,
          won: 60,
        },
      ],
      winners: [
        { playerId: "a", amount: 60 },
        { playerId: "b", amount: 60 },
      ],
      totalPot: 120,
      pots: [{ amount: 120, eligiblePlayerIds: ["a", "b"] }],
    });

    expect(summarizeShowdown(result, ["a", "b"])).toEqual({
      split: true,
      splitWinnerIds: ["a", "b"],
      potWinnerIds: ["a", "b"],
      primaryWinnerId: "a",
    });
  });

  test("different winners of main and side pots are not a split", () => {
    const result = showdown({
      players: [
        {
          playerId: "a",
          holeCards: cardsFromStrings(["6s", "Kc"]),
          handName: "Three of a Kind",
          handDescription: "Three of a Kind, 6's",
          bestFive: cardsFromStrings(["6s", "6h", "6d", "Kc", "9s"]),
          won: 300,
        },
        {
          playerId: "b",
          holeCards: cardsFromStrings(["As", "Qc"]),
          handName: "Pair",
          handDescription: "Pair, 6's",
          bestFive: cardsFromStrings(["As", "Qc", "6h", "6d", "9s"]),
          won: 200,
        },
        {
          playerId: "c",
          holeCards: cardsFromStrings(["8c", "7d"]),
          handName: "High Card",
          handDescription: "9 High",
          bestFive: cardsFromStrings(["9s", "8c", "7d", "6h", "4d"]),
          won: 0,
        },
      ],
      winners: [
        { playerId: "a", amount: 300 },
        { playerId: "b", amount: 200 },
      ],
      totalPot: 500,
      pots: [
        { amount: 300, eligiblePlayerIds: ["a", "b", "c"] },
        { amount: 200, eligiblePlayerIds: ["b", "c"] },
      ],
    });

    expect(summarizeShowdown(result, ["a", "b"])).toEqual({
      split: false,
      splitWinnerIds: [],
      potWinnerIds: ["a", "b"],
      primaryWinnerId: "a",
    });
  });
});

describe("poker showdown tie-break", () => {
  test("two players sharing a pair of Kings are separated by the queen kicker", () => {
    const result = showdown({
      board: cardsFromStrings(["Kc", "7d", "2s", "9h", "4c"]),
      players: [
        {
          playerId: "aarav",
          holeCards: cardsFromStrings(["Kh", "Qd"]),
          handName: "Pair",
          handDescription: "Pair, K's",
          bestFive: cardsFromStrings(["Kc", "Kh", "Qd", "9h", "7d"]),
          won: 60,
        },
        {
          playerId: "bhavna",
          holeCards: cardsFromStrings(["Kd", "Jc"]),
          handName: "Pair",
          handDescription: "Pair, K's",
          bestFive: cardsFromStrings(["Kc", "Kd", "Jc", "9h", "7d"]),
          won: 0,
        },
        {
          playerId: "charan",
          holeCards: cardsFromStrings(["9s", "8s"]),
          handName: "Pair",
          handDescription: "Pair, 9's",
          bestFive: cardsFromStrings(["9s", "9h", "Kc", "8s", "7d"]),
          won: 0,
        },
      ],
      winners: [{ playerId: "aarav", amount: 60 }],
      totalPot: 60,
      pots: [{ amount: 60, eligiblePlayerIds: ["aarav", "bhavna", "charan"] }],
    });

    expect(showdownTiebreak(result)).toEqual({
      winnerId: "aarav",
      runnerUpId: "bhavna",
      decidingRank: 12,
      decidingLabel: "Queen",
      runnerUpLabel: "Jack",
      detail: "Queen kicker beats Jack kicker",
    });
    expect(summarizeShowdown(result, ["aarav"])).toEqual({
      split: false,
      splitWinnerIds: [],
      potWinnerIds: ["aarav"],
      primaryWinnerId: "aarav",
    });
  });

  test("a two-pair hand decided by the fifth-card kicker reports that kicker", () => {
    const result = showdown({
      board: cardsFromStrings(["Kh", "7d", "7c", "4s", "2d"]),
      players: [
        {
          playerId: "a",
          holeCards: cardsFromStrings(["Ks", "Qc"]),
          handName: "Two Pair",
          handDescription: "Two Pair, Kings and 7's",
          bestFive: cardsFromStrings(["Kh", "Ks", "7d", "7c", "Qc"]),
          won: 60,
        },
        {
          playerId: "b",
          holeCards: cardsFromStrings(["Kd", "Jc"]),
          handName: "Two Pair",
          handDescription: "Two Pair, Kings and 7's",
          bestFive: cardsFromStrings(["Kh", "Kd", "7d", "7c", "Jc"]),
          won: 0,
        },
      ],
      winners: [{ playerId: "a", amount: 60 }],
      totalPot: 60,
      pots: [{ amount: 60, eligiblePlayerIds: ["a", "b"] }],
    });

    expect(showdownTiebreak(result)).toMatchObject({
      winnerId: "a",
      runnerUpId: "b",
      decidingLabel: "Queen",
      runnerUpLabel: "Jack",
      detail: "Queen kicker beats Jack kicker",
    });
  });

  test("an exact tie (split pot) is not reported as a tie-break", () => {
    const royal = cardsFromStrings(["Ah", "Kh", "Qh", "Jh", "Th"]);
    const result = showdown({
      board: royal,
      players: [
        {
          playerId: "a",
          holeCards: cardsFromStrings(["2c", "3d"]),
          handName: "Straight Flush",
          handDescription: "Royal Flush",
          bestFive: royal,
          won: 60,
        },
        {
          playerId: "b",
          holeCards: cardsFromStrings(["4c", "5d"]),
          handName: "Straight Flush",
          handDescription: "Royal Flush",
          bestFive: royal,
          won: 60,
        },
      ],
      winners: [
        { playerId: "a", amount: 60 },
        { playerId: "b", amount: 60 },
      ],
      totalPot: 120,
      pots: [{ amount: 120, eligiblePlayerIds: ["a", "b"] }],
    });

    expect(showdownTiebreak(result)).toBeNull();
  });

  test("a clear win by a different hand category is not reported as a tie-break", () => {
    const result = showdown({
      players: [
        {
          playerId: "a",
          holeCards: cardsFromStrings(["6s", "Kc"]),
          handName: "Three of a Kind",
          handDescription: "Three of a Kind, 6's",
          bestFive: cardsFromStrings(["6s", "6h", "6d", "Kc", "9s"]),
          won: 60,
        },
        {
          playerId: "b",
          holeCards: cardsFromStrings(["As", "Qc"]),
          handName: "Pair",
          handDescription: "Pair, 6's",
          bestFive: cardsFromStrings(["As", "Qc", "6h", "6d", "9s"]),
          won: 0,
        },
      ],
      winners: [{ playerId: "a", amount: 60 }],
      totalPot: 60,
      pots: [{ amount: 60, eligiblePlayerIds: ["a", "b"] }],
    });

    expect(showdownTiebreak(result)).toBeNull();
  });
});
