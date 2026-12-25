import { resultHeadline } from "../../client/src/lib/teenPattiCopy";
import type { TeenPattiRoundResult } from "@stj/shared";

const result: TeenPattiRoundResult = {
  handId: "h1", handNumber: 1, winners: [{ playerId: "p1", name: "Ada", amount: 10, handName: null }],
  totalPot: 10, reason: "last_player", showdown: false, tie: false, completedAt: null,
};

describe("Teen Patti result grammar", () => {
  test("uses first-person agreement when the current player wins", () => {
    expect(resultHeadline(result, "p1")).toBe("You win 10 chips");
  });
  test("uses third-person agreement for another single winner", () => {
    expect(resultHeadline(result, "p2")).toBe("Ada wins 10 chips");
  });
});
