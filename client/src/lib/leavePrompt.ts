import type { RoomView } from "@stj/shared";

/** Return the shared leave confirmation for a live hand, or null between rounds. */
export function getLeaveConfirmation(view: RoomView | null): string | null {
  const poker = view?.poker ?? null;
  const uno = view?.uno ?? null;
  const rummy = view?.rummy ?? null;
  const teenPatti = view?.teenPatti ?? null;
  const callbreak = view?.callbreak ?? null;

  const callbreakLive = !!callbreak && (callbreak.phase === "BIDDING" || callbreak.phase === "PLAYING");
  if (callbreakLive) {
    return "Leave the table? Your Callbreak deal will be voided; no points will be awarded.";
  }

  const live = (!!poker && poker.phase !== "WAITING" && poker.phase !== "HAND_COMPLETE")
    || (!!uno && (uno.phase === "AWAITING_PLAY" || uno.phase === "AWAITING_WILD_COLOR" || uno.phase === "AWAITING_UNO_CHALLENGE"))
    || (!!rummy && (rummy.phase === "DRAW" || rummy.phase === "DISCARD"))
    || (!!teenPatti && teenPatti.phase === "BETTING");

  return live ? "Leave the table? You'll fold your current hand and forfeit the pot." : null;
}
