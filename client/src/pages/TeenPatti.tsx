import { useEffect } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { ArrowRight, Copy, ShieldCheck, Sparkles } from "lucide-react";
import { useRoomStore } from "@/store/roomStore";
import TeenPattiCharter from "@/components/teen-patti/TeenPattiCharter";
import TeenPattiTable from "@/components/teen-patti/TeenPattiTable";
import ParlorLog from "@/components/ParlorLog";
import StatusOverlays from "@/components/StatusOverlays";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";
import { SideDrawer } from "@/components/ui/SideDrawer";
import PausedTableNotice from "@/components/PausedTableNotice";
import PlayingCard from "@/components/PlayingCard";
import { useAutoJoinFromHub } from "@/lib/useAutoJoin";

function TeenPattiHeroArt({ code }: { code?: string }) {
  return (
    <div className="entry-art tp-preview-art" aria-hidden="true">
      <div className="art-annotation art-annotation--top">
        <span className="art-annotation__rule" />
        {code ? `Table ${code}` : "The Teen Patti parlour"}
        <span className="art-annotation__rule" />
      </div>
      <div className="tp-preview-frame">
        <div className="tp-preview-frame__crest">
          <Sparkles size={18} />
          <span>STJ</span>
        </div>
        <div className="tp-preview-fan">
          <span className="tp-preview-card tp-preview-card--1">
            <PlayingCard card={{ rank: "A", suit: "h" }} large />
          </span>
          <span className="tp-preview-card tp-preview-card--2">
            <PlayingCard card={{ rank: "K", suit: "s" }} large />
          </span>
          <span className="tp-preview-card tp-preview-card--3">
            <PlayingCard card={{ rank: "Q", suit: "d" }} large />
          </span>
        </div>
        <div className="tp-preview-frame__note">
          <span className="eyebrow">
            <span className="eyebrow__line" /> Three cards · boot · chaal
          </span>
          <p>
            Blind nerve, a doubling stake and a side-show after a full round of chaals — every
            hand settled by the house dealer.
          </p>
        </div>
      </div>
    </div>
  );
}

