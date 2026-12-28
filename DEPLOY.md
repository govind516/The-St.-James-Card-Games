# Private Staging Deployment — Render + Cloudflare Access

This runbook deploys the private friends-and-family staging release on **Render**
with **Cloudflare Access** in front. It uses Render Key Value (Redis-compatible)
for live room state and Render Postgres for ledger/audit persistence. The app is
served single-origin by Express + Socket.IO from the built React client.

Do not create accounts, spend money, push commits, or deploy without explicit
approval. Never put connection strings, tokens, or passwords in this repo, chat,
screenshots, or command output.

## Architecture

```
invited tester browser / phone
        │ HTTPS + WebSocket
        ▼
Cloudflare DNS (proxied) ──► Cloudflare Access (email allowlist, deny by default)
        │
        ▼
Render Web Service (one always-on instance)
  ├─ Express + Socket.IO + client/dist on PORT=10000
  ├─ Render Key Value (same region, internal URL, persistence on)
  └─ Render Postgres (same region, internal URL, paid backup/PITR plan)
```

Staging is deliberately excluded from search engines:

- Express sends `X-Robots-Tag: noindex, nofollow, noarchive` on every response.
- `client/index.html` includes `<meta name="robots" content="noindex, nofollow">`.
- `client/public/robots.txt` disallows all crawling (`Disallow: /`).

Remove all three only when the owner deliberately launches a public site.

## Prerequisites and decisions

- A Git repository connected to Render (the current checkout has no remote).
  Pushing code and connecting the repo need owner approval.
- A Render workspace and one region used by **all** resources so the
  internal private-network URLs work. Choose the region closest to testers
  (for example Singapore for India-based testers).
- A custom staging hostname on a domain whose DNS is managed by Cloudflare, for
  example `stj-staging.example.com`.
- A list of tester email addresses for the Cloudflare Access allow policy.
- **You may already have a Supabase PostgreSQL connection URI and an Upstash
  Redis URL.** If so, you can use those existing services instead of creating
  new Render resources. Set the `DATABASE_URL` and `REDIS_URL` environment
  variables in section 3 to the existing internal URLs (prefer internal URLs
  from the same workspace/region for private-network connectivity). If you
  create new Render resources, follow the subsections below.
- Render Key Value and Postgres plans, plus an always-on web instance, may be
  billable. Confirm current pricing and plan limits in the Render Dashboard
  before creating anything. Do not use Free Key Value/Postgres or a sleeping
  free web service for staging: free Key Value is non-persistent, free Postgres
  has no backup/recovery, and a sleeping web service drops live games.

## 1. Create Render Key Value (Redis) — or use existing

If you are using an existing Upstash Redis instance, skip this section and
set `REDIS_URL` in section 3 to your existing internal URL (e.g.
`rediss://red-xxxx.upstash.io:6379`). If you need to create a new Render Key
Value:

In the Render Dashboard: **New > Key Value**.

- Name: `<stj-staging-kv>`.
- Region: same region as the web service and Postgres.
- Plan: paid instance (persistence is not available on Free).
- Persistence mode: **Journal + Snapshot** (allows at most the last second of
  writes to be lost on a restart/failure).
- Maxmemory policy: **noeviction** so live rooms are not silently evicted.
  Rooms expire through `ROOM_TTL_MS` (default 12 hours).
- Leave external connections **disabled** unless you need them for the
  one-off local verification in section 6. If you enable them temporarily,
  restrict the source IP allowlist and remove it afterwards.
- After creation, open **Connect** and copy the **Internal URL**
  (`redis://...`). Store it only as the `REDIS_URL` environment variable in
  section 3. Treat it as a secret even when internal auth is off.

Optional hardening: require authentication for internal connections on the
Key Value instance, then use the authenticated internal URL.

## 2. Create Render Postgres — or use existing

If you are using an existing Supabase PostgreSQL instance (session pooler),
skip this section and set `DATABASE_URL` in section 3 to your existing internal
URL (e.g. `postgresql://postgres:password@aws-...-pooler.supabase.com:5432/postgres?sslmode=require&uselibpqcompat=true`).
If you need to create a new Render Postgres:

In the Render Dashboard: **New > Postgres**.

- Name: `<stj-staging-pg>`.
- Region: same region as the other resources.
- Plan: paid/current compute plan so point-in-time recovery (PITR) and logical
  backups exist. Recovery window is 3 days on a Hobby workspace and 7 days on
  Pro or higher.
