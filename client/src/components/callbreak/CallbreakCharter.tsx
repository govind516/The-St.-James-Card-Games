import { useState } from "react";
import { Play } from "lucide-react";
import {
  DEFAULT_CALLBREAK_SETTINGS,
  CALLBREAK_LIMITS,
  validateNickname,
  type CallbreakSettings,
} from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";
import LobbyRoster from "@/components/LobbyRoster";
import JoinAtHub from "@/components/JoinAtHub";
import { ClubInputField, ClubSelectField } from "@/components/ui/ClubField";
import { ClubPanel, ClubPanelHeader, PanelIntro } from "@/components/ui/ClubPanel";
import CharterFooter from "@/components/ui/CharterFooter";
import { useConfirmedLeave } from "@/lib/useConfirmedLeave";
import { useCreatedRoomRoute } from "@/lib/useCreatedRoomRoute";

function numericOptions(values: readonly number[], current: number): number[] {
  return Array.from(new Set<number>([...values, current])).sort((a, b) => a - b);
}

const DEAL_OPTIONS = Array.from(
  { length: CALLBREAK_LIMITS.maxDeals - CALLBREAK_LIMITS.minDeals + 1 },
  (_, i) => CALLBREAK_LIMITS.minDeals + i,
);

const CLOCK_OPTIONS = [15, 30, 45, 60];

/**
 * Callbreak charter + waiting room: strictly four seats, a configurable
 * number of deals per match and the shared turn clock.
 */
