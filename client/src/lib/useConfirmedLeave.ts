import { useCallback } from "react";
import { useRoomStore } from "@/store/roomStore";
import { getLeaveConfirmation } from "@/lib/leavePrompt";

/** Confirms only when the server snapshot says a hand/round is still live. */
export function useConfirmedLeave(): () => Promise<boolean> {
  const leaveRoom = useRoomStore((s) => s.leaveRoom);
  const resume = useRoomStore((s) => s.resume);

  return useCallback(async () => {
    const current = useRoomStore.getState();
    if (current.session && !current.view) await resume();
    const message = getLeaveConfirmation(useRoomStore.getState().view);
    if (message && !window.confirm(message)) return false;
    if (useRoomStore.getState().session) await leaveRoom();
    return true;
  }, [leaveRoom, resume]);
}