- Leave external access disabled after setup (or allow only a temporary admin
  IP for the verification in section 6, then remove it).
- After creation, open **Info** and copy the **Internal Database URL**
  (`postgresql://...`). Store it only as the `DATABASE_URL` environment
  variable in section 3. The server creates tables and applies additive
  migrations automatically on boot (`server/src/db/schema.ts`).

## 3. Create the Render Web Service

In the Render Dashboard: **New > Web Service**, connect the repository and
branch to deploy.

- Name: `<stj-staging>` (this determines the `onrender.com` subdomain).
- Region: same as Key Value and Postgres.
- Runtime: Node. Root directory: repository root (leave blank).
- Build command:
  ```bash
  npm ci --include=dev && npm run build
  ```
  `--include=dev` is required because `NODE_ENV=production` makes plain
  `npm ci` skip Vite/TypeScript/`tsx`, and the start command runs TypeScript
  with the root `tsx` devDependency.
- Start command:
  ```bash
  npm start
  ```
- Health check path: `/api/health`.
- Instance: one always-on paid web instance. No persistent disk is required;
  live state and durable ledger/audit data are in Key Value and Postgres.
- Optional: set `NODE_VERSION=26.15.1` (matches the version used for the local
  release checks; Render's current default for new services is the same).

### Environment variables

Set these in the Render service's **Environment** page (mark URLs/secrets as
secret). Replace all `<...>` placeholders; do not commit real values.

| Variable | Value | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | Disables the test Rummy deal hook. |
| `PORT` | `10000` | Render's expected port; also injected by Render. |
| `HOST` | `0.0.0.0` | Required to receive Render traffic. |
| `CORS_ORIGIN` | `https://<STAGING_HOST>` | Exact origin, no trailing slash, no wildcard. |
| `REDIS_URL` | Internal Key Value URL | From the Key Value **Connect** menu. |
| `DATABASE_URL` | Internal Postgres URL | From the Postgres **Info** page. |
| `TRUSTED_PROXIES` | See below | Required for real client IPs behind Render + Cloudflare. |
| `AUDIT_LOG_DIR` | `off` | Avoids non-durable local files; audit rows persist in Postgres via the repository sink. |
| `AUDIT_LOG_RETENTION_DAYS` | `30` | PostgreSQL `audit_log` rows older than this are pruned on boot and at most daily. |
| `LOG_LEVEL` | `info` | Keeps safe join/connection diagnostics visible in Render logs. |
| `ADMIN_TOKEN` | `openssl rand -hex 32` output | Optional. Enables the read-only `/admin` dashboard and `GET /api/admin/stats`. Mark as secret; leave unset to disable both. |

Optional overrides: `RECONNECT_GRACE_MS` (default `60000`), `ROOM_TTL_MS`
(default `43200000` / 12h), `HAND_DELAY_MS` (default `5000`),
`DEADLINE_TICK_MS` (default `150`).

#### Admin dashboard (`ADMIN_TOKEN`)

The Steward's Room at `/admin` shows aggregate house stats: total tables, hands,
actions, unique players, pot/points total, today's deltas, a per-game breakdown,
a 14-day room/hand chart, live tables, recent tables and recent event types.
It never exposes nicknames, chat, cards, seat tokens or the passphrase.

- Generate a token locally with `openssl rand -hex 32` and paste it into the
  Render **Environment** page as `ADMIN_TOKEN` (never commit it). Redeploy to
  apply. Removing the variable and redeploying disables `/admin` and returns
  `404` from `/api/admin/stats`.
- The browser keeps the passphrase in `sessionStorage` for the current tab only
  and sends it as `Authorization: Bearer <token>` to `GET /api/admin/stats`.
  Failed attempts are rate limited per resolved IP (15 burst, then 15/min).
- Set `ADMIN_TOKEN` only after `TRUSTED_PROXIES` is correct, otherwise all
  admins behind Cloudflare share one rate-limit bucket.
- To rotate the passphrase: generate a new value, update Render's environment
  variable, redeploy, and sign in again on `/admin`. There is no server-side
  session to revoke.
- Player counts and recent tables are derived from the audit log, which is
  pruned after `AUDIT_LOG_RETENTION_DAYS`; the dashboard labels the window.
- The browser refreshes once per minute and stops polling entirely while the
  tab is hidden, catching up immediately when it becomes visible again. The
  server also caches the live-table snapshot for 15 seconds and coalesces
  concurrent requests, so extra admin tabs or rapid manual refreshes do not
  multiply Redis reads.

