// ================================================================
// Pick'em Roll — Shared Models / Interfaces
// ================================================================

export interface FantasyTeam {
  id:            string;
  user_id:       string;
  league_id:     string;
  name:          string;
  formation:     string;
  total_points:  number;
  round_points:  number;
  updated_at:    string;
  created_at:    string;
  fantasy_rosters?: RosterSlot[];
}

export interface RosterSlot {
  player_id:      string;
  position_slot:  number;
  is_starter:     boolean;
  player?:        NbaPlayer;
}

export interface NbaPlayer {
  id:         string;
  first_name: string;
  last_name:  string;
  full_name:  string;
  position:   string;
  team_id:    string;
  team_abbr:  string;
  jersey:     string;
  image_url:  string | null;
  active:     boolean;
}
