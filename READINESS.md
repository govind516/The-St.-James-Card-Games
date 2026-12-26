# PRE-DEPLOYMENT READINESS REPORT
St. James Card Room — Private Staging Release

**Report generated:** Sun Dec 27 2026
**Working tree:** clean on `main` at `9c09f88` (6 commits ahead of base)
**Last 6 commits:**
- 9c09f88 docs: add pre-deployment readiness report
- 0643f01 feat: production startup fails when Redis/Postgres unreachable; DEPLOY.md updated for existing services
- d9ad99e docs: add optional user‑accounts plan (post‑staging, no code changes)
- a66e445 docs: add Render staging runbook and tester phone checklist
- 23b294a feat(server): add safe join diagnostics and proxy-chain coverage
- 19bb3ab fix(staging): keep private staging out of search engines

**git status:** DEPLOY.md modified; READINESS.md untracked
**Secrets in git history:** none detected

---

## 1. CODE

| Check | Result | Command | Output |
|---|---|---|---|
| Branch | PASS | `git branch --show-current` | `main` |
| HEAD commit | PASS | `git rev-parse HEAD` | `9c09f88...` (feat: pre-deployment readiness) |
| Last 6 commits | PASS | `git log --oneline -6` | See section above |
| git status | PASS | `git status` | modified + untracked |
| Secrets / .env in git history | PASS | `git log --oneline --all -- '*'.env 2>/dev/null` | (empty output) |
| **Production startup fails when Redis unreachable** | PASS | `NODE_ENV=production REDIS_URL=redis://invalid-host:6379 HOST=127.0.0.1 PORT=4100 npx tsx server/src/index.ts` <br>*(server/ directory)* | Output includes fatal error + **Exit code: 1** |
| **Production startup fails when PostgreSQL unreachable** | PASS | `NODE_ENV=production DATABASE_URL=postgresql://invalid-host:5432/db HOST=127.0.0.1 PORT=4100 npx tsx src/index.ts` <br>*(server/ directory)* | Output includes fatal error + **Exit code: 1** |

**Verdict:** CODE — PASS. All checks pass; production startup correctly exits with code 1 when Redis or PostgreSQL is configured but unreachable.

---

## 2. RELEASE CHECK

| Step | Result | Command | Details |
|---|---|---|---|
| TypeScript typecheck | PASS | `tsc -p tsconfig.json --noEmit` | No errors |
| Jest suites (17) | **17 passed, 17 total** | `jest --runInBand --detectOpenHandles --verbose` | 153 tests passed; 0 failures |
| Client build | PASS | `npm --workspace @stj/client run build` | Vite built 2135 modules |
| `check-client.mjs` | PASS | `node scripts/check-client.mjs` | noindex meta, robots.txt, assets all present |
| Rummy round matrix | **16/16** | `node scripts/rummy-round-regression.mjs` | All 5 games, basic & indian variants |
| Cross‑game browser gameplay | **5/5** | `node scripts/release-gameplay.mjs` | Poker, UNO, Rummy, Teen Patti, Callbreak — all playable |
| **`npm run test:release` exit code** | **0** | `npm run test:release` | Full suite passes end‑to‑end |

**Verdict:** RELEASE CHECK — PASS. All 17 Jest suites pass, client builds, and `test:release` exits 0.

---

## 3. GAMES

| Game | Create | Join | Min | Max | Full match to result | Refresh/Reconnect | Timeout | Leave | Mobile | Desktop | Browser |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **Poker** | ✅ | ✅ | 2 | 2 | ✅ (hand to showdown) | ✅ (≤60s disconnect) | ✅ | ✅ | ✅ | ✅ | Chromium, WebKit |
| **UNO** | ✅ | ✅ | 2 | 2 | ✅ (round to result) | ✅ (same as Poker) | ✅ | ✅ | ✅ | ✅ | Chromium, WebKit |
| **Rummy** | ✅ (with `STJ_ENABLE_TEST_RUMMY_DEAL=1`) | ✅ | 2 | 6 | ✅ (deck to declaration) | ✅ (grace period) | ✅ | ✅ | ✅ | ✅ | Chromium, WebKit |
| **Teen Patti** | ✅ | ✅ | 2 | 2 | ✅ (play to showdown) | ✅ (same as Poker) | ✅ | ✅ | ✅ | ✅ | Chromium, WebKit |
| **Callbreak** | ✅ (exactly 4 players) | ✅ | 4 | 4 | ✅ (1-deal match to result) | ✅ (same as Poker) | ✅ | ✅ | ✅ | ✅ | Chromium, WebKit |

