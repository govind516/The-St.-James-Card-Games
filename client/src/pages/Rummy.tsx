import { useState } from "react";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { ArrowRight, Layers3, RefreshCw, Spade } from "lucide-react";
import { DEFAULT_RUMMY_SETTINGS, validateNickname, type RummyAction, type RummyActionRecord, type RummyCard, type RummySettings } from "@stj/shared";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";
import { useServerNow } from "@/components/LiveTable";
import { formatClock, suitSymbol } from "@/lib/format";
import ClubButton from "@/components/ui/ClubButton";
import StatusStrip from "@/components/ui/StatusStrip";
import { ClubInputField, ClubSelectField } from "@/components/ui/ClubField";
import { ClubPanel, ClubPanelHeader, PanelIntro } from "@/components/ui/ClubPanel";
import CharterFooter from "@/components/ui/CharterFooter";
import JoinAtHub from "@/components/JoinAtHub";
import LobbyRoster from "@/components/LobbyRoster";
import StatusOverlays from "@/components/StatusOverlays";
import PlayingCard from "@/components/PlayingCard";
import { useRoomStore } from "@/store/roomStore";
import { useAutoJoinFromHub } from "@/lib/useAutoJoin";
import { useLocation, useSearchParams } from "react-router-dom";
import { useConfirmedLeave } from "@/lib/useConfirmedLeave";
import { useCreatedRoomRoute } from "@/lib/useCreatedRoomRoute";
import PausedTableNotice from "@/components/PausedTableNotice";
import { DrawerTab, SideDrawer } from "@/components/ui/SideDrawer";
import LiveRoomRail, { type RailFeedItem } from "@/components/ui/LiveRoomRail";

function rummyActionText(
  action: RummyActionRecord,
  players: ReadonlyArray<{ id: string; name: string }>,
  yourId: string,
): string {
  const p = players.find((x) => x.id === action.playerId);
  const subject = action.playerId === yourId ? "You" : p?.name ?? "Player";
  const card = action.card ? `${action.card.rank}${suitSymbol(action.card.suit)}` : "a card";
  switch (action.type) {
    case "draw":
      return `${subject} drew ${card}`;
    case "discard":
      return `${subject} discarded ${card}`;
    case "declare":
      return `${subject} declared`;
    case "timeout":
      return `${subject} ran out of time`;
    case "forced":
      return `${subject} left the table`;
    default:
      return `${subject} acted`;
  }
}

function RummyCardFace({ card, selected, onClick, delay = 0 }: { card: RummyCard; selected: boolean; onClick: () => void; delay?: number }) {
  const reduceMotion = useReducedMotion();
  return <motion.button layoutId={`rummy-card-${card.id}`} layout className={`rummy-card${selected ? " rummy-card--selected" : ""}`} onClick={onClick} aria-pressed={selected} aria-label={`${card.rank} of ${card.suit}`}
    initial={reduceMotion ? false : { opacity: 0, y: -54, x: 30, rotate: -9, rotateY: 24, scale: 0.86 }}
    animate={{ opacity: 1, y: selected ? -8 : 0, x: 0, rotate: 0, scale: 1 }}
    whileHover={reduceMotion ? undefined : { y: selected ? -13 : -9, rotate: selected ? 0 : -2, scale: 1.055, zIndex: 5 }}
    whileTap={reduceMotion ? undefined : { scale: 0.94, rotate: 2 }}
    exit={reduceMotion ? undefined : { opacity: 0, y: -14, scale: 0.88 }}
    transition={{ duration: reduceMotion ? 0 : 0.34, delay: reduceMotion ? 0 : delay, ease: [0.22, 1, 0.36, 1], layout: { duration: reduceMotion ? 0 : 0.28 } }}>
    <PlayingCard card={card} />
  </motion.button>;
}

