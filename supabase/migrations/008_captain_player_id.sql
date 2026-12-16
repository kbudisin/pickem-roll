-- Add captain_player_id to fantasy_teams
ALTER TABLE fantasy_teams
  ADD COLUMN IF NOT EXISTS captain_player_id TEXT;
