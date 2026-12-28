import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  ArrowLeft,
  Clock,
  Coins,
  Eye,
  EyeOff,
  Layers,
  Lock,
  LogOut,
  PlayCircle,
  Radio,
  RefreshCw,
  ShieldCheck,
  Spade,
  Users,
} from "lucide-react";
import type {
  AdminDailyPoint,
  AdminGameStat,
  AdminLiveRoom,
  AdminRecentEvent,
  AdminRecentRoom,
  AdminStats,
} from "@stj/shared";

const TOKEN_KEY = "stj.admin.token";
// Visible tabs refresh once a minute; hidden tabs do not poll at all.
const REFRESH_MS = 60_000;

const GAME_LABELS: Record<string, string> = {
  holdem: "Poker",
  uno: "UNO",
  rummy: "Rummy",
  "teen-patti": "Teen Patti",
  callbreak: "Callbreak",
};

const STATUS_LABELS: Record<string, string> = {
  waiting: "Waiting",
  in_progress: "In play",
  closed: "Closed",
};

const EVENT_LABELS: Record<string, string> = {
  room_created: "Table opened",
  room_joined: "Player joined",
  room_resumed: "Player reconnected",
  room_closed: "Table closed",
  room_deleted: "Table cleared",
  hand_start: "Hand dealt",
  hand_complete: "Hand settled",
  action: "Game action",
  chat: "Chat message",
  settings_updated: "Settings changed",
  timeout: "Turn timed out",
  forced_fold: "Forced fold",
  player_disconnected: "Player disconnected",
  grace_expired: "Reconnect grace expired",
  host_migrated: "Host changed",
  spectator_seated: "Spectator seated",
  seat_reclaimed: "Seat reclaimed",
  round_voided: "Round voided",
  action_rejected: "Action rejected",
};

interface AdminEnvelope {
  ok?: boolean;
  data?: AdminStats;
  error?: { code?: string; message?: string };
}

type FetchResult =
  | { ok: true; stats: AdminStats }
  | { ok: false; kind: "unauthorized" | "disabled" | "error"; message: string };

type Phase = "idle" | "checking" | "ready" | "error";

