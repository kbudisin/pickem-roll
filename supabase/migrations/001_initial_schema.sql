-- ================================================================
-- HoopsDraft — Initial Schema
-- ================================================================

-- ─── Profiles (extends Supabase auth.users) ──────────────────
CREATE TABLE IF NOT EXISTS profiles (
  id          UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username    TEXT UNIQUE,
  avatar_url  TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

-- Auto-create profile on user signup
CREATE OR REPLACE FUNCTION handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO profiles (id, username)
  VALUES (NEW.id, NEW.raw_user_meta_data->>'full_name');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION handle_new_user();

-- ─── Leagues ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS leagues (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL,
  invite_code   TEXT UNIQUE NOT NULL,
  owner_id      UUID REFERENCES profiles(id) ON DELETE CASCADE,
  max_teams     INTEGER DEFAULT 10,
  scoring_type  TEXT DEFAULT 'standard',
  status        TEXT DEFAULT 'open', -- open | active | finished
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

-- ─── League Members ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS league_members (
  league_id   UUID REFERENCES leagues(id) ON DELETE CASCADE,
  user_id     UUID REFERENCES profiles(id) ON DELETE CASCADE,
  joined_at   TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (league_id, user_id)
);

-- ─── Fantasy Teams ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS fantasy_teams (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID REFERENCES profiles(id) ON DELETE CASCADE,
  league_id     UUID REFERENCES leagues(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  formation     TEXT DEFAULT '2-2-1', -- PG-SG/SF-PF-C
  total_points  DECIMAL(8,2) DEFAULT 0,
  round_points  DECIMAL(8,2) DEFAULT 0,
  updated_at    TIMESTAMPTZ DEFAULT NOW(),
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, league_id)
);

-- ─── Fantasy Rosters ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS fantasy_rosters (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fantasy_team_id  UUID REFERENCES fantasy_teams(id) ON DELETE CASCADE,
  player_id        TEXT NOT NULL,   -- NBA player ID from RapidAPI
  position_slot    INTEGER NOT NULL, -- 1-5 starters, 6-8 bench
  is_starter       BOOLEAN DEFAULT true,
  acquired_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(fantasy_team_id, position_slot)
);

-- ─── Rounds ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS rounds (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id   UUID REFERENCES leagues(id) ON DELETE CASCADE,
  number      INTEGER NOT NULL,
  start_date  DATE NOT NULL,
  end_date    DATE NOT NULL,
  status      TEXT DEFAULT 'upcoming' -- upcoming | active | finished
);

-- ─── Round Scores ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS round_scores (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fantasy_team_id  UUID REFERENCES fantasy_teams(id) ON DELETE CASCADE,
  round_id         UUID REFERENCES rounds(id) ON DELETE CASCADE,
  points           DECIMAL(8,2) DEFAULT 0,
  UNIQUE(fantasy_team_id, round_id)
);

-- ─── NBA Players (cached from RapidAPI) ──────────────────────
CREATE TABLE IF NOT EXISTS nba_players (
  id          TEXT PRIMARY KEY,   -- RapidAPI player ID
  first_name  TEXT,
  last_name   TEXT,
  full_name   TEXT GENERATED ALWAYS AS (first_name || ' ' || last_name) STORED,
  position    TEXT,
  team_id     TEXT,
  team_abbr   TEXT,
  jersey      TEXT,
  height      TEXT,
  weight      TEXT,
  image_url   TEXT,
  active      BOOLEAN DEFAULT true,
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

-- ─── NBA Teams (cached from RapidAPI) ────────────────────────
CREATE TABLE IF NOT EXISTS nba_teams (
  id           TEXT PRIMARY KEY,
  abbreviation TEXT,
  city         TEXT,
  name         TEXT,
  full_name    TEXT GENERATED ALWAYS AS (city || ' ' || name) STORED,
  conference   TEXT,
  division     TEXT,
  logo_url     TEXT
);

-- ─── NBA Games (cached from RapidAPI) ────────────────────────
CREATE TABLE IF NOT EXISTS nba_games (
  id              TEXT PRIMARY KEY,
  game_date       DATE NOT NULL,
  home_team_id    TEXT,
  visitor_team_id TEXT,
  home_score      INTEGER DEFAULT 0,
  visitor_score   INTEGER DEFAULT 0,
  status          TEXT DEFAULT 'scheduled', -- scheduled | live | final
  period          INTEGER DEFAULT 0,
  clock           TEXT,
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ─── Player Game Stats (live + historical) ────────────────────
CREATE TABLE IF NOT EXISTS player_game_stats (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id       TEXT NOT NULL,
  game_id         TEXT NOT NULL,
  pts             INTEGER DEFAULT 0,
  reb             INTEGER DEFAULT 0,
  ast             INTEGER DEFAULT 0,
  stl             INTEGER DEFAULT 0,
  blk             INTEGER DEFAULT 0,
  turnovers       INTEGER DEFAULT 0,
  fg3m            INTEGER DEFAULT 0,
  minutes         TEXT,
  fantasy_points  DECIMAL(6,2) DEFAULT 0,
  is_live         BOOLEAN DEFAULT false,
  updated_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(player_id, game_id)
);

-- ─── Indexes ─────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_player_game_stats_player  ON player_game_stats(player_id);
CREATE INDEX IF NOT EXISTS idx_player_game_stats_game    ON player_game_stats(game_id);
CREATE INDEX IF NOT EXISTS idx_fantasy_rosters_team      ON fantasy_rosters(fantasy_team_id);
CREATE INDEX IF NOT EXISTS idx_nba_games_date            ON nba_games(game_date);
CREATE INDEX IF NOT EXISTS idx_nba_players_team          ON nba_players(team_id);

-- ─── Row Level Security ───────────────────────────────────────
ALTER TABLE profiles       ENABLE ROW LEVEL SECURITY;
ALTER TABLE leagues         ENABLE ROW LEVEL SECURITY;
ALTER TABLE league_members  ENABLE ROW LEVEL SECURITY;
ALTER TABLE fantasy_teams   ENABLE ROW LEVEL SECURITY;
ALTER TABLE fantasy_rosters ENABLE ROW LEVEL SECURITY;

-- Profiles: visible to all, editable by owner
CREATE POLICY "Profiles are viewable by everyone"
  ON profiles FOR SELECT USING (true);
CREATE POLICY "Users can update own profile"
  ON profiles FOR UPDATE USING (auth.uid() = id);

-- Leagues: visible to members
CREATE POLICY "Leagues visible to members"
  ON leagues FOR SELECT
  USING (id IN (SELECT league_id FROM league_members WHERE user_id = auth.uid()));
CREATE POLICY "Authenticated users can create leagues"
  ON leagues FOR INSERT WITH CHECK (auth.uid() = owner_id);

-- Fantasy teams: visible within league
CREATE POLICY "Fantasy teams visible in league"
  ON fantasy_teams FOR SELECT
  USING (league_id IN (SELECT league_id FROM league_members WHERE user_id = auth.uid()));
CREATE POLICY "Users manage own team"
  ON fantasy_teams FOR ALL USING (auth.uid() = user_id);

-- Rosters: visible to league members
CREATE POLICY "Rosters visible in league"
  ON fantasy_rosters FOR SELECT
  USING (fantasy_team_id IN (SELECT id FROM fantasy_teams
    WHERE league_id IN (SELECT league_id FROM league_members WHERE user_id = auth.uid())));
CREATE POLICY "Users manage own roster"
  ON fantasy_rosters FOR ALL
  USING (fantasy_team_id IN (SELECT id FROM fantasy_teams WHERE user_id = auth.uid()));

-- ─── Realtime ─────────────────────────────────────────────────
-- Enable Realtime for live score updates
ALTER PUBLICATION supabase_realtime ADD TABLE fantasy_teams;
ALTER PUBLICATION supabase_realtime ADD TABLE player_game_stats;
