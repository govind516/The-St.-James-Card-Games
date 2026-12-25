import { ledgerFromAnyState } from "../src/db/repository";

describe("completed game ledger details", () => {
  test("public ledger rows contain only whitelisted result details and public actions for every game", () => {
    const secrets = {
      token: "private-token",
      socketId: "private-socket",
      deckOrder: [{ rank: "A", suit: "s" }],
      foldedCards: [{ rank: "K", suit: "h" }],
      muckedCards: [{ rank: "Q", suit: "d" }],
      neverRevealed: [{ rank: "J", suit: "c" }],
    };
    const fixtures: Array<[string, Record<string, unknown>]> = [
      ["holdem", { gameType: "holdem", handNumber: 1, board: [{ rank: "2", suit: "s" }], pots: [], winners: [], showdown: { ...secrets, players: [{ playerId: "p1", cards: secrets.foldedCards, handName: "Pair" }] }, actions: [{ seq: 1, playerId: "p1", type: "fold", amount: 0, streetTotal: 0, street: "PREFLOP", ...secrets, timestamp: 10 }] }],
      ["uno", { gameType: "uno", roundNumber: 1, phase: "ROUND_COMPLETE", roundResult: { winnerId: "p1", scores: { p1: 2 }, ...secrets }, actions: [{ seq: 1, playerId: "p1", type: "play", ...secrets, timestamp: 10 }] }],
      ["rummy", { gameType: "rummy", roundNumber: 1, phase: "ROUND_COMPLETE", winnerId: "p1", ...secrets, actions: [{ seq: 1, playerId: "p1", type: "declare", ...secrets, timestamp: 10 }] }],
      ["teen-patti", { gameType: "teen-patti", handNumber: 1, roundResult: { winners: [{ playerId: "p1", amount: 10, ...secrets }], reason: "showdown", ...secrets }, showdown: { ...secrets }, actions: [{ seq: 1, playerId: "p1", type: "pack", ...secrets, timestamp: 10 }] }],
      ["callbreak", { gameType: "callbreak", dealNumber: 1, roundResult: { bids: { p1: 1 }, tricks: { p1: 1 }, dealWinnerIds: ["p1"], ...secrets }, actions: [{ seq: 1, playerId: "p1", type: "play", card: { rank: "A", suit: "s" }, ...secrets, timestamp: 10 }] }],
    ];

    for (const [gameType, state] of fixtures) {
      const row = ledgerFromAnyState("SAFE01", state);
      const json = JSON.stringify(row);
      for (const marker of Object.values(secrets).flatMap((value) => typeof value === "string" ? [value] : [])) expect(json).not.toContain(marker);
      for (const forbidden of ["token", "socketId", "deckOrder", "foldedCards", "muckedCards", "neverRevealed"]) expect(json).not.toContain(`\"${forbidden}\"`);
      expect(row.gameType).toBe(gameType);
      expect(row.actions).toHaveLength(1);
      expect(row.actions[0]).toMatchObject({ seq: 1, playerId: "p1", type: expect.any(String), amount: 0, streetTotal: 0, timestamp: 10 });
      expect(Object.keys(row.actions[0]!).sort()).toEqual(["amount", "playerId", "seq", "street", "streetTotal", "timestamp", "type"]);
    }
  });

  test("Poker records pot, board, winners and showdown details", () => {
    const row = ledgerFromAnyState("POKER1", {
      gameType: "holdem", handId: "POKER1-H0001", handNumber: 1, board: [{ rank: "A", suit: "s" }],
      pot: 80, pots: [{ amount: 80 }], winners: [{ playerId: "p2", amount: 80 }],
      showdown: { winners: [{ playerId: "p2", amount: 80 }], players: [{ playerId: "p2", handName: "Pair" }] },
      actions: [{ seq: 1, playerId: "p2", type: "call", amount: 20, streetTotal: 20, street: "PREFLOP", timestamp: 123 }],
      completedAt: 456,
    });
    expect(row).toMatchObject({ gameType: "holdem", handId: "POKER1-H0001", handNumber: 1, potTotal: 80, winners: [{ playerId: "p2", amount: 80 }] });
    expect(row.game).toMatchObject({ gameType: "holdem", board: [{ rank: "A", suit: "s" }], pots: [{ amount: 80 }], showdown: { players: [{ handName: "Pair" }] } });
  });

  test("UNO records winner points, cumulative scores and round outcome", () => {
    const row = ledgerFromAnyState("UNO001", {
      gameType: "uno", roundId: "UNO001-R0002", roundNumber: 2, phase: "ROUND_COMPLETE",
      roundResult: { roundId: "UNO001-R0002", roundNumber: 2, winnerId: "p1", winnerName: "Ada", pointsAwarded: 42, scores: { p1: 90, p2: 42 }, matchWinnerId: null, matchComplete: false, autoNextRound: false, reason: "empty_hand", completedAt: 789 },
      actions: [{ seq: 1, playerId: "p1", type: "play", amount: 0, streetTotal: 0, color: "red", timestamp: 780 }], completedAt: 789,
    });
    expect(row).toMatchObject({ gameType: "uno", handId: "UNO001-R0002", handNumber: 2, potTotal: 42, winners: [{ playerId: "p1", amount: 42 }], completedAt: 789 });
    expect(row.game).toMatchObject({ winnerId: "p1", winnerName: "Ada", pointsAwarded: 42, scores: { p1: 90, p2: 42 }, reason: "empty_hand" });
  });

  test("Rummy records the declaring winner and round facts without inventing points", () => {
    const row = ledgerFromAnyState("RUMMY1", {
      gameType: "rummy", roundId: "RUMMY1-R0003", roundNumber: 3, variant: "indian", phase: "ROUND_COMPLETE", winnerId: "p2", completedAt: 900,
      actions: [{ seq: 1, roundId: "RUMMY1-R0003", playerId: "p2", type: "declare", card: null, timestamp: 900 }],
    });
    expect(row).toMatchObject({ gameType: "rummy", handId: "RUMMY1-R0003", handNumber: 3, potTotal: 0, winners: [{ playerId: "p2", amount: 0 }], completedAt: 900 });
    expect(row.game).toMatchObject({ variant: "indian", winnerId: "p2", roundNumber: 3, phase: "ROUND_COMPLETE" });
  });

  test("Teen Patti records pot, winner payout, settlement reason and showdown", () => {
    const row = ledgerFromAnyState("TP0001", {
      gameType: "teen-patti", handId: "TP0001-H0001", handNumber: 1, phase: "HAND_COMPLETE", pot: 60, stake: 20,
      winners: [{ playerId: "p1", amount: 60 }], showdown: { tie: false, winners: [{ playerId: "p1", amount: 60 }] },
      roundResult: { handId: "TP0001-H0001", handNumber: 1, winners: [{ playerId: "p1", name: "Ada", amount: 60, handName: "Pair" }], totalPot: 60, reason: "showdown", showdown: true, tie: false, completedAt: 950 },
      actions: [{ seq: 1, playerId: "p1", type: "show", amount: 0, timestamp: 950 }], completedAt: 950,
    });
    expect(row).toMatchObject({ gameType: "teen-patti", handId: "TP0001-H0001", handNumber: 1, potTotal: 60, winners: [{ playerId: "p1", amount: 60 }], completedAt: 950 });
    expect(row.game).toMatchObject({ reason: "showdown", tie: false, winners: [{ playerId: "p1", name: "Ada", amount: 60, handName: "Pair" }], showdown: { winners: [{ playerId: "p1", amount: 60 }] } });
  });

  test("Callbreak records deal winners, bids, tricks and exact scores", () => {
    const row = ledgerFromAnyState("CB00001", {
      gameType: "callbreak", dealId: "CB00001-D0001", dealNumber: 1, phase: "MATCH_COMPLETE", completedAt: 990,
      roundResult: { dealId: "CB00001-D0001", dealNumber: 1, matchNumber: 1, matchDeal: 1, dealsTotal: 1,
        bids: { p1: 2, p2: 3, p3: 2, p4: 2 }, tricks: { p1: 2, p2: 4, p3: 1, p4: 6 },
        dealScores: { p1: 2, p2: 4, p3: -1, p4: 6 }, dealScoresTenths: { p1: 20, p2: 40, p3: -10, p4: 60 },
        scores: { p1: 2, p2: 4, p3: -1, p4: 6 }, scoresTenths: { p1: 20, p2: 40, p3: -10, p4: 60 },
        dealWinnerIds: ["p4"], leadersIds: ["p2"], matchComplete: true, matchWinnerIds: ["p2"], forfeitedIds: [], completedAt: 990 },
      actions: [{ seq: 1, playerId: "p4", type: "play", card: { rank: "A", suit: "s" }, trickNumber: 13, timestamp: 980 }],
    });
    expect(row).toMatchObject({ gameType: "callbreak", handId: "CB00001-D0001", handNumber: 1, potTotal: 0, winners: [{ playerId: "p4", amount: 6 }], completedAt: 990 });
    expect(row.game).toMatchObject({ matchComplete: true, bids: { p2: 3 }, tricks: { p4: 6 }, scores: { p3: -1 }, dealWinnerIds: ["p4"], matchWinnerIds: ["p2"] });
  });
});
