-- Add home_away column to player_game_stats
ALTER TABLE player_game_stats
  ADD COLUMN IF NOT EXISTS home_away TEXT DEFAULT '';
