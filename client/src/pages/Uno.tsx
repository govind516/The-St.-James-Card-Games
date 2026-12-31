import { Link, useLocation, useSearchParams } from "react-router-dom";
import { ArrowRight, Copy, ShieldCheck, Sparkles } from "lucide-react";
import { useRoomStore } from "@/store/roomStore";
import UnoCharter from "@/components/uno/UnoCharter";
import UnoTable from "@/components/uno/UnoTable";
import ParlorLog from "@/components/ParlorLog";
import StatusOverlays from "@/components/StatusOverlays";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";
import { SideDrawer } from "@/components/ui/SideDrawer";
import PausedTableNotice from "@/components/PausedTableNotice";
import { useAutoJoinFromHub } from "@/lib/useAutoJoin";

function UnoHeroArt({ code }: { code?: string }) {
  return (
    <div className="entry-art uno-preview-art" aria-hidden="true">
      <div className="art-annotation art-annotation--top">
        <span className="art-annotation__rule" />
        {code ? `Table ${code}` : "The UNO parlour"}
        <span className="art-annotation__rule" />
      </div>
      <div className="uno-preview-frame">
        <div className="uno-preview-frame__crest">
          <Sparkles size={18} />
          <span>STJ</span>
        </div>
        <div className="uno-preview-fan">
          <span className="uno-card uno-card--red uno-card--md uno-preview-card uno-preview-card--1">
            <span className="uno-card__corner">7</span>
            <span className="uno-card__center">7</span>
            <span className="uno-card__label">Red 7</span>
          </span>
          <span className="uno-card uno-card--wild uno-card--md uno-preview-card uno-preview-card--2">
            <span className="uno-card__corner">Wild</span>
            <span className="uno-card__center">W</span>
            <span className="uno-card__label">Wild</span>
          </span>
          <span className="uno-card uno-card--green uno-card--md uno-preview-card uno-preview-card--3">
            <span className="uno-card__corner">+2</span>
            <span className="uno-card__center">+2</span>
            <span className="uno-card__label">Green Draw Two</span>
          </span>
          <span className="uno-card uno-card--blue uno-card--md uno-preview-card uno-preview-card--4">
            <span className="uno-card__corner">⇄</span>
            <span className="uno-card__center">⇄</span>
            <span className="uno-card__label">Blue Reverse</span>
          </span>
        </div>
        <div className="uno-preview-frame__note">
          <span className="eyebrow">
            <span className="eyebrow__line" /> Standard 108-card deck
          </span>
          <p>Wild colors, stacking, jump-in and must-call-UNO — set the house rules at your table.</p>
        </div>
      </div>
    </div>
  );
}

export default function Uno() {
  const storedView = useRoomStore((s) => s.view);
  const view = storedView?.room.gameType === "uno" ? storedView : null;
  const [params] = useSearchParams();
  const location = useLocation();
  const navState = location.state as { joinName?: string } | null;
  const initialJoinCode = params.get("code") ?? "";
  const initialJoinName = navState?.joinName ?? "";
  useAutoJoinFromHub(initialJoinCode, initialJoinName);

  const uno = view?.uno ?? null;
  const live = !!view && !!uno && uno.phase !== "WAITING" && uno.roundNumber > 0;
  const room = view?.room ?? null;

  if (live && view) {
    return (
      <>
        <main className="club-shell live-play uno-page" data-testid="uno-page">
          <SiteHeader />
          <div className="live-stage">
            {view.room.pause ? <PausedTableNotice room={view.room} /> : <UnoTable />}
          </div>
          <div data-testid="uno-side-panel">
            <SideDrawer title="Table talk" />
          </div>
        </main>
        <StatusOverlays />
      </>
    );
  }

  return (
    <>
      <main className="club-shell uno-page" data-testid="uno-page">
        <SiteHeader />

        <section className="entry-section uno-entry" id="top" data-testid="uno-landing">
          <div className="entry-copy">
            <div className="eyebrow" data-testid="landing-eyebrow">
              <span className="eyebrow__line" /> {room ? "Your table is open" : "Private parlour · UNO"}{" "}
              <span className="eyebrow__line" />
            </div>
            <h1 data-testid="landing-headline">
              {room ? (
                <>
                  The cards are{" "}
                  <br />
                  {" "}<em>waiting to be dealt.</em>
                </>
              ) : (
                <>
                  A lively table{" "}
                  <br />
                  {" "}<em>for wild colors.</em>
                </>
              )}
            </h1>
            <p className="entry-copy__lede" data-testid="landing-description">
              {room
                ? "Adjust the charter, gather your players and let the house dealer shuffle the 108-card deck."
                : "The standard deck, dealt by the house. Stacking, jump-in and must-call-UNO are all set at the table — no accounts, just a nickname."}
            </p>
            <div className="entry-actions" data-testid="landing-actions">
              <a
                className="club-action club-action--primary"
                href="#uno-room-charter"
                data-testid="landing-create-room-btn"
              >
                <span>
                  <span className="club-action__kicker">
                    {room ? "Your table is open" : "Open a private table"}
                  </span>
                  <strong>{room ? "Return to room settings" : "Create UNO table"}</strong>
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
              <span>Private rooms · Play for points only · No accounts required</span>
            </div>
          </div>

          <UnoHeroArt code={room?.code} />
        </section>

        <section className="design-specimen-grid uno-lobby-grid" id="uno-room-charter" data-testid="uno-charter-section">
          <UnoCharter />
          <div className="console-column" data-testid="uno-side-panel">
            {room ? (
              <ParlorLog />
            ) : (
              <div className="ui-panel ui-panel--dark uno-rules-card">
                <div className="eyebrow">
                  <span className="eyebrow__line" /> House rules at a glance
                </div>
                <h2>
                  Quiet hands,
                  <br />
                  <em>loud colors.</em>
                </h2>
                <ul className="uno-rules-list">
                  <li>
                    <span>Deck</span>
                    <strong>108 cards · four colors · wilds</strong>
                  </li>
                  <li>
                    <span>Hand</span>
                    <strong>7 cards · first to empty wins</strong>
                  </li>
                  <li>
                    <span>Turn clock</span>
                    <strong>Configurable 15–60 seconds</strong>
                  </li>
                  <li>
                    <span>Must call UNO</span>
                    <strong>On by default · 3s challenge window</strong>
                  </li>
                  <li>
                    <span>Stacking &amp; jump-in</span>
                    <strong>Off by default · host can enable</strong>
                  </li>
                  <li>
                    <span>Matches</span>
                    <strong>Single round or play to points</strong>
                  </li>
                </ul>
                <p className="uno-rules-card__note">
                  The house dealer reshuffles the discard pile whenever the draw pile runs dry, and
                  every play is validated on the server.
                </p>
              </div>
            )}
          </div>
        </section>

        <SiteFooter />
      </main>
      <StatusOverlays />
    </>
  );
}