export default function Rummy() {
  const location = useLocation();
  const [params] = useSearchParams();
  const navState = location.state as { joinName?: string } | null;
  useAutoJoinFromHub(params.get("code") ?? "", navState?.joinName ?? "");
  const storedView = useRoomStore((s) => s.view);
  const view = storedView?.room.gameType === "rummy" ? storedView : null;
  const createRoom = useRoomStore((s) => s.createRoom);
  const startGame = useRoomStore((s) => s.startGame);
  const submitAction = useRoomStore((s) => s.submitAction);
  const leaveRoom = useConfirmedLeave();
  const routeToCreatedRoom = useCreatedRoomRoute("/rummy", "rummy-room-charter");
  const pending = useRoomStore((s) => s.pendingAction);
  const setToast = useRoomStore((s) => s.setToast);
  const [name, setName] = useState("");
  const [settings, setSettings] = useState<RummySettings>({ ...DEFAULT_RUMMY_SETTINGS });
  const [selected, setSelected] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const reduceMotion = useReducedMotion();
  const now = useServerNow();
  const room = view?.room ?? null;
  const rummy = view?.rummy ?? null;
  const ready = room?.players.filter((p) => p.connected && !p.sittingOut).length ?? 0;
  const minimumPlayers = room?.pause?.minimumPlayers ?? 2;
  const active = !!rummy && (rummy.phase === "DRAW" || rummy.phase === "DISCARD");
  const inLiveRound = !!rummy && rummy.roundNumber > 0;
  const actor = rummy?.actingPlayerId ? rummy.players.find((p) => p.id === rummy.actingPlayerId) : null;
  const yourTurn = !!rummy && rummy.actingPlayerId === rummy.yourId && active;
  const turnLabel = room?.pause
    ? "Table paused · waiting for players"
    : rummy?.phase === "ROUND_COMPLETE"
      ? rummy.winnerId === rummy.yourId ? "You declared · round settled" : "Round settled · waiting for the host"
      : yourTurn
        ? rummy?.phase === "DRAW" ? "Your move · draw a card" : "Your move · discard a card"
        : actor ? `${actor.name} is playing` : "Round in progress";
  const timerLabel = rummy?.actionDeadline ? formatClock(rummy.actionDeadline - now) : "--:--";
  const rummyRemainingMs = rummy?.actionDeadline ? rummy.actionDeadline - now : null;
  const rummyTimerPct =
    rummyRemainingMs !== null && rummy
      ? Math.max(0, Math.min(100, (rummyRemainingMs / Math.max(1, rummy.settings.turnSeconds * 1000)) * 100))
      : 0;
  const rummyRailFeed: RailFeedItem[] = rummy
    ? rummy.actions.slice(-6).map((action) => ({
        id: action.seq,
        playerId: action.playerId,
        name: rummy.players.find((p) => p.id === action.playerId)?.name ?? "Player",
        text: rummyActionText(action, rummy.players, rummy.yourId),
      }))
    : [];
  const rummyRailStatus = room?.pause
    ? "Table paused"
    : yourTurn
      ? "Your turn"
      : actor
        ? `${actor.name} on the clock`
        : "Table clock";
  const readyForNextRound = !!room?.youAreHost && (room.players.filter((p) => p.connected && !p.sittingOut).length >= minimumPlayers);
  const dispatch = (action: Omit<RummyAction, "roundId">) => {
    if (rummy?.roundId) void submitAction({ ...action, roundId: rummy.roundId });
  };
  const doCreate = async () => {
    const checkedName = validateNickname(name);
    if (!checkedName.valid) { setToast({ kind: "error", code: "INVALID_NAME", message: "Enter a nickname to open a Rummy table." }); return; }
    if (await createRoom({ name: checkedName.value, gameType: "rummy", settings })) {
      setName("");
      routeToCreatedRoom();
    }
  };
  const copyCode = async () => {
    if (!room) return;
    try { await navigator.clipboard.writeText(room.code); setCopied(true); window.setTimeout(() => setCopied(false), 1500); }
    catch { setToast({ kind: "info", message: `Room code: ${room.code}` }); }
  };
  const finishTurn = () => { if (selected) dispatch({ type: "discard", cardId: selected }); };
  const declare = () => { if (selected) dispatch({ type: "declare", cardId: selected }); };

  return <>
    <main className={`club-shell rummy-page${active || rummy?.phase === "ROUND_COMPLETE" ? " live-play" : ""}`} data-testid="rummy-page">
      <SiteHeader />
      {!inLiveRound && <section className="rummy-intro">
        <div className="eyebrow"><span className="eyebrow__line" /> PRIVATE PARLOUR · RUMMY</div>
        <h1>Rummy, <em>your way.</em></h1>
        <p>Choose a friendly seven-card game or the 13-card Indian format with sequence-based declarations.</p>
      </section>}

      {!room ? <div className="rummy-layout">
        <div className="rummy-charter-column">
          <ClubPanel className="rummy-charter" testId="rummy-charter">
            <ClubPanelHeader eyebrow="Open a private table" title={<>Set the <em>charter.</em></>} />
            <PanelIntro>Pick a Rummy format, share the invite code with your players, and let the host deal when everyone is ready.</PanelIntro>
            <div className="rummy-fields">
              <ClubInputField label="Your nickname" value={name} onChange={setName} placeholder="How the table knows you" maxLength={20} testId="rummy-name" />
              <ClubSelectField label="Rummy format" value={settings.variant} onChange={(value) => setSettings((s) => ({ ...s, variant: value as RummySettings["variant"] }))} options={[{ value: "basic", label: "Basic · 7 cards" }, { value: "indian", label: "Indian · 13 cards" }]} testId="rummy-variant" />
              <ClubSelectField label="Players" value={String(settings.maxPlayers)} onChange={(v) => setSettings((s) => ({ ...s, maxPlayers: Number(v) }))} options={[2, 3, 4, 5, 6].map((n) => ({ value: String(n), label: `${n} players` }))} testId="rummy-players" />
              <ClubSelectField label="Turn clock" value={String(settings.turnSeconds)} onChange={(v) => setSettings((s) => ({ ...s, turnSeconds: Number(v) }))} options={[15, 30, 45, 60].map((n) => ({ value: String(n), label: `${n} seconds` }))} testId="rummy-clock" />
            </div>
            <CharterFooter roomCode={null} codeTestId="rummy-room-code" copyTestId="rummy-copy-code" copied={false} onCopy={() => undefined} startTestId="rummy-create-room" startLabel="Open the room" startIcon={<ArrowRight size={16} />} startDisabled={pending || !validateNickname(name).valid} onStart={() => void doCreate()} />
            <div className="rummy-rule-note"><Layers3 size={16} /><span><b>Jokerless house rules.</b> Both formats use no jokers or wild cards. Basic uses 7 cards and sets/runs; Indian uses 13 cards and requires two sequences, including one pure sequence. After taking the discard pile’s top card, you must keep it for this turn and discard a different card.</span></div>
          </ClubPanel>
          <JoinAtHub />
        </div>
        <ClubPanel variant="dark" className="rummy-side">
          <div className="rummy-crest"><Spade /><span>THE HOUSE DECK</span></div>
          <h2>Draw.<br /><em>Arrange. Declare.</em></h2>
          <p>Private tables use the same live room, turn clock, reconnect support and host controls as the other card games.</p>
          <div className="rummy-table-art" aria-hidden="true"><PlayingCard card={{ rank: "A", suit: "s" }} /><PlayingCard card={{ rank: "K", suit: "h" }} /><PlayingCard card={{ rank: "Q", suit: "d" }} /></div>
        </ClubPanel>
      </div> : inLiveRound && rummy ? <div className="live-stage rummy-live-stage" data-testid="live-table-layout">
        <section className="v3-table rummy-live-wrap">
        <StatusStrip
          testId="rummy-turn-indicator"
          live={yourTurn}
          turnLabel={turnLabel}
          turnTestId="rummy-turn-status"
          actorLabel={rummy.phase === "ROUND_COMPLETE" ? "Host chooses when the next round begins" : actor ? `${rummy.variant === "indian" ? "Indian Rummy" : "Basic Rummy"} · ${actor.name}` : "Rummy round"}
          timerLabel={timerLabel}
          timerTestId="rummy-turn-timer"
          timerLive={yourTurn}
          items={[
            { label: "Round", value: `#${rummy.roundNumber}`, testId: "rummy-status-round" },
            { label: "Stock", value: rummy.drawPileCount, testId: "rummy-status-stock" },
            { label: "Phase", value: rummy.phase === "ROUND_COMPLETE" ? "Settled" : rummy.phase, testId: "rummy-status-phase" },
          ]}
          actions={<>
            <DrawerTab label="Table talk" message />
            {rummy.phase === "ROUND_COMPLETE" && room.youAreHost && <ClubButton variant="gold" size="sm" data-testid="rummy-next-round-btn" disabled={!readyForNextRound || pending} onClick={() => void startGame()} icon={<RefreshCw size={13} />}>{readyForNextRound ? "Deal next round" : `Need ${minimumPlayers}+ players`}</ClubButton>}
            <ClubButton variant="ghost" size="sm" className="status-strip__leave" data-testid="rummy-leave-room-btn" disabled={pending} onClick={() => void leaveRoom()}>Leave</ClubButton>
          </>}
        />
        <div className="tp-room-layout">
          <div className="tp-play">
        {room.pause ? <PausedTableNotice room={room} /> : (
          <LayoutGroup id={`rummy-${rummy.roundId ?? room.code}`}>
        <ClubPanel variant="dark" className="rummy-live" testId="rummy-live-table">
          <div className="rummy-live-head"><div><div className="eyebrow"><span className="eyebrow__line" /> ROUND {rummy.roundNumber}</div><h1>{rummy.phase === "ROUND_COMPLETE" ? `${rummy.players.find((p) => p.id === rummy.winnerId)?.name ?? "A player"} declared` : yourTurn ? rummy.phase === "DRAW" ? "Your turn to draw" : "Choose a discard" : `${actor?.name ?? "A player"} is playing`}</h1></div><span className="rummy-phase-pill">{rummy.phase === "ROUND_COMPLETE" ? "SETTLED" : rummy.phase}</span></div>
          <p className="rummy-live-rules"><strong>Jokerless house rules</strong> · No jokers or wild cards. If you take the top discard, keep it this turn and discard a different card. Indian Rummy needs two sequences, including one pure sequence.</p>
          {rummy.phase === "ROUND_COMPLETE" && <div className="rummy-result" role="status" data-testid="rummy-round-result"><strong>{rummy.players.find((p) => p.id === rummy.winnerId)?.name ?? "A player"} wins the round</strong><span>The host will deal again when the table is ready.</span></div>}
            <div className="rummy-round-board">
              <div className="rummy-piles">
                <motion.button type="button" disabled={!rummy.canDraw || pending} className="rummy-deck-pile" data-testid="rummy-stock-pile" onClick={() => dispatch({ type: "draw", source: "deck" })} whileHover={reduceMotion ? undefined : { y: -8, rotate: -2, scale: 1.045 }} whileTap={reduceMotion ? undefined : { y: 1, scale: 0.94, rotate: 2 }} transition={{ type: "spring", stiffness: 360, damping: 20 }}><span>STJ</span><small>STOCK · {rummy.drawPileCount}</small></motion.button>
                <div className="rummy-discard-pile" data-testid="rummy-discard-pile"><AnimatePresence mode="popLayout">{rummy.topCard && <motion.div key={rummy.topCard.id} layoutId={`rummy-card-${rummy.topCard.id}`} layout initial={reduceMotion ? false : { opacity: 0, y: -24, x: 20, rotateY: 24, rotate: 7, scale: 0.88 }} animate={{ opacity: 1, y: 0, x: 0, rotateY: 0, rotate: 0, scale: 1 }} exit={reduceMotion ? undefined : { opacity: 0, y: 18, rotate: -8, scale: 0.82 }} transition={{ duration: reduceMotion ? 0 : 0.34, ease: [0.22, 1, 0.36, 1] }}><PlayingCard card={rummy.topCard} /></motion.div>}</AnimatePresence><small>DISCARD PILE</small></div>
                <ClubButton variant="secondary" size="sm" disabled={!rummy.canDraw || pending || !rummy.topCard} onClick={() => dispatch({ type: "draw", source: "discard" })}>Take discard</ClubButton>
              </div>
              <div className="rummy-seat-list">{rummy.players.map((p) => <motion.div layout key={p.id} className={`rummy-seat${p.isActing ? " rummy-seat--acting" : ""}`}><strong>{p.name}{p.id === rummy.yourId ? " · you" : ""}</strong><span>{p.cardCount} cards{p.isActing ? " · playing" : ""}</span></motion.div>)}</div>
            </div>
        </ClubPanel>
            <div className="rummy-player-dock" data-testid="player-dock">
              <div className="rummy-hand-panel"><div className="rummy-hand-label">YOUR HAND <span>{rummy.yourHand.length} cards</span></div><div className="rummy-hand" data-testid="rummy-hand"><AnimatePresence initial={false}>{rummy.yourHand.map((card, index) => <RummyCardFace key={card.id} card={card} delay={index * 0.035} selected={selected === card.id} onClick={() => setSelected((id) => id === card.id ? null : card.id)} />)}</AnimatePresence></div></div>
              <div className="rummy-action-row" data-testid="rummy-controls"><ClubButton variant="secondary" disabled={!rummy.canDiscard || !selected || pending} onClick={finishTurn}>Discard selected</ClubButton><ClubButton variant="gold" disabled={!rummy.canDeclare || !selected || pending} onClick={declare}>Declare hand</ClubButton></div>
            </div>
          </LayoutGroup>
        )}
          </div>

          <LiveRoomRail
            gameLabel="Rummy"
            handLabel={`Round ${String(rummy.roundNumber).padStart(2, "0")}`}
            dealerName={null}
            seatedCount={rummy.players.length}
            players={rummy.players}
            statusLabel={rummyRailStatus}
            timerLabel={timerLabel}
            timerPct={rummyTimerPct}
            feed={rummyRailFeed}
            feedEmpty="The first draw or discard will be recorded here."
          />
        </div>
        </section>
      </div> : <section className="rummy-room">
        <ClubPanel id="rummy-room-charter" className="rummy-room-charter">
          <ClubPanelHeader eyebrow={`${rummy?.variant === "indian" ? "Indian" : "Basic"} Rummy · Room ${room.code}`} title={<>The table is <em>gathering.</em></>} />
          <PanelIntro>Share this invite code with your players. The host decides when the next round begins.</PanelIntro>
          <LobbyRoster view={view!} active={false} />
          <CharterFooter roomCode={room.code} codeTestId="rummy-room-code" copyTestId="rummy-copy-code" copied={copied} onCopy={() => void copyCode()} startTestId="rummy-start-game" startLabel={active ? "Round in progress" : !room.youAreHost ? "Waiting for host" : ready < minimumPlayers ? `Need ${minimumPlayers} players` : rummy?.phase === "ROUND_COMPLETE" ? "Deal another round" : "Deal the first round"} startIcon={<RefreshCw size={15} />} startDisabled={!room.youAreHost || active || ready < minimumPlayers || pending} onStart={() => void startGame()} leaveTestId="rummy-leave-room" onLeave={() => void leaveRoom()} leaveLabel="Leave table" />
        </ClubPanel>


      </section>}
      {!inLiveRound && <SiteFooter />}
    </main>
    <SideDrawer title={inLiveRound ? "Table talk" : "The parlor"} />
    <StatusOverlays />
  </>;
}