export default function TeenPatti() {
  const storedView = useRoomStore((s) => s.view);
  const view = storedView?.room.gameType === "teen-patti" ? storedView : null;
  const session = useRoomStore((s) => s.session);
  const resuming = useRoomStore((s) => s.resuming);
  const resume = useRoomStore((s) => s.resume);
  const [params] = useSearchParams();
  const location = useLocation();
  const navState = location.state as { joinName?: string } | null;
  const initialJoinCode = params.get("code") ?? "";
  const initialJoinName = navState?.joinName ?? "";
  useAutoJoinFromHub(initialJoinCode, initialJoinName);

  // A browser refresh keeps the invite code in the URL but loses router state,
  // so reattach the stored seat explicitly and wait for the authoritative snapshot.
  useEffect(() => {
    if (view || resuming || initialJoinName || !session) return;
    const code = initialJoinCode.trim().toUpperCase();
    if (code && session.code === code) void resume();
  }, [initialJoinCode, initialJoinName, resuming, resume, session, view]);

  const tp = view?.teenPatti ?? null;
  const live = !!view && !!tp && tp.phase !== "WAITING" && tp.handNumber > 0;
  const room = view?.room ?? null;

  if (live && view) {
    return (
      <>
        <main className="club-shell live-play tp-page" data-testid="teen-patti-page">
          <SiteHeader />
          <div className="live-stage" data-testid="live-table-layout">
            {view.room.pause ? <PausedTableNotice room={view.room} /> : <TeenPattiTable />}
            <div data-testid="tp-side-panel">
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
      <main className="club-shell tp-page" data-testid="teen-patti-page">
        <SiteHeader />

        <section className="entry-section tp-entry" id="top" data-testid="tp-landing">
          <div className="entry-copy">
            <div className="eyebrow" data-testid="tp-landing-eyebrow">
              <span className="eyebrow__line" /> {room ? "Your table is open" : "Private parlour · Teen Patti"}{" "}
              <span className="eyebrow__line" />
            </div>
            <h1 data-testid="tp-landing-headline">
              {room ? (
                <>
                  The cards are{" "}
                  <br />
                  {" "}<em>waiting to be dealt.</em>
                </>
              ) : (
                <>
                  Three cards.{" "}
                  <br />
                  {" "}<em>One showdown.</em>
                </>
              )}
            </h1>
            <p className="entry-copy__lede" data-testid="tp-landing-description">
              {room
                ? "Adjust the charter, gather two to six players and let the house deal the boot hand."
                : "Everyone posts a boot (starting bet). Chaal means matching the current stake; see shows your cards. A side-show privately compares two hands — the challenger pays 2× stake, then the defender accepts or refuses."}
            </p>
            <div className="entry-actions" data-testid="tp-landing-actions">
              <a
                className="club-action club-action--primary"
                href="#tp-room-charter"
                data-testid="tp-landing-create-room-btn"
              >
                <span>
                  <span className="club-action__kicker">
                    {room ? "Your table is open" : "Open a private table"}
                  </span>
                  <strong>{room ? "Return to room settings" : "Create Teen Patti table"}</strong>
                </span>
                <ArrowRight size={18} strokeWidth={1.5} />
              </a>
              <Link
                className="club-action club-action--secondary"
                to="/#hub-join"
                data-testid="tp-landing-join-room-btn"
              >
                <span>
                  <span className="club-action__kicker">Have an invitation?</span>
                  <strong>Join with an invite code</strong>
                </span>
                <Copy size={17} strokeWidth={1.5} />
              </Link>
            </div>
            <div className="entry-note" data-testid="tp-landing-private-note">
              <ShieldCheck size={15} />
              <span>Private rooms · Play chips only · No accounts required</span>
            </div>
          </div>

          <TeenPattiHeroArt code={room?.code} />
        </section>

        <ol className="game-round-steps" aria-label="How a Teen Patti hand works">
          <li><span>1</span><strong>Post the boot</strong><small>Each player adds the opening bet.</small></li>
          <li><span>2</span><strong>Bet blind or seen</strong><small>Match or raise the stake.</small></li>
          <li><span>3</span><strong>Show or pack</strong><small>The last active hand takes the pot.</small></li>
        </ol>

        <section className="design-specimen-grid tp-grid" id="tp-room-charter" data-testid="tp-charter-section">
          <TeenPattiCharter />
          <div className="console-column" data-testid="tp-side-panel">
            {room ? (
              <ParlorLog />
            ) : (
              <div className="ui-panel ui-panel--dark uno-rules-card tp-rules-card">
                <div className="eyebrow">
                  <span className="eyebrow__line" /> House rules at a glance
                </div>
                <h2>
                  Boot, chaal,
                  <br />
                  <em>showdown.</em>
                </h2>
                <ul className="uno-rules-list">
                  <li>
                    <span>Deck &amp; hand</span>
                    <strong>52 cards · 3 cards each · 2–6 players</strong>
                  </li>
                  <li>
                    <span>Boot</span>
                    <strong>Posted by every dealt player · opening blind stake</strong>
                  </li>
                  <li>
                    <span>Blind vs seen</span>
                    <strong>Blind chaal pays the stake · seen pays double</strong>
                  </li>
                  <li>
                    <span>Raises</span>
                    <strong>Double the stake to the chaal limit · up to 3 per hand</strong>
                  </li>
                  <li>
                    <span>Side-show</span>
                    <strong>Seen challenger pays 2× stake after a full chaal cycle · defender accepts or refuses · challenger loses ties</strong>
                  </li>
                  <li>
                    <span>Show</span>
                    <strong>Seen player, exactly two active · pays double the stake</strong>
                  </li>
                  <li>
                    <span>Hand rank</span>
                    <strong>Trail · Pure sequence · Sequence · Colour · Pair · High card</strong>
                  </li>
                </ul>
                <p className="uno-rules-card__note">
                  Stacks top up to the buy-in if they cannot cover the boot. Leaving, timing out or
                  packing folds the hand; ties at showdown split the pot. A refused or timed-out
                  side-show keeps the challenger&apos;s stake in the pot and passes the turn.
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
