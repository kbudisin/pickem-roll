export interface RosterPlayer {
  player_id:     string;
  position_slot: number;
  is_starter:    boolean;
  name:          string;
  position:      string;
  team:          string;
  team_id:       string | null;
  jersey:        string;
  imageUrl:      string;
  imgError:      boolean;
  stats: { games: number; pts: number; reb: number; ast: number; stl: number; blk: number; fg_pct: number; };
  avgFp: number;
}

export interface FullTeam {
  id:                string;
  name:              string;
  formation:         string;
  captain_player_id: string | null;
  total_points:      number;
  round_points:      number;
  roster:            RosterPlayer[];
}

export interface GamedayStats {
  pts: number; reb: number; ast: number; stl: number; blk: number;
  to: number; fg3m: number; fgm: number; fga: number; ftm: number; fta: number;
  fantasy_points: number; is_live: boolean;
}

export interface LastNightStats {
  pts: number; reb: number; ast: number; stl: number; blk: number;
  to: number; fg3m: number; fgm: number; fga: number; ftm: number; fta: number;
  fantasy_points: number;
}

export interface PlayerGameInfo {
  gameId: string; opponent: string; gameTime: string;
  gameStatus: 'scheduled' | 'live' | 'final'; homeAway: 'home' | 'away';
  isToday?: boolean;
}

export interface GamedayData {
  formation:           string;
  playerStats:         Record<string, GamedayStats>;
  playerGames:         Record<string, PlayerGameInfo>;
  lastNightStats:      Record<string, LastNightStats>;
  transferWindowOpen:  boolean;
  transferLockReason:  string;
  swapWindowOpen:      boolean;
  swapDeadlineIso?:    string | null;
  seasonOver?:         boolean;
  nextGameDate?:       string | null;
  nextGameTime?:       string | null;
  nextGameIso?:        string | null;
  gameDayFtp:          number;
}

export interface StatRow { label: string; rawValue: string; multiplier: string; fp: number; }

export interface RoundSummary { round_number: number; points: number; start_date?: string; end_date?: string; }

export interface RoundRosterEntry {
  player_id: string; name: string; position: string; team: string;
  position_slot: number; fp: number; imageUrl: string; imgError: boolean;
  is_captain?: boolean;
  base_fp?: number; games_played?: number; used_season_avg?: boolean;
}

export interface RoundDetail {
  round_number: number; points: number; roster: RoundRosterEntry[];
  captain_player_id?: string | null;
  start_date?: string; end_date?: string;
}

export interface TurnMatchup {
  home_team_id: string; away_team_id: string; home_abbr: string; away_abbr: string;
}

export interface TurnInfo {
  turn_number: number; game_date: string; game_count: number;
  is_today: boolean; is_past: boolean; matchups: TurnMatchup[];
}

export interface CurrentRoundInfo {
  round_number: number; start_date: string; end_date: string; status: string;
  today: string;
  turns: TurnInfo[];
}

export interface TransferCandidate {
  id: string; name: string; team: string; position: string;
  price: number; avgFp: number; stats: { pts: number; reb: number; ast: number };
  imageUrl: string; imgError: boolean;
}

export interface HistoryPlayerStats {
  pts: number; reb: number; oreb: number | null; dreb: number | null;
  ast: number; stl: number; blk: number;
  to_val: number; fg3m: number; fgm: number; fga: number; ftm: number; fta: number;
  fantasy_points: number;
}

export interface HistoryStatPopup {
  player: RosterPlayer;
  stats: HistoryPlayerStats | null;
  fp: number;
  loading: boolean;
}