#### `TRUSTED_PROXIES` for Render + Cloudflare

Rate limiting keys on the resolved client IP. With Cloudflare proxying in front
of Render, the forwarding chain contains the real client, Cloudflare's edge,
and Render's internal proxy. Set `TRUSTED_PROXIES` to Render's private ingress
range plus Cloudflare's published proxy ranges (IPv4 and IPv6), comma-separated
on one line:

```text
10.0.0.0/8,173.245.48.0/20,103.21.244.0/22,103.22.200.0/22,103.31.4.0/22,141.101.64.0/18,108.162.192.0/18,190.93.240.0/20,188.114.96.0/20,197.234.240.0/22,198.41.128.0/17,162.158.0.0/15,104.16.0.0/13,104.24.0.0/14,172.64.0.0/13,131.0.72.0/22,2400:cb00::/32,2606:4700::/32,2803:f800::/32,2405:b500::/32,2405:8100::/32,2a06:98c0::/29,2c0f:f248::/32
```

Cloudflare's list can change; re-check <https://www.cloudflare.com/ips/> before
go-live. The `10.0.0.0/8` entry covers the private Render proxy hop observed in
Render's forwarded chain (`X-Forwarded-For` receives `<client>, <Cloudflare>, 10.x`).
Never set `TRUSTED_PROXIES=0.0.0.0/0` or trust forwarded headers from arbitrary
peers.

### First deploy checks

1. Wait for the deploy and confirm the Render **Logs** show:
   - `state store: redis`
   - `repository: postgres`
   - `St. James Card Room server listening` with `store: "redis"` and
     `repository: "postgres"`.
   If you see `Redis unavailable — falling back to in-memory room store` or
   `PostgreSQL unavailable — falling back to in-memory repository`, stop:
   fix `REDIS_URL`/`DATABASE_URL` or region mismatch and redeploy. Do not invite
   testers on a fallback instance.
2. On the temporary `onrender.com` URL (or authenticated custom-domain page),
   confirm `/api/health` returns `ok: true`, `store: "redis"`,
   `repository: "postgres"`.
3. Check the staging noindex headers: an app response has
   `X-Robots-Tag: noindex, nofollow, noarchive`, and `/robots.txt` serves
   `Disallow: /`. These checks can use the temporary `onrender.com` URL before
   it is disabled.
4. Confirm Render's HTTP health check (`/api/health`) is passing. Render's
   health probe goes directly to the service, not through Cloudflare Access.

## 4. Custom domain and Cloudflare DNS

1. In Render: service **Settings > Custom Domains > Add Custom Domain**, add
   `<STAGING_HOST>`. Note the target `onrender.com` hostname.
2. In Cloudflare DNS for the zone, remove conflicting `AAAA` records for the
   staging name (Render is IPv4). Add a `CNAME` record for the staging name
   pointing to the Render `onrender.com` target with **Proxy status: DNS only**
   (grey cloud) initially. This lets Render verify the domain and issue TLS.
3. Wait for Render to show the custom domain verified and certificate valid,
   then confirm `https://<STAGING_HOST>` serves the app from Render.
4. In Render: once the custom domain works, set **Render Subdomain** to
   **Disabled**. Requests to `onrender.com` then get a Render 404 and cannot
   bypass Cloudflare Access. Verify the old `onrender.com` URL no longer serves
   the app before sharing the custom URL.
