/** Shared shapes for the private steward's dashboard (`/admin` + `/api/admin/stats`). */

export interface AdminGameStat {
  gameType: string;
  rooms: number;
  hands: number;
  players: number;
  potTotal: number;
  liveRooms: number;
}

export interface AdminDailyPoint {
  /** UTC day, `YYYY-MM-DD`. */
  date: string;
  rooms: number;
  hands: number;
}

export interface AdminLiveRoom {
  code: string;
  gameType: string;
  status: string;
  players: number;
  spectators: number;
  connected: number;
  createdAt: number;
  lastActivityAt: number;
}

export interface AdminRecentRoom {
  code: string;
  gameType: string;
  status: string;
  players: number;
  hands: number;
  createdAt: number;
  updatedAt: number;
}

export interface AdminRecentEvent {
  type: string;
  roomCode: string | null;
  createdAt: number;
}

export interface AdminTotals {
  rooms: number;
  handsPlayed: number;
  actions: number;
  /** Unique nicknames seen in room_created/room_joined audit events (retention window). */
  players: number;
  auditEvents: number;
  potTotal: number;
}

export interface AdminTodayTotals {
  rooms: number;
  hands: number;
  actions: number;
  players: number;
  potTotal: number;
}

export interface AdminLiveTotals {
  rooms: number;
  players: number;
  spectators: number;
  connected: number;
  inProgress: number;
}

export interface AdminStats {
  generatedAt: number;
  uptimeSeconds: number;
  service: {
    store: "memory" | "redis";
    repository: "memory" | "postgres";
    game: string;
  };
  /** Audit retention window; audit-derived player counts cover this many days. */
  auditRetentionDays: number;
  totals: AdminTotals;
  today: AdminTodayTotals;
  live: AdminLiveTotals;
  byGame: AdminGameStat[];
  daily: AdminDailyPoint[];
  liveRooms: AdminLiveRoom[];
  recentRooms: AdminRecentRoom[];
  recentEvents: AdminRecentEvent[];
}

export type AdminStatsResponse = { ok: true; data: AdminStats };
