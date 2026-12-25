import { UserMinus } from "lucide-react";
import type { RoomView } from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";

interface LobbyRosterProps {
  view: RoomView;
  /** Whether a round/hand is currently in progress. */
  active: boolean;
  /** Line shown when active, e.g. "Hand 3 in progress · 30s turn clock". */
  activeNote?: string | null;
  spectatorActiveText?: string;
  spectatorWaitingText?: string;
  kickTitle?: string;
}

/**
 * Shared waiting-room roster used by Poker and UNO: spectator notice, current
 * activity note, seated member list with host kick controls, and waiting list.
 */
export default function LobbyRoster({
  view,
  active,
  activeNote,
  spectatorActiveText = "You're watching this hand — you'll take the next open seat.",
  spectatorWaitingText = "You're on the waiting list for the next open seat.",
  kickTitle = "Players can be removed between hands",
}: LobbyRosterProps) {
  const kickPlayer = useRoomStore((s) => s.kickPlayer);
  const room = view.room;
  const meSeated = room.players.some((p) => p.id === room.yourId);
  const youAreHost = room.youAreHost;

  return (
    <div className="lobby-extras">
      {!meSeated && (
        <div className="lobby-notice" data-testid="spectator-notice">
          {active ? spectatorActiveText : spectatorWaitingText}
        </div>
      )}
      {active && activeNote && (
        <div className="lobby-note" data-testid="hand-in-progress-note">
          {activeNote}
        </div>
      )}
      <div className="lobby-list" data-testid="lobby-member-list">
        <div className="lobby-list__title">
          <span>At the table</span>
          <span>
            {room.players.length}/{room.settings.maxPlayers}
          </span>
        </div>
        {room.players
          .slice()
          .sort((a, b) => a.seat - b.seat)
          .map((p) => (
            <div className="lobby-row" key={p.id} data-testid="lobby-player-row">
              <span className="lobby-row__seat">{p.seat + 1}</span>
              <span className="lobby-row__name">
                {p.name}
                {p.id === room.yourId ? " (you)" : ""}
                {p.isHost ? <em> · host</em> : null}
              </span>
              <span className="lobby-row__tags">
                {!p.connected ? "Away" : p.sittingOut ? "Sitting out" : "Ready"}
              </span>
              {youAreHost && p.id !== room.yourId && (
                <button
                  type="button"
                  className="lobby-kick"
                  data-testid={`kick-player-${p.id}`}
                  disabled={active}
                  title={active ? kickTitle : `Remove ${p.name}`}
                  aria-label={`Remove ${p.name} from the room`}
                  onClick={() => void kickPlayer(p.id)}
                >
                  <UserMinus size={12} />
                </button>
              )}
            </div>
          ))}
      </div>
      {room.spectators.length > 0 && (
        <div className="lobby-waiting" data-testid="lobby-waiting-list">
          <span>Waiting for a seat:</span>
          <strong>{room.spectators.map((s) => s.name).join(", ")}</strong>
        </div>
      )}
    </div>
  );
}