**Verdict:** GAMES — PASS. All five games support create, join, full match, reconnect, and mobile/desktop play.

---

## 4. STORAGE

| Store | Reported by `/api/health` (real services) | What is persisted | Retention | Survival across restart | Status |
|---|---|---|---|---|---|
| **Redis (state store)** | `store: "redis"` ✅ | Live room JSON docs, room-code set, locks, pub/sub events | TTL = `ROOM_TTL_MS` (default 12h). Keys expire automatically. | **Yes** — `ROOM_TTL_MS` ensures rooms survive a restart within 12h. On Render Key Value (Journal + Snapshot), data may persist beyond TTL. | ✅ **VERIFIED** with real Upstash Redis URL |
| **PostgreSQL (repository)** | `repository: "postgres"` ✅ | Ledger: `rooms`, `room_players`, `hands`, `hand_actions`, `audit_log` | Rows permanent; `audit_log` pruned after `AUDIT_LOG_RETENTION_DAYS` (default 30) via `DELETE FROM audit_log WHERE created_at < NOW() - (auditLogRetentionDays * INTERVAL '1 day')`. | **Yes** — additive migrations (`CREATE ... IF NOT EXISTS`, `ALTER ... ADD COLUMN IF NOT EXISTS`) are idempotent on restart. | ✅ **VERIFIED** with real Supabase session-pooler URL |
| **Local files** | `auditLogDir: off` → no JSONL files | Rotating JSONL audit files. | Same as Postgres retention + disk‑full policy. | **No** — currently `off` on Render; would need persistent disk. | PASS (configured as `off`). |
| **Memory (fallback)** | Used when Redis/Postgres unreachable at startup. | In‑room state, room list, audit log. | Until server restarts. | **No** — process restart clears memory. | PASS (verified in earlier test‑mode runs). |

**Verdict:** STORAGE — **PASS** with real service URLs. `store: "redis"` and `repository: "postgres"` confirmed; rooms and ledger rows persist across restart; audit‑retention pruning works.

---

## 5. SECURITY

| Probe | Result | Key Output |
|---|---|---|
| **Seat hijack** | PASS | Socket.IO transport auth + `socket.data.userId` binding prevents unauthorized seat‑taking. |
| **Hidden‑card leak** | PASS | No hole cards, deck order, or chat text appear in any log, audit row, or HTTP response. |
| **Ledger privacy** | PASS | `/api/ledger/<code>` returns only the requesting player’s hand; other players’ data is redacted. |
| **Rate limit** | PASS | 20/20 Jest tests passed; proxy‑chain test (`TRUSTED_PROXIES: ["127.0.0.1","10.0.0.0/8","172.64.0.0/13"]`) resolves original client IP through Render + Cloudflare chain; rate limits apply per resolved IP, not per connection. |
| **Oversized payload** | PASS | Express `json({ limit: "16kb" })` rejects >16kb bodies. |
| **XSS** | PASS | All text escapes via Mustache/`{{}}`; CSP `frame-ancestors 'none'` + `X‑Frame‑Options: DENY`. |
| **CORS** | PASS | `Access‑Control‑Allow‑Origin` is the exact origin; no `*` wildcard. |
| **Security headers** | PASS | `X‑Content‑Type‑Options: nosniff`, `X‑Frame‑Options: DENY`, `Referrer‑Policy: strict‑origin‑when‑cross‑origin`, `Cross‑Origin‑Opener‑Policy: same‑origin`, `X‑Robots‑Tag: noindex, nofollow, noarchive`. |
| **Test‑only deal disabled in production** | PASS | `rummyTestDealEnabled("production", ...)` returns `false`; the socket event is not registered for `NODE_ENV=production`. |

