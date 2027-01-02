import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Clock3, ShieldCheck, Users } from "lucide-react";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";

type SuitChar = "♠" | "♥" | "♦" | "♣";

interface RuleProps {
  no: string;
  title: string;
  children: ReactNode;
}

function Rule({ no, title, children }: RuleProps) {
  return (
    <div className="rule">
      <span className="rule__no">{no}</span>
      <div>
        <h3>{title}</h3>
        <p>{children}</p>
      </div>
    </div>
  );
}

function HouseCard({ items, label }: { items: Array<[string, string]>; label: string }) {
  return (
    <div className="house-card" aria-label={label}>
      {items.map(([term, value]) => (
        <div className="house-card__cell" key={term}>
          <span>{term}</span>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  );
}

function TinyCard({ rank, suit }: { rank: string; suit: SuitChar }) {
  const red = suit === "♥" || suit === "♦";
  return (
    <span className={`tiny-card${red ? " tiny-card--red" : ""}`} aria-label={`${rank} of ${suit}`}>
      <b>{rank}</b>
      <i>{suit}</i>
    </span>
  );
}

interface RankTier {
  no: string;
  name: string;
  cards: Array<[string, SuitChar]>;
  blurb: string;
}

/** Ten-tier ranking chart, strongest first (Royal Flush → High Card). */
const POKER_RANKS: RankTier[] = [
  { no: "01", name: "Royal Flush", cards: [["A", "♠"], ["K", "♠"], ["Q", "♠"], ["J", "♠"], ["10", "♠"]], blurb: "Ace-high straight flush in one suit — the unbeatable hand." },
  { no: "02", name: "Straight Flush", cards: [["9", "♥"], ["8", "♥"], ["7", "♥"], ["6", "♥"], ["5", "♥"]], blurb: "Five consecutive cards of the same suit. The wheel (A-2-3-4-5) is the lowest straight flush." },
  { no: "03", name: "Four of a Kind", cards: [["Q", "♣"], ["Q", "♦"], ["Q", "♥"], ["Q", "♠"], ["7", "♣"]], blurb: "Four cards of one rank, plus the highest available kicker." },
  { no: "04", name: "Full House", cards: [["K", "♠"], ["K", "♦"], ["K", "♣"], ["4", "♥"], ["4", "♠"]], blurb: "Three of one rank and a pair of another. Compare the trips first, then the pair." },
  { no: "05", name: "Flush", cards: [["A", "♦"], ["J", "♦"], ["8", "♦"], ["5", "♦"], ["2", "♦"]], blurb: "Five cards of the same suit, not consecutive. Compare card by card from the top." },
  { no: "06", name: "Straight", cards: [["10", "♣"], ["9", "♦"], ["8", "♠"], ["7", "♥"], ["6", "♣"]], blurb: "Five consecutive cards of mixed suits. A-2-3-4-5 (the wheel) is the lowest straight; A-K-Q-J-10 is the highest." },
  { no: "07", name: "Three of a Kind", cards: [["8", "♠"], ["8", "♥"], ["8", "♦"], ["K", "♣"], ["2", "♠"]], blurb: "Three cards of one rank, plus two kickers in descending order." },
  { no: "08", name: "Two Pair", cards: [["J", "♠"], ["J", "♥"], ["5", "♦"], ["5", "♣"], ["A", "♠"]], blurb: "Two pairs, plus one kicker. Higher pair first, then lower pair, then kicker." },
  { no: "09", name: "One Pair", cards: [["10", "♠"], ["10", "♦"], ["A", "♣"], ["7", "♥"], ["4", "♠"]], blurb: "Two cards of one rank, plus three kickers in descending order." },
  { no: "10", name: "High Card", cards: [["A", "♠"], ["Q", "♦"], ["9", "♣"], ["6", "♥"], ["3", "♠"]], blurb: "No pair, no straight, no flush. Compare the highest card, then the next, and so on." },
];

function PokerRankChart() {
  return (
    <div className="rank-chart" data-testid="poker-rank-chart">
      <div className="rank-chart__head">
        <div>
          <span className="rank-chart__kicker">The hand book</span>
          <h3>
            Ten hands, <em>strongest to weakest.</em>
          </h3>
        </div>
        <span className="rank-chart__note">Five cards make a hand · suits never break a tie</span>
      </div>
      <ol className="rank-list">
        {POKER_RANKS.map((tier) => (
          <li className="rank-row" key={tier.name}>
            <span className="rank-row__no">{tier.no}</span>
            <div className="rank-row__cards">
              {tier.cards.map(([rank, suit], i) => (
                <TinyCard key={`${rank}${suit}${i}`} rank={rank} suit={suit} />
              ))}
            </div>
            <div className="rank-row__copy">
              <h4>{tier.name}</h4>
              <p>{tier.blurb}</p>
            </div>
          </li>
        ))}
      </ol>
      <p className="rank-chart__foot">
        Ties are broken by the cards that follow the named combination — the kickers. If the best five cards are
        identical, the pot is split. An odd chip goes to the first winner clockwise left of the button.
      </p>
    </div>
  );
}

const TOC = [
  { id: "poker", label: "Poker", no: "01" },
  { id: "teen-patti", label: "Teen Patti", no: "02" },
  { id: "uno", label: "UNO", no: "03" },
  { id: "rummy", label: "Rummy", no: "04" },
  { id: "callbreak", label: "Callbreak", no: "05" },
];

export default function HouseRules() {
  return (
    <>
      <main className="club-shell rules-page" data-testid="house-rules-page">
        <SiteHeader />

        <div className="rules-wrap">
          <section className="rules-hero">
            <div className="eyebrow eyebrow--plain rules-hero__eyebrow">
              <span className="eyebrow__line" /> The house rule book · Volume III <span className="eyebrow__line" />
            </div>
            <h1>
              House <em>rules.</em>
            </h1>
            <p className="rules-hero__lede">
              Every table at the St. James runs on the same three promises: play money only, an honest deal, and no
              accounts — just a nickname. Below is how each of the five games is played and how disputes are settled.
            </p>
            <div className="rules-hero__meta">
              <span>
                <b>Applies to all five games</b>
              </span>
              <i />
              <span>Last revised · December 2026</span>
              <i />
              <span>Est. 1894 · London</span>
            </div>
          </section>

          <div className="rules-book">
            <aside className="rules-toc" aria-label="In this book">
              <span className="rules-toc__label">In this book</span>
              {TOC.map((item) => (
                <a href={`#${item.id}`} key={item.id}>
                  {item.label} <span>{item.no}</span>
                </a>
              ))}
              <div className="rules-toc__rule" />
              <a href="#charter">
                The play-money charter <span>·</span>
              </a>
              <a href="#etiquette">
                Fair play &amp; etiquette <span>·</span>
              </a>
              <div className="rules-toc__note">
                <strong>In the room</strong>
                <p>Every turn runs on a visible clock, and the table log records each move for everyone to see.</p>
              </div>
              <a className="rules-toc__back" href="/#games">
                Back to the games floor
              </a>
            </aside>

            <div className="rules-content">
              {/* ============================================================ POKER */}
              <section id="poker" className="rules-game">
                <div className="game-head">
                  <div>
                    <div className="eyebrow eyebrow--left">Game 01 · The card room</div>
                    <h2>Poker</h2>
                  </div>
                  <span className="game-head__plate">2–9 players · No-limit Texas Hold&apos;em</span>
                </div>
                <p className="game-lede">
                  Private no-limit Texas Hold&apos;em. Two hole cards, five community cards and four rounds of betting —
                  the best five-card hand takes the pot, or the last player standing does.
                </p>

                <div className="rules-columns">
                  <div className="rules-list">
                    <Rule no="01" title="The button and the blinds.">
                      The dealer button moves one seat clockwise after every hand. The player left of the button posts
                      the <b>small blind</b>; the next player posts the <b>big blind</b>. Heads-up, the button posts the
                      small blind and acts first before the flop, and last after it. Default blinds are 10 / 20 with a
                      500 play-chip buy-in; the host may choose 10 / 20, 25 / 50, 50 / 100 or 100 / 200.
                    </Rule>
                    <Rule no="02" title="The deal.">
                      Each player receives <b>two hole cards face down</b>. Three community cards — the <b>flop</b> — are
                      turned up together, followed by the <b>turn</b> and then the <b>river</b>, one card each. A fresh
                      betting round follows every street. The deck never leaves the server: you only ever see your own
                      hole cards, plus whatever the showdown reveals.
                    </Rule>
                    <Rule no="03" title="How to bet.">
                      Action passes clockwise. <b>Check</b> when nothing is owed; <b>call</b> to match the current bet;{" "}
                      <b>bet</b> or <b>raise</b> to put in more; or <b>fold</b> and give up the hand. Going{" "}
                      <b>all-in</b> commits every chip you have left. A bet or raise is stated as the total you are
                      raising <em>to</em>, not the amount you add.
                    </Rule>
                    <Rule no="04" title="Sizing a raise.">
                      The minimum opening bet is the big blind. A raise must be at least as large as the previous bet
                      or raise in that round — the <b>last full raise size</b>. A short all-in that is smaller than a
                      full raise does not reopen the betting for players who have already acted.
                    </Rule>
                    <Rule no="05" title="All-in and side pots.">
                      When players are all-in for different amounts, the chips are split into <b>side pots</b> built
                      from each distinct commitment level. A player can win only the portion of the pot they matched.
                      Uncalled chips are returned. Default hands are capped at the room&apos;s play-chip stacks, so
                      there is never any debt.
                    </Rule>
                    <Rule no="06" title="The showdown.">
                      After the river, remaining players reveal their cards. The best <b>five cards out of seven</b>{" "}
                      wins. If everyone else folds before the river, the last player standing takes the pot without
                      showing. Equal hands split the pot.
                    </Rule>
                    <Rule no="07" title="The clock.">
                      Every turn runs on a visible clock (30 seconds by default; the host may set 5–120). When it
                      expires the server <b>auto-checks</b> if nothing is owed, and <b>auto-folds</b> otherwise. A
                      player who reaches 0 chips is <b>auto re-bought</b> to the room buy-in before the next hand when
                      Auto re-buy is on (the default), and the re-buy is announced at the table. With Auto re-buy off
                      they are skipped and&nbsp;must leave and rejoin to buy back in. Leaving the table folds your
                      hand.
                    </Rule>
                  </div>

                  <HouseCard
                    label="Poker house card"
                    items={[
                      ["Hole cards", "2"],
                      ["Community", "5"],
                      ["Streets", "4"],
                      ["Blinds", "10/20"],
                      ["Buy-in", "500"],
                    ]}
                  />

                  <PokerRankChart />

                  <div className="side-note">
                    <h3>
                      Reading the board, <em>quickly.</em>
                    </h3>
                    <p>
                      Build your five-card hand from <b>any combination</b> of your two hole cards and the five
                      community cards — use both, one, or neither. When two players share the same named hand, compare
                      the kickers in descending order. A flush is ranked by its five cards from the top down, and a
                      full house by its trips first, then its pair. Suits never break a tie.
                    </p>
                  </div>
                </div>
              </section>

              {/* ============================================================ TEEN PATTI */}
              <section id="teen-patti" className="rules-game">
                <div className="game-head">
                  <div>
                    <div className="eyebrow eyebrow--left">Game 02 · Three cards</div>
                    <h2>Teen Patti</h2>
                  </div>
                  <span className="game-head__plate">2–6 players · 3 cards each</span>
                </div>
                <p className="game-lede">
                  Three cards, a boot in the pot and bold chaals. Teen Patti rewards nerve as much as the hand — play
                  blind, pay to see, and know when to pack.
                </p>

                <div className="rules-columns">
                  <div className="rules-list">
                    <Rule no="01" title="The boot and the deal.">
                      Every player posts the <b>boot</b> into the pot and is dealt <b>three cards face down</b> from a
                      52-card deck. The boot is also the opening blind stake: 10 by default, with 5, 10, 20 or 50
                      available to the host. A stack that cannot cover the boot is topped up to the room buy-in
                      (500 by default). The deal passes clockwise after every hand.
                    </Rule>
                    <Rule no="02" title="Blind or seen.">
                      You start <b>blind</b>, playing without looking at your cards. Pay one blind stake to <b>see</b>{" "}
                      your cards. Once seen, every chaal costs <b>double the blind stake</b>. A blind player pays the
                      current stake to chaal.
                    </Rule>
                    <Rule no="03" title="Chaal.">
                      <b>Chaal</b> matches the current stake and keeps you in the hand. The first player to act must
                      chaal to stay in; betting then passes clockwise. The blind stake doubles with each raise.
                    </Rule>
                    <Rule no="04" title="Raise.">
                      A seen player may <b>raise</b> to double the blind stake, up to the room&apos;s <b>chaal limit</b>{" "}
                      (80, 160, 320 or 640). A raise costs twice the new stake — a seen chaal at the higher level. Each
                      hand allows at most <b>three raises</b>, and the Raise button is available once you have seen
                      your cards.
                    </Rule>
                    <Rule no="05" title="Pack.">
                      <b>Packing</b> folds your hand. Your chips already committed stay in the pot, your cards leave
                      the hand, and play continues with the players who remain. A hand is also packed for you if your
                      turn clock runs out.
                    </Rule>
                    <Rule no="06" title="Show.">
                      When exactly <b>two active players</b> remain, a seen player may call <b>Show</b>, paying double
                      the stake into the pot. Both hands are revealed and the higher hand takes the pot. Show is a
                      showdown, so equal hands <b>split the pot</b>, and an odd chip goes to the first winner
                      clockwise left of the dealer.
                    </Rule>
                    <Rule no="07" title="Side-show.">
                      After a full round of paid chaals, a seen player may call a <b>side-show</b> against the previous
                      active seen player. The challenger pays <b>twice the stake</b> into the pot at once; the defender
                      gets a fresh clock to <b>accept</b> or <b>refuse</b>. Acceptance compares hands privately: the
                      loser packs and the hand plays on. The <b>challenger loses ties</b>. A refusal, a timeout or the
                      defender leaving leaves the challenger&apos;s stake in the pot and passes the turn to the next
                      active player after the challenger.
                    </Rule>
                    <Rule no="08" title="The clock.">
                      Every turn has a visible clock (30 seconds by default; the host may set 15, 30, 45 or 60). A
                      time-out <b>auto-packs</b> the acting player — except on a pending side-show, where it counts as
                      the defender&apos;s <b>refusal</b>. Leaving the table packs your hand too.
                    </Rule>
                  </div>

                  <HouseCard
                    label="Teen Patti house card"
                    items={[
                      ["Boot", "10"],
                      ["Blind stake", "10"],
                      ["Chaal limit", "160"],
                      ["Raises a hand", "3"],
                      ["Side-show stake", "2×"],
                    ]}
                  />

                  <div className="rank-strip" aria-label="Teen Patti hand ranking, strongest first">
                    <span className="rank-strip__label">Hands, strongest first</span>
                    <ol>
                      <li><b>01</b> Trail <small>three of a kind</small></li>
                      <li><b>02</b> Pure sequence <small>three straight, one suit</small></li>
                      <li><b>03</b> Sequence <small>three straight, mixed suits</small></li>
                      <li><b>04</b> Colour <small>three of one suit</small></li>
                      <li><b>05</b> Pair <small>two of a kind</small></li>
                      <li><b>06</b> High card <small>compare the top card</small></li>
                    </ol>
                    <p>
                      A-2-3 is the lowest sequence and Q-K-A the highest. Equal hands at a showdown split the pot; in a
                      side-show, the defender wins ties.
                    </p>
                  </div>

                  <div className="side-note">
                    <h3>
                      Side-shows, <em>settled in the open.</em>
                    </h3>
                    <p>
                      After a full cycle of paid chaals, a seen player may challenge another seen player to a{" "}
                      <b>side-show</b>. The challenger pays twice the stake into the pot; the defender{" "}
                      <b>accepts</b> and the two hands are compared — the lower hand packs — or <b>refuses</b> and
                      play goes on. The challenger&apos;s stake stays in the pot either way, and the defender wins
                      ties.
                    </p>
                  </div>
                </div>
              </section>

              {/* ============================================================ UNO */}
              <section id="uno" className="rules-game">
                <div className="game-head">
                  <div>
                    <div className="eyebrow eyebrow--left">Game 03 · The colour game</div>
                    <h2>UNO</h2>
                  </div>
                  <span className="game-head__plate">2–10 players · 7 cards each · 108-card deck</span>
                </div>
                <p className="game-lede">
                  The standard 108-card deck, dealt seven at a time. Match colour or number, shed your cards, and call
                  UNO on your last one. Single-round by default, or a play-to-points match up to 500.
                </p>

                <div className="rules-columns">
                  <div className="rules-list">
                    <Rule no="01" title="The deck.">
                      Four colours — red, yellow, green and blue. Each colour has one <b>0</b>, two each of <b>1–9</b>,
                      and two each of <b>Skip</b>, <b>Reverse</b> and <b>Draw Two</b>. On top of that sit four{" "}
                      <b>Wild</b> cards and four <b>Wild Draw Four</b> cards: 108 in all.
                    </Rule>
                    <Rule no="02" title="Setting up.">
                      Every player is dealt <b>seven cards</b>. One card is turned face up to start the discard pile;
                      if it is a Wild, the first player chooses the colour before playing. If the draw pile runs dry,
                      the discard pile (minus its top card) is shuffled to make a new one.
                    </Rule>
                    <Rule no="03" title="On your turn.">
                      Play a card that matches the <b>colour</b>, the <b>number or symbol</b>, or a Wild. Or draw one
                      card from the pile: if it can be played you may play it, otherwise the turn ends. You must draw
                      before you can pass. A card that matches nothing stays in your hand.
                    </Rule>
                    <Rule no="04" title="Action cards.">
                      <b>Skip</b> misses the next player&apos;s turn. <b>Reverse</b> flips the direction of play; with
                      two players it acts as a Skip. <b>Draw Two</b> makes the next player draw two and lose their
                      turn. <b>Wild</b> lets you choose the colour. <b>Wild Draw Four</b> lets you choose the colour
                      and makes the next player draw four — the house enforces that you hold no card of the current
                      colour when you play it.
                    </Rule>
                    <Rule no="05" title="Calling UNO.">
                      With <b>must-call-UNO</b> on (the default), you must call UNO when you are about to play down to
                      one card. If you forget, another player may challenge within the challenge window (3 seconds by
                      default) and you draw the penalty — <b>2 cards</b> by default. A late call during the window
                      closes it with no penalty.
                    </Rule>
                    <Rule no="06" title="House options.">
                      The host can switch on <b>stacking</b> — Draw Two on Draw Two, or Wild Draw Four on Wild Draw
                      Four, passing the growing total on — and <b>jump-in</b>, which lets you play an identical card out
                      of turn. With stacking, a +4 can also be answered with a +4. The host also sets the turn clock:
                      15, 30, 45 or 60 seconds, 30 by default.
                    </Rule>
                    <Rule no="07" title="Winning and points.">
                      The first player to play their last card wins the round. In a <b>play-to-points</b> match, the
                      winner scores the value of every card left in opponents&apos; hands and the first to the target
                      (default 500) takes the match. Otherwise a single round wins.
                    </Rule>
                    <Rule no="08" title="When the clock runs out.">
                      If your turn clock expires, the server draws for you if you have not drawn, then discards the
                      highest-value legal card in your hand. Leaving or forfeiting removes you from the round; if only
                      one player remains, that player wins.
                    </Rule>
                  </div>

                  <HouseCard
                    label="UNO house card"
                    items={[
                      ["Cards", "108"],
                      ["Hand", "7"],
                      ["Penalty", "2"],
                      ["Challenge", "3s"],
                      ["Target", "500"],
                    ]}
                  />

                  <div className="score-table" aria-label="UNO card values">
                    <div className="score-table__head">
                      <span>Card value at scoring</span>
                      <b>Points</b>
                    </div>
                    <div><span>Number cards</span><b>Face value (0–9)</b></div>
                    <div><span>Skip · Reverse · Draw Two</span><b>20 each</b></div>
                    <div><span>Wild · Wild Draw Four</span><b>50 each</b></div>
                  </div>

                  <div className="side-note">
                    <h3>
                      The quiet rule, <em>written down.</em>
                    </h3>
                    <p>
                      Stacking and jump-in are <b>off by default</b>. When stacking is on, the player facing a +2 or
                      +4 may answer with the same card type (or with a +4 against a +4) and pass a larger total on;
                      if they cannot, they draw the whole stack and miss the turn. When jump-in is on, you may go out
                      of turn with a card that is <b>identical</b> to the top card — same colour, same symbol, same
                      number. Wilds never qualify. Play then continues from you.
                    </p>
                  </div>
                </div>
              </section>

              {/* ============================================================ RUMMY */}
              <section id="rummy" className="rules-game">
                <div className="game-head">
                  <div>
                    <div className="eyebrow eyebrow--left">Game 04 · The meld game</div>
                    <h2>Rummy</h2>
                  </div>
                  <span className="game-head__plate">2–6 players · Jokerless · 7 or 13 cards</span>
                </div>
                <p className="game-lede">
                  Two ways to play, both jokerless. <b>Basic</b> deals seven cards and asks for any valid melds;{" "}
                  <b>Indian</b> deals thirteen and asks for two sequences, one of them pure. Draw, discard, and declare
                  your whole hand.
                </p>

                <div className="rules-columns">
                  <div className="rules-list">
                    <Rule no="01" title="The deck and the deal.">
                      Two standard 52-card packs are mixed together, <b>with no jokers</b>. The host picks{" "}
                      <b>Basic</b> (7 cards) or <b>Indian</b> (13 cards). One card is turned up to start the discard
                      pile; the rest is the draw pile.
                    </Rule>
                    <Rule no="02" title="Sequences and sets.">
                      A <b>sequence</b> (run) is three or more consecutive cards in the same suit — 5-6-7 of hearts.{" "}
                      <b>A-2-3</b> counts as a valid low run; Q-K-A and A-2-3 are the only places an ace may be used,
                      and it cannot wrap. A <b>set</b> is three or four cards of the same rank in different suits.
                      Because there are no jokers, every sequence is pure.
                    </Rule>
                    <Rule no="03" title="Your turn: draw, then discard.">
                      Start by <b>drawing</b> one card from the face-down pile or taking the top card of the discard
                      pile. Then <b>discard</b> one card face up. A card you took from the discard pile must be
                      melded — it cannot be thrown straight back that turn. Play then passes clockwise.
                    </Rule>
                    <Rule no="04" title="Declaring in Basic.">
                      With seven cards, you may <b>declare</b> on your turn after drawing if all seven cards split
                      into valid sequences and sets. For example: 4-5-6-7 of spades as a run, plus three nines of
                      mixed suits as a set. Every card must belong to a meld of at least three; if one is left over,
                      the declaration fails. The player who declares first wins the round.
                    </Rule>
                    <Rule no="05" title="Declaring in Indian.">
                      With thirteen cards, you may declare on your turn after drawing if all thirteen cards split
                      into valid melds <b>and</b> include at least <b>two sequences</b>, at least one of which is pure.
                      A declaration is checked by the server: an invalid claim does not win and play continues.
                    </Rule>
                    <Rule no="06" title="The clock.">
                      The turn clock is 45 seconds by default (the host may set 15–60). A time-out draws from the
                      deck if you have not drawn, then discards your highest card. Leaving or forfeiting folds your
                      hand; if only one player remains, that player wins.
                    </Rule>
                    <Rule no="07" title="No points, just the round.">
                      Rummy at the St. James is played for the <b>round win</b> — there is no points settlement. The
                      first valid declaration wins; every other hand simply loses that round. Cards are
                      play-money counters only.
                    </Rule>
                  </div>

                  <HouseCard
                    label="Rummy house card"
                    items={[
                      ["Decks", "2"],
                      ["Basic hand", "7"],
                      ["Indian hand", "13"],
                      ["Sequences", "2+"],
                      ["Turn clock", "45s"],
                    ]}
                  />

                  <div className="score-table" aria-label="Rummy declaration checklist">
                    <div className="score-table__head">
                      <span>Declaration checklist</span>
                      <b>Basic / Indian</b>
                    </div>
                    <div><span>Every card in a meld</span><b>7 cards / 13 cards</b></div>
                    <div><span>Melds of 3+</span><b>sets or runs</b></div>
                    <div><span>Sequences required</span><b>none / 2, one pure</b></div>
                    <div><span>Jokers</span><b>none — all runs are pure</b></div>
                  </div>

                  <div className="side-note">
                    <h3>
                      A clean declaration, <em>read aloud.</em>
                    </h3>
                    <p>
                      In Indian Rummy, thirteen cards might split as <b>5-6-7-8 of clubs</b> (pure sequence),{" "}
                      <b>2-3-4 of hearts</b> (second sequence), <b>Q-Q-Q</b> (set) and <b>8-8-8</b> (set) — every card
                      accounted for. In Basic Rummy, seven cards could be a run of four plus a set of three. If even
                      one card is left over, the declaration is invalid.
                    </p>
                  </div>
                </div>
              </section>

              {/* ============================================================ CALLBREAK */}
              <section id="callbreak" className="rules-game">
                <div className="game-head">
                  <div>
                    <div className="eyebrow eyebrow--left">Game 05 · The trick game</div>
                    <h2>Callbreak</h2>
                  </div>
                  <span className="game-head__plate">Exactly 4 players · 13 cards · 5 deals</span>
                </div>
                <p className="game-lede">
                  A four-seat trick-taking game. Bid how many tricks you will take, follow suit if you can, and let
                  spades rule as permanent trump. Meet your call and score it; miss it and pay the penalty.
                </p>

                <div className="rules-columns">
                  <div className="rules-list">
                    <Rule no="01" title="Four seats, thirteen cards.">
                      Callbreak is strictly a <b>four-player</b> game. Every deal each player receives{" "}
                      <b>thirteen cards</b> from a standard 52-card deck. A match is <b>five deals</b> by default, and
                      the highest cumulative score takes it.
                    </Rule>
                    <Rule no="02" title="The call.">
                      Starting left of the dealer and going clockwise, each player bids — <b>calls</b> — a number of
                      tricks from <b>1 to 13</b>. The call is a promise, not a limit: you score every trick you take
                      above it, but only at a tenth of a point each.
                    </Rule>
                    <Rule no="03" title="Following suit.">
                      The player left of the dealer leads the first trick. Everyone must <b>follow the led suit if
                      they hold it</b>; a player with none of that suit may play any card, including a spade. Spades
                      are <b>trump</b> on every trick of every deal.
                    </Rule>
                    <Rule no="04" title="Winning the trick.">
                      The highest <b>spade</b> played wins the trick. If no spade was played, the highest card of the
                      <b> led suit</b> wins. The winner of a trick leads the next one. There is no forced trump — you
                      may trump or not as you choose.
                    </Rule>
                    <Rule no="05" title="Scoring a deal.">
                      Make your call and you score <b>your bid plus 0.1 for every overtrick</b> — a bid of 3 with 5
                      tricks scores 3.2. Miss it and you score <b>minus your bid</b>, whatever you actually took. So a
                      failed call of 4 is −4, even with 3 tricks in hand.
                    </Rule>
                    <Rule no="06" title="Winning the match.">
                      Scores are added up deal by deal. The player with the highest total after the last deal wins.
                      If the host sets a different number of deals, the same scoring applies for every deal played.
                    </Rule>
                    <Rule no="07" title="The clock.">
                      The turn clock is 30 seconds by default. A timed-out bid is recorded as a call of <b>1</b>; a
                      timed-out play auto-plays your <b>lowest legal card</b>. If a player leaves, or their reconnect
                      grace expires, the current deal is voided — no score is recorded for anyone — and the next deal
                      is dealt once four players are seated again.
                    </Rule>
                  </div>

                  <HouseCard
                    label="Callbreak house card"
                    items={[
                      ["Players", "4"],
                      ["Hand", "13"],
                      ["Deals", "5"],
                      ["Trump", "Spades"],
                      ["Turn clock", "30s"],
                    ]}
                  />

                  <div className="score-table" aria-label="Callbreak scoring table">
                    <div className="score-table__head">
                      <span>Scoring a deal</span>
                      <b>Score</b>
                    </div>
                    <div><span>Call met — 3 tricks on a call of 3</span><b>+3.0</b></div>
                    <div><span>Call met with overtricks — 5 tricks on a call of 3</span><b>+3.2</b></div>
                    <div><span>Call missed — 3 tricks on a call of 4</span><b>−4.0</b></div>
                    <div><span>Call missed — 0 tricks on a call of 2</span><b>−2.0</b></div>
                  </div>

                  <div className="side-note">
                    <h3>
                      A tenth of a point, <em>and why it matters.</em>
                    </h3>
                    <p>
                      Overtricks are worth only <b>0.1</b> each, so a greedy call is a real gamble. Missing a call
                      costs the full bid; making it pays the bid plus a tenth per extra trick. With five deals, one
                      failed call can be chased down — but the player who calls accurately usually wins.
                    </p>
                  </div>
                </div>
              </section>

              {/* ============================================================ CHARTER */}
              <section className="rules-charter" id="charter">
                <div className="eyebrow eyebrow--left">The play-money charter</div>
                <h2>
                  Three promises, <em>at every table.</em>
                </h2>
                <div className="rules-charter__grid">
                  <div className="promise">
                    <span className="promise__icon">
                      <ShieldCheck size={20} />
                    </span>
                    <div>
                      <h3>No purchase, ever.</h3>
                      <p>Chips are play money. They cannot be bought, sold, cashed out or exchanged for anything of value.</p>
                    </div>
                  </div>
                  <div className="promise">
                    <span className="promise__icon">
                      <Users size={20} />
                    </span>
                    <div>
                      <h3>No accounts, just a nickname.</h3>
                      <p>A table needs a name, not an email address. Close the tab and your seat is released.</p>
                    </div>
                  </div>
                  <div className="promise">
                    <span className="promise__icon">
                      <Clock3 size={20} />
                    </span>
                    <div>
                      <h3>A deal you can follow.</h3>
                      <p>Every turn runs on a visible clock. Timed-out turns follow the house rules, and the log records every move.</p>
                    </div>
                  </div>
                </div>
              </section>

              <section className="rules-etiquette" id="etiquette">
                <div className="eyebrow eyebrow--left">Fair play &amp; etiquette</div>
                <h2>
                  The table code, <em>in plain words.</em>
                </h2>
                <div className="rules-etiquette__grid">
                  <div>
                    <h3>One device, one seat.</h3>
                    <p>
                      Play your own hand only. Sharing a peeking screen, colluding across seats or playing for someone else
                      is a breach of the table code, and hosts may remove a guest from their room.
                    </p>
                  </div>
                  <div>
                    <h3>The server is the dealer.</h3>
                    <p>
                      Shuffles use a cryptographically secure random generator, every action is checked against the room
                      rules, and no client ever holds the deck. A rejected move costs nothing; a clock that expires follows
                      the rules written above.
                    </p>
                  </div>
                  <div>
                    <h3>The table log is the record.</h3>
                    <p>
                      Every move, timeout and result is written to the room log. If two players disagree about a hand,
                      settle it from the log — the house dealer, not the loudest voice, has the final word.
                    </p>
                  </div>
                  <div>
                    <h3>Keep it civil.</h3>
                    <p>
                      Banter is part of the parlour; abuse is not. Table chat is limited in length, shown to everyone
                      at the table and recorded alongside the hand. Repeated harassment is grounds for the host to
                      close the table.
                    </p>
                  </div>
                </div>
                <p className="rules-etiquette__links">
                  <Link to="/responsible-play">Responsible play</Link>
                  <span>·</span>
                  <Link to="/terms">Terms</Link>
                  <span>·</span>
                  <Link to="/privacy">Privacy</Link>
                  <span>·</span>
                  <Link to="/contact">Contact the house</Link>
                </p>
              </section>
            </div>
          </div>
        </div>

        <SiteFooter />
      </main>
    </>
  );
}
