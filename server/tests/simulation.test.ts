import { runSimulation } from "../src/sim/run";
import { runTeenPattiSimulation } from "../src/sim/teenPattiRun";
import { callbreakOracleFacts, runCallbreakSimulation } from "../src/sim/callbreakRun";

describe("bot simulation harness", () => {
  jest.setTimeout(60_000);

  test("500 hands: conservation, independent payout verification, no stalls, deterministic replay", async () => {
    const report = await runSimulation({ hands: 500, seed: 12345 });
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.hands).toBe(500);
    expect(report.conservationViolations).toBe(0);
    expect(report.payoutViolations).toBe(0);
    expect(report.stallViolations).toBe(0);
    expect(report.replayMismatches).toBe(0);
    // The simulation should actually exercise the tricky parts of the rules.
    expect(report.actions).toBeGreaterThan(1000);
    expect(report.showdowns).toBeGreaterThan(50);
    expect(report.allInHands).toBeGreaterThan(10);
    expect(report.sidePotHands).toBeGreaterThan(0);
    expect(report.timeouts).toBeGreaterThan(0);
    expect(report.maxPlayers).toBeGreaterThanOrEqual(2);
  });

  test("the same seed reproduces the same simulation", async () => {
    const a = await runSimulation({ hands: 40, seed: 777 });
    const b = await runSimulation({ hands: 40, seed: 777 });
    expect({ ...a, elapsedMs: 0 }).toEqual({ ...b, elapsedMs: 0 });
    expect(a.ok).toBe(true);
  });

  test("fixed table sizes including 2 and 9 players are clean", async () => {
    for (const players of [2, 9]) {
      const report = await runSimulation({ hands: 60, seed: 99, players });
      expect(report.errors).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.maxPlayers).toBe(players);
    }
  });
});

describe("Phase 4 bot simulation harnesses", () => {
  jest.setTimeout(60_000);

  test("Teen Patti: 600 hands exercise every action with zero violations and deterministic replay", async () => {
    const report = await runTeenPattiSimulation({ hands: 600, seed: 20261224 });
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.hands).toBe(600);
    expect(report.inventoryViolations).toBe(0);
    expect(report.ruleViolations).toBe(0);
    expect(report.outcomeViolations).toBe(0);
    expect(report.stallViolations).toBe(0);
    expect(report.actions).toBeGreaterThan(2000);
    expect(report.sees).toBeGreaterThan(100);
    expect(report.chaals).toBeGreaterThan(500);
    expect(report.raises).toBeGreaterThan(10);
    expect(report.packs).toBeGreaterThan(50);
    expect(report.sideshows).toBeGreaterThan(10);
    expect(report.sideShowAccepts).toBeGreaterThan(10);
    expect(report.sideShowRefusals).toBeGreaterThan(10);
    expect(report.shows).toBeGreaterThan(10);
    expect(report.timeouts).toBeGreaterThan(0);
    expect(report.forceds).toBeGreaterThan(0);
    expect(report.lastPlayerWins).toBeGreaterThan(0);
    expect(report.showdownWins).toBeGreaterThan(0);
    expect(report.sideshowWins).toBeGreaterThan(0);
    expect(report.maxPlayers).toBe(6);
    expect(report.totalPot).toBeGreaterThan(0);

    const a = await runTeenPattiSimulation({ hands: 40, seed: 777 });
    const b = await runTeenPattiSimulation({ hands: 40, seed: 777 });
    expect(a.ok).toBe(true);
    expect({ ...a, elapsedMs: 0 }).toEqual({ ...b, elapsedMs: 0 });
  });

  test("Teen Patti: fixed 2- and 6-seat tables are clean", async () => {
    for (const players of [2, 6]) {
      const report = await runTeenPattiSimulation({ hands: 80, seed: 99, players });
      expect(report.errors).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.maxPlayers).toBe(players);
    }
  });

  test("Callbreak: 400 completed deals verify scoring and mid-deal voids with zero violations", async () => {
    const report = await runCallbreakSimulation({ deals: 400, seed: 20261224 });
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.deals).toBe(400);
    expect(report.inventoryViolations).toBe(0);
    expect(report.ruleViolations).toBe(0);
    expect(report.outcomeViolations).toBe(0);
    expect(report.stallViolations).toBe(0);
    // Aborted mid-deal departures add valid actions to the run without
    // counting those voided deals toward the 400 completed-deal target.
    expect(report.bids).toBeGreaterThan(1600);
    expect(report.plays).toBeGreaterThan(20800);
    expect(report.tricks).toBe(5200);
    expect(report.actions).toBeGreaterThan(19000);
    expect(report.timeouts).toBeGreaterThan(0);
    expect(report.forceds).toBeGreaterThan(0);
    expect(report.voidedDeals).toBeGreaterThan(0);
    expect(report.autoActions).toBeGreaterThan(0);
    expect(report.completedMatches).toBeGreaterThan(0);
    expect(report.sessions).toBeGreaterThan(1);
    expect(report.totalTenths).not.toBe(0);

    const a = await runCallbreakSimulation({ deals: 30, seed: 777 });
    const b = await runCallbreakSimulation({ deals: 30, seed: 777 });
    expect(a.ok).toBe(true);
    expect({ ...a, elapsedMs: 0 }).toEqual({ ...b, elapsedMs: 0 });
  });

  test("Callbreak oracle sanity facts match the standard rules", () => {
    const facts = callbreakOracleFacts();
    expect(facts.scores).toEqual([
      { bid: 2, tricks: 2, tenths: 20 },
      { bid: 2, tricks: 5, tenths: 23 },
      { bid: 4, tricks: 3, tenths: -40 },
      { bid: 1, tricks: 0, tenths: -10 },
    ]);
    expect(facts.trickWinners.map((t) => t.winner)).toEqual(["b", "b"]);
    expect(facts.limits).toMatchObject({ players: 4, handSize: 13, tricksPerDeal: 13, minBid: 1, maxBid: 13 });
  });
});
