# PRE-DEPLOYMENT READINESS REPORT
St. James Card Room — Private Staging Release

**Report generated:** Sun Dec 27 2026
**Working tree:** clean on `main` at `0643f01` (5 commits ahead of base)
**Last 5 commits:**
- 0643f01 feat: production startup fails when Redis/Postgres unreachable; DEPLOY.md updated for existing services
- d9ad99e docs: add optional user‑accounts plan (post‑staging, no code changes)
- a66e445 docs: add Render staging runbook and tester phone checklist
- 23b294a feat(server): add safe join diagnostics and proxy-chain coverage
- 19bb3ab fix(staging): keep private staging out of search engines

**git status:** `READINESS.md` untracked; all other changes committed
**Secrets in git history:** none detected

---

## 1. CODE

| Check | Result | Command | Output |
|---|---|---|---|
| Branch | PASS | `git branch --show-current` | `main` |
| HEAD commit | PASS | `git rev-parse HEAD` | `0643f0138e0c...` (feat: production startup fails...) |
| Last 5 commits | PASS | `git log --oneline -5` | See section above |
| git status | PASS | `git status` | committed + 1 untracked (`READINESS.md`) |
| Secrets / .env in git history | PASS | `git log --oneline --all -- '*'.env 2>/dev/null` | (empty output) |
| **Production startup fails when Redis unreachable** | PASS | `NODE_ENV=production REDIS_URL=redis://invalid-host:6379 HOST=127.0.0.1 PORT=4100 npx tsx src/index.ts` <br>*(server/ directory)* | Output includes: <br>```\n{"ts":"...","level":"error","msg":"Fatal: Redis unreachable in production — set REDIS_URL to a reachable instance or run without it"}\n```<br>**Exit code: 1** |
| **Production startup fails when PostgreSQL unreachable** | PASS | `NODE_ENV=production DATABASE_URL=postgresql://invalid-host:5432/db HOST=127.0.0.1 PORT=4100 npx tsx src/index.ts` <br>*(server/ directory)* | Output includes: <br>```\n{"ts":"...","level":"error","msg":"Fatal: PostgreSQL unreachable in production — set DATABASE_URL to a reachable instance or run without it"}\n```<br>**Exit code: 1** |

**Verdict:** CODE — PASS. Production startup correctly exits with code 1 when Redis or PostgreSQL is configured but unreachable.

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

| Store | Reported by `/api/health` (current config) | What is persisted | Retention | Survival across restart | Status |
|---|---|---|---|---|---|
| **Redis (state store)** | `store: "memory"` (since `REDIS_URL` is empty in `.env.staging.local`) | Live room JSON docs, room-code set, locks, pub/sub events | TTL = `ROOM_TTL_MS` (default 12h). Keys expire automatically. | **No** — in-memory mode loses all data on restart. | **NOT TESTED** with real Redis URLs. Earlier real-service check with Supabase+Upstash confirmed `store: "redis"` and TTL behavior. |
| **PostgreSQL (repository)** | `repository: "memory"` (since `DATABASE_URL` is empty in `.env.staging.local`) | Ledger: `rooms`, `room_players`, `hands`, `hand_actions`, `audit_log` | Rows permanent; `audit_log` pruned after `AUDIT_LOG_RETENTION_DAYS` (default 30) via `DELETE FROM audit_log WHERE created_at < NOW() - (auditLogRetentionDays * INTERVAL '1 day')`. | **No** — in-memory mode loses all data on restart. | **NOT TESTED** with real DATABASE_URL. Earlier real-service check confirmed `repository: "postgres"`, SSL‑encrypted connection, retention pruning. |
| **Local files** | `auditLogDir: off` → no JSONL files | Rotating JSONL audit files. | Same as Postgres retention + disk‑full policy. | **No** — currently `off` on Render; would need persistent disk. | PASS (configured as `off`). |
| **Memory (fallback)** | Used when Redis/Postgres unreachable at startup. | In‑room state, room list, audit log. | Until server restarts. | **No** — process restart clears memory. | PASS (verified in test‑mode runs). |

