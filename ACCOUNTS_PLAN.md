# Optional User Accounts — Plan (post‑staging)

*No code is included in this file. It is a design record only. The private staging release (Steps 1–7) remains unchanged.*

## Goals & Constraints
- Guests play exactly as before; no nickname‑based identity required.
- Google sign‑in only (OAuth 2.0 via Cloudflare Access). No email‑password, no other social providers.
- Stable user ID survives reconnect, browser restart, and Cloudflare session renewal.
- "My history" page: per‑user summary of game, date, result, per‑game totals.
- Per‑game scoring (play chips/points only, no money wording):
  * Poker / Teen Patti: net chips won/lost.
  * UNO / Callbreak: round points.
  * Rummy: games won/lost.
- Each user sees only their own history. Row‑Level Security (RLS) on PostgreSQL.
- Account and data deletion self‑serve; delete only user‑specific rows.
- Minimal data collected: `google_id`, `email`, `display_name`. No phone, no address, no IP storage beyond Cloudflare.
- No hidden cards, deck order, or chat text in history.

## Schema & Migration (additive, idempotent)
1. `ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id TEXT UNIQUE;`
2. `ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT UNIQUE;`
3. `ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name TEXT;`
4. Create `user_game_history` table (one row per completed game session) with columns:
   - `id BIGSERIAL PRIMARY KEY`
   - `user_id UUID REFERENCES users(id) ON DELETE CASCADE`
   - `game_type TEXT CHECK (game_type IN ('poker','uno','rummy','teenpatti','callbreak'))`
   - `session_date TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - `poker_net_chips INTEGER` (null for non‑poker games)
   - `uno_callbreak_points INTEGER` (null for non‑uno/callbreak games)
   - `rummy_wins INTEGER DEFAULT 0`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
5. Indexes on `user_id`, `session_date DESC`.
6. RLS policy: `SELECT ON user_game_history USING (auth.uid() = user_id)`.

## Google Sign‑In Flow
1. User clicks "Sign in with Google" → Cloudflare redirects to Google consent screen.
2. User selects account → Cloudflare receives verified JWT + ID token (`sub`, `email`, `name`).
3. Server middleware validates Cloudflare‑signed JWT, extracts `googleId`/`email`.
4. Upsert `users` row: `INSERT … ON CONFLICT (google_id) DO UPDATE SET email=EXCLUDED.email, display_name=EXCLUDED.display_name, created_at=NOW()`.
5. Return `user_id` to client; attach to `socket.data.userId` for Socket.IO reconnect.
6. Signed‑in join may auto‑populate seat name from `display_name` (optional override).

## Seat‑to‑User Linking & Reconnect
- **Guest join**: `room_players.user_id = NULL`; behavior identical to today.
- **Signed‑in join**: `room_players.user_id = <UUID>`; seat name from `display_name` (or overridden).
- **Reconnect**: Socket.IO resumes; if `socket.data.userId` exists, same seat is re‑bound.
- **Offline > 60 s**: Grace period expires; on return, signed‑in player can re‑join and resume seat.

## Net Chips / Score Calculation (per game, after hand completes)
- **Poker / Teen Patti**: `poker_net_chips = endingStack - startingStack` (positive = won, negative = lost).
- **UNO**: `uno_callbreak_points = roundResult` (positive if user won, negative if lost).
- **Callbreak**: `uno_callbreak_points = net trick points` (user's total trick points − bidding penalty).
- **Rummy**: `rummy_wins = 1` if user won the game, else `0`; aggregate games won/lost derived by counting rows.

## Security & Privacy Tests (to be added later)
- Auth isolation: user A cannot see user B's history rows.
- Guest privacy: unauthenticated requests to `/api/user/history` denied.
- Data deletion: `DELETE FROM users` and `DELETE FROM user_game_history` where `user_id = X` only; other tables untouched.
- No hidden cards: history rows contain only `game_type`, `session_date`, result columns.
- Google OAuth flow: malformed JWT → 401; valid token → 200 with user data.
- RLS policies enforce per‑user row visibility.

## PostgreSQL Hosting Cost Estimate
- **Supabase Free tier**: $0 (up to 500MB DB, 10K rows/month) — sufficient for a handful of tester users.
- **Supabase Pro**: ~$25/mo — unlimited DB size, 10GB file storage, higher connection limits.
- **Self‑hosted Render Postgres**: $15–$30/mo for a `db.flex` instance — you manage backups/PITR yourself.
- Recommendation: start with Supabase Free; upgrade to Pro if MAU exceeds free quotas.

## Privacy Policy (draft additions)
- **Data we collect**: Google profile data (`name`, `email`, `google_id`) voluntarily provided during sign‑in. Game‑history data (game type, date, result) stored per user. Guest nicknames are not linked to the authenticated user unless the user chooses to associate them.
- **How we use data**: To identify the user across sessions, serve their "My history" page, and compute per‑game totals. No advertising profiling.
- **Data retention**: Game‑history rows retained for the life of the account. Account deletion permanently removes the user's rows in `user_game_history`. Anonymous guest data is not deleted (part of staging logs).
- **Data deletion request**: User clicks "Delete my account" in the UI; server triggers `DELETE FROM users WHERE google_id = <id>` and `DELETE FROM user_game_history WHERE user_id = <id>`. Confirmation email recommended.
- **Third‑party services**: Google OAuth via Cloudflare Access. No other analytics or tracking pixels.
- **Children**: Service not intended for children under 13.

## Terms of Service (draft additions)
- **Play‑money only**: All games use play chips/points with no cash value or real‑money prize. No gambling.
- **Account eligibility**: Open to invited testers who sign in with Google. Minimal age requirement (e.g., 13+).
- **User conduct**: No cheating, no sharing of account credentials, no automated scraping.
- **Account termination**: Cloudflare Access policy removal or server‑side deletion terminates the account; all user‑specific data is purged as per Privacy Policy.
- **Limitation of liability**: Provider makes no warranty of continuous availability; user data export available on request.
- **Amendments**: Privacy/Terms may be updated; users will be notified via the app.

## Next Steps (approval‑gated)
1. Approve this plan.
2. Create Supabase project / confirm Google OAuth credentials (new `.env.staging.accounts`, gitignored).
3. Implement auth‑stub Express middleware, migration script, minimal client UI hooks ("Sign in with Google", "My history" page).
4. Review Privacy/Terms drafts and RLS policies; sign‑off.
5. Run `npm run test:release` to verify existing suites still pass.
6. Deploy auth‑stub to existing Render + Cloudflare staging environment **behind a feature flag**; do not enable for existing guests until approved.

*This file contains **no executable code**, **no secrets**, and **no file system changes** beyond its creation. It is a design record for future phases after the private staging release is live and verified.*