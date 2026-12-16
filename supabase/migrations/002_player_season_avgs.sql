-- ================================================================
-- player_season_avgs — season per-game averages per player
-- Run this in Supabase SQL Editor
-- Safe to re-run: uses IF NOT EXISTS and ADD COLUMN IF NOT EXISTS
-- ================================================================

-- 1. Create table if it doesn't exist at all
CREATE TABLE IF NOT EXISTS player_season_avgs (
  id           BIGSERIAL PRIMARY KEY,
  player_id    TEXT        NOT NULL REFERENCES nba_players(id) ON DELETE CASCADE,
  season       TEXT        NOT NULL DEFAULT '2024-25',
  games        INTEGER      DEFAULT 0,
  pts          DECIMAL(4,1) DEFAULT 0,
  reb          DECIMAL(4,1) DEFAULT 0,
  ast          DECIMAL(4,1) DEFAULT 0,
  stl          DECIMAL(4,1) DEFAULT 0,
  blk          DECIMAL(4,1) DEFAULT 0,
  fg_pct       DECIMAL(5,3) DEFAULT 0,
  fg3_pct      DECIMAL(5,3) DEFAULT 0,
  ft_pct       DECIMAL(5,3) DEFAULT 0,
  min          DECIMAL(4,1) DEFAULT 0,
  fantasy_ppg  DECIMAL(5,2) DEFAULT 0,
  updated_at   TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  UNIQUE(player_id, season)
);

-- 2. Add any missing columns (safe if table already existed without them)
ALTER TABLE player_season_avgs
  ADD COLUMN IF NOT EXISTS games       INTEGER      DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pts         DECIMAL(4,1) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reb         DECIMAL(4,1) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ast         DECIMAL(4,1) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS stl         DECIMAL(4,1) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS blk         DECIMAL(4,1) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fg_pct      DECIMAL(5,3) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fg3_pct     DECIMAL(5,3) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ft_pct      DECIMAL(5,3) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS min         DECIMAL(4,1) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fantasy_ppg DECIMAL(5,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS updated_at  TIMESTAMP WITH TIME ZONE DEFAULT NOW();

-- 3. RLS
ALTER TABLE player_season_avgs ENABLE ROW LEVEL SECURITY;

-- Anyone (authenticated or anon) can read stats
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'player_season_avgs'
      AND policyname = 'Anyone can read player season avgs'
  ) THEN
    CREATE POLICY "Anyone can read player season avgs"
      ON player_season_avgs FOR SELECT USING (true);
  END IF;
END $$;

-- Only service role can insert/update (backend seed)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'player_season_avgs'
      AND policyname = 'Service role can write player season avgs'
  ) THEN
    CREATE POLICY "Service role can write player season avgs"
      ON player_season_avgs FOR ALL USING (auth.role() = 'service_role');
  END IF;
END $$;

-- 4. Indexes
CREATE INDEX IF NOT EXISTS idx_psa_player_season
  ON player_season_avgs(player_id, season);

CREATE INDEX IF NOT EXISTS idx_psa_fantasy_ppg
  ON player_season_avgs(fantasy_ppg DESC);
