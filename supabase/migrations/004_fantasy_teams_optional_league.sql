-- ================================================================
-- Make fantasy_teams.league_id optional
-- Allows users to create a "solo" team without joining a league first
-- ================================================================

-- Drop NOT NULL constraint on league_id
ALTER TABLE fantasy_teams ALTER COLUMN league_id DROP NOT NULL;

-- The UNIQUE(user_id, league_id) constraint allows multiple NULL league rows per user
-- (NULL != NULL in Postgres UNIQUE), so add a partial index to enforce one solo team per user
CREATE UNIQUE INDEX IF NOT EXISTS idx_fantasy_teams_solo
  ON fantasy_teams(user_id)
  WHERE league_id IS NULL;

-- Add is_private and fix max_teams on leagues (if not already applied)
ALTER TABLE leagues
  ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE leagues
  ALTER COLUMN max_teams DROP NOT NULL,
  ALTER COLUMN max_teams DROP DEFAULT;

-- Populate nba_players.team_abbr from nba_teams (for existing players)
UPDATE nba_players p
SET team_abbr = t.abbreviation
FROM nba_teams t
WHERE p.team_id = t.id
  AND (p.team_abbr IS NULL OR p.team_abbr = '');
