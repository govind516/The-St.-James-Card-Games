import { Link, useLocation, useSearchParams } from "react-router-dom";
import { ArrowRight, ChevronDown, Copy, LogOut, RefreshCw, ShieldCheck } from "lucide-react";
import { DEFAULT_SETTINGS } from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";
import LiveTable, { PlayerHoleCards, useServerNow } from "@/components/LiveTable";
import CharterPanel from "@/components/CharterPanel";
import ActionConsole from "@/components/ActionConsole";
import ParlorLog from "@/components/ParlorLog";
import ShowdownCard from "@/components/ShowdownCard";
import StatusOverlays from "@/components/StatusOverlays";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";
import StatusStrip from "@/components/ui/StatusStrip";
import ClubButton from "@/components/ui/ClubButton";
import { SideDrawer, DrawerTab } from "@/components/ui/SideDrawer";
import ShuffleVeil from "@/components/motion/ShuffleVeil";
import PausedTableNotice from "@/components/PausedTableNotice";
import { useAutoJoinFromHub } from "@/lib/useAutoJoin";
import { useConfirmedLeave } from "@/lib/useConfirmedLeave";
import { formatChips, formatClock } from "@/lib/format";

export default function Poker() {
  const storedView = useRoomStore((s) => s.view);
  const view = storedView?.room.gameType === "holdem" ? storedView : null;
  const hasOtherGameSession = !!storedView && storedView.room.gameType !== "holdem";
  const pendingAction = useRoomStore((s) => s.pendingAction);
  const leaveRoom = useConfirmedLeave();
  const startGame = useRoomStore((s) => s.startGame);
  const [params] = useSearchParams();
  const location = useLocation();
  const navState = location.state as { joinName?: string } | null;
  const initialJoinCode = params.get("code") ?? "";
  const initialJoinName = navState?.joinName ?? "";
  const now = useServerNow();
  useAutoJoinFromHub(initialJoinCode, initialJoinName);

  const poker = view?.poker ?? null;
  const live = !!view && !!poker && poker.phase !== "WAITING";

  if (live && view && poker) {
    const isMyTurn = poker.actingPlayerId === view.room.yourId;
    const actor = poker.actingPlayerId
      ? poker.players.find((p) => p.id === poker.actingPlayerId) ?? null
      : null;
    const deadline = poker.actionDeadline;
    let turnLabel: string;
    if (view.room.pause) {
      turnLabel = "Table paused · waiting for players";
    } else if (poker.phase === "HAND_COMPLETE") {
      turnLabel = poker.winners.some((w) => w.playerId === view.room.yourId)
        ? "You take the pot"
        : "Hand settled · waiting for the host";
    } else if (isMyTurn && deadline !== null) {
      turnLabel = "Your move";
    } else if (actor && deadline !== null) {
      turnLabel = `${actor.name} to act`;
    } else {
      turnLabel = "Hand in progress";
    }
    const actorLabel =
      view.room.pause
        ? `Need ${view.room.pause.minimumPlayers}+ ready players to deal`
        : poker.phase === "HAND_COMPLETE"
        ? "Host may deal another hand once everyone is ready"
        : actor
          ? isMyTurn
            ? "The clock is ticking"
            : `Hand #${poker.handNumber}`
          : `Hand #${poker.handNumber}`;
    const timerLabel = deadline !== null ? formatClock(deadline - now) : "--:--";
    const blinds = poker.settings;

    return (
      <>
        <main className="club-shell live-play" data-testid="club-room-shell">
          <SiteHeader />
          <div className="live-stage" data-testid="live-table-layout">
            <h1 className="sr-only">Poker table · Hand {poker.handNumber}</h1>
            <StatusStrip
              testId="table-footer-status"
              live={isMyTurn && poker.phase !== "HAND_COMPLETE"}
              turnLabel={turnLabel}
              turnTestId="poker-turn-status"
              actorLabel={actorLabel}
              timerLabel={timerLabel}
              timerTestId="poker-turn-timer"
              timerLive={isMyTurn && poker.phase !== "HAND_COMPLETE"}
              items={view.room.pause
                ? [
                    { label: "Ready", value: `${view.room.pause.readyPlayers} / ${view.room.pause.minimumPlayers}`, testId: "status-pot" },
                    { label: "Table", value: "Paused", testId: "status-blinds" },
                  ]
                : [
                    { label: "Pot", value: formatChips(poker.pot), testId: "status-pot" },
                    { label: "Blinds", value: `${blinds.smallBlind} / ${blinds.bigBlind}`, testId: "status-blinds" },
                    { label: "Hand", value: `#${poker.handNumber}`, testId: "status-hand" },
                  ]}
              actions={
                <>
                  <DrawerTab />
                  {poker.phase === "HAND_COMPLETE" && view.room.youAreHost && (
                    <ClubButton
                      variant="gold"
                      size="sm"
                      data-testid="start-next-hand-btn"
                      disabled={pendingAction || view.room.players.filter((p) => p.connected && !p.sittingOut).length < (view.room.pause?.minimumPlayers ?? 2)}
                      onClick={() => void startGame()}
                      icon={<RefreshCw size={13} />}
                    >
                      {view.room.pause ? `Need ${view.room.pause.minimumPlayers}+ players` : "Deal next hand"}
                    </ClubButton>
                  )}
                  <ClubButton
                    variant="ghost"
                    size="sm"
                    className="status-strip__leave"
                    data-testid="leave-room-btn"
                    icon={<LogOut size={13} />}
                    disabled={pendingAction}
                    onClick={() => void leaveRoom()}
                  >
                    Leave
                  </ClubButton>
                </>
              }
            />
            {view.room.pause ? (
              <PausedTableNotice room={view.room} />
            ) : (
              <>
                <div className="live-board">
                  <LiveTable
                    view={view}
                    mode="live"
                    fallbackSettings={{
                      smallBlind: DEFAULT_SETTINGS.smallBlind,
                      bigBlind: DEFAULT_SETTINGS.bigBlind,
                    }}
                  />
                  {poker.phase === "HAND_COMPLETE" && (
                    <div className="live-result" data-testid="live-result-overlay">
                      <ShowdownCard />
                    </div>
                  )}
                  <ShuffleVeil trigger={poker.handId} />
                </div>
                <div className="player-dock" data-testid="player-dock">
                  <PlayerHoleCards />
                  <ActionConsole />
                </div>
              </>
            )}
          </div>
          <SideDrawer />
        </main>
        <StatusOverlays />
      </>
    );
  }

  return (
    <>
      <main className="club-shell" data-testid="club-room-shell">
        <SiteHeader />

        <section className="entry-section" id="top" data-testid="landing-section">
          <div className="entry-copy">
            <div className="eyebrow" data-testid="landing-eyebrow">
              <span className="eyebrow__line" /> Private members' room <span className="eyebrow__line" />
            </div>
            <h1 data-testid="landing-headline">
              A quiet room{" "}
              <br />
              {" "}<em>for honest wagers.</em>
            </h1>
            <p className="entry-copy__lede" data-testid="landing-description">
              No flashing lights. No neon bells. Just billiard-grade baize, dark mahogany, and good
              company gathered around the table.
            </p>
            <div className="entry-actions" data-testid="landing-actions">
              <a
                className="club-action club-action--primary"
                href="#room-charter"
                data-testid="landing-create-room-btn"
              >
                <span>
                  <span className="club-action__kicker">
                    {view ? "Your table is open" : "Open a private table"}
                  </span>
                  <strong>{view ? "Return to room settings" : "Create Poker table"}</strong>
                </span>
                <ArrowRight size={18} strokeWidth={1.5} />
              </a>
              <Link
                className="club-action club-action--secondary"
                to="/#hub-join"
                data-testid="landing-join-room-btn"
              >
                <span>
                  <span className="club-action__kicker">Have an invitation?</span>
                  <strong>Join with an invite code</strong>
                </span>
                <Copy size={17} strokeWidth={1.5} />
              </Link>
            </div>
            <div className="entry-note" data-testid="landing-private-note">
              <ShieldCheck size={15} />
              <span>Private rooms · Play chips only · No accounts required</span>
            </div>
          </div>

          <LiveTable
            view={view}
            fallbackSettings={{
              smallBlind: DEFAULT_SETTINGS.smallBlind,
              bigBlind: DEFAULT_SETTINGS.bigBlind,
            }}
          />
        </section>

        <section className="design-specimen-grid" id="room-charter" data-testid="room-charter-section">
          <CharterPanel />
          <div className="console-column" data-testid="table-console-specimen">
            {hasOtherGameSession ? (
              <div className="ui-panel ui-panel--dark poker-session-note" data-testid="poker-session-note">
                <span className="eyebrow"><span className="eyebrow__line" /> Poker table</span>
                <h2>Set the terms, then invite your table.</h2>
                <p>Your saved table belongs to another game. Return to it from the Hub, or open a Poker room here.</p>
              </div>
            ) : (
              <div className="ui-panel ui-panel--dark poker-preview-panel" data-testid="poker-table-preview">
                <span className="eyebrow"><span className="eyebrow__line" /> Poker table preview</span>
                <h2>Your cards and betting controls appear here.</h2>
                <p>Open a room and invite at least one other player to see the live table.</p>
              </div>
            )}
          </div>
        </section>

        <section className="club-ribbon" id="principles" data-testid="games-preview-badge">
          <div className="club-ribbon__label">
            <span className="eyebrow__line" /> The salon calendar
          </div>
          <div className="club-ribbon__game club-ribbon__game--live">
            <span className="status-dot" /> Texas Hold'em <small>In session</small>
          </div>
          <div className="club-ribbon__game">
            <ChevronDown size={14} /> Baccarat Chemin de Fer <small>Coming winter</small>
          </div>
          <div className="club-ribbon__game">
            <ChevronDown size={14} /> Bridge &amp; Whist <small>In preparation</small>
          </div>
        </section>

        <SiteFooter />
        <SideDrawer />
      </main>
      <StatusOverlays />
    </>
  );
}