export default function CallbreakCharter() {
  const storedView = useRoomStore((s) => s.view);
  const view = storedView?.room.gameType === "callbreak" ? storedView : null;
  const createRoom = useRoomStore((s) => s.createRoom);
  const updateSettings = useRoomStore((s) => s.updateSettings);
  const startGame = useRoomStore((s) => s.startGame);
  const leaveRoom = useConfirmedLeave();
  const routeToCreatedRoom = useCreatedRoomRoute("/callbreak", "cb-room-charter");
  const pendingAction = useRoomStore((s) => s.pendingAction);
  const setToast = useRoomStore((s) => s.setToast);

  const [nickname, setNickname] = useState("");
  const [creating, setCreating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [localSettings, setLocalSettings] = useState<CallbreakSettings>({
    ...DEFAULT_CALLBREAK_SETTINGS,
  });

  const room = view?.room ?? null;
  const cb = view?.callbreak ?? null;
  const current = cb?.settings ?? localSettings;
  const phase = cb?.phase ?? "WAITING";
  const dealNumber = cb?.dealNumber ?? 0;
  const active = phase === "BIDDING" || phase === "PLAYING";
  const youAreHost = room?.youAreHost ?? false;
  const minimumPlayers = room?.pause?.minimumPlayers ?? CALLBREAK_LIMITS.players;
  const settingsEditable =
    !room || (youAreHost && dealNumber === 0 && phase === "WAITING" && room.status !== "closed");
  const readyPlayers = room ? room.players.filter((p) => p.connected && !p.sittingOut).length : 0;
  const canStart = youAreHost && !active && readyPlayers >= minimumPlayers && !pendingAction && !creating;

  const dealOptions = numericOptions(DEAL_OPTIONS, current.deals).map((n) => ({
    value: String(n),
    label: `${n} deal${n === 1 ? "" : "s"} per match`,
  }));
  const timerOptions = numericOptions(CLOCK_OPTIONS, current.turnSeconds).map((n) => ({
    value: String(n),
    label: `${n} seconds`,
  }));

  const patchSettings = async (patch: Partial<CallbreakSettings>) => {
    if (room) {
      await updateSettings(patch);
    } else {
      setLocalSettings((prev) => ({ ...prev, ...patch }));
    }
  };

  const doCreate = async () => {
    if (creating) return;
    const checkedName = validateNickname(nickname);
    const name = checkedName.value;
    if (!checkedName.valid) {
      setToast({ kind: "error", code: "INVALID_NAME", message: "Please enter a nickname for the table." });
      return;
    }
    setCreating(true);
    const ok = await createRoom({ name, gameType: "callbreak", settings: { ...localSettings } });
    setCreating(false);
    if (ok) {
      setNickname("");
      routeToCreatedRoom();
    }
  };

  const handleStart = async () => {
    if (!canStart) return;
    await startGame();
  };

  const handleCopy = async () => {
    if (!room) return;
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setToast({ kind: "info", message: `Room code: ${room.code}` });
    }
  };

  let startLabel: string;
  if (!room) startLabel = creating ? "Opening the table…" : "Open the room";
  else if (active) startLabel = "Deal in progress";
  else if (!youAreHost) startLabel = "Waiting for host";
  else if (readyPlayers < minimumPlayers) startLabel = "Need 4 players";
  else if (phase === "DEAL_VOID") startLabel = "Deal again";
  else if (phase === "DEAL_COMPLETE") startLabel = "Deal next deal";
  else if (phase === "MATCH_COMPLETE") startLabel = "Start a new match";
  else if (dealNumber > 0) startLabel = "Start a new match";
  else startLabel = "Deal the first deal";

  const settingsFields = (
    <div className="uno-settings-grid ui-settings-grid" data-testid="cb-settings-fields">
      <ClubSelectField
        label="Deals per match"
        value={String(current.deals)}
        options={dealOptions}
        testId="cb-create-deals-select"
        disabled={!settingsEditable}
        onChange={(v) => void patchSettings({ deals: Number(v) })}
      />
      <ClubSelectField
        label="Turn clock"
        value={String(current.turnSeconds)}
        options={timerOptions}
        testId="cb-create-timer-select"
        disabled={!settingsEditable}
        onChange={(v) => void patchSettings({ turnSeconds: Number(v) })}
      />
      <div className="cb-fixed-seat" data-testid="cb-fixed-seats">
        <span className="ui-field__label">Seats</span>
        <strong>4 players · ♠ spades permanent trump</strong>
      </div>
    </div>
  );

  if (room) {
    return (
      <div className="uno-charter-column ui-charter-column">
        <ClubPanel id="cb-room-charter" testId="cb-room-charter" aria-labelledby="cb-charter-title">
          <ClubPanelHeader
            eyebrow={`Callbreak · Room ${room.code}`}
            headingId="cb-charter-title"
            title={
              <>
                Call your tricks,
                <br />
                <em>keep your nerve.</em>
              </>
            }
          />
          <PanelIntro>
            Callbreak is a strict four-seat match. Share the invite code; the host deals once
            all four chairs are filled.
          </PanelIntro>
          {settingsFields}
          <LobbyRoster
            view={view!}
            active={active}
            activeNote={active ? `Deal ${cb?.matchDeal ?? 1} of ${cb?.settings.deals ?? 5} in progress · ${cb?.settings.turnSeconds}s turns` : null}
            spectatorActiveText="You're watching this deal — you'll take the next open seat."
          />
          <CharterFooter
            roomCode={room.code}
            codeTestId="cb-generated-room-code-display"
            copyTestId="cb-copy-room-code-btn"
            copyLabel="Copy invite code"
            copied={copied}
            onCopy={() => void handleCopy()}
            startTestId="cb-start-game-btn"
            startLabel={startLabel}
            startIcon={<Play size={15} />}
            startDisabled={!canStart}
            onStart={() => void handleStart()}
            leaveTestId="cb-leave-room-btn"
            onLeave={() => void leaveRoom()}
          />
        </ClubPanel>
        <div className="ui-charter-aside-note" data-testid="cb-charter-hint">
          <span className="eyebrow">
            <span className="eyebrow__line" /> Room {room.code}
          </span>
          <p>
            Four players, thirteen cards each, spades always trump. Bid 1–13 tricks; making the
            contract scores the bid plus overtricks, failing it loses the bid.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="uno-charter-column ui-charter-column">
      <ClubPanel id="cb-room-charter" testId="cb-create-room-screen" aria-labelledby="cb-charter-title">
        <ClubPanelHeader
          eyebrow="Private parlour charter"
          headingId="cb-charter-title"
          title={
            <>
              Four seats,
              <br />
              <em>thirteen tricks.</em>
            </>
          }
        />
        <PanelIntro>
          A four-player trick-taking match with permanent spades. Choose how many deals settle the
          match and set the table clock before sharing the invite code.
        </PanelIntro>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void doCreate();
          }}
        >
          <div className="ui-charter-fields">
            <ClubInputField
              label="Your name"
              value={nickname}
              onChange={setNickname}
              placeholder="e.g. Beaumont"
              maxLength={20}
              testId="cb-create-nickname-input"
            />
            {settingsFields}
          </div>
          <CharterFooter
            roomCode={null}
            codeTestId="cb-generated-room-code-display"
            copyTestId="cb-copy-room-code-btn"
            copyLabel="Copy code"
            copied={false}
            onCopy={() => void handleCopy()}
            startTestId="cb-create-room-submit-btn"
            startLabel={startLabel}
            startIcon={<Play size={15} />}
            startDisabled={creating || !validateNickname(nickname).valid}
            onStart={() => void doCreate()}
          />
        </form>
      </ClubPanel>
      <JoinAtHub />
    </div>
  );
}
