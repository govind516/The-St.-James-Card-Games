/** PostgreSQL schema. Kept as a TS string so it works identically under tsx (ESM) and Jest (CJS). */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  nickname TEXT UNIQUE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rooms (
  code TEXT PRIMARY KEY,
  game_type TEXT NOT NULL,
  host_id TEXT,
  status TEXT NOT NULL,
  settings JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS game_type TEXT NOT NULL DEFAULT 'holdem';

CREATE TABLE IF NOT EXISTS room_players (
  id TEXT PRIMARY KEY,
  room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  name TEXT NOT NULL,
  seat INTEGER,
  is_host BOOLEAN NOT NULL DEFAULT FALSE,
  chip_stack INTEGER NOT NULL DEFAULT 0,
  is_spectator BOOLEAN NOT NULL DEFAULT FALSE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_room_players_room ON room_players(room_code);

CREATE TABLE IF NOT EXISTS hands (
  id TEXT PRIMARY KEY,
  room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  hand_number INTEGER NOT NULL,
  board_cards JSONB NOT NULL DEFAULT '[]'::jsonb,
  pot_total INTEGER NOT NULL DEFAULT 0,
  winners JSONB NOT NULL DEFAULT '[]'::jsonb,
  game_type TEXT NOT NULL DEFAULT 'holdem',
  game_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE hands ADD COLUMN IF NOT EXISTS game_type TEXT NOT NULL DEFAULT 'holdem';
ALTER TABLE hands ADD COLUMN IF NOT EXISTS game_details JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS idx_hands_room ON hands(room_code, hand_number);

CREATE TABLE IF NOT EXISTS hand_actions (
  id BIGSERIAL PRIMARY KEY,
  hand_id TEXT NOT NULL,
  room_code TEXT NOT NULL,
  hand_number INTEGER NOT NULL,
  player_id TEXT,
  player_name TEXT,
  action_type TEXT NOT NULL,
  amount INTEGER NOT NULL DEFAULT 0,
  street TEXT,
  street_total INTEGER,
  sequence INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_hand_actions_hand ON hand_actions(hand_id, sequence);

CREATE TABLE IF NOT EXISTS audit_log (
  id BIGSERIAL PRIMARY KEY,
  event_id TEXT,
  room_code TEXT,
  hand_id TEXT,
  player_id TEXT,
  event_type TEXT NOT NULL,
  action_type TEXT,
  amount INTEGER,
  payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_room_hand ON audit_log(room_code, hand_id);
`;