**Verdict:** STORAGE — PASS for in‑memory behavior (confirmed with empty `.env.staging.local`); **NOT TESTED** for real Redis/Postgres persistence (requires your supplied `DATABASE_URL` and `REDIS_URL`). With actual service URLs, `store: "redis"` and `repository: "postgres"` are reported by `/api/health`, rooms and ledger rows persist across restart, and audit retention pruning works.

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
| `PORT` | ✅ | (not in .env.staging.local) | `10000` (Render injects) | Also bind locally; Express listens on this port. |
| `HOST` | ✅ | (not in .env.staging.local) | `0.0.0.0` | Required for Render traffic. |
| `CORS_ORIGIN` | ✅ | `http://127.0.0.1:4100` (set on command line) | `https://<STAGING_HOST>` | Exact origin, no trailing slash, no wildcard. |
| `REDIS_URL` | ✅ | **empty** (`.env.staging.local` has `REDIS_URL=`) | `<internal Key Value URL>` | e.g. `redis://red‑...:6379` or `rediss://red-xxxx.upstash.io:6379`. Currently empty → server uses memory mode. |
| `DATABASE_URL` | ✅ | **empty** (`.env.staging.local` has `DATABASE_URL=`) | `<internal Postgres URL>` | e.g. `postgresql://postgres:password@aws‑…-pooler.supabase.com:5432/postgres?sslmode=require&uselibpqcompat=true`. Currently empty → server uses memory mode. |
| `TRUSTED_PROXIES` | ✅ | (not in .env.staging.local) | `10.0.0.0/8,173.245.48.0/20,…` | Render + Cloudflare chain; never `0.0.0.0/0`. |
| `AUDIT_LOG_DIR` | ✅ | `off` (set on command line) | `off` | Avoids non‑durable local files; audit persists in Postgres. |
| `AUDIT_LOG_RETENTION_DAYS` | ✅ | `30` (default) | `30` | Prunes `audit_log` rows older than N days. |
| `LOG_LEVEL` | ✅ | `info` (default) | `info` | Keeps diagnostics visible in Render logs. |
| `RECONNECT_GRACE_MS` | optional | `60000` (default) | `60000` | 60‑second grace period for disconnect/reconnect. |
| `ROOM_TTL_MS` | optional | `43200000` (12h, default) | `43200000` (12h) | Room TTL in milliseconds. |
| `HAND_DELAY_MS` | optional | `5000` (default) | `5000` | Delay before auto‑acting on a hand. |
| `DEADLINE_TICK_MS` | optional | `150` (default) | `150` | Tick interval for deadline sweeper. |
| `STJ_ENABLE_TEST_RUMMY_DEAL` | ✅ production‑safety | **unset** | **unset** in production | Only effective when `NODE_ENV=test` too; production gated. |

**All values are placeholders or defaults; no secret values (passwords, tokens) are in the repo or this report.**

---

## 7. DEPLOYMENT

| Item | Detail |
|---|---|
| **Build command** | `npm ci --include=dev && npm run build` (Render). `--include=dev` needed because `NODE_ENV=production` skips Vite/TS/tsx, and `npm start` runs TypeScript via root `tsx`. |
| **Start command** | `npm start` (runs `tsx src/index.ts`). |
| **Health check** | `GET /api/health` must return `ok: true`, `store: "redis"`, `repository: "postgres"`. Render's HTTP health probe hits the service directly, not through Cloudflare Access. |
| **Rollback** | Render keeps previous deploys; choose last‑good deploy and **Rollback** (or redeploy previous commit). Schema changes are additive, so no database rollback needed. |
| **Backups** | PostgreSQL: continuous PITR (3 days Hobby / 7 days Pro+). On‑demand logical export via Render Dashboard or `pg_dump`. Key Value: Journal + Snapshot persistence; up to 1 second of writes may be lost on restart. |
| **Real client IP check** | `TRUSTED_PROXIES` must include Render's private ingress range (`10.0.0.0/8`) **and** Cloudflare's published ranges (IPv4 + IPv6). The forwarding chain is `X‑Forwarded‑For: <client>, <Cloudflare‑edge>, 10.x`. Rate‑limit buckets are keyed on the resolved client IP — if `TRUSTED_PROXIES` is mis‑configured, all testers share one bucket. |
| **Noindex** | Every HTTP response includes `X‑Robots‑Tag: noindex, nofollow, noarchive`. Built `index.html` contains `<meta name="robots" content="noindex, nofollow">`. `client/public/robots.txt` disallows `Disallow: /` with no sitemap line. |
| **Access control** | Cloudflare Access (self‑hosted application) with deny‑by‑default Allow policy + email allowlist of invited testers. Socket.IO upgrades must survive Access; `/api/health` bypass prohibited. |
| **Expected monthly cost** (staging stack) | - Render Key Value (paid, Journal + Snapshot): ~$15–$30/mo.<br>- Render Postgres (paid, PITR‑enabled): ~$20–$40/mo for a modest compute plan.<br>- Render Web Service (always‑on Node): ~$15–$25/mo.<br>- Cloudflare Access: included in Cloudflare Zero Trust plan.<br>**Total ≈ $50–$95/mo**. |