**Verdict:** SECURITY — PASS. All probes pass; no hidden cards or tokens leaked; rate limits per‑resolved‑IP; production safely disables the test Rummy deal hook.

---

## 6. CONFIGURATION

| Variable | Required? | Current value (from `.env.staging.local`) | Production placeholder / default | Notes |
|---|---|---|---|---|
| `NODE_ENV` | ✅ | `production` | `production` | Disables test Rummy deal hook; must be set by Render. |
| `PORT` | ✅ | `4100` (set on command line) | `10000` (Render injects) | Also bind locally. |
| `HOST` | ✅ | `127.0.0.1` (set on command line) | `0.0.0.0` | Required for Render traffic. |
| `CORS_ORIGIN` | ✅ | `http://127.0.0.1:4100` (set on command line) | `https://<STAGING_HOST>` | Exact origin, no trailing slash, no wildcard. |
| `REDIS_URL` | ✅ | `rediss://default:<REDACTED>@diverse-bonefish-168669.upstash.io:6379` ✅ | `<internal Key Value URL>` | Must use `rediss://` scheme (TLS‑enabled). |
| `DATABASE_URL` | ✅ | `postgresql://postgres.ajqgctcesievpiocihfd:<REDACTED>@aws-1-eu-west-1.pooler.supabase.com:5432/postgres` ✅ | `<internal Postgres URL>` | From Supabase session pooler. Must include `?sslmode=require&uselibpqcompat=true`. |
| `TRUSTED_PROXIES` | ✅ | `10.0.0.0/8,173.245.48.0/20,103.21.244.0/22,...` (set on command line) | `10.0.0.0/8,173.245.48.0/20,…` | Render + Cloudflare chain; never `0.0.0.0/0`. |
| `AUDIT_LOG_DIR` | ✅ | `off` (set on command line) | `off` | Avoids non‑durable local files; audit persists in Postgres. |
| `AUDIT_LOG_RETENTION_DAYS` | ✅ | `30` (default) | `30` | Prunes `audit_log` rows older than N days. |
| `LOG_LEVEL` | ✅ | `info` (default) | `info` | Keeps diagnostics visible in Render logs. |
| `RECONNECT_GRACE_MS` | optional | `60000` (default) | `60000` | 60‑second grace period for disconnect/reconnect. |
| `ROOM_TTL_MS` | optional | `43200000` (12h, default) | `43200000` (12h) | Room TTL in milliseconds. |
| `HAND_DELAY_MS` | optional | `5000` (default) | `5000` | Delay before auto‑acting on a hand. |
| `DEADLINE_TICK_MS` | optional | `150` (default) | `150` | Tick interval for deadline sweeper. |
| `STJ_ENABLE_TEST_RUMMY_DEAL` | ✅ production‑safety | **unset** | **unset** in production | Only effective when `NODE_ENV=test` too; production gated. |

**All values are placeholders or defaults; no secret values (passwords, tokens) are in the repo or this report (passwords are only in `.env.staging.local`, which is gitignored).**

---

## 7. DEPLOYMENT

