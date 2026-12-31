import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, Copy, LockKeyhole, ShieldCheck, X } from "lucide-react";
import { validateNickname } from "@stj/shared";
import { useRoomStore } from "@/store/roomStore";
import StatusOverlays from "@/components/StatusOverlays";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";
import ClubButton from "@/components/ui/ClubButton";
import { ClubInputField } from "@/components/ui/ClubField";
import { useConfirmedLeave } from "@/lib/useConfirmedLeave";

interface HubGame {
  id: "poker" | "uno" | "rummy" | "teen-patti" | "callbreak" | "future";
  name: string;
  description: string;
  status: "LIVE" | "IN DEVELOPMENT" | "COMING SOON";
  href?: string;
  players: string;
  /** Static engraved plate / poster fallback. */
  poster: string;
  actionLabel?: string;
  tileTestId: string;
  mediaTestId: string;
  statusTestId: string;
}

const GAME_PATHS: Record<"holdem" | "uno" | "rummy" | "teen-patti" | "callbreak", string> = {
  holdem: "/poker",
  uno: "/uno",
  rummy: "/rummy",
  "teen-patti": "/teen-patti",
  callbreak: "/callbreak",
};

const GAME_LABELS: Record<"holdem" | "uno" | "rummy" | "teen-patti" | "callbreak", string> = {
  holdem: "Poker",
  uno: "UNO",
  rummy: "Rummy",
  "teen-patti": "Teen Patti",
  callbreak: "Callbreak",
};

const HUB_GAMES: HubGame[] = [
  {
    id: "poker",
    name: "Poker",
    description: "Private no-limit Texas Hold'em with a house dealer, timed turns and a live baize.",
    status: "LIVE",
    href: "/poker",
    players: "2–9 players",
    poster: "/media/poker-placeholder.svg",
    actionLabel: "Enter the card room",
    tileTestId: "game-tile-poker",
    mediaTestId: "game-tile-media-poker",
    statusTestId: "game-tile-status-poker",
  },
  {
    id: "uno",
    name: "UNO",
    description: "The standard 108-card deck with wild colors, stacking, jump-in and play-to-points.",
    status: "LIVE",
    href: "/uno",
    players: "2–10 players",
    poster: "/media/uno-placeholder.svg",
    actionLabel: "Open the UNO parlor",
    tileTestId: "game-tile-uno",
    mediaTestId: "game-tile-media-uno",
    statusTestId: "game-tile-status-uno",
  },
  {
    id: "teen-patti",
    name: "Teen Patti",
    description: "Three cards, a boot in the pot and bold chaals — blind nerve, side-shows and a classic Indian showdown.",
    status: "LIVE",
    href: "/teen-patti",
    players: "2–6 players",
    poster: "/media/teen-patti-placeholder.svg",
    actionLabel: "Open a Teen Patti table",
    tileTestId: "game-tile-teen-patti",
    mediaTestId: "game-tile-media-teen-patti",
    statusTestId: "game-tile-status-teen-patti",
  },
  {
    id: "callbreak",
    name: "Callbreak",
    description: "Bid for tricks, follow suit and use spades as trump. Needs exactly four players.",
    status: "LIVE",
    href: "/callbreak",
    players: "4 players",
    poster: "/media/callbreak-placeholder.svg",
    actionLabel: "Open a Callbreak table",
    tileTestId: "game-tile-callbreak",
    mediaTestId: "game-tile-media-callbreak",
    statusTestId: "game-tile-status-callbreak",
  },
  {
    id: "rummy",
    name: "Rummy",
    description: "Choose Basic seven-card Rummy or the 13-card Indian format at your private table.",
    status: "LIVE",
    href: "/rummy",
    players: "2–6 players",
    poster: "/media/rummy-placeholder.svg",
    tileTestId: "game-tile-rummy",
    mediaTestId: "game-tile-media-rummy",
    statusTestId: "game-tile-status-rummy",
    actionLabel: "Open a Rummy table",
  },
];

