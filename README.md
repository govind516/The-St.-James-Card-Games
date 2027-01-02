# The St. James Card Room

A server-authoritative, real-time card room built on the recovered "old money"
St. James visual shell. Play chips and points only — no accounts, no real money.

Games:

- **Poker** — private no-limit Texas Hold'em.
- **UNO** — standard 108-card deck, fully server-authoritative, with configurable
  stacking, jump-in, must-call-UNO penalties and play-to-points matches.
- **Rummy** — Basic seven-card or Indian 13-card play, with private hands, draw/discard turns, meld validation, and host-controlled round starts.
- **Teen Patti** — three-card Indian poker with blind/seen betting, show, and host-configurable boot and betting rules. After a full chaal cycle a seen player can request a side-show by paying 2× the stake into the pot; the defender accepts (compare hands, challenger loses ties) or refuses (stake stays, turn passes), with pending requests and clocks surviving refresh, reconnect and restart. Timeout or leaving by the defender counts as a refusal.
- **Callbreak** — four-player, five-round trick-taking with bidding, spades as trump, and server-enforced follow-suit.

## Workspace layout

```
shared/   Pure TypeScript domain: cards, CSPRNG Fisher–Yates shuffle, hand evaluator,
          explicit poker hand FSM + PokerEngine, UNO deck/settings/FSM + UnoEngine,
          Rummy, Teen Patti and Callbreak engines,
          generic GameEngine contract, personalized views, socket protocol types.
          Imported by BOTH client and server.
server/   Express + Socket.IO + game-agnostic RoomService (codes, seats, host controls,
          turn clocks, reconnect grace, chat, audit), per-game adapters registered by
          per-game adapters for Poker, UNO, Rummy, Teen Patti and Callbreak, Redis + PostgreSQL adapters with in-memory
          fallback, append-only JSONL audit log, replay + simulation CLIs, Jest suites.
client/   React 19 + Vite + recovered compiled CSS + Zustand + Socket.IO.
          Routes: `/` Home Hub, five game routes, and draft `/terms`, `/privacy`,
          `/contact`, `/responsible-play`, `/house-rules` policy pages.
scripts/  Dev runner, client bundle check and Playwright browser regression checks.
```

## Quick start (no Docker required)

```bash
npm install
npm run dev          # server :4000 + client :5173 (Vite proxies /api and /socket.io)
```

Open http://localhost:5173 for the Home Hub. Pick Poker (`/poker`), UNO
(`/uno`), Rummy (`/rummy`), Teen Patti (`/teen-patti`), or Callbreak (`/callbreak`), take a nickname, open a table, share the six-character cipher, and the
host presses **Start / Deal** once at least two players are seated. Completed rounds stay settled until the host explicitly starts another, so the table has time to decide whether to continue. The Hub's
"Present your cipher" form looks up the room's game type and routes to the
matching table, auto-joining with the submitted nickname.

The policy pages are working drafts based on current app behavior. They contain
owner placeholders and are explicitly not legally reviewed; complete and review
them before public launch.

### Reverse proxy client IPs

Set `TRUSTED_PROXIES` to a comma-separated list of the IP addresses or CIDRs of
reverse proxies that connect directly to the server, for example
`TRUSTED_PROXIES=127.0.0.1,10.0.0.0/8`. The HTTP API and Socket.IO use this same
list to resolve client IPs for rate limits. The default is empty: forwarded
headers such as `X-Forwarded-For` are ignored unless the direct peer is trusted.
Only list infrastructure you control; do not trust arbitrary client networks.

### Browser origin allowlist and security headers

Set `CORS_ORIGIN` to a comma-separated list of exact browser origins, for
example `https://[YOUR DOMAIN]` (replace the placeholder before deployment).
Local development defaults to the two localhost Vite origins. Wildcard origins
are ignored. HTTP and Socket.IO use this allowlist. The server also sets a
Content Security Policy for same-origin scripts, local assets/fonts and the
configured socket origins, plus frame, MIME, referrer and permissions headers.

To inspect Jest for leaked handles, run `npm test -- --detectOpenHandles`.
The test command does not use `--forceExit`; a clean run should exit normally.

Without `DATABASE_URL` / `REDIS_URL` the server uses in-memory adapters and still
writes operational audit events to `logs/audit-YYYY-MM-DD.jsonl`. Files rotate
daily, the directory is restricted to owner access, and files older than
`AUDIT_LOG_RETENTION_DAYS` (default 30) are deleted at startup and during daily
cleanup. PostgreSQL audit rows use the same retention period. The operator can
set `AUDIT_LOG_RETENTION_DAYS` to another positive number of days.

Production-style single origin:

```bash
npm run build        # builds client/dist
npm start            # Express serves API + Socket.IO + client/dist on :4000
```

