import { useEffect, useRef } from "react";
import { useRoomStore } from "@/store/roomStore";

/**
 * One-shot auto-join when a visitor arrives from the Home Hub cipher form.
 * If the join fails (name taken, room full/closed, …) the destination page's
 * prefilled join form stays available so the visitor can adjust and retry.
 */
export function useAutoJoinFromHub(code: string, name: string): void {
  const view = useRoomStore((s) => s.view);
  const joinRoom = useRoomStore((s) => s.joinRoom);
  const tried = useRef(false);

  useEffect(() => {
    if (tried.current) return;
    const cleanedCode = code.trim().toUpperCase();
    const cleanedName = name.trim();
    if (cleanedCode.length !== 6 || !cleanedName) return;
    if (view?.room.code === cleanedCode) return;
    tried.current = true;
    void joinRoom({ code: cleanedCode, name: cleanedName });
  }, [code, name, view?.room.code, joinRoom]);
}
