-- Add display columns to nba_games for live scoreboard
ALTER TABLE nba_games
  ADD COLUMN IF NOT EXISTS home_abbr  TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS away_abbr  TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS home_logo  TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS away_logo  TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS game_time  TEXT DEFAULT '';

-- Enable Realtime push for live score updates
ALTER PUBLICATION supabase_realtime ADD TABLE nba_games;