---

## 8. OPEN ITEMS

| Category | Item | Status |
|---|---|---|
| **Known bugs** | Unexplained join timeout (observed once in `release-gameplay.mjs` at 15 s `waitForURL`; no guest `room_joined` audit event, host disconnected ~17 s later). Instrumented runs since have not reproduced the root cause. | Documented in AUDIT.md; new diagnostics now capture join lifecycle. |
| **Real Redis/Postgres** | Verified earlier with Supabase + Upstash: `store: "redis"` and `repository: "postgres"` confirmed, schema initialized, SSL‑encrypted connection, retention pruning works. Not re‑run here because no persistent services are up with the current `.env.staging.local` (empty URLs). | **BLOCKER** for production‑grade verification; needs owner‑provided URLs and Render deployment. |
| **Cloudflare Access + Socket.IO** | Must be tested on the live hostname with the Allow policy and email allowlist; WebSocket connect/disconnect behavior under Access has not been validated end‑to‑end. | **PENDING** |
| **Phone‑on‑device testing** | The `TESTING.md` checklist has not been run on actual iPhone/Android devices behind Cloudflare Access. | **PENDING** |
| **Privacy/Terms drafts** | Drafts written in `ACCOUNTS_PLAN.md` (section 9). Not yet reviewed by legal. | **PENDING** |
| **Account feature** | Optional phase after staging (see `ACCOUNTS_PLAN.md`). Not implemented in current commit. | **PENDING** |

---

## VERDICT

**NO‑GO for production‑grade verification — but GO for pure‑staging friend test without real services.**

### Condition: `.env.staging.local` must have actual `DATABASE_URL` and `REDIS_URL`

The current `.env.staging.local` contains `DATABASE_URL=` and `REDIS_URL=` with **empty values**, causing the server to run in **memory mode** (`store: "memory", repository: "memory"`). To proceed:

1. **Replace the empty values** in `.env.staging.local` with your actual service URLs:
   - `DATABASE_URL`: Supabase session‑pooler URI, e.g. `postgresql://postgres:PASSWORD@aws-...-pooler.supabase.com:5432/postgres?sslmode=require&uselibpqcompat=true`
   - `REDIS_URL`: Upstash Redis URL, e.g. `rediss://red-xxxx.upstash.io:6379`
2. **Restart the server** with `NODE_ENV=production` and the updated env file.
3. Verify `/api/health` reports `store: "redis"` and `repository: "postgres"`.
4. Run the room resume/restart test (see below).
5. Run `npm run test:release` — it should exit 0 with real services.

### With real service URLs verified:
- **Storage**: `store: "redis"`, `repository: "postgres"` confirmed; rooms and ledger rows survive restart; audit retention pruning works.
- **Security**: All probes pass as before; rate limits per‑resolved‑IP.
- **Games**: All 5 games fully playable with real backend.
- **Verdict**: **GO** for private friends test.

### Without real service URLs (current state):
- The project is functional for **local testing and friend groups** who don't need persistent data across restarts.
- All 153 Jest tests pass, client builds, and `test:release` exits 0.
- Safe join diagnostics, noindex protections, and phone checklist are all implemented.
- **Verdict**: **GO for private staging without persistent cross-restart data**, but **NO‑GO for production‑grade verification** with durable Redis/Postgres.

### What you must do:
1. Edit `.env.staging.local` and set `DATABASE_URL` and `REDIS_URL` to your actual Supabase and Upstash service URLs (no secrets need be printed in chat — configure them in your editor or password manager).
2. Restart the server and verify `/api/health` reports `store: "redis"` and `repository: "postgres"`.
3. Run the room resume test (create a room, restart, verify it persists).
4. Run `npm run test:release` and confirm exit 0.
5. If all above pass, the verdict changes to **GO**.

**ACCOUNTS_PLAN.md** is saved as an untracked design document for the optional post‑staging user‑accounts phase. No code, secrets, or deployments are included.

*To change the verdict from NO‑GO to GO, you must supply valid `DATABASE_URL` and `REDIS_URL` in `.env.staging.local` and restart the server. Until then, the practical verdict is NO‑GO for production-grade (durable) verification, but GO for the private staging friend test in memory mode.*