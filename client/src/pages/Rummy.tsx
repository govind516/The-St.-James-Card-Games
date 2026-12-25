import { useState } from "react";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { ArrowRight, Layers3, RefreshCw, Spade } from "lucide-react";
import { DEFAULT_RUMMY_SETTINGS, type RummyAction, type RummyCard, type RummySettings } from "@stj/shared";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";
import ClubButton from "@/components/ui/ClubButton";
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
import { SideDrawer } from "@/components/ui/SideDrawer";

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
  const room = view?.room ?? null;
  const rummy = view?.rummy ?? null;
  const ready = room?.players.filter((p) => p.connected && !p.sittingOut).length ?? 0;
  const minimumPlayers = room?.pause?.minimumPlayers ?? 2;
  const active = !!rummy && (rummy.phase === "DRAW" || rummy.phase === "DISCARD");
  const dispatch = (action: Omit<RummyAction, "roundId">) => {
    if (rummy?.roundId) void submitAction({ ...action, roundId: rummy.roundId });
  };
  const doCreate = async () => {
    if (!name.trim()) { setToast({ kind: "error", code: "INVALID_NAME", message: "Enter a nickname to open a Rummy table." }); return; }
    if (await createRoom({ name: name.trim(), gameType: "rummy", settings })) {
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
      <section className="rummy-intro">
        <div className="eyebrow"><span className="eyebrow__line" /> PRIVATE PARLOUR · RUMMY</div>
        <h1>Rummy, <em>your way.</em></h1>
        <p>Choose a friendly seven-card game or the 13-card Indian format with sequence-based declarations.</p>
      </section>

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
            <CharterFooter roomCode={null} codeTestId="rummy-room-code" copyTestId="rummy-copy-code" copied={false} onCopy={() => undefined} startTestId="rummy-create-room" startLabel="Open the room" startIcon={<ArrowRight size={16} />} startDisabled={pending || !name.trim()} onStart={() => void doCreate()} />
            <div className="rummy-rule-note"><Layers3 size={16} /><span><b>Basic Rummy</b> uses 7 cards and sets/runs. <b>Indian Rummy</b> uses 13 cards and requires two sequences, including one pure sequence.</span></div>
          </ClubPanel>
          <JoinAtHub />
        </div>
        <ClubPanel variant="dark" className="rummy-side">
          <div className="rummy-crest"><Spade /><span>THE HOUSE DECK</span></div>
          <h2>Draw.<br /><em>Arrange. Declare.</em></h2>
          <p>Private tables use the same live room, turn clock, reconnect support and host controls as the other card games.</p>
          <div className="rummy-table-art" aria-hidden="true"><PlayingCard card={{ rank: "A", suit: "s" }} /><PlayingCard card={{ rank: "K", suit: "h" }} /><PlayingCard card={{ rank: "Q", suit: "d" }} /></div>
        </ClubPanel>
      </div> : <section className="rummy-room">
        <ClubPanel id="rummy-room-charter" className="rummy-room-charter">
          <ClubPanelHeader eyebrow={`${rummy?.variant === "indian" ? "Indian" : "Basic"} Rummy · Room ${room.code}`} title={<>The table is <em>gathering.</em></>} />
          <PanelIntro>Share this invite code with your players. The host decides when the next round begins.</PanelIntro>
          <LobbyRoster view={view!} active={active} activeNote={active ? `Round ${rummy?.roundNumber} in progress · ${rummy?.settings.turnSeconds}s turns` : null} />
          <CharterFooter roomCode={room.code} codeTestId="rummy-room-code" copyTestId="rummy-copy-code" copied={copied} onCopy={() => void copyCode()} startTestId="rummy-start-game" startLabel={active ? "Round in progress" : !room.youAreHost ? "Waiting for host" : ready < minimumPlayers ? `Need ${minimumPlayers} players` : rummy?.phase === "ROUND_COMPLETE" ? "Deal another round" : "Deal the first round"} startIcon={<RefreshCw size={15} />} startDisabled={!room.youAreHost || active || ready < minimumPlayers || pending} onStart={() => void startGame()} leaveTestId="rummy-leave-room" onLeave={() => void leaveRoom()} leaveLabel="Leave table" />
        </ClubPanel>

        {rummy && rummy.roundNumber > 0 && (room.pause ? <PausedTableNotice room={room} /> : <ClubPanel variant="dark" className="rummy-live" testId="rummy-live-table">
          <div className="rummy-live-head"><div><div className="eyebrow"><span className="eyebrow__line" /> ROUND {rummy.roundNumber}</div><h2>{rummy.phase === "ROUND_COMPLETE" ? `${rummy.players.find((p) => p.id === rummy.winnerId)?.name ?? "A player"} declared` : rummy.actingPlayerId === rummy.yourId ? rummy.phase === "DRAW" ? "Your turn to draw" : "Choose a discard" : `${rummy.players.find((p) => p.id === rummy.actingPlayerId)?.name ?? "Player"} is playing`}</h2></div><span className="rummy-phase-pill">{rummy.phase === "ROUND_COMPLETE" ? "SETTLED" : rummy.phase}</span></div>
          <LayoutGroup id={`rummy-${rummy.roundId ?? room.code}`}>
            <div className="rummy-piles">
              <motion.button type="button" disabled={!rummy.canDraw || pending} className="rummy-deck-pile" onClick={() => dispatch({ type: "draw", source: "deck" })} whileHover={reduceMotion ? undefined : { y: -8, rotate: -2, scale: 1.045 }} whileTap={reduceMotion ? undefined : { y: 1, scale: 0.94, rotate: 2 }} transition={{ type: "spring", stiffness: 360, damping: 20 }}><span>STJ</span><small>STOCK · {rummy.drawPileCount}</small></motion.button>
              <div className="rummy-discard-pile"><AnimatePresence mode="popLayout">{rummy.topCard && <motion.div key={rummy.topCard.id} layoutId={`rummy-card-${rummy.topCard.id}`} layout initial={reduceMotion ? false : { opacity: 0, y: -24, x: 20, rotateY: 24, rotate: 7, scale: 0.88 }} animate={{ opacity: 1, y: 0, x: 0, rotateY: 0, rotate: 0, scale: 1 }} exit={reduceMotion ? undefined : { opacity: 0, y: 18, rotate: -8, scale: 0.82 }} transition={{ duration: reduceMotion ? 0 : 0.34, ease: [0.22, 1, 0.36, 1] }}><PlayingCard card={rummy.topCard} /></motion.div>}</AnimatePresence><small>DISCARD PILE</small></div>
              <ClubButton variant="secondary" size="sm" disabled={!rummy.canDraw || pending || !rummy.topCard} onClick={() => dispatch({ type: "draw", source: "discard" })}>Take discard</ClubButton>
            </div>
            <div className="rummy-seat-list">{rummy.players.map((p) => <motion.div layout key={p.id} className={`rummy-seat${p.isActing ? " rummy-seat--acting" : ""}`}><strong>{p.name}{p.id === rummy.yourId ? " · you" : ""}</strong><span>{p.cardCount} cards{p.isActing ? " · playing" : ""}</span></motion.div>)}</div>
            <div className="rummy-hand-label">YOUR HAND <span>{rummy.yourHand.length} cards</span></div>
            <div className="rummy-hand"><AnimatePresence initial={false}>{rummy.yourHand.map((card, index) => <RummyCardFace key={card.id} card={card} delay={index * 0.035} selected={selected === card.id} onClick={() => setSelected((id) => id === card.id ? null : card.id)} />)}</AnimatePresence></div>
          </LayoutGroup>
          <div className="rummy-action-row">
            <ClubButton variant="secondary" disabled={!rummy.canDiscard || !selected || pending} onClick={finishTurn}>Discard selected</ClubButton>
            <ClubButton variant="gold" disabled={!rummy.canDeclare || !selected || pending} onClick={declare}>Declare hand</ClubButton>
            {rummy.phase === "ROUND_COMPLETE" && <p>The round is settled. The host will start another when everyone is ready.</p>}
          </div>
        </ClubPanel>)}
      </section>}
      {!active && <SiteFooter />}
    </main>
    <SideDrawer />
    <StatusOverlays />
  </>;
}