For the private staging deployment (Render + Cloudflare Access + Render Key
Value/Redis + Render Postgres), follow [`DEPLOY.md`](DEPLOY.md). Staging is
kept out of search engines (`X-Robots-Tag`, noindex meta tag and `robots.txt`
disallow); invited testers can use the short phone checklist in
[`TESTING.md`](TESTING.md). Never commit real connection strings or secrets.

## Optional real infrastructure

```bash
docker compose up -d
cp .env.example .env # then uncomment DATABASE_URL / REDIS_URL (or export them)
npm run dev
```

- **PostgreSQL** stores rooms (including `game_type`), room_players, hands,
  hand_actions and audit_log (`server/src/db/schema.ts`, created automatically on
  boot).
- **Redis** stores live room snapshots (`stj:room:<code>` with TTL; snapshot
  includes `gameType` and the authoritative per-game state), the room index set,
  per-room locks (SET NX PX + Lua compare-and-delete) and room pub/sub events for
  multi-instance broadcasts. Turn deadlines and reconnect grace are absolute
  timestamps in the snapshot, swept by whichever instance holds the room lock.
- If either service is configured but unreachable the server logs a warning and
  falls back to the in-memory adapter, so local dev never blocks on Docker.

## Server-authoritative rules

### Shared room layer

- Room codes are six-character alphanumeric codes, collision-checked; guests need
  only a nickname + code. Room state is keyed by `game_type` and every game-specific
  operation is delegated to the registered `GameEngine` adapter for that room.
- Settings are validated server-side before the first round; host-only changes are
  locked once a round has been dealt. Capacity can never be lowered below the
  seated player count. If the host leaves, the next connected seat becomes host; the
  room closes when the last seat leaves.
- Disconnects hold a seat for `RECONNECT_GRACE_MS` (default 60s). Reconnecting with
  the seat token restores the seat (and clears sitting-out); after expiry the
  server forfeits the player if a round is live, marks them sitting out and skips
  them until they return. Players joining mid-round wait as spectators and are
  seated automatically for the next round.
- Turn clocks and challenge windows are absolute server deadlines; expiry triggers
  the game adapter's automatic action.
- A completed hand/round moves the room to `waiting` with no scheduled next deal.
  Only the host can call `game:start` again, after players have had a chance to leave.
- Audit trail: events are tagged with `roomCode` and (when a round is known) the
  round id, appended to daily JSONL files and PostgreSQL when configured. Chat
  text is not logged. Poker `hand_start` events retain shuffled deck order only
  because `npm run replay` needs it to deterministically reconstruct a hand;
  this sensitive internal field is never included in a room view or public
  ledger. Files use owner-only permissions and expire after the configured
  retention period. Accepted/rejected actions, timeouts, forfeits and completed
  results remain available for that period.

### Poker (`holdem`)

- Shuffling is CSPRNG Fisher–Yates (`crypto.randomInt`); `Math.random` is never used.
- Hole cards are projected per viewer: each client receives only its own two cards
  (and revealed cards at showdown). The deck and full deal order never leave the server.
- The hand FSM is explicit: `WAITING → PREFLOP → FLOP → TURN → RIVER → SHOWDOWN → HAND_COMPLETE`.
  Illegal phase transitions are structurally impossible.
- Betting: fold / check / call / bet / raise / all-in. `amount` for bet/raise is the
  "raise-to" street total. The engine re-validates turn ownership, hand id, bounds,
  minimum-raise and short-all-in reopen rules, and logs every rejected attempt
  (`action_rejected` audit event with code + message) without mutating state.
- Side pots are built from distinct commitment levels (uneven stacks supported).
  Odd chips on a split pot go to the first winner clockwise left of the button.
- Turn clocks auto-check when nothing is owed and auto-fold otherwise.
- Busted players are auto re-bought to the room buy-in before the next hand when `autoRebuy` is on (the default), with a dealer announcement (`<name> re-buys for <buyIn>.`). With `autoRebuy` off they are skipped and must leave and rejoin to buy back in. Re-buys only apply to connected, active seats when a hand will actually be dealt.

### UNO (`uno`)

- Standard 108-card deck: four colours × (one 0, two each 1–9, two each Skip,
  Reverse, Draw Two) + four Wild + four Wild Draw Four. Shuffling uses the same
  CSPRNG Fisher–Yates primitive; client payloads never contain the deck order.
- Explicit FSM: `WAITING → DEALING → AWAITING_PLAY → AWAITING_WILD_COLOR →
  AWAITING_UNO_CHALLENGE → ROUND_COMPLETE` with only documented edges allowed.
- Defaults: stacking OFF, jump-in OFF, must-call-UNO ON with 2-card penalty and a
  3-second challenge window, 7-card hands, capacity 2–10, 30s turn clock,
  play-to-points OFF (single round wins the match). All are host-configurable
  before the first deal; points mode uses standard remaining-card scoring.
- Explicit turn direction, flipped by Reverse; 2-player Reverse returns the turn to
  the same player. Draw pile reshuffles from the discard pile minus its top card
  (same CSPRNG) when empty.
