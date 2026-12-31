import { Link, useLocation, useSearchParams } from "react-router-dom";
import { ArrowRight, Copy, ShieldCheck, Sparkles } from "lucide-react";
import { useRoomStore } from "@/store/roomStore";
import CallbreakCharter from "@/components/callbreak/CallbreakCharter";
import CallbreakTable from "@/components/callbreak/CallbreakTable";
import ParlorLog from "@/components/ParlorLog";
import StatusOverlays from "@/components/StatusOverlays";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";
import { SideDrawer } from "@/components/ui/SideDrawer";
import PausedTableNotice from "@/components/PausedTableNotice";
import PlayingCard from "@/components/PlayingCard";
import { useAutoJoinFromHub } from "@/lib/useAutoJoin";

function CallbreakHeroArt({ code }: { code?: string }) {
  return (
    <div className="entry-art cb-preview-art" aria-hidden="true">
      <div className="art-annotation art-annotation--top">
        <span className="art-annotation__rule" />
        {code ? `Table ${code}` : "The Callbreak table"}
        <span className="art-annotation__rule" />
      </div>
      <div className="cb-preview-frame">
        <div className="cb-preview-frame__crest">
          <Sparkles size={18} />
          <span>STJ</span>
        </div>
        <div className="cb-preview-fan">
          <span className="cb-preview-card cb-preview-card--1">
            <PlayingCard card={{ rank: "K", suit: "h" }} />
          </span>
          <span className="cb-preview-card cb-preview-card--2">
            <PlayingCard card={{ rank: "Q", suit: "c" }} />
          </span>
          <span className="cb-preview-card cb-preview-card--3">
            <PlayingCard card={{ rank: "J", suit: "d" }} />
          </span>
          <span className="cb-preview-card cb-preview-card--4">
            <PlayingCard card={{ rank: "A", suit: "s" }} large />
          </span>
        </div>
        <div className="cb-preview-frame__note">
          <span className="eyebrow">
            <span className="eyebrow__line" /> Four seats · thirteen tricks
          </span>
          <p>
            Call your bid, follow suit and let permanent spades decide the trick. Every deal adds
            to the match tally.
          </p>
        </div>
      </div>
    </div>
  );
}