function HubGameMedia({ game }: { game: HubGame }) {
  return (
    <div className="hub-tile__media">
      <img
        className="hub-tile__poster"
        src={game.poster}
        alt={`${game.name} engraved table artwork`}
        loading="lazy"
        data-testid={game.mediaTestId}
      />
      <span className="hub-tile__media-shade" aria-hidden="true" />
    </div>
  );
}

export default function Home() {
  const navigate = useNavigate();
  const view = useRoomStore((s) => s.view);
  const session = useRoomStore((s) => s.session);
  const resume = useRoomStore((s) => s.resume);
  const leaveTable = useConfirmedLeave();
  const lookupRoom = useRoomStore((s) => s.lookupRoom);
  const setToast = useRoomStore((s) => s.setToast);

  const [joinCode, setJoinCode] = useState("");
  const [joinName, setJoinName] = useState("");
  const [joining, setJoining] = useState(false);
  const [returning, setReturning] = useState(false);
  const [clearing, setClearing] = useState(false);

  const returnToTable = async () => {
    if (returning) return;
    setReturning(true);
    await resume();
    const room = useRoomStore.getState().view?.room;
    setReturning(false);
    if (!room) return;
    navigate(`${GAME_PATHS[room.gameType]}?code=${room.code}`);
  };

  const clearTable = async () => {
    if (clearing) return;
    setClearing(true);
    await leaveTable();
    setClearing(false);
  };

  const handleLookupJoin = async (e: FormEvent) => {
    e.preventDefault();
    if (joining) return;
    const code = joinCode.trim().toUpperCase();
    const checkedName = validateNickname(joinName);
    const name = checkedName.value;
    if (code.length !== 6) {
      setToast({ kind: "error", code: "ROOM_NOT_FOUND", message: "Enter the 6-character room code." });
      return;
    }
    if (!checkedName.valid) {
      setToast({ kind: "error", code: "INVALID_NAME", message: "Please enter a nickname." });
      return;
    }
    setJoining(true);
    const target = await lookupRoom(code);
    setJoining(false);
    if (!target) return;
    navigate(`${GAME_PATHS[target.gameType]}?code=${target.code}`, { state: { joinName: name } });
  };

  const activeGame = view?.room.gameType ?? session?.gameType;
  const activeLabel = activeGame ? GAME_LABELS[activeGame] : "Card Room";

  return (
    <>
      <main className="club-shell hub-shell" data-testid="home-hub">
        <SiteHeader />

        <section className="hub-hero" data-testid="hub-hero">
          <div className="eyebrow" data-testid="hub-eyebrow">
            <span className="eyebrow__line" /> The society game floor <span className="eyebrow__line" />
          </div>
          <h1 data-testid="hub-headline">
            Choose your{" "}
            <br />
            {" "}<em>table.</em>
          </h1>
          <p className="hub-hero__lede" data-testid="hub-description">
            Pick a game, open a private table, or join friends with their six-character invite code —
            no accounts, just a nickname.
          </p>
          <div className="hub-hero__actions" aria-label="Get started">
            <a className="ui-btn ui-btn--primary ui-btn--lg" href="#games" data-testid="hub-create-table-link">
              Create a table <ArrowRight size={16} />
            </a>
            <Link className="ui-btn ui-btn--secondary ui-btn--lg" to="/#hub-join" data-testid="hub-join-table-link">
              Join with an invite code <Copy size={15} />
            </Link>
          </div>
          {session && (
            <div className="hub-active-session" data-testid="hub-active-session">
              <span>
                Saved table <strong>{session.code}</strong>{activeGame ? ` · ${activeLabel}` : ""}.
              </span>
              <div className="hub-active-session__actions">
                <button type="button" className="hub-active-session__link" onClick={() => void returnToTable()} disabled={returning}>
                  {returning ? "Reconnecting…" : "Return to your table"} <ArrowRight size={14} />
                </button>
                <button type="button" className="hub-active-session__clear" onClick={() => void clearTable()} disabled={clearing}>
                  <X size={14} /> {clearing ? "Clearing…" : "Clear saved table"}
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="hub-games" id="games" data-testid="hub-game-grid" aria-label="Games">
          <div className="hub-section-heading">
            <div className="eyebrow">
              <span className="eyebrow__line" /> The games floor
            </div>
            <span className="hub-section-heading__note">5 games live</span>
          </div>
          <div className="hub-grid">
            {HUB_GAMES.map((game) => {
              const tileClass = `hub-tile hub-tile--${
                game.status === "LIVE" ? "live" : game.status === "IN DEVELOPMENT" ? "dev" : "soon"
              }`;
              const content = (
                <>
                  <HubGameMedia game={game} />
                  <div className="hub-tile__body">
                    <div className="hub-tile__meta">
                      <span className="hub-tile__status" data-testid={game.statusTestId}>
                        {game.status === "LIVE" ? "Live" : game.status}
                      </span>
                      <span className="hub-tile__players">{game.players}</span>
                    </div>
                    <h2 className="hub-tile__name">{game.name}</h2>
                    <p className="hub-tile__description">{game.description}</p>
                    {game.href ? (
                      <span className="hub-tile__cta">
                        {game.actionLabel} <ArrowRight size={15} />
                      </span>
                    ) : (
                      <span className="hub-tile__cta hub-tile__cta--muted">
                        <LockKeyhole size={13} /> Not yet open
                      </span>
                    )}
                  </div>
                </>
              );
              if (game.href) {
                return (
                  <Link
                    key={game.id}
                    to={game.href}
                    className={tileClass}
                    data-testid={game.tileTestId}
                    data-status={game.status}
                  >
                    {content}
                  </Link>
                );
              }
              return (
                <button
                  key={game.id}
                  type="button"
                  className={tileClass}
                  data-testid={game.tileTestId}
                  data-status={game.status}
                  disabled
                  aria-disabled="true"
                  title="Coming soon — not yet available"
                >
                  {content}
                </button>
              );
            })}
          </div>
          <div className="hub-footline" aria-label="House assurances">
            <span><i aria-hidden="true" /> Play money only — no purchase, no cash value, not redeemable</span>
            <span>Invite up to five friends with a six-character code</span>
          </div>
        </section>

        <section className="hub-join" id="hub-join" data-testid="hub-join-screen">
          <div className="hub-join__copy">
            <div className="eyebrow">
              <span className="eyebrow__line" /> Have an invitation?
            </div>
            <h2>Join with an <em>invite code.</em></h2>
            <p>
              Enter the six-character invite code from your host and the nickname your table will see.
              We’ll take you directly to the right game.
            </p>
            <div className="entry-note">
              <ShieldCheck size={15} />
              <span>Private rooms · Play chips and points only · No accounts required</span>
            </div>
          </div>
          <form className="hub-join__form ui-join-form" onSubmit={handleLookupJoin}>
            <ClubInputField
              label="Invite code"
              value={joinCode}
              onChange={(v) => setJoinCode(v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
              testId="hub-join-code-input"
              placeholder="ABC234"
              maxLength={6}
              autoCapitalize="characters"
              spellCheck={false}
              inputMode="text"
            />
            <ClubInputField
              label="Your name"
              value={joinName}
              onChange={setJoinName}
              testId="hub-join-name-input"
              placeholder="e.g. Beaumont"
              maxLength={20}
            />
            <ClubButton
              type="submit"
              variant="primary"
              size="lg"
              block
              className="hub-join__submit charter-submit"
              data-testid="hub-join-submit-btn"
              disabled={joining || !joinCode.trim() || !validateNickname(joinName).valid}
              trailingIcon={<Copy size={16} />}
            >
              {joining ? "Finding the table…" : "Find my table"}
            </ClubButton>
          </form>
        </section>

        <SiteFooter />
      </main>
      <StatusOverlays />
    </>
  );
}