function readStoredToken(): string | null {
  try {
    return window.sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function writeStoredToken(token: string | null): void {
  try {
    if (token) window.sessionStorage.setItem(TOKEN_KEY, token);
    else window.sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* Session storage can be unavailable in locked-down browsers. */
  }
}

async function fetchAdminStats(token: string): Promise<FetchResult> {
  try {
    const res = await fetch("/api/admin/stats", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    let body: AdminEnvelope | null = null;
    try {
      body = (await res.json()) as AdminEnvelope;
    } catch {
      body = null;
    }
    if (res.ok && body?.ok && body.data) return { ok: true, stats: body.data };
    if (res.status === 401) return { ok: false, kind: "unauthorized", message: "That passphrase was not accepted." };
    if (res.status === 404) {
      return {
        ok: false,
        kind: "disabled",
        message: "The steward's ledger is not enabled on this server. Set ADMIN_TOKEN and restart.",
      };
    }
    if (res.status === 429) {
      return { ok: false, kind: "error", message: "Too many attempts — wait a minute and try again." };
    }
    return { ok: false, kind: "error", message: body?.error?.message || "Could not load the house ledger." };
  } catch {
    return { ok: false, kind: "error", message: "The server could not be reached. Check your connection and try again." };
  }
}

const numberFormat = new Intl.NumberFormat("en-US");

function fmtNum(value: number): string {
  return numberFormat.format(Math.max(0, Math.round(Number.isFinite(value) ? value : 0)));
}

function fmtCompact(value: number): string {
  const n = Math.max(0, Number.isFinite(value) ? value : 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return fmtNum(n);
}

function fmtTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  } catch {
    return "—";
  }
}

function fmtDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString([], {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return "—";
  }
}

function fmtRelative(ts: number, now: number): string {
  const delta = Math.max(0, now - ts);
  if (delta < 45_000) return "just now";
  const minutes = Math.round(delta / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

function fmtUptime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m ${total % 60}s`;
}

function countLabel(value: number, singular: string, plural = `${singular}s`): string {
  return `${fmtNum(value)} ${value === 1 ? singular : plural}`;
}

function gameLabel(gameType: string): string {
  return GAME_LABELS[gameType] ?? gameType;
}

function eventLabel(type: string): string {
  return EVENT_LABELS[type] ?? type.replace(/_/g, " ");
}

function Crest() {
  return (
    <div className="crest-mark admin-crest" aria-hidden="true">
      <div className="crest-mark__inner">
        <Spade size={18} strokeWidth={1.4} />
        <span>STJ</span>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone = status === "in_progress" ? "live" : status === "waiting" ? "idle" : "closed";
  return (
    <span className={`admin-status admin-status--${tone}`}>
      <span className="admin-status__dot" aria-hidden="true" />
      {STATUS_LABELS[status] ?? status.replace(/_/g, " ")}
    </span>
  );
}

function KpiCard({
  icon,
  label,
  value,
  sub,
  tone = "default",
  testId,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  sub: string;
  tone?: "default" | "gold" | "live";
  testId: string;
}) {
  return (
    <article className={`admin-kpi admin-kpi--${tone}`} data-testid={testId}>
      <div className="admin-kpi__top">
        <span className="admin-kpi__label">{label}</span>
        <span className="admin-kpi__icon" aria-hidden="true">
          {icon}
        </span>
      </div>
      <strong className="admin-kpi__value">{value}</strong>
      <span className="admin-kpi__sub">{sub}</span>
    </article>
  );
}

function ActivityChart({ daily }: { daily: AdminDailyPoint[] }) {
  const totals = daily.reduce(
    (acc, day) => ({ rooms: acc.rooms + day.rooms, hands: acc.hands + day.hands }),
    { rooms: 0, hands: 0 },
  );
  const max = Math.max(1, ...daily.flatMap((day) => [day.rooms, day.hands]));
  return (
    <div className="admin-chart">
      <div
        className="admin-chart__plot"
        role="img"
        aria-label={`Daily table and hand activity for the last ${daily.length} days: ${totals.rooms} tables and ${totals.hands} hands in this period.`}
      >
        {daily.map((day) => (
          <div className="admin-chart__day" key={day.date}>
            <div className="admin-chart__bars">
              <span
                className={`admin-bar admin-bar--rooms${day.rooms === 0 ? " is-zero" : ""}`}
                style={{ height: `${Math.max(2, (day.rooms / max) * 100)}%` }}
                title={`${day.date}: ${day.rooms} table${day.rooms === 1 ? "" : "s"}`}
              />
              <span
                className={`admin-bar admin-bar--hands${day.hands === 0 ? " is-zero" : ""}`}
                style={{ height: `${Math.max(2, (day.hands / max) * 100)}%` }}
                title={`${day.date}: ${day.hands} hand${day.hands === 1 ? "" : "s"}`}
              />
            </div>
            <span className="admin-chart__date">{day.date.slice(8)}</span>
          </div>
        ))}
      </div>
      <div className="admin-chart__summary">
        <span>
          <strong>{fmtNum(totals.rooms)}</strong> {totals.rooms === 1 ? "table" : "tables"} this period
        </span>
        <span>
          <strong>{fmtNum(totals.hands)}</strong> {totals.hands === 1 ? "hand" : "hands"} this period
        </span>
      </div>
    </div>
  );
}

function GameBreakdown({ byGame }: { byGame: AdminGameStat[] }) {
  const totalHands = byGame.reduce((sum, game) => sum + game.hands, 0);
  const totalRooms = byGame.reduce((sum, game) => sum + game.rooms, 0);
  return (
    <ul className="admin-games">
      {byGame.map((game) => {
        const share =
          totalHands > 0
            ? Math.round((game.hands / totalHands) * 100)
            : totalRooms > 0
              ? Math.round((game.rooms / totalRooms) * 100)
              : 0;
        return (
          <li className="admin-game" key={game.gameType}>
            <div className="admin-game__head">
              <span className="admin-game__name">
                {gameLabel(game.gameType)}
                {game.liveRooms > 0 && (
                  <span className="admin-game__live">
                    <span className="admin-dot admin-dot--live" aria-hidden="true" />
                    {game.liveRooms} live
                  </span>
                )}
              </span>
              <span className="admin-game__count">
                <strong>{fmtNum(game.hands)}</strong> {game.hands === 1 ? "hand" : "hands"}
              </span>
            </div>
            <div className="admin-game__track" aria-hidden="true">
              <span style={{ width: `${share}%` }} />
            </div>
            <div className="admin-game__meta">
              <span>{countLabel(game.rooms, "table")}</span>
              <span>{countLabel(game.players, "player")}</span>
              <span>{fmtNum(game.potTotal)} pot</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function LiveRoomsTable({ rooms, now }: { rooms: AdminLiveRoom[]; now: number }) {
  if (rooms.length === 0) {
    return (
      <div className="admin-empty">
        <Radio size={18} aria-hidden="true" />
        <p>The floor is quiet.</p>
        <span>No private tables are open right now.</span>
      </div>
    );
  }
  return (
    <div className="admin-table-wrap">
      <table className="admin-table">
        <thead>
          <tr>
            <th scope="col">Room</th>
            <th scope="col">Game</th>
            <th scope="col">Status</th>
            <th scope="col">Seated</th>
            <th scope="col">Watching</th>
            <th scope="col">Active</th>
          </tr>
        </thead>
        <tbody>
          {rooms.map((room) => (
            <tr key={room.code}>
              <td>
                <span className="admin-code">{room.code}</span>
              </td>
              <td>{gameLabel(room.gameType)}</td>
              <td>
                <StatusBadge status={room.status} />
              </td>
              <td>
                <span className="admin-num">{fmtNum(room.players)}</span>
              </td>
              <td>
                <span className="admin-num">{fmtNum(room.spectators)}</span>
              </td>
              <td>
                <span className="admin-muted" title={fmtDateTime(room.lastActivityAt)}>
                  {fmtRelative(room.lastActivityAt, now)}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RecentRoomsTable({ rooms }: { rooms: AdminRecentRoom[] }) {
  if (rooms.length === 0) {
    return (
      <div className="admin-empty">
        <Layers size={18} aria-hidden="true" />
        <p>No tables on record yet.</p>
        <span>Open a table from the club floor and it will appear here.</span>
      </div>
    );
  }
  return (
    <div className="admin-table-wrap">
      <table className="admin-table">
        <thead>
          <tr>
            <th scope="col">Room</th>
            <th scope="col">Game</th>
            <th scope="col">Status</th>
            <th scope="col">Players</th>
            <th scope="col">Hands</th>
            <th scope="col">Opened</th>
          </tr>
        </thead>
        <tbody>
          {rooms.map((room) => (
            <tr key={room.code}>
              <td>
                <span className="admin-code">{room.code}</span>
              </td>
              <td>{gameLabel(room.gameType)}</td>
              <td>
                <StatusBadge status={room.status} />
              </td>
              <td>
                <span className="admin-num">{fmtNum(room.players)}</span>
              </td>
              <td>
                <span className="admin-num">{fmtNum(room.hands)}</span>
              </td>
              <td>
                <span className="admin-muted" title={fmtDateTime(room.createdAt)}>
                  {fmtDateTime(room.createdAt)}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EventList({ events, now }: { events: AdminRecentEvent[]; now: number }) {
  if (events.length === 0) {
    return (
      <div className="admin-empty admin-empty--inline">
        <Activity size={18} aria-hidden="true" />
        <p>No house events recorded yet.</p>
      </div>
    );
  }
  return (
    <ol className="admin-events">
      {events.map((event, index) => (
        <li className="admin-event" key={`${event.createdAt}-${event.type}-${index}`}>
          <span className="admin-event__dot" aria-hidden="true" />
          <span className="admin-event__label">{eventLabel(event.type)}</span>
          {event.roomCode && <span className="admin-code admin-code--small">{event.roomCode}</span>}
          <time className="admin-event__time" title={fmtDateTime(event.createdAt)} dateTime={new Date(event.createdAt).toISOString()}>
            {fmtRelative(event.createdAt, now)}
          </time>
        </li>
      ))}
    </ol>
  );
}

export default function Admin() {
  const [token, setToken] = useState<string | null>(() => readStoredToken());
  const [phase, setPhase] = useState<Phase>(() => (readStoredToken() ? "checking" : "idle"));
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [draft, setDraft] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const hasStats = useRef(false);
  const requestSeq = useRef(0);

  const lock = useCallback((message: string | null = null) => {
    writeStoredToken(null);
    hasStats.current = false;
    setToken(null);
    setStats(null);
    setPhase("idle");
    setDraft("");
    setShowToken(false);
    setNotice(message);
  }, []);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    let timer: number | null = null;
    const seq = ++requestSeq.current;
    const run = async (initial: boolean) => {
      if (initial) setPhase("checking");
      else setRefreshing(true);
      const result = await fetchAdminStats(token);
      if (cancelled || seq !== requestSeq.current) return;
      if (result.ok) {
        hasStats.current = true;
        setStats(result.stats);
        setPhase("ready");
        setNotice(null);
        setRefreshing(false);
        return;
      }
      setRefreshing(false);
      if (result.kind === "unauthorized" || result.kind === "disabled") {
        lock(result.message);
        return;
      }
      setNotice(result.message);
      if (hasStats.current) {
        setPhase("ready");
      } else {
        setPhase("error");
      }
    };
    const stopPolling = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const startPolling = () => {
      if (cancelled || timer !== null || document.visibilityState !== "visible") return;
      timer = window.setInterval(() => {
        if (document.visibilityState === "visible") void run(false);
      }, REFRESH_MS);
    };
    const handleVisibility = () => {
      if (cancelled) return;
      if (document.visibilityState === "visible") {
        // Catch up immediately when the tab returns, then resume the slow cadence.
        void run(false);
        startPolling();
      } else {
        stopPolling();
      }
    };
    void run(!hasStats.current);
    startPolling();
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      cancelled = true;
      stopPolling();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [token, refreshNonce, lock]);

  const handleLogin = (event: FormEvent) => {
    event.preventDefault();
    const candidate = draft.trim();
    if (!candidate) {
      setNotice("Enter the steward's passphrase.");
      return;
    }
    setNotice(null);
    hasStats.current = false;
    setStats(null);
    setDraft("");
    setPhase("checking");
    writeStoredToken(candidate);
    setToken(candidate);
  };

  const retry = () => {
    setNotice(null);
    setPhase("checking");
    setRefreshNonce((value) => value + 1);
  };

  // ---------- Gate: login / checking / unreachable ----------
  if (!stats) {
    const checking = phase === "checking";
    const errored = phase === "error";
    return (
      <main className="admin-shell admin-shell--locked" data-testid="admin-page">
        <header className="admin-topbar admin-topbar--plain">
          <Link to="/" className="brand-lockup" data-testid="admin-back-link">
            <Crest />
            <span className="brand-lockup__copy">
              <span className="brand-lockup__name">The St. James</span>
              <span className="brand-lockup__sub">Steward&apos;s Room</span>
            </span>
          </Link>
          <Link to="/" className="admin-back">
            <ArrowLeft size={14} /> Back to the club
          </Link>
        </header>

        <section className="admin-gate" aria-labelledby="admin-gate-title">
          <div className="admin-gate__seal" aria-hidden="true">
            <Lock size={24} strokeWidth={1.5} />
          </div>
          <div className="eyebrow admin-eyebrow">
            <span className="eyebrow__line" /> Private house ledger <span className="eyebrow__line" />
          </div>
          <h1 id="admin-gate-title" data-testid="admin-gate-title">
            The Steward&apos;s <em>Room.</em>
          </h1>
          <p className="admin-gate__lede">
            A private read-out of the club floor — tables opened, hands settled and who is playing right now.
            Enter the house passphrase to open the ledger.
          </p>

          {checking && !errored ? (
            <div className="admin-gate__loading" role="status" data-testid="admin-checking">
              <span className="admin-spinner" aria-hidden="true" />
              Checking the passphrase…
            </div>
          ) : errored && token ? (
            <div className="admin-gate__error" data-testid="admin-load-error">
              <p className="admin-alert" role="alert">
                {notice ?? "Could not load the house ledger."}
              </p>
              <div className="admin-gate__actions">
                <button type="button" className="ui-btn ui-btn--gold admin-gate__submit" onClick={retry} data-testid="admin-retry-btn">
                  <RefreshCw size={14} /> Try again
                </button>
                <button type="button" className="ui-btn ui-btn--ghost admin-gate__submit" onClick={() => lock()}>
                  Use a different passphrase
                </button>
              </div>
            </div>
          ) : (
            <form className="admin-gate__form" onSubmit={handleLogin} noValidate>
              <label className="admin-gate__label" htmlFor="admin-token">
                House passphrase
              </label>
              <div className="admin-gate__field">
                <input
                  id="admin-token"
                  name="admin-token"
                  data-testid="admin-token-input"
                  type={showToken ? "text" : "password"}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder="ADMIN_TOKEN"
                  autoComplete="current-password"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoFocus
                  aria-describedby={notice ? "admin-gate-notice" : undefined}
                />
                <button
                  type="button"
                  className="admin-gate__reveal"
                  onClick={() => setShowToken((value) => !value)}
                  aria-label={showToken ? "Hide passphrase" : "Show passphrase"}
                  aria-pressed={showToken}
                >
                  {showToken ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              {notice && (
                <p className="admin-alert" id="admin-gate-notice" role="alert" data-testid="admin-gate-notice">
                  {notice}
                </p>
              )}
              <button type="submit" className="ui-btn ui-btn--gold admin-gate__submit" data-testid="admin-login-btn">
                <Lock size={14} /> Open the ledger
              </button>
            </form>
          )}

          <p className="admin-gate__hint">
            <ShieldCheck size={13} aria-hidden="true" />
            The passphrase stays in this browser tab only and is sent as a bearer token. Use HTTPS in production.
          </p>
        </section>
      </main>
    );
  }

  // ---------- Dashboard ----------
  const { totals, today, live, service } = stats;
  const now = stats.generatedAt;

  return (
    <main className="admin-shell" data-testid="admin-page">
      <header className="admin-topbar">
        <Link to="/" className="brand-lockup admin-brand">
          <Crest />
          <span className="brand-lockup__copy">
            <span className="brand-lockup__name">The St. James</span>
            <span className="brand-lockup__sub">Steward&apos;s Room</span>
          </span>
        </Link>
        <div className="admin-topbar__actions">
          <span className="admin-updated" data-testid="admin-updated">
            <Clock size={13} aria-hidden="true" /> Refreshed {fmtTime(stats.generatedAt)}
          </span>
          <button
            type="button"
            className="ui-btn ui-btn--ghost ui-btn--sm admin-btn"
            onClick={() => setRefreshNonce((value) => value + 1)}
            disabled={refreshing}
            data-testid="admin-refresh-btn"
          >
            <RefreshCw size={14} className={refreshing ? "admin-spin" : ""} aria-hidden="true" />
            <span>{refreshing ? "Refreshing…" : "Refresh"}</span>
          </button>
          <button type="button" className="ui-btn ui-btn--quiet ui-btn--sm admin-btn" onClick={() => lock()} data-testid="admin-lock-btn">
            <LogOut size={14} aria-hidden="true" />
            <span>Lock</span>
          </button>
        </div>
      </header>

      <div className="admin-content">
        <section className="admin-hero" aria-labelledby="admin-title">
          <div className="admin-hero__copy">
            <div className="eyebrow">
              <span className="eyebrow__line" /> The house ledger
            </div>
            <h1 id="admin-title" data-testid="admin-title">
              Every table, <em>one page.</em>
            </h1>
            <p className="admin-hero__lede">
              A quiet read-out of the club floor — totals since records began, the last fortnight of activity,
              and what is happening at the tables right now.
            </p>
          </div>
          <div className="admin-service" aria-label="Service status">
            <span className={`admin-chip ${service.store === "redis" ? "is-good" : "is-warn"}`}>
              <span className="admin-chip__dot" aria-hidden="true" />
              State: {service.store}
            </span>
            <span className={`admin-chip ${service.repository === "postgres" ? "is-good" : "is-warn"}`}>
              <span className="admin-chip__dot" aria-hidden="true" />
              Ledger: {service.repository}
            </span>
            <span className="admin-chip admin-chip--muted">
              <Clock size={12} aria-hidden="true" /> Up {fmtUptime(stats.uptimeSeconds)}
            </span>
          </div>
        </section>

        {notice && (
          <p className="admin-banner admin-banner--warn" role="status" data-testid="admin-refresh-notice">
            <ShieldCheck size={14} aria-hidden="true" /> {notice} Showing the last figures received at {fmtTime(stats.generatedAt)}.
          </p>
        )}

        <section className="admin-kpis" aria-label="Headline totals">
          <KpiCard
            icon={<Layers size={18} />}
            label="Tables opened"
            value={fmtNum(totals.rooms)}
            sub={`+${fmtNum(today.rooms)} today`}
            tone="gold"
            testId="admin-kpi-rooms"
          />
          <KpiCard
            icon={<PlayCircle size={18} />}
            label="Hands played"
            value={fmtNum(totals.handsPlayed)}
            sub={`+${fmtNum(today.hands)} today`}
            testId="admin-kpi-hands"
          />
          <KpiCard
            icon={<Users size={18} />}
            label={`Players · ${stats.auditRetentionDays}d`}
            value={fmtNum(totals.players)}
            sub={`+${fmtNum(today.players)} today`}
            testId="admin-kpi-players"
          />
          <KpiCard
            icon={<Radio size={18} />}
            label="Live tables"
            value={fmtNum(live.rooms)}
            sub={`${fmtNum(live.players)} seated · ${fmtNum(live.spectators)} watching`}
            tone="live"
            testId="admin-kpi-live"
          />
          <KpiCard
            icon={<Coins size={18} />}
            label="Pot &amp; points awarded"
            value={fmtCompact(totals.potTotal)}
            sub={`+${fmtCompact(today.potTotal)} today`}
            testId="admin-kpi-pot"
          />
          <KpiCard
            icon={<Activity size={18} />}
            label="Actions recorded"
            value={fmtCompact(totals.actions)}
            sub={`${fmtCompact(totals.auditEvents)} audit events`}
            testId="admin-kpi-actions"
          />
        </section>

        <section className="admin-grid admin-grid--charts" aria-label="Activity and game mix">
          <article className="admin-panel">
            <header className="admin-panel__head">
              <div>
                <div className="eyebrow">Last 14 days · UTC</div>
                <h2>Room activity</h2>
              </div>
              <div className="admin-legend" aria-label="Chart legend">
                <span>
                  <i className="admin-swatch admin-swatch--rooms" aria-hidden="true" /> Tables opened
                </span>
                <span>
                  <i className="admin-swatch admin-swatch--hands" aria-hidden="true" /> Hands settled
                </span>
              </div>
            </header>
            <ActivityChart daily={stats.daily} />
          </article>
          <article className="admin-panel">
            <header className="admin-panel__head">
              <div>
                <div className="eyebrow">The spread</div>
                <h2>By game</h2>
              </div>
            </header>
            <GameBreakdown byGame={stats.byGame} />
          </article>
        </section>

        <section className="admin-grid admin-grid--tables" aria-label="Tables">
          <article className="admin-panel">
            <header className="admin-panel__head">
              <div>
                <div className="eyebrow">Right now</div>
                <h2>Live tables</h2>
              </div>
              <span className="admin-count">{fmtNum(live.rooms)} open</span>
            </header>
            <LiveRoomsTable rooms={stats.liveRooms} now={now} />
          </article>
          <article className="admin-panel">
            <header className="admin-panel__head">
              <div>
                <div className="eyebrow">Most recent</div>
                <h2>Recent tables</h2>
              </div>
              <span className="admin-count">{fmtNum(stats.recentRooms.length)} shown</span>
            </header>
            <RecentRoomsTable rooms={stats.recentRooms} />
          </article>
        </section>

        <section className="admin-grid admin-grid--tables" aria-label="House activity">
          <article className="admin-panel admin-panel--wide">
            <header className="admin-panel__head">
              <div>
                <div className="eyebrow">The ledger</div>
                <h2>Recent house events</h2>
              </div>
              <span className="admin-count">no names or messages</span>
            </header>
            <EventList events={stats.recentEvents} now={now} />
          </article>
        </section>

        <footer className="admin-footer">
          <span>
            <ShieldCheck size={13} aria-hidden="true" /> Read-only · refreshes every 60 seconds while this tab is visible
          </span>
          <span>
            Player counts cover the last {stats.auditRetentionDays} days of audit history. Cards, chats, passphrases and seat
            tokens are never shown.
          </span>
        </footer>
      </div>
    </main>
  );
}