export default function Callbreak() {
  const storedView = useRoomStore((s) => s.view);
  const view = storedView?.room.gameType === "callbreak" ? storedView : null;
  const [params] = useSearchParams();
  const location = useLocation();
  const navState = location.state as { joinName?: string } | null;
  const initialJoinCode = params.get("code") ?? "";
  const initialJoinName = navState?.joinName ?? "";
  useAutoJoinFromHub(initialJoinCode, initialJoinName);

  const cb = view?.callbreak ?? null;
  const live = !!view && !!cb && cb.phase !== "WAITING" && cb.dealNumber > 0;
  const room = view?.room ?? null;

  if (live && view) {
    return (
      <>
        <main className="club-shell live-play cb-page" data-testid="callbreak-page">
          <SiteHeader />
          <div className="live-stage" data-testid="live-table-layout">
            {view.room.pause ? <PausedTableNotice room={view.room} /> : <CallbreakTable />}
            <div data-testid="cb-side-panel">
              <SideDrawer title="Table talk" />
            </div>
          </div>
        </main>
        <StatusOverlays />
      </>
    );
  }

  return (
    <>
      <main className="club-shell cb-page" data-testid="callbreak-page">
        <SiteHeader />

        <section className="entry-section cb-entry" id="top" data-testid="cb-landing">
          <div className="entry-copy">
            <div className="eyebrow" data-testid="cb-landing-eyebrow">
              <span className="eyebrow__line" /> {room ? "Your table is open" : "Private parlour · Callbreak"}{" "}
              <span className="eyebrow__line" />
            </div>
            <h1 data-testid="cb-landing-headline">
              {room ? (
                <>
                  Four chairs,{" "}
                  <br />
                  {" "}<em>one match pending.</em>
                </>
              ) : (
                <>
                  Call your tricks.{" "}
                  <br />
                  {" "}<em>Keep your nerve.</em>
                </>
              )}
            </h1>
            <p className="entry-copy__lede" data-testid="cb-landing-description">
              {room
                ? "Share the invite code, fill all four seats and let the host deal the first hand. Every deal adds to the match score."
                : "Needs 4 players. Bid how many tricks you’ll win; follow the led suit when you can. Spades are trump and beat other suits."}
            </p>
            <div className="entry-actions" data-testid="cb-landing-actions">
              <a
                className="club-action club-action--primary"
                href="#cb-room-charter"
                data-testid="cb-landing-create-room-btn"
              >
                <span>
                  <span className="club-action__kicker">
                    {room ? "Your table is open" : "Needs 4 players"}
                  </span>
                  <strong>{room ? "Return to your room settings" : "Create Callbreak table"}</strong>
                </span>
                <ArrowRight size={18} strokeWidth={1.5} />
              </a>
              <Link
                className="club-action club-action--secondary"
                to="/#hub-join"
                data-testid="cb-landing-join-room-btn"
              >
                <span>
                  <span className="club-action__kicker">Have an invitation?</span>
                  <strong>Join with an invite code</strong>
                </span>
                <Copy size={17} strokeWidth={1.5} />
              </Link>
            </div>
            <div className="entry-note" data-testid="cb-landing-private-note">
              <ShieldCheck size={15} />
              <span>Private rooms · Play for points only · No accounts required</span>
            </div>
          </div>

          <CallbreakHeroArt code={room?.code} />
        </section>

        <ol className="game-round-steps" aria-label="How a Callbreak deal works">
          <li><span>1</span><strong>Bid</strong><small>Predict how many of 13 tricks you’ll win.</small></li>
          <li><span>2</span><strong>Follow suit</strong><small>Play the suit led when you hold it.</small></li>
          <li><span>3</span><strong>Score</strong><small>Make your bid to earn points.</small></li>
        </ol>

        <section className="design-specimen-grid cb-grid" id="cb-room-charter" data-testid="cb-charter-section">
          <CallbreakCharter />
          <div className="console-column" data-testid="cb-side-panel">
            {room ? (
              <ParlorLog />
            ) : (
              <div className="ui-panel ui-panel--dark uno-rules-card cb-rules-card">
                <div className="eyebrow">
                  <span className="eyebrow__line" /> House rules at a glance
                </div>
                <h2>
                  Bid, follow,
                  <br />
                  <em>take the trick.</em>
                </h2>
                <ul className="uno-rules-list">
                  <li>
                    <span>Seats &amp; deal</span>
                    <strong>Exactly 4 players · 13 cards each · 52-card deck</strong>
                  </li>
                  <li>
                    <span>Trump · spades</span>
                    <strong>Spades beat any card from another suit</strong>
                  </li>
                  <li>
                    <span>Bidding</span>
                    <strong>Each player predicts 1–13 tricks, starting left of the dealer</strong>
                  </li>
                  <li>
                    <span>Play</span>
                    <strong>Play the suit led if you hold it; trump is optional</strong>
                  </li>
                  <li>
                    <span>Tricks</span>
                    <strong>Highest trump, else highest of the led suit · winner leads</strong>
                  </li>
                  <li>
                    <span>Scoring</span>
                    <strong>Meet bid: <em>bid + 0.1 × overtricks</em> · Fail: <em>−bid</em></strong>
                  </li>
                  <li>
                    <span>Match</span>
                    <strong>Configured deals per match · highest total wins</strong>
                  </li>
                </ul>
                <p className="uno-rules-card__note">
                  If a player leaves mid-deal, the deal is void and no points are awarded. The host
                  can deal again after four players are ready.
                </p>
              </div>
            )}
          </div>
        </section>

        <SiteFooter />
      </main>
      <SideDrawer />
      <StatusOverlays />
    </>
  );
}
