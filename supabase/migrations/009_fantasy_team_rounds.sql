-- ─── Fantasy Team Round History ────────────────────────────────────────────
-- Stores a snapshot of each team's roster + points after each round ends.
-- A "round" corresponds to one game-day where all NBA games have completed.

CREATE TABLE IF NOT EXISTS fantasy_team_rounds (
  id             uuid        DEFAULT gen_random_uuid() PRIMARY KEY,
  team_id        uuid        NOT NULL REFERENCES fantasy_teams(id) ON DELETE CASCADE,
  round_number   integer     NOT NULL,
  points         numeric     NOT NULL DEFAULT 0,
  roster_snapshot jsonb      NOT NULL DEFAULT '[]',
  game_date      date        NULL,
  created_at     timestamptz DEFAULT now(),

  UNIQUE (team_id, round_number)
);

-- Index for fast per-team lookups
CREATE INDEX IF NOT EXISTS idx_ftr_team_round
  ON fantasy_team_rounds (team_id, round_number);
