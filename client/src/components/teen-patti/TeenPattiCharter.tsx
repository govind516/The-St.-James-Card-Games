import { useState } from "react";
import { Play } from "lucide-react";
import {
  DEFAULT_TEEN_PATTI_SETTINGS,
  TEEN_PATTI_SETTING_OPTIONS,
  validateNickname,
  type TeenPattiSettings,
} from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";
import { formatChips } from "@/lib/format";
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

/**
 * Teen Patti charter + waiting room. Composes the same shared primitives as
 * Poker / UNO: `ClubPanel`, `ClubInputField`, `ClubSelectField`,
 * `CharterFooter` and `LobbyRoster`. Every setting is re-validated by the
 * server engine.
 */
export default function TeenPattiCharter() {
  const storedView = useRoomStore((s) => s.view);
  const view = storedView?.room.gameType === "teen-patti" ? storedView : null;
  const createRoom = useRoomStore((s) => s.createRoom);
  const updateSettings = useRoomStore((s) => s.updateSettings);
  const startGame = useRoomStore((s) => s.startGame);
  const leaveRoom = useConfirmedLeave();
  const routeToCreatedRoom = useCreatedRoomRoute("/teen-patti", "tp-room-charter");
  const pendingAction = useRoomStore((s) => s.pendingAction);
  const setToast = useRoomStore((s) => s.setToast);

  const [nickname, setNickname] = useState("");
  const [creating, setCreating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [localSettings, setLocalSettings] = useState<TeenPattiSettings>({
    ...DEFAULT_TEEN_PATTI_SETTINGS,
  });

  const room = view?.room ?? null;
  const tp = view?.teenPatti ?? null;
  const current = tp?.settings ?? localSettings;
  const phase = tp?.phase ?? "WAITING";
  const handNumber = tp?.handNumber ?? 0;
  const active = phase === "BETTING";
  const youAreHost = room?.youAreHost ?? false;
  const minimumPlayers = room?.pause?.minimumPlayers ?? 2;
  const settingsEditable =
    !room || (youAreHost && handNumber === 0 && phase === "WAITING" && room.status !== "closed");
  const readyPlayers = room ? room.players.filter((p) => p.connected && !p.sittingOut).length : 0;
  const canStart = youAreHost && !active && readyPlayers >= minimumPlayers && !pendingAction && !creating;

  const bootOptions = numericOptions(TEEN_PATTI_SETTING_OPTIONS.boots, current.boot).map((n) => ({
    value: String(n),
    label: `${formatChips(n)} boot`,
  }));
  const buyInOptions = numericOptions(TEEN_PATTI_SETTING_OPTIONS.buys, current.buyIn).map((n) => ({
    value: String(n),
    label: formatChips(n),
  }));
  const chaalLimitOptions = numericOptions(
    TEEN_PATTI_SETTING_OPTIONS.chaalLimits,
    current.chaalLimit,
  ).map((n) => ({
    value: String(n),
    label: `${formatChips(n)} max chaal`,
  }));
  const capacityOptions = numericOptions(TEEN_PATTI_SETTING_OPTIONS.capacities, current.maxPlayers).map(
    (n) => ({
      value: String(n),
      label: `${n} players`,
    }),
  );
  const timerOptions = numericOptions(TEEN_PATTI_SETTING_OPTIONS.turnClocks, current.turnSeconds).map(
    (n) => ({
      value: String(n),
      label: `${n} seconds`,
    }),
  );

  const patchSettings = async (patch: Partial<TeenPattiSettings>) => {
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
    const ok = await createRoom({ name, gameType: "teen-patti", settings: { ...localSettings } });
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
  else if (active) startLabel = "Hand in progress";
  else if (!youAreHost) startLabel = "Waiting for host";
  else if (readyPlayers < minimumPlayers) startLabel = `Need ${minimumPlayers}+ players`;
  else startLabel = handNumber > 0 ? "Deal next hand" : "Deal the first hand";

  const settingsFields = (
    <div className="uno-settings-grid ui-settings-grid" data-testid="tp-settings-fields">
      <ClubSelectField
        label="Boot (ante)"
        value={String(current.boot)}
        options={bootOptions}
        testId="tp-create-boot-select"
        disabled={!settingsEditable}
        onChange={(v) => void patchSettings({ boot: Number(v) })}
      />
      <ClubSelectField
        label="Buy-in stack"
        value={String(current.buyIn)}
        options={buyInOptions}
        testId="tp-create-buyin-select"
        disabled={!settingsEditable}
        onChange={(v) => void patchSettings({ buyIn: Number(v) })}
      />
      <ClubSelectField
        label="Chaal limit"
        value={String(current.chaalLimit)}
        options={chaalLimitOptions}
        testId="tp-create-chaal-limit-select"
        disabled={!settingsEditable}
        onChange={(v) => void patchSettings({ chaalLimit: Number(v) })}
      />
      <ClubSelectField
        label="Capacity"
        value={String(current.maxPlayers)}
        options={capacityOptions}
        testId="tp-create-max-players-select"
        disabled={!settingsEditable}
        onChange={(v) => void patchSettings({ maxPlayers: Number(v) })}
      />
      <ClubSelectField
        label="Turn clock"
        value={String(current.turnSeconds)}
        options={timerOptions}
        testId="tp-create-timer-select"
        disabled={!settingsEditable}
        onChange={(v) => void patchSettings({ turnSeconds: Number(v) })}
      />
    </div>
  );

  if (room) {
    return (
      <div className="uno-charter-column ui-charter-column">
        <ClubPanel id="tp-room-charter" testId="tp-room-charter" aria-labelledby="tp-charter-title">
          <ClubPanelHeader
            eyebrow={`Teen Patti · Room ${room.code}`}
            headingId="tp-charter-title"
            title={
              <>
                Three cards,
                <br />
                <em>one showdown.</em>
              </>
            }
          />
          <PanelIntro>
            Share the invite code. The host deals once the table is ready; blind
            players pay the boot stake while seen players pay double.
          </PanelIntro>
          {settingsFields}
          <LobbyRoster
            view={view!}
            active={active}
            activeNote={active ? `Hand #${handNumber} in progress · ${tp?.settings.turnSeconds}s turns` : null}
            spectatorActiveText="You're watching this hand — you'll take the next open seat."
          />
          <CharterFooter
            roomCode={room.code}
            codeTestId="tp-generated-room-code-display"
            copyTestId="tp-copy-room-code-btn"
            copyLabel="Copy invite code"
            copied={copied}
            onCopy={() => void handleCopy()}
            startTestId="tp-start-game-btn"
            startLabel={startLabel}
            startIcon={<Play size={15} />}
            startDisabled={!canStart}
            onStart={() => void handleStart()}
            leaveTestId="tp-leave-room-btn"
            onLeave={() => void leaveRoom()}
          />
        </ClubPanel>
        <div className="ui-charter-aside-note" data-testid="tp-charter-hint">
          <span className="eyebrow">
            <span className="eyebrow__line" /> Room {room.code}
          </span>
          <p>
            Stacks top up to {formatChips(current.buyIn)} when a player cannot cover the boot. Packing,
            leaving or timing out folds the hand.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="uno-charter-column ui-charter-column">
      <ClubPanel id="tp-room-charter" testId="tp-create-room-screen" aria-labelledby="tp-charter-title">
        <ClubPanelHeader
          eyebrow="Private parlour charter"
          headingId="tp-charter-title"
          title={
            <>
              Set the terms
              <br />
              <em>of the table.</em>
            </>
          }
        />
        <PanelIntro>
          A 52-card deck, three cards each and two to six seats. Choose the boot, chaal cap and
          clock, then share the invite code with your party.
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
              testId="tp-create-nickname-input"
            />
            {settingsFields}
          </div>
          <CharterFooter
            roomCode={null}
            codeTestId="tp-generated-room-code-display"
            copyTestId="tp-copy-room-code-btn"
            copyLabel="Copy invite code"
            copied={false}
            onCopy={() => void handleCopy()}
            startTestId="tp-create-room-submit-btn"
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
