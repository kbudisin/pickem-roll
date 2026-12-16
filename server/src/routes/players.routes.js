const router  = require('express').Router();
const { serverError } = require('../utils/http-error');
const supabase = require('../services/supabase');
const { SEASON } = require('../config/constants');

// ─── GET /api/players ─────────────────────────────────────────────
// Returns all NBA players joined with season averages and team info
// Query params:
//   ?search=luka          — filter by name (case-insensitive)
//   ?position=PG          — filter by position  (PG|SG|SF|PF|C|G|F)
//   ?team=LAL             — filter by team abbreviation
//   ?season=2024-25       — season for stats (default: 2024-25)
//   ?limit=100            — max rows (default 100, max 500)
//   ?offset=0             — pagination offset
router.get('/', async (req, res) => {
  try {
    const {
      search   = '',
      position = '',
      team     = '',
      season   = SEASON,
      limit    = 100,
      offset   = 0,
    } = req.query;

    const cap = Math.min(Number(limit), 700);

    // ── Step 1: fetch teams map (30 rows, tiny) ──────────────────
    const { data: teamsArr, error: teamsErr } = await supabase
      .from('nba_teams')
      .select('id, city, name, abbreviation, conference, division');
    if (teamsErr) return serverError(res, teamsErr, 'Players');

    const teamsMap = Object.fromEntries((teamsArr || []).map(t => [t.id, t]));

    // ── Step 2: fetch players with filters ──────────────────────
    let playersFilter = supabase
      .from('nba_players')
      .select('id, first_name, last_name, position, jersey, team_id, price', { count: 'exact' })
      .range(Number(offset), Number(offset) + cap - 1)
      .order('last_name', { ascending: true });

    if (search) {
      // Strip PostgREST filter metacharacters — raw input in .or() allows filter injection
      const safeSearch = String(search).replace(/[,()."\\]/g, '');
      if (safeSearch) {
        playersFilter = playersFilter.or(`first_name.ilike.%${safeSearch}%,last_name.ilike.%${safeSearch}%`);
      }
    }
    if (position) {
      // Position can be "G", "F", "C", "G-F", "F-C" etc — use ilike for partial match
      playersFilter = playersFilter.ilike('position', `%${position.toUpperCase()}%`);
    }
    if (team) {
      // Find team ID by abbreviation first
      const teamRow = (teamsArr || []).find(
        t => t.abbreviation?.toUpperCase() === team.toUpperCase()
      );
      if (teamRow) playersFilter = playersFilter.eq('team_id', teamRow.id);
    }

    const { data: playersArr, error: playersErr, count } = await playersFilter;
    if (playersErr) return serverError(res, playersErr, 'Players');

    if (!playersArr?.length) return res.json({ players: [], total: 0 });

    // ── Step 3: fetch season stats for this batch of players ─────
    const ids = playersArr.map(p => p.id);
    const { data: statsArr, error: statsErr } = await supabase
      .from('player_season_avgs')
      .select('player_id, games, pts, reb, ast, stl, blk, fg_pct, fg3_pct, ft_pct, min, fantasy_ppg')
      .in('player_id', ids)
      .eq('season', season);
    if (statsErr) return serverError(res, statsErr, 'Players');

    const statsMap = Object.fromEntries((statsArr || []).map(s => [s.player_id, s]));

    // ── Step 4: combine ──────────────────────────────────────────
    const players = playersArr.map(p => ({
      id:        p.id,
      firstName: p.first_name,
      lastName:  p.last_name,
      fullName:  `${p.first_name} ${p.last_name}`,
      position:  p.position || '',
      jersey:    p.jersey || '',
      team:      teamsMap[p.team_id] || null,
      price:     p.price ?? 4,
      stats:     statsMap[p.id]     || null,
    }));

    res.json({ players, total: count || players.length });
  } catch (err) {
    serverError(res, err, 'Players');
  }
});

// ─── GET /api/players/:id/detail ──────────────────────────────────
// Returns player info + game history + upcoming games + round averages
router.get('/:id/detail', async (req, res) => {
  try {
    const playerId = req.params.id;

    // 1) Player basic info
    const { data: player, error: pErr } = await supabase
      .from('nba_players')
      .select('id, first_name, last_name, position, jersey, team_id, price')
      .eq('id', playerId)
      .maybeSingle();
    if (pErr) return serverError(res, pErr, 'PlayerDetail');
    if (!player) return res.status(404).json({ error: 'Player not found' });

    // 2) Team info
    const { data: team } = await supabase
      .from('nba_teams')
      .select('id, city, name, abbreviation')
      .eq('id', player.team_id)
      .maybeSingle();

    // 3) Season avgs
    const { data: seasonAvg } = await supabase
      .from('player_season_avgs')
      .select('games, pts, reb, ast, stl, blk, fg_pct, fg3_pct, ft_pct, min, fantasy_ppg')
      .eq('player_id', playerId)
      .eq('season', SEASON)
      .maybeSingle();

    // 4) Game history — all games this player has stats for
    const { data: gameStats } = await supabase
      .from('player_game_stats')
      .select('game_id, pts, reb, ast, stl, blk, turnovers, fg3m, fgm, fga, ftm, fta, minutes, fantasy_points, home_away')
      .eq('player_id', playerId)
      .order('game_id', { ascending: false });

    // 5) Get game details for those games
    const gameIds = (gameStats || []).map(g => g.game_id);
    let gamesMap = {};
    if (gameIds.length) {
      const { data: games } = await supabase
        .from('nba_games')
        .select('id, game_date, game_time, home_abbr, away_abbr, home_score, away_score, status')
        .in('id', gameIds);
      gamesMap = Object.fromEntries((games || []).map(g => [String(g.id), g]));
    }

    // 6) Get round info for each game_date
    const gameDates = [...new Set(Object.values(gamesMap).map(g => g.game_date))];
    let dateRoundMap = {};
    if (gameDates.length) {
      const { data: turns } = await supabase
        .from('turns')
        .select('game_date, round_id')
        .in('game_date', gameDates);
      if (turns?.length) {
        const roundIds = [...new Set(turns.map(t => t.round_id))];
        const { data: rounds } = await supabase
          .from('rounds')
          .select('id, round_number')
          .in('id', roundIds);
        const roundMap = Object.fromEntries((rounds || []).map(r => [r.id, r.round_number]));
        for (const t of turns) {
          dateRoundMap[t.game_date] = roundMap[t.round_id] || null;
        }
      }
    }

    // 7) Build game history with round info
    const teamAbbr = team?.abbreviation || '';
    const history = (gameStats || []).map(gs => {
      const game = gamesMap[String(gs.game_id)] || {};
      const isHome = game.home_abbr === teamAbbr;
      const opponent = isHome ? game.away_abbr : game.home_abbr;
      const prefix = isHome ? 'VS' : '@';
      return {
        gameId:     gs.game_id,
        gameDate:   game.game_date || '',
        round:      dateRoundMap[game.game_date] || null,
        opponent:   `${prefix} ${opponent}`,
        pts:        gs.pts || 0,
        reb:        gs.reb || 0,
        ast:        gs.ast || 0,
        stl:        gs.stl || 0,
        blk:        gs.blk || 0,
        to:         gs.turnovers || 0,
        fg3m:       gs.fg3m || 0,
        minutes:    gs.minutes || '0',
        fpt:        gs.fantasy_points || 0,
      };
    }).sort((a, b) => (b.round || 0) - (a.round || 0) || b.gameDate.localeCompare(a.gameDate));

    // 8) Round averages for trend chart
    const roundFpMap = {};
    for (const h of history) {
      if (!h.round) continue;
      if (!roundFpMap[h.round]) roundFpMap[h.round] = { total: 0, games: 0 };
      roundFpMap[h.round].total += h.fpt;
      roundFpMap[h.round].games += 1;
    }
    const roundAvgs = Object.entries(roundFpMap)
      .map(([r, d]) => ({ round: Number(r), avgFp: Math.round((d.total / d.games) * 100) / 100 }))
      .sort((a, b) => a.round - b.round);

    // 9) Upcoming games (next 5)
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Zagreb' });
    const { data: upcoming } = await supabase
      .from('nba_games')
      .select('id, game_date, game_time, home_abbr, away_abbr, status')
      .or(`home_abbr.eq.${teamAbbr},away_abbr.eq.${teamAbbr}`)
      .gte('game_date', today)
      .neq('status', 'final')
      .order('game_date', { ascending: true })
      .limit(5);

    const nextGames = (upcoming || []).map(g => {
      const isHome = g.home_abbr === teamAbbr;
      return {
        gameDate: g.game_date,
        gameTime: g.game_time || '',
        opponent: isHome ? g.away_abbr : g.home_abbr,
        isHome,
      };
    });

    // 10) Calculate real season averages from game stats
    const gLen = history.length;
    const computed = gLen ? {
      games:       gLen,
      pts:         Math.round(history.reduce((s, g) => s + g.pts, 0) / gLen * 10) / 10,
      reb:         Math.round(history.reduce((s, g) => s + g.reb, 0) / gLen * 10) / 10,
      ast:         Math.round(history.reduce((s, g) => s + g.ast, 0) / gLen * 10) / 10,
      stl:         Math.round(history.reduce((s, g) => s + g.stl, 0) / gLen * 10) / 10,
      blk:         Math.round(history.reduce((s, g) => s + g.blk, 0) / gLen * 10) / 10,
      fantasy_ppg: seasonAvg?.fantasy_ppg || (Math.round(history.reduce((s, g) => s + g.fpt, 0) / gLen * 100) / 100),
    } : seasonAvg;

    res.json({
      player: {
        id:        player.id,
        firstName: player.first_name,
        lastName:  player.last_name,
        fullName:  `${player.first_name} ${player.last_name}`,
        position:  player.position || '',
        jersey:    player.jersey || '',
        price:     player.price ?? 4,
        team:      team || null,
        stats:     computed || null,
      },
      history,
      roundAvgs,
      nextGames,
    });
  } catch (err) {
    serverError(res, err, 'PlayerDetail');
  }
});

module.exports = router;
