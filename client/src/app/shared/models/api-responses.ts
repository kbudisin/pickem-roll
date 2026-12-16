export interface DashboardGame {
  id: string;
  homeTeam: string; awayTeam: string;
  homeLogo: string; awayLogo: string;
  homeScore: number; awayScore: number;
  status: string; completed: boolean; live: boolean; time: string;
}

export interface DashboardTopPlayer {
  playerId: string; name: string; team: string; teamLogo: string;
  position: string; points: number; teamWon?: boolean;
  stats: { pts: number; reb: number; ast: number; stl: number; blk: number; to: number;
    fg3m: number; fgm: number; fga: number; ftm: number; fta: number;
    oreb?: number | null; dreb?: number | null; };
}

export interface DashboardInjury {
  player: string; team: string; status: string; detail: string;
}

export interface LastNightResponse {
  games: DashboardGame[]; topPlayer: DashboardTopPlayer | null; date: string;
}

export interface TodayResponse {
  games: DashboardGame[]; injuries?: DashboardInjury[]; date: string;
}

export interface PlayerDetailResponse {
  id: string; name: string; team: string; position: string;
  jersey: string; imageUrl: string;
  seasonAvg: Record<string, number>;
  recentGames: { date: string; opponent: string; stats: Record<string, number> }[];
}

export interface LeagueJoinResponse { league_id: string; name: string; invite_code: string; message: string; }
export interface LeagueCreateResponse { id: string; name: string; invite_code: string; }

export interface PlayerRoundStatsResponse {
  stats: {
    pts: number; reb: number; oreb: number | null; dreb: number | null;
    ast: number; stl: number; blk: number;
    to_val: number; fg3m: number; fgm: number; fga: number; ftm: number; fta: number;
    fantasy_points: number;
  } | null;
  fp: number;
}
