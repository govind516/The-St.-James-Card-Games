import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useRoomStore } from "@/store/roomStore";

/** Keep the URL aligned with the room that was just created, replacing any prior code. */
export function useCreatedRoomRoute(path: string, charterId: string): () => void {
  const navigate = useNavigate();
  return useCallback(() => {
    const code = useRoomStore.getState().session?.code;
    if (!code) return;
    navigate(`${path}?code=${encodeURIComponent(code)}#${charterId}`, { replace: true });
  }, [charterId, navigate, path]);
}
