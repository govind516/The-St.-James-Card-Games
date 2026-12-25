import { useState } from "react";
import { Play } from "lucide-react";
import {
  DEFAULT_UNO_SETTINGS,
  UNO_SETTING_OPTIONS,
  UNO_LIMITS,
  validateNickname,
  type UnoSettings,
} from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";
import LobbyRoster from "@/components/LobbyRoster";
import JoinAtHub from "@/components/JoinAtHub";
import { ClubInputField, ClubSelectField, ClubToggleField } from "@/components/ui/ClubField";
import { ClubPanel, ClubPanelHeader, PanelIntro } from "@/components/ui/ClubPanel";
import CharterFooter from "@/components/ui/CharterFooter";
import { useConfirmedLeave } from "@/lib/useConfirmedLeave";
import { useCreatedRoomRoute } from "@/lib/useCreatedRoomRoute";

interface UnoCharterProps {
  initialJoinCode?: string;
  initialJoinName?: string;
}

function numericOptions(values: readonly number[], current: number): number[] {
  return Array.from(new Set<number>([...values, current])).sort((a, b) => a - b);
}

/**
 * UNO parlour charter + waiting room. Literally composes the same shared
 * primitives as Poker's CharterPanel — `ClubPanel`, `ClubInputField`,
 * `ClubSelectField`, `ClubToggleField`, `CharterFooter` and `LobbyRoster`.
 */