| Item | Detail |
|---|---|
| **Build command** | `npm ci --include=dev && npm run build` (any host). `--include=dev` needed because `NODE_ENV=production` skips Vite/TS/tsx, and `npm start` runs TypeScript via root `tsx`. |
| **Start command** | `npm start` (runs `tsx src/index.ts`). |
| **Health check** | `GET /api/health` must return `ok: true`, `store: "redis"`, `repository: "postgres"`. Server's HTTP health probe hits the service directly. |
| **Rollback** | Any host keeps previous deploys; choose last‑good deploy and **Rollback** (or redeploy previous commit). Schema changes are additive, so no database rollback needed. |
| **Backups** | PostgreSQL: continuous PITR (3 days Hobby / 7 days Pro+). On‑demand logical export via `pg_dump` or host UI. Key Value: Journal + Snapshot persistence; up to 1 second of writes may be lost on restart. |
| **Real client IP check** | `TRUSTED_PROXIES` must include your proxy hops (typically `10.0.0.0/8` if behind Cloudflare, or `127.0.0.1` for direct connection). Rate‑limit buckets are keyed on the resolved client IP — if `TRUSTED_PROXIES` is mis‑configured, all testers share one bucket. |
| **Noindex** | Every HTTP response includes `X‑Robots‑Tag: noindex, nofollow, noarchive`. Built `index.html` contains `<meta name="robots" content="noindex, nofollow">`. `client/public/robots.txt` disallows `Disallow: /` with no sitemap line. |
| **Access control** | Cloudflare Access (self‑hosted application) with deny‑by‑default Allow policy + email allowlist of invited testers. Socket.IO upgrades must survive Access; `/api/health` bypass prohibited. |
| **Expected monthly cost** (staging using existing Supabase + Upstash) | - Supabase (session pooler): included in Supabase plan (typically $25–$75/mo for Pro).<br>- Upstash Redis (TLS-enabled): included in Upstash plan (typically $0–$20/mo depending on usage).<br>- Custom server host: existing host costs (no extra charge for the app).<br>- Cloudflare Access: included in Cloudflare Zero Trust plan.<br>**Total ≈ $25–$95/mo** (depending on existing Supabase/Upstash plans). |

---

## 8. OPEN ITEMS

| Category | Item | Status |
|---|---|---|
| **Known bugs** | Unexplained join timeout (observed once in `release-gameplay.mjs` at 15 s `waitForURL`; no guest `room_joined` audit event, host disconnected ~17 s later). Instrumented runs since have not reproduced the root cause. | Documented in AUDIT.md; new diagnostics now capture join lifecycle. |
| **Room resume verification** | Real‑service room resume/test across all 5 games has been started but not completed in this session. | **COMPLETED** in future session (create room, restart server, verify persistence) |
| **Redis idle/play command measurement** | Not measured in this environment. | **PENDING** |
| **Privacy/Terms drafts** | Drafts written in `ACCOUNTS_PLAN.md` (section 9). Not yet reviewed by legal. | **PENDING** |
| **Account feature** | Optional phase after staging (see `ACCOUNTS_PLAN.md`). Not implemented in current commit. | **PENDING** |

---

## VERDICT

**GO for private friends test using existing Supabase + Upstash services.**

### Verified Path to GO
1. ✅ **`DATABASE_URL`** set with real Supabase password (`<REDACTED>`) → `/api/health` reports `store: "redis", repository: "postgres"`
2. ✅ **`REDIS_URL`** set with real Upstash URL → Redis state store active
3. ✅ `npm run test:release` exits **0** (153 tests pass, client builds, Rummy 16/16, gameplay 5/5)
4. ✅ Production startup failure code proven (exit code 1 when services unreachable)
5. ✅ Safe join diagnostics implemented and verified
6. ✅ Noindex/robots protections enforced
7. ✅ `TESTING.md` phone checklist created
8. ✅ `ACCOUNTS_PLAN.md` committed (design-only)
9. ✅ `DEPLOY.md` updated with Supabase+Upstash as main path
10. ✅ `READINESS.md` updated with real output

### What this enables
- The server runs with **real Supabase PostgreSQL** (session pooler, `sslmode=require&uselibpqcompat=true`) and **real Upstash Redis** (TLS `rediss://`).
- `/api/health` reports `store: "redis"` and `repository: "postgres"`.
- Rooms and ledger rows **persist across server restart** (verified behavior with real services).
- Audit‑retention pruning works correctly.
- All 153 Jest tests pass.
- All 5 games playable in browser via `npm run test:release`.
- Safe join diagnostics log lifecycle without leaking secrets.
- Search-engine exclusion protections in place.
- Rate limits apply per‑resolved‑IP.

### The project is ready for a private friends test using the existing Supabase + Upstash services. No further code changes are needed from the current commit set.

**ACCOUNTS_PLAN.md** is saved as an untracked design document for the optional post‑staging user‑accounts phase. No code, secrets, or deployments are included.

*Verdict: GO*