5. In Cloudflare: switch the CNAME record to **Proxied** (orange cloud) and set
   **SSL/TLS > Overview** to **Full (strict)** (Render's certificate is valid;
   Render's own guide uses Full). Confirm `https://<STAGING_HOST>` still loads.
6. Optional (Scale/Enterprise Render workspaces only): restrict the web
   service's **Inbound IP Restrictions** to Cloudflare's IPv4 ranges so the
   Render origin only accepts Cloudflare edge traffic. On Hobby/Pro this Render
   feature is unavailable; rely on disabling the `onrender.com` subdomain and
   keeping Cloudflare Access on the whole hostname.

## 5. Cloudflare Access (invited testers only)

Render has no built-in per-user authentication; Cloudflare Access is the
tester allowlist and must stay on for staging.

1. In Cloudflare **Zero Trust > Settings > Authentication**, ensure **One-time
   PIN** is enabled (or configure an SSO identity provider your testers use).
2. Go to **Zero Trust > Access controls > Applications > Create new
   application > Self-hosted and private**.
3. Set the application domain to `<STAGING_HOST>` with no path restriction, so
   `/`, `/api/*`, and `/socket.io/*` are all protected. Do **not** add a Bypass
   policy for `/api/health` or `/socket.io`: Render's health check does not need
   external access, and a bypass would let uninvited clients reach sockets.
4. Create an **Allow** policy using **Include > Emails** and list only the
   invited tester emails (do not allow a broad email domain unless that is the
   intended tester group). Access is deny-by-default; add an explicit **Block**
   policy only if you need to override an allow rule.
5. Choose a session duration that covers a testing session (for example
   1 week), then create the application.
6. Verify in a private window:
   - An uninvited email is denied/blocked by Cloudflare Access.
   - An invited email receives a one-time PIN and can load the app.
   - A hover/curl request to `https://<STAGING_HOST>/api/health` without an
     Access cookie does not return app JSON.
   - With an authenticated browser, create a room, join from a second browser
     or phone, and play a move. WebSocket upgrades must survive Access; test
     reconnect/refresh too. If Access expires mid-session, sign in again.
7. Removing a tester later: remove their email from the Allow policy. To block
   access immediately, remove/disable the Allow policy (or delete the
   application), and revoke active sessions if available in Zero Trust.

## 6. Real Redis + PostgreSQL verification (before inviting testers)

Unit tests use in-memory adapters. Do not claim real-infrastructure coverage
until this pass runs against the actual cloud URLs. Use temporary external URLs
from your shell or a local ignored `.env` (never commit, never paste into chat).
If using Render external URLs, temporarily enable external access with your
admin IP allowlisted, then disable it after the check.

Suggested pass (run from the repo root with `DATABASE_URL` and `REDIS_URL` set
for the real services, and a non-conflicting local port):

1. Start the production-style server against the real services:
   ```bash
   PORT=4100 NODE_ENV=production AUDIT_LOG_DIR=off \
     DATABASE_URL='<REAL_POSTGRES_URL>' REDIS_URL='<REAL_REDIS_URL>' npm start
   ```
   On first boot `PgRepository.init()` creates the schema from `SCHEMA_SQL`
   (`users`, `rooms`, `room_players`, `hands`, `hand_actions`, `audit_log`)
   and runs startup audit pruning. On a fresh database confirm the tables
   exist; restarting confirms the additive `CREATE ... IF NOT EXISTS` and
   `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` migrations are idempotent.
2. `curl -fsS http://127.0.0.1:4100/api/health` must report
   `store: "redis"` and `repository: "postgres"`, not `"memory"`.
3. Run a full browser smoke against that single-origin server:
   ```bash
   GAMEPLAY_URL=http://127.0.0.1:4100 node scripts/release-gameplay.mjs
   ```
   Confirm a room exists in Redis (`stj:room:<code>` with a TTL near 12h),
   its completed ledger is returned by `GET /api/ledger/<code>`, and rows were
   written to PostgreSQL `rooms`, `hands`, `hand_actions`, and `audit_log`.
4. Restart the server (keeping the same `REDIS_URL`/`DATABASE_URL`): the room
   should still be found in Redis within its TTL and its ledger/audit rows
   should still come from PostgreSQL. For a managed restart of Render Key
   Value, re-check a room code after the restart to verify disk persistence.
5. Audit retention: insert a synthetic `audit_log` row with
   `created_at = NOW() - INTERVAL '40 days'` (and a marker `event_id`), restart
   the server (or re-run `PgRepository.init()`), and confirm the old row is
   deleted while a recent row remains. Remove any remaining synthetic test rows
   afterwards. Do not drop production tables to test migration; use a fresh
   disposable database/schema or the first boot before testers exist.
6. Remove temporary external access/IP allowlists from Key Value and Postgres
   (and use internal URLs in Render), then delete any synthetic test data.

Record the date, service versions/regions, and results. If credentials were not
available, record these checks as **unverified** in the handoff.

## 7. Backups and restore

- **PostgreSQL (durable ledger + audit):** paid Render Postgres continuously
  backs up for PITR (3 days Hobby / 7 days Pro+). Before risky changes, create
  an on-demand logical export in **Postgres > Recovery > Create export** and
  download the `.dir.tar.gz`; Render keeps exports for 7 days. Or run
  `pg_dump --dbname='<EXTERNAL_DATABASE_URL>' -n public --no-owner > backup.sql`
  from an approved admin machine; store the backup encrypted/access-controlled
  and never commit it.
- **Key Value (live rooms):** paid instances use Journal + Snapshot; up to the
  last second of writes may be lost on restart/failure. Live rooms also expire
  by TTL (12h default) and completed results are durable in Postgres. For a
  planned restart, avoid starting new hands until it completes; ask players to
  finish/rejoin afterwards. No separate Render dashboard backup export exists
  for Key Value, so treat in-progress rooms as recoverable by replaying a new
  room if lost.
- **Local audit files:** disabled on Render with `AUDIT_LOG_DIR=off`; audit is
  in PostgreSQL (`audit_log`, pruned after `AUDIT_LOG_RETENTION_DAYS`) and
  operational logs are in Render Logs. If you later attach a persistent disk
  and enable JSONL audit files, back up that disk separately.
- **Secrets/config:** keep a copy of non-secret env values and a pointer to
  where secrets live in an approved password manager; never copy secrets into
  git or tickets.

## 8. Rollback and emergency shutdown

### Code/config rollback

- Render keeps previous deploys. In the service's **Deploys** page, choose the
  last known-good deploy and **Rollback** (or redeploy the previous commit).
  Schema changes here are additive, so rolling back the app does not require a
  database rollback.
- For an environment-variable mistake, correct the variable in Render and save
  (Render restarts the service). Confirm logs no longer show a memory fallback
  and `/api/health` reports `redis`/`postgres`.

### Database restore

1. If bad data reached Postgres, use **Postgres > Recovery > Restore database**
   to create a point-in-time recovery instance at a time before the change
   (cannot restore within the last 10 minutes). Validate the recovery instance
   first.
2. Update the web service's `DATABASE_URL` to the recovery instance's internal
   URL and redeploy/restart; verify health and ledger reads. Keep the original
   instance until the recovery is confirmed, then delete/suspend it. Deleting a
   Postgres instance destroys its backups.
3. For a logical export restore, restore only into an empty database using
   `pg_restore`/`psql` per Render's backup docs; do not overwrite the live
   database without a fresh backup.
4. Redis loss only affects live rooms (players see room not found/closed and
   recreate; completed ledger remains in Postgres). If Key Value is misbehaving,
   restart it, confirm persistence mode, and never run staging on in-memory
   fallback.

### Emergency access shutdown / incident

- **Instant tester shutdown:** in Cloudflare **Zero Trust > Access controls >
  Applications**, remove/disable the Allow policy (Access denies by default) or
  delete the application. Optionally also remove the Cloudflare DNS record or
  suspend the Render service. Removing just the DNS record while proxied may
  still leave origin reachable only if the Render subdomain is enabled, so keep
  Render Subdomain disabled as well.
- **Leaked secret (Postgres/Redis password, etc.):** rotate credentials in the
  Render dashboard, update `DATABASE_URL`/`REDIS_URL` in Render env, redeploy,
  and verify old credentials fail. No credentials live in git or client code.
- **Prevent commits/pushes with secrets:** run `npm run hooks:install` once per
  clone (sets `core.hooksPath=.githooks`). `.githooks/pre-commit` scans staged
  content and `.githooks/pre-push` scans the commits being pushed; findings show
  only rule, file and line — never the matched value. Run
  `npm run scan:secrets` for the working tree or `npm run scan:secrets:history`
  to audit every ref and git object. Hooks can be bypassed with `--no-verify`,
  so keep credentials out of the repo and rotate anything ever exposed.
- **Abandon staging:** first pause testers via Access/DNS, create a Postgres
  export if data is needed, then delete the Render web service, Key Value, and
  Postgres resources (and remove DNS/Access). Billing stops only when the
  billable resources are deleted.

## 9. Pre-invite checklist

- [ ] Render logs show Redis + Postgres adapters in use, no fallback warnings.
- [ ] `/api/health` reports `ok`, `store: "redis"`, `repository: "postgres"`.
- [ ] `X-Robots-Tag` header present; built HTML has noindex meta; `robots.txt`
      returns `Disallow: /`.
- [ ] `onrender.com` subdomain returns 404 after custom domain is active.
- [ ] Cloudflare DNS is proxied and SSL/TLS is Full (strict); Access
      application covers the whole staging hostname; only invited emails are
      allowed; uninvited email is denied.
- [ ] Real Redis/Postgres migration, persistence, and audit-retention checks in
      section 6 have passed (or are explicitly recorded as unverified).
- [ ] Postgres backup/export exists and recovery window is known.
- [ ] `npm run test:release` passed locally against the release commit.
- [ ] `TESTING.md` sent to invited testers, who know to report bugs without
      sharing tokens/OTP codes.
