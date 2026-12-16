-- ================================================================
-- Add shooting columns to player_game_stats
-- Needed for missed FG/FT accuracy penalties in scoring.service.js
-- ================================================================

ALTER TABLE player_game_stats
  ADD COLUMN IF NOT EXISTS fgm INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fga INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ftm INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fta INTEGER DEFAULT 0;
