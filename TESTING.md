# Phone Testing Checklist — Private Staging

This is a short checklist for invited testers on real phones. Staging is
play-money only: no purchases, no cash value, no real-money prizes. Please use
only the link and sign-in email you were invited with, and do not share the
staging URL publicly.

## Before you start

- [ ] Open the staging link in **Safari on iPhone** or **Chrome on Android**.
- [ ] Sign in with your invited email and the one-time code from Cloudflare
      Access. Never forward that code or a login link.
- [ ] Use a nickname you are comfortable sharing with the test group.
- [ ] Test once on Wi-Fi and at least once on mobile data (4G/5G).
- [ ] Keep the phone unlocked for the first run; test locking/switching apps
      separately in the reconnect check.

## 1. Join and create rooms

- [ ] On the Home Hub, enter a nickname and a six-character room code, then
      submit. You should land on the correct game table.
- [ ] On one phone, open a game page and create a room. Confirm the room code
      is easy to read and copy.
- [ ] On a second phone (or browser), join that code. Both devices should show
      the same lobby and player list.
- [ ] Try a wrong/unknown code: you should see a clear error, not a blank
      screen or endless spinner.
- [ ] Host starts the game; every joined phone should show the live table.

## 2. Each game (play at least one round / hand)

### Poker (2+ players)
- [ ] Host starts a hand; two private hole cards appear only on your own phone.
- [ ] Check/Call/Bet/Fold controls respond to taps; turn timer counts down.
- [ ] Play a hand to the result screen; chips/pot update and play-money notice
      is visible.

### UNO (2+ players)
- [ ] Play a card or draw; if a wild card asks for a colour, the colour picker
      works.
- [ ] Call UNO when you are down to one card; an opponent can challenge.
- [ ] Finish a round and confirm the result shows and the next round can start.

### Rummy (2+ players)
- [ ] Draw from the deck/discard pile, then select a card and discard it.
- [ ] Try declaring a valid hand; confirm the result and ledger/score area
      update. Invalid declarations should show a clear message.
- [ ] Start and play the next round if offered.

### Teen Patti (2+ players)
- [ ] Use See, Chaal, Pack and Show; controls work with one thumb.
- [ ] With three players, complete a full round of chaals as a seen player, then
      request a side-show: confirm 2× the current stake leaves your stack and
      enters the pot, and the defender gets a fresh turn clock.
- [ ] As defender, confirm only Accept side-show and Refuse are enabled; cards
      stay private until you accept. Accept compares hands and the challenger
      loses ties; refuse (or let the clock expire) keeps the stake in the pot,
      passes the turn to the next active player after the challenger, and does
      not pack the defender.
- [ ] With a request pending, refresh the defender's browser and reconnect;
      the request and timer should remain and only the defender can answer.
      Leaving as defender counts as a refusal; leaving as challenger cancels
      the request.
- [ ] Play a hand to a result (or pack and confirm the table continues).
- [ ] Confirm the pot/result uses play chips/points, not currency.

### Callbreak (exactly 4 players)
- [ ] Join with four phones/browsers (four players required).
- [ ] Place a bid, follow suit, and play a card; illegal cards are rejected or
      disabled.
- [ ] Play a 1-deal match to the final result screen; confirm the winner/score
      and ledger entry.

## 3. Phone layout and controls

- [ ] No sideways page scrolling or cut-off controls at your phone's normal
      portrait width; landscape is a bonus if you use it.
- [ ] Cards and buttons are tappable with a thumb; nothing important sits under
      the notch/home bar.
- [ ] Chat/parlor drawer opens and closes; sound toggle works and does not
      block play.
- [ ] Rotate, split-screen, or switch apps and return; the page remains usable.

## 4. Reconnect and refresh

- [ ] During a live turn, pull the phone offline (Airplane mode / disable data)
      for about 10–15 seconds, then restore it. You should reconnect to the
      same seat and hand within the 60-second disconnect grace period.
- [ ] While in a room, refresh the browser or close/reopen it. You should
      return to your seat; if Cloudflare Access asks you to sign in again,
      re-authenticate and check that you reconnect.
- [ ] Switch from Wi-Fi to mobile data mid-game. Expect a short reconnect
      banner, not a lost seat.
- [ ] Do not stay offline longer than about 60 seconds unless you are
      deliberately testing forfeit/seat loss; tell the host/other players if
      you do.

## 5. Bug reports

Send one message per bug to the staging coordinator with:

- [ ] Date/time with timezone (e.g. `27 Dec, 8:05 pm IST`).
- [ ] Phone model, OS version, and browser (e.g. iPhone 13, iOS 18, Safari).
- [ ] Network: Wi-Fi or mobile data.
- [ ] Game and room code (room code is fine to share with the coordinator).
- [ ] What you did, what you expected, and what actually happened.
- [ ] Screenshot or short screen recording if it helps.
- [ ] Whether reloading or reconnecting fixed it (and whether the same bug is
      reproducible).

**Never include:** your one-time login code, Cloudflare Access cookies, the
contents of localStorage, browser/storage dev-tool dumps, passwords, or
anything you would not want shared. If you suspect a card/seat privacy issue,
stop and report it privately to the coordinator without posting screenshots of
other players' hidden cards.
