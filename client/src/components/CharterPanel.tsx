import { useState, type FormEvent } from "react";
import { Play } from "lucide-react";
import { DEFAULT_SETTINGS, SETTING_OPTIONS, validateNickname, type RoomSettings } from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";
import { formatChips } from "@/lib/format";
import LobbyRoster from "@/components/LobbyRoster";
import JoinAtHub from "@/components/JoinAtHub";
import { ClubInputField, ClubSelectField, ClubToggleField } from "@/components/ui/ClubField";
import { ClubPanel, ClubPanelHeader, PanelIntro } from "@/components/ui/ClubPanel";
import CharterFooter from "@/components/ui/CharterFooter";
import { useConfirmedLeave } from "@/lib/useConfirmedLeave";
import { useCreatedRoomRoute } from "@/lib/useCreatedRoomRoute";

function blindsValue(smallBlind: number, bigBlind: number): string {
  return `${smallBlind}-${bigBlind}`;
}

/**
 * Poker waiting room / charter. Composed entirely from the shared
 * design-system primitives (`ClubPanel`, `ClubInputField`, `ClubSelectField`,
 * `CharterFooter`, `LobbyRoster`) — the same primitives UNO composes.
 */
export default function CharterPanel() {
  const storedView = useRoomStore((s) => s.view);
  const view = storedView?.room.gameType === "holdem" ? storedView : null;
  const createRoom = useRoomStore((s) => s.createRoom);
  const updateSettings = useRoomStore((s) => s.updateSettings);
  const startGame = useRoomStore((s) => s.startGame);
  const leaveRoom = useConfirmedLeave();
  const routeToCreatedRoom = useCreatedRoomRoute("/poker", "room-charter");
  const pendingAction = useRoomStore((s) => s.pendingAction);
  const setToast = useRoomStore((s) => s.setToast);

  const [nickname, setNickname] = useState("");
  const [buyIn, setBuyIn] = useState<number>(DEFAULT_SETTINGS.buyIn);
  const [blinds, setBlinds] = useState<string>(
    blindsValue(DEFAULT_SETTINGS.smallBlind, DEFAULT_SETTINGS.bigBlind),
  );
  const [capacity, setCapacity] = useState<number>(DEFAULT_SETTINGS.maxPlayers);
  const [turnSeconds, setTurnSeconds] = useState<number>(DEFAULT_SETTINGS.turnSeconds);
  const [autoRebuy, setAutoRebuy] = useState<boolean>(DEFAULT_SETTINGS.autoRebuy);
  const [creating, setCreating] = useState(false);
  const [copied, setCopied] = useState(false);

  const poker = view?.poker ?? null;
  const room = view?.room ?? null;
  const pokerSettings = room?.gameType === "holdem" ? (room.settings as RoomSettings) : null;
  const handNumber = poker?.handNumber ?? 0;
  const phase = poker?.phase ?? "WAITING";
  const activeHand = phase !== "WAITING" && phase !== "HAND_COMPLETE";
  const settingsEditable =
    !room || (room.youAreHost && handNumber === 0 && phase === "WAITING" && room.status !== "closed");
  const youAreHost = room?.youAreHost ?? false;
  const currentBuyIn = pokerSettings ? pokerSettings.buyIn : buyIn;
  const currentBlinds = pokerSettings
    ? blindsValue(pokerSettings.smallBlind, pokerSettings.bigBlind)
    : blinds;
  const currentCapacity = pokerSettings ? pokerSettings.maxPlayers : capacity;
  const currentTurnSeconds = pokerSettings ? pokerSettings.turnSeconds : turnSeconds;
  const currentAutoRebuy = pokerSettings ? pokerSettings.autoRebuy !== false : autoRebuy;
  const chipsById = new Map((poker?.players ?? []).map((p) => [p.id, p.chips]));
  const readyPlayers = room
    ? room.players.filter(
        (p) => p.connected && !p.sittingOut && (currentAutoRebuy || (chipsById.get(p.id) ?? 0) > 0),
      ).length
    : 0;
  const canStart = youAreHost && !activeHand && readyPlayers >= 2 && !pendingAction && !creating;

  const buyInOptions = Array.from(new Set<number>([...SETTING_OPTIONS.buyIns, currentBuyIn])).sort(
    (a, b) => a - b,
  );
  const blindOptions = (() => {
    const opts: Array<{ value: string; label: string; smallBlind: number; bigBlind: number }> =
      SETTING_OPTIONS.blindLevels.map((b) => ({
        value: blindsValue(b.smallBlind, b.bigBlind),
        label: b.label,
        smallBlind: b.smallBlind,
        bigBlind: b.bigBlind,
      }));
    if (!opts.some((o) => o.value === currentBlinds) && pokerSettings) {
      opts.push({
        value: currentBlinds,
        label: `${pokerSettings.smallBlind} / ${pokerSettings.bigBlind}`,
        smallBlind: pokerSettings.smallBlind,
        bigBlind: pokerSettings.bigBlind,
      });
    }
    return opts.map((o) => ({ value: o.value, label: o.label }));
  })();
  const capacityOptions = Array.from(new Set<number>([...SETTING_OPTIONS.capacities, currentCapacity]))
    .sort((a, b) => a - b)
    .map((opt) => ({ value: String(opt), label: `${opt} ${opt === 1 ? "seat" : "seats"}` }));
  const timerOptions = Array.from(new Set<number>([...SETTING_OPTIONS.turnClocks, currentTurnSeconds]))
    .sort((a, b) => a - b)
    .map((opt) => ({ value: String(opt), label: `${opt} seconds` }));
  const buyInSelectOptions = buyInOptions.map((opt) => ({ value: String(opt), label: formatChips(opt) }));

  const patchSettings = async (patch: Partial<RoomSettings>) => {
    await updateSettings(patch);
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
    const [smallBlind, bigBlind] = blinds.split("-").map(Number);
    const ok = await createRoom({
      name,
      settings: {
        buyIn,
        smallBlind: smallBlind ?? DEFAULT_SETTINGS.smallBlind,
        bigBlind: bigBlind ?? DEFAULT_SETTINGS.bigBlind,
        maxPlayers: capacity,
        turnSeconds,
        autoRebuy,
      },
    });
    setCreating(false);
    if (ok) {
      setNickname("");
      routeToCreatedRoom();
    }
  };

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    void doCreate();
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

  const introText = !room
    ? "A considered room begins with clear terms. Choose the evening's pace before sending the invitation."
    : settingsEditable
      ? "Adjust the charter before the first deal. Seats and stacks reset when the terms change."
      : youAreHost
        ? "The charter is sealed once the first hand is dealt."
        : "The host sets the terms of the table.";

  const submitDisabled = room ? !canStart : creating || !validateNickname(nickname).valid;

  let submitLabel: string;
  if (!room) submitLabel = creating ? "Opening…" : "Open the room";
  else if (activeHand) submitLabel = "Hand in progress";
  else if (!youAreHost) submitLabel = "Waiting for host";
  else if (readyPlayers < 2) submitLabel = "Need 2+ players";
  else submitLabel = handNumber > 0 ? "Deal next hand" : "Start game";

  return (
    <div className="charter-column ui-charter-column">
      <ClubPanel id="room-charter" testId="create-room-screen" aria-labelledby="poker-charter-title">
        <ClubPanelHeader
          eyebrow={room ? "Private salon · open" : "Private salon charter"}
          eyebrowTestId="charter-eyebrow"
          headingTestId="charter-heading"
          sealTestId="charter-seal"
          headingId="poker-charter-title"
          title={
            <>
              Set the terms
              <br />
              <em>of the table.</em>
            </>
          }
        />
        <PanelIntro testId="charter-description">{introText}</PanelIntro>

        <form onSubmit={room ? (e) => e.preventDefault() : handleCreate}>
          <div className="charter-fields ui-charter-fields" data-testid="charter-fields">
            {!room && (
              <ClubInputField
                label="Your name"
                value={nickname}
                onChange={setNickname}
                testId="create-nickname-input"
                fieldTestId="create-nickname-field"
                maxLength={20}
                placeholder="e.g. Beaumont"
                wide
              />
            )}
            <ClubSelectField
              label="Table buy-in"
              value={String(currentBuyIn)}
              onChange={(v) => {
                const next = Number(v);
                if (room) void patchSettings({ buyIn: next });
                else setBuyIn(next);
              }}
              options={buyInSelectOptions}
              testId="create-buyin-input"
              fieldTestId="create-buyin-field"
              disabled={!settingsEditable}
            />
            <ClubSelectField
              label="Blind structure"
              value={currentBlinds}
              onChange={(v) => {
                if (room) {
                  const [sb, bb] = v.split("-").map(Number);
                  void patchSettings({ smallBlind: sb, bigBlind: bb });
                } else {
                  setBlinds(v);
                }
              }}
              options={blindOptions}
              testId="create-blinds-select"
              fieldTestId="create-blinds-field"
              disabled={!settingsEditable}
            />
            <ClubSelectField
              label="Member capacity"
              value={String(currentCapacity)}
              onChange={(v) => {
                const next = Number(v);
                if (room) void patchSettings({ maxPlayers: next });
                else setCapacity(next);
              }}
              options={capacityOptions}
              testId="create-max-players-select"
              fieldTestId="create-max-players-field"
              disabled={!settingsEditable}
            />
            <ClubSelectField
              label="Turn clock"
              value={String(currentTurnSeconds)}
              onChange={(v) => {
                const next = Number(v);
                if (room) void patchSettings({ turnSeconds: next });
                else setTurnSeconds(next);
              }}
              options={timerOptions}
              testId="create-timer-select"
              fieldTestId="create-timer-field"
              disabled={!settingsEditable}
            />
            <ClubToggleField
              className="poker-rebuy-toggle"
              label="Auto re-buy busted players"
              description={
                currentAutoRebuy
                  ? `A player at 0 chips is topped up to ${formatChips(currentBuyIn)} before the next hand.`
                  : "A player at 0 chips is skipped for the next hand — no automatic top-up."
              }
              testId="create-auto-rebuy-input"
              checked={currentAutoRebuy}
              disabled={!settingsEditable}
              onChange={(checked) => {
                if (room) void patchSettings({ autoRebuy: checked });
                else setAutoRebuy(checked);
              }}
            />
          </div>
        </form>

        {room && view && (
          <LobbyRoster
            view={view}
            active={activeHand}
            activeNote={
              activeHand ? `Hand ${handNumber} in progress · ${room.settings.turnSeconds}s turn clock` : null
            }
          />
        )}

        <CharterFooter
          roomCode={room?.code ?? null}
          codeTestId="generated-room-code-display"
          copyTestId="copy-room-code-btn"
          copied={copied}
          onCopy={() => void handleCopy()}
          startTestId="create-room-submit-btn"
          startLabel={submitLabel}
          startIcon={room ? <Play size={15} /> : undefined}
          startDisabled={submitDisabled}
          onStart={() => {
            if (room) void handleStart();
            else void doCreate();
          }}
          leaveTestId="leave-room-btn"
          onLeave={room ? () => void leaveRoom() : undefined}
        />
      </ClubPanel>

      {room ? (
        <div className="ui-charter-aside-note" data-testid="charter-hint">
          <span className="eyebrow">
            <span className="eyebrow__line" /> Room {room.code}
          </span>
          <p>Share the invite code above. The host starts the first hand once two members are ready.</p>
        </div>
      ) : (
        <JoinAtHub />
      )}
    </div>
  );
}