export default function UnoCharter(_props: UnoCharterProps) {
  const storedView = useRoomStore((s) => s.view);
  const view = storedView?.room.gameType === "uno" ? storedView : null;
  const createRoom = useRoomStore((s) => s.createRoom);
  const updateSettings = useRoomStore((s) => s.updateSettings);
  const startGame = useRoomStore((s) => s.startGame);
  const leaveRoom = useConfirmedLeave();
  const routeToCreatedRoom = useCreatedRoomRoute("/uno", "uno-room-charter");
  const pendingAction = useRoomStore((s) => s.pendingAction);
  const setToast = useRoomStore((s) => s.setToast);

  const [nickname, setNickname] = useState("");
  const [creating, setCreating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [localSettings, setLocalSettings] = useState<UnoSettings>({ ...DEFAULT_UNO_SETTINGS });

  const room = view?.room ?? null;
  const uno = view?.uno ?? null;
  const current = uno?.settings ?? localSettings;
  const phase = uno?.phase ?? "WAITING";
  const roundNumber = uno?.roundNumber ?? 0;
  const active =
    phase === "AWAITING_PLAY" || phase === "AWAITING_WILD_COLOR" || phase === "AWAITING_UNO_CHALLENGE";
  const youAreHost = room?.youAreHost ?? false;
  const settingsEditable =
    !room || (youAreHost && roundNumber === 0 && phase === "WAITING" && room.status !== "closed");
  const readyPlayers = room ? room.players.filter((p) => p.connected && !p.sittingOut).length : 0;
  const canStart = youAreHost && !active && readyPlayers >= 2 && !pendingAction && !creating;

  const capacityOptions = numericOptions(UNO_SETTING_OPTIONS.capacities, current.maxPlayers).map((n) => ({
    value: String(n),
    label: `${n} players`,
  }));
  const timerOptions = numericOptions(UNO_SETTING_OPTIONS.turnClocks, current.turnSeconds).map((n) => ({
    value: String(n),
    label: `${n} seconds`,
  }));
  const penaltyOptions = numericOptions(
    Array.from(
      { length: UNO_LIMITS.maxPenaltyCards - UNO_LIMITS.minPenaltyCards + 1 },
      (_, i) => UNO_LIMITS.minPenaltyCards + i,
    ),
    current.unoPenaltyCards,
  ).map((n) => ({ value: String(n), label: `${n} cards` }));
  const challengeOptions = numericOptions(
    Array.from(
      { length: UNO_LIMITS.maxChallengeSeconds - UNO_LIMITS.minChallengeSeconds + 1 },
      (_, i) => UNO_LIMITS.minChallengeSeconds + i,
    ),
    current.unoChallengeSeconds,
  ).map((n) => ({ value: String(n), label: `${n} seconds` }));
  const targetOptions = numericOptions(UNO_SETTING_OPTIONS.targetPoints, current.targetPoints).map((n) => ({
    value: String(n),
    label: `${n} points`,
  }));

  const patchSettings = async (patch: Partial<UnoSettings>) => {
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
      setToast({ kind: "error", code: "INVALID_NAME", message: "Please enter a nickname for the UNO parlor." });
      return;
    }
    setCreating(true);
    const ok = await createRoom({
      name,
      gameType: "uno",
      settings: { ...localSettings },
    });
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
  if (!room) startLabel = creating ? "Creating room…" : "Open the room";
  else if (active) startLabel = "Round in progress";
  else if (!youAreHost) startLabel = "Waiting for host";
  else if (readyPlayers < 2) startLabel = "Need 2+ players";
  else startLabel = roundNumber > 0 ? "Deal next round" : "Start UNO";

  const settingsForm = (
    <>
      <div className="uno-settings-grid ui-settings-grid" data-testid="uno-settings-fields">
      <ClubSelectField
        label="Capacity"
        value={String(current.maxPlayers)}
        options={capacityOptions}
        testId="uno-create-max-players-select"
        disabled={!settingsEditable}
        onChange={(v) => void patchSettings({ maxPlayers: Number(v) })}
      />
      <ClubSelectField
        label="Turn clock"
        value={String(current.turnSeconds)}
        options={timerOptions}
        testId="uno-create-timer-select"
        disabled={!settingsEditable}
        onChange={(v) => void patchSettings({ turnSeconds: Number(v) })}
      />
      </div>
      <details className="uno-advanced-rules" data-testid="uno-advanced-rules">
        <summary>Advanced rules</summary>
        <p>Standard UNO is selected by default. Change these optional house rules only if your table wants them.</p>
        <div className="uno-settings-grid ui-settings-grid">
          <ClubToggleField
            label="Stack draw cards"
            description="Allow a Draw Two or Wild Draw Four to pass a penalty to the next player. Off by default."
            testId="uno-create-stacking-input"
            checked={current.stacking}
            disabled={!settingsEditable}
            onChange={(checked) => void patchSettings({ stacking: checked })}
          />
          <ClubToggleField
            label="Jump-in"
            description="Play an identical card out of turn when it matches the top card exactly. Off by default."
            testId="uno-create-jumpin-input"
            checked={current.jumpIn}
            disabled={!settingsEditable}
            onChange={(checked) => void patchSettings({ jumpIn: checked })}
          />
          <ClubToggleField
            label="Call UNO"
            description="A player who forgets to call UNO can be challenged and draw two cards. On by default."
            testId="uno-create-mustcall-input"
            checked={current.mustCallUno}
            disabled={!settingsEditable}
            onChange={(checked) => void patchSettings({ mustCallUno: checked })}
          />
          <ClubSelectField
            label="UNO challenge window"
            value={String(current.unoChallengeSeconds)}
            options={challengeOptions}
            testId="uno-create-challenge-select"
            disabled={!settingsEditable || !current.mustCallUno}
            onChange={(v) => void patchSettings({ unoChallengeSeconds: Number(v) })}
          />
          <ClubSelectField
            label="UNO penalty cards"
            value={String(current.unoPenaltyCards)}
            options={penaltyOptions}
            testId="uno-create-penalty-select"
            disabled={!settingsEditable || !current.mustCallUno}
            onChange={(v) => void patchSettings({ unoPenaltyCards: Number(v) })}
          />
          <ClubToggleField
            label="Play to points"
            description="Keep scores across rounds until someone reaches the target. Off = one round wins the match."
            testId="uno-create-play-to-points-input"
            checked={current.playToPoints}
            disabled={!settingsEditable}
            onChange={(checked) => void patchSettings({ playToPoints: checked })}
          />
          <ClubSelectField
            label="Target points"
            value={String(current.targetPoints)}
            options={targetOptions}
            testId="uno-create-target-points-select"
            disabled={!settingsEditable || !current.playToPoints}
            onChange={(v) => void patchSettings({ targetPoints: Number(v) })}
          />
        </div>
      </details>
    </>
  );

  if (room) {
    return (
      <div className="uno-charter-column ui-charter-column">
        <ClubPanel id="uno-room-charter" testId="uno-room-charter" aria-labelledby="uno-charter-title">
          <ClubPanelHeader
            eyebrow="UNO waiting room"
            headingId="uno-charter-title"
            title={
              <>
                Room <em>charter.</em>
              </>
            }
          />
          <PanelIntro>
            {settingsEditable
              ? "Adjust the house rules before the first deal. The host starts the match when at least two players are ready."
              : youAreHost
                ? "Settings are sealed once the first round has been dealt."
                : "The host sets the house rules for this room."}
          </PanelIntro>

          {settingsForm}

          {view && (
            <LobbyRoster
              view={view}
              active={active}
              activeNote={active ? `Round ${roundNumber} in progress · ${current.turnSeconds}s turn clock` : null}
              spectatorActiveText="You're watching this round — you'll take the next open seat."
              spectatorWaitingText="You're on the waiting list for the next open seat."
              kickTitle="Players can be removed between rounds"
            />
          )}

          <CharterFooter
            roomCode={room.code}
            codeTestId="uno-generated-room-code-display"
            copyTestId="uno-copy-room-code-btn"
            copyLabel="Copy code"
            copied={copied}
            onCopy={() => void handleCopy()}
            startTestId="uno-start-game-btn"
            startLabel={startLabel}
            startIcon={<Play size={15} />}
            startDisabled={!canStart}
            onStart={() => void handleStart()}
            leaveTestId="uno-leave-room-btn"
            onLeave={() => void leaveRoom()}
          />
        </ClubPanel>
        <div className="ui-charter-aside-note" data-testid="charter-hint">
          <span className="eyebrow">
            <span className="eyebrow__line" /> Room {room.code}
          </span>
          <p>The standard 108-card deck. The host starts the first round once two members are ready.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="uno-charter-column uno-charter-column--entry ui-charter-column">
      <ClubPanel id="uno-room-charter" testId="uno-create-room-screen" aria-labelledby="uno-create-title">
        <ClubPanelHeader
          eyebrow="UNO parlor charter"
          headingId="uno-create-title"
          title={
            <>
              Open a room,
              <br />
              <em>set the house rules.</em>
            </>
          }
        />
        <PanelIntro>
          Pick a nickname and set the house rules. You can change them again in the waiting room before
          the first round is dealt.
        </PanelIntro>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void doCreate();
          }}
        >
          <div className="charter-fields ui-charter-fields">
            <ClubInputField
              label="Your name"
              value={nickname}
              onChange={setNickname}
              testId="uno-create-nickname-input"
              maxLength={20}
              placeholder="e.g. Beaumont"
              wide
            />
          </div>
          {settingsForm}
        </form>

        <CharterFooter
          roomCode={null}
          codeTestId="uno-generated-room-code-display"
          copyTestId="uno-copy-room-code-btn"
          copyLabel="Copy code"
          copied={false}
          onCopy={() => void handleCopy()}
          startTestId="uno-create-room-submit-btn"
          startLabel={startLabel}
          startIcon={<Play size={15} />}
          startDisabled={creating || !validateNickname(nickname).valid}
          onStart={() => void doCreate()}
        />
      </ClubPanel>
      <JoinAtHub />
    </div>
  );
}
