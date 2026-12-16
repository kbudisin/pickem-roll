-- ─── Rounds Redesign: multi-day rounds with turns ─────────────────────────
-- A "round" spans multiple game days. Each game day within a round is a "turn".
-- Scoring: if a player's team plays multiple times → average FP across games.
--          if a player's team doesn't play at all → fantasy_ppg (season average).

-- Drop old rounds/round_scores tables (they were unused in the old 1-day system)
DROP TABLE IF EXISTS round_scores CASCADE;
DROP TABLE IF EXISTS rounds CASCADE;

-- New rounds table: each round spans start_date to end_date
CREATE TABLE rounds (
  id           uuid        DEFAULT gen_random_uuid() PRIMARY KEY,
  round_number integer     NOT NULL UNIQUE,
  start_date   date        NOT NULL,
  end_date     date        NOT NULL,
  status       text        DEFAULT 'upcoming',  -- upcoming | active | finished
  season       text        DEFAULT '2026-27',
  created_at   timestamptz DEFAULT now()
);

-- Turns table: each game day within a round
CREATE TABLE turns (
  id           uuid        DEFAULT gen_random_uuid() PRIMARY KEY,
  round_id     uuid        NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  turn_number  integer     NOT NULL,
  game_date    date        NOT NULL UNIQUE,
  created_at   timestamptz DEFAULT now(),
  UNIQUE (round_id, turn_number)
);

CREATE INDEX idx_turns_round   ON turns (round_id);
CREATE INDEX idx_turns_date    ON turns (game_date);
CREATE INDEX idx_rounds_status ON rounds (status);
CREATE INDEX idx_rounds_dates  ON rounds (start_date, end_date);

-- Update fantasy_team_rounds to reference round_id instead of just game_date
ALTER TABLE fantasy_team_rounds
  ADD COLUMN IF NOT EXISTS round_id uuid REFERENCES rounds(id) ON DELETE SET NULL;