- Playing down to one card without calling UNO opens the challenge window; another
  player may challenge (penalty cards go to the offender) or the offender may call
  late; otherwise the window expires with no penalty. A turned-up Wild lets the
  first player choose the colour and then play.
- Inventory invariant (deck + discard + every hand = 108 distinct cards) is asserted
  after every server mutation and after every simulated step.
- Every action, rejection, timeout, forfeit and round completion is audited with
  room code + round id (`<code>-R0001`); completed rounds are written to the ledger.

## Tests, simulation and replay

```bash
npm test             # Jest: shared engines/UNO, RoomService, UNO room layer, Socket.IO, simulation
npm run scan:secrets         # scan working tree for secrets (findings never print values)
npm run scan:secrets:history # scan all local commits and git objects for secrets
npm run hooks:install        # once per clone: enable .githooks pre-commit/pre-push scanners
npm run sim -- --hands 2000 --seed 12345    # Poker bot-vs-bot simulation report
npm run sim:uno -- --rounds 2000 --seed 20261223  # UNO bot simulation (inventory/FSM/outcome checks)
npm run sim:teen -- --hands 2000 --seed 20261223 # Teen Patti chip/invariant simulation
npm run sim:callbreak -- --rounds 500 --seed 20261223 # Callbreak scoring/trick simulation
npm run typecheck    # tsc across shared + server tests + client
npm run test:client  # checks build output (run `npm run build` first)
npm run test:gameplay # Chromium drives a legal action in each of the five games
npm run test:release  # typecheck, all Jest tests, build, client checks, Rummy round matrix and cross-game browser gameplay
npm run test:rummy:round # Rummy declaration/result/ledger/next-round browser matrix
npm run replay -- --room=ABC234              # replay latest hand for a room from logs/
npm run replay -- --hand=ABC234-H0001        # replay a specific hand from logs/
```

The browser checks use Playwright Core. Install its browser builds once with
`npx playwright install chromium webkit`. The release checks (`test:release` and
`test:rummy:round`) need the local server started explicitly in test mode with
`NODE_ENV=test STJ_ENABLE_TEST_RUMMY_DEAL=1 npm run dev:server`; the fixture
event is not registered in production. The 16-case Rummy matrix paces itself
with a 45-second pause halfway through so its 48 guest joins and lookups stay
within the per-IP rate limits; it does not retry failed cases. The Rummy
interaction check can also be run with
`BROWSER=webkit PLAYERS=6 WIDTH=390 HEIGHT=844 npm run test:gameplay:rummy`.

The Poker simulation runs real `PokerEngine` hands with personas and asserts after
every action and hand: chip conservation, independent pot/winnings re-evaluation,
no state without a legal action, and deterministic replay from the shuffled deck
order + action log. The UNO simulation runs thousands of multi-seat rounds with
scripted bots that deliberately miss UNO calls, challenge, stack, jump in, take
timeouts and drain the draw pile to force reshuffles; it independently rechecks the
winner/points and every invariant after every mutation.

Teen Patti and Callbreak each have seeded simulation harnesses. Teen Patti checks
chip conservation and hand settlement. Callbreak checks trick winners, follow-suit
legality, per-round scoring and match score totals.

## Socket protocol (all client→server events use an ack)

`room:create`, `room:join`, `room:lookup`, `room:resume`, `room:sync`,
`room:updateSettings`, `room:kick`, `room:leave`, `room:chat`, `game:start`,
`game:action`.

Server→client: personalized `room:state` snapshots (to each socket; includes
`room.gameType`, `room`, `chat`, and the matching `poker`, `uno`, `rummy`, `teenPatti` or `callbreak` view), plus `room:kicked`,
`room:closed`, `room:replaced`. All acks are
`{ ok: true, data } | { ok: false, error: { code, message } }`.

HTTP: `GET /api/health`, `GET /api/lookup/:roomCode` (code → game type + status),
`GET /api/ledger/:roomCode` (public completed-round ledger), and
`GET /api/admin/stats` (read-only house totals for the `/admin` dashboard; only
when `ADMIN_TOKEN` is set, requires `Authorization: Bearer <ADMIN_TOKEN>`; the
visible-tab browser poll runs once a minute and live-table reads are cached for
15 seconds server-side).
Ledger rows carry the game type, round id/number, completed actions, winners,
and a game-specific result snapshot. Poker and Teen Patti keep chip pots and
payouts; UNO includes round points and match scores; Callbreak includes bids,
tricks and deal/match scores; Rummy records its declaring winner and variant
without adding a points system.

## Hub game artwork

All live Hub tiles use static engraved SVG artwork for consistent loading and
layout. The production client check verifies the five local plates for Poker,
UNO, Rummy, Teen Patti and Callbreak.

## Remaining follow-up

- Component-level client unit tests are not included; the release gameplay check
  exercises a real browser action in every game, and Jest covers the server flows.
