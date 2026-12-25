import { useEffect, useState } from "react";
import { Check, Copy, UsersRound } from "lucide-react";
import type { RoomPublicState } from "@stj/shared";
import ClubButton from "@/components/ui/ClubButton";
import { useRoomStore } from "@/store/roomStore";
import { useConfirmedLeave } from "@/lib/useConfirmedLeave";

/** Shared empty-table recovery panel used by Poker, UNO and Rummy. */
export default function PausedTableNotice({ room }: { room: RoomPublicState }) {
  const [copied, setCopied] = useState(false);
  const setDrawerOpen = useRoomStore((s) => s.setDrawerOpen);
  const setToast = useRoomStore((s) => s.setToast);
  const leaveTable = useConfirmedLeave();
  const pause = room.pause;

  useEffect(() => {
    // Departure/reconnect notes are already in the Parlor Log; open it when
    // the table pauses so the reason is immediately visible.
    setDrawerOpen(true);
  }, [room.code, setDrawerOpen]);

  const copyCipher = async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setToast({ kind: "info", message: `Invite code: ${room.code}` });
    }
  };

  const minimum = pause?.minimumPlayers ?? 2;
  const ready = pause?.readyPlayers ?? room.players.filter((p) => p.connected && !p.sittingOut).length;

  return (
    <section className="table-paused" role="status" aria-live="polite" data-testid="table-paused">
      <div className="table-paused__mark"><UsersRound size={22} /></div>
      <div className="table-paused__copy">
        <span className="eyebrow"><span className="eyebrow__line" /> TABLE PAUSED</span>
        <h2>Waiting for players.</h2>
        <p>{ready} ready · need {minimum} to deal. Invite someone back and the table will resume as soon as they take a seat.</p>
      </div>
      <div className="table-paused__invite">
        <span>INVITE CODE</span>
        <strong>{room.code}</strong>
        <ClubButton variant="secondary" size="sm" onClick={() => void copyCipher()} icon={copied ? <Check size={14} /> : <Copy size={14} />}>
          {copied ? "Copied" : "Copy invite code"}
        </ClubButton>
        {room.youAreHost && <ClubButton variant="primary" size="sm" disabled title={`Need ${minimum} connected, ready players to deal`}>
          Need {minimum}+ players
        </ClubButton>}
        <ClubButton variant="ghost" size="sm" onClick={leaveTable}>Leave table</ClubButton>
      </div>
    </section>
  );
}
