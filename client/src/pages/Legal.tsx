import { Link, useLocation } from "react-router-dom";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";

type Section = { title: string; body: string[] };
type Page = { title: string; intro: string; sections: Section[] };

const pages: Record<string, Page> = {
  "/terms": {
    title: "Terms of use",
    intro: "Draft terms for using The St. James Card Room.",
    sections: [
      { title: "Operator and eligibility", body: ["This service is operated by Govind Gupta. It is intended only for people who meet the minimum age of 18. The operator must confirm the age requirement and applicable locations before publishing these terms.", "By using a table, you agree to follow these terms and the House Rules. If you do not agree, leave the room and stop using the service."] },
      { title: "Play money only", body: ["Chips and points are game counters only. There is no purchase, cash value, prize, payout, transfer, or redemption. Do not use the service to wager money or anything of value."] },
      { title: "Rooms and player conduct", body: ["Rooms use a nickname and an invitation code. Hosts control table settings and when another round starts. Do not impersonate another player, interfere with the service, exploit a defect, harass people, or share content you do not have the right to share.", "Room codes are invitations rather than passwords. Share them only with people you intend to invite. The operator may restrict access or close a room when needed to protect players or the service."] },
      { title: "Availability and changes", body: ["The service is provided as a social play experience and may change, become unavailable, or lose room history. The operator must add a working support contact and any service commitments before publication.", "Governing law and dispute process: India (and other jurisdictions where friendly games without monetary wagering are permitted). These draft terms are not legally reviewed."] },
    ],
  },
  "/privacy": {
    title: "Privacy notice",
    intro: "Draft notice describing information the current app handles.",
    sections: [
      { title: "Information handled", body: ["The app asks for a nickname and handles room codes, seat and connection state, game actions, results, and messages sent to room chat. The server also receives connection metadata, including the network address used for rate limiting and operational logs.", "A room resume token and room code are stored in this browser's local storage so a player can choose to return to a saved table. Clearing or leaving the saved table removes that local pointer."] },
      { title: "Room history and visibility", body: ["Room chat is shared with participants in that room and chat text is not retained in operational audit logs. Completed round results are available from the public ledger endpoint to anyone who knows the room code. The ledger is designed to include public results and actions, not hidden hands or deck order.", "For replay and debugging, internal server audit records can include authoritative game snapshots. Poker hand-start records retain shuffled deck order because the replay tool requires it to reconstruct a hand; this internal field is not part of room views or the public ledger. The service can use in-memory storage, Redis, and PostgreSQL depending on deployment configuration. Live room data has a default 12-hour TTL when the configured store supports it. Daily audit files are owner-only and automatically deleted after 30 days by default; PostgreSQL audit rows use the same period. The operator can configure the period with AUDIT_LOG_RETENTION_DAYS and must confirm it before publication."] },
      { title: "Use and sharing", body: ["The service uses this information to operate rooms, reconnect players, apply rate limits, investigate faults, and record completed results. Hosting, database, and infrastructure providers may process data for the operator. No analytics SDK is currently wired into the client.", "For access, correction, deletion, or privacy questions, contact work.ggupta@gmail.com or write to The St. James Card Room, India. The operator must review applicable requirements and provide the process and response timelines before publication."] },
      { title: "Children and updates", body: ["The intended minimum age is 18. The operator must confirm the age rule and local requirements. Do not provide personal information in a nickname or room chat.", "Effective date: 2026-12-31. These draft privacy terms are not legally reviewed."] },
    ],
  },
  "/contact": {
    title: "Contact",
    intro: "Contact details are placeholders and must be completed by the operator.",
    sections: [
      { title: "Service operator", body: ["Name: Govind Gupta", "Email: work.ggupta@gmail.com", "Postal address: The St. James Card Room, India", "Support hours and expected response time: Mon–Fri 9:00–17:00, response within 24h."] },
      { title: "What to include", body: ["For a room issue, include the game, approximate time, and room code only if you are comfortable sharing it. Do not send a resume token, password, payment information, or another player's private details.", "Privacy and safety reports can be sent to work.ggupta@gmail.com. This draft contact page is not legally reviewed."] },
    ],
  },
  "/responsible-play": {
    title: "Responsible play",
    intro: "This is a free social card-game experience using play counters only.",
    sections: [
      { title: "No money or prizes", body: ["Play chips and points have no cash value. There is no purchase, cash-out, prize, transfer, or redemption. Do not stake money or anything of value on a game or side agreement."] },
      { title: "Keep play comfortable", body: ["Set a time limit, take breaks, and leave a room whenever you want. Hosts should agree on house rules before dealing and give players time to decide whether to continue; the next round does not start automatically.", "If play stops feeling enjoyable, step away and talk with someone you trust. This page is general guidance, not counselling or medical advice."] },
      { title: "Age and help", body: ["Minimum age: 18. The operator must confirm and publish the correct age rule before launch.", "For a service concern, contact work.ggupta@gmail.com. This draft responsible-play page is not legally reviewed."] },
    ],
  },
  "/house-rules": {
    title: "House rules",
    intro: "These describe the current app rules and table flow. Game counters are play chips or points only.",
    sections: [
      { title: "At every table", body: ["Use a nickname, invite code, and respectful conduct. The server enforces turns and game actions. Players may leave; a live-game leave can fold or forfeit the player's hand or round. The host chooses whether to deal again after a result.", "Play money only: no purchase, no cash value, not redeemable. Scores and chips cannot be exchanged for prizes or anything of value."] },
      { title: "Poker", body: ["Private no-limit Texas Hold'em uses two private cards per player and up to five community cards. Players may fold, check, call, bet, raise, or go all-in when legal. Side pots handle unequal all-ins; the best eligible hand wins each pot."] },
      { title: "UNO", body: ["The app uses a 108-card deck. House settings can enable stacking, jump-in, and must-call-UNO penalties, and can set a points target. The active settings shown at the table govern that room."] },
      { title: "Rummy — Jokerless house rules", body: ["No jokers or wild cards are used. Basic Rummy deals seven cards and accepts valid sets and runs. Indian Rummy deals thirteen cards and requires two sequences, including one pure sequence, with all cards arranged in valid groups to declare.", "A card taken from the discard pile must be kept for that turn; the player must discard a different card. This house variant has no points scoring or penalty settlement. A valid declaration ends the round; the host decides whether to start another."] },
      { title: "Teen Patti", body: ["Each player receives three cards and posts the configured boot. Players act blind or seen, with seen chaal costing more under the table rules. Show is available heads-up; the app also supports raises and side-show under its displayed conditions."] },
      { title: "Callbreak", body: ["Four players receive thirteen cards and bid tricks. Spades are permanent trump and players must follow the led suit when able. Deal and match scores follow the app's displayed scoring; the configured number of deals determines match length."] },
      { title: "Limits", body: ["The app's house rules can change. If a table's behavior differs from this summary, follow the current settings and in-game prompts, then report the discrepancy to work.ggupta@gmail.com. This draft is not legally reviewed."] },
    ],
  },
};

export default function Legal() {
  const { pathname } = useLocation();
  const page = pages[pathname] ?? pages["/terms"]!;
  return (
    <main className="club-shell legal-page" data-testid="legal-page">
      <SiteHeader />
      <article className="legal-content">
        <div className="eyebrow"><span className="eyebrow__line" /> The St. James · Draft policy</div>
        <h1>{page.title}</h1>
        <p className="legal-intro">{page.intro}</p>
        <div className="legal-draft" role="note">Draft for owner completion · Not legally reviewed</div>
        {page.sections.map((section) => (
          <section className="legal-section" key={section.title}>
            <h2>{section.title}</h2>
            {section.body.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
          </section>
        ))}
        <nav className="legal-nav" aria-label="Policies">
          <Link to="/terms">Terms</Link><Link to="/privacy">Privacy</Link><Link to="/contact">Contact</Link><Link to="/responsible-play">Responsible Play</Link><Link to="/house-rules">House Rules</Link>
        </nav>
      </article>
      <SiteFooter />
    </main>
  );
}
