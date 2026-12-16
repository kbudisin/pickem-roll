const router = require('express').Router();
const { serverError } = require('../utils/http-error');
const auth = require('../middleware/auth.middleware');
const supabase = require('../services/supabase');
const { getActiveRound, getRoundTurnDates } = require('../services/round-finalization.service');
const { getPriceMap, priceOf, BUDGET } = require('../services/pricing.service');
const { getFullRoster, validateTransfer, updateLineup, etTodayStr } = require('../services/fantasy-team.service');

// POST /api/fantasy-teams — create/save team
router.post('/', auth, async (req, res) => {
  try {
    const { name, league_id = null, formation, starters, bench, captainId } = req.body;

    if (!name?.trim() || name.trim().length > 40) {
      return res.status(400).json({ error: 'Team name is required (max 40 characters)' });
    }
    if (!Array.isArray(starters) || starters.length === 0) {
      return res.status(400).json({ error: 'At least one starter is required' });
    }

    const { data: existingTeam } = await supabase
      .from('fantasy_teams')
      .select('id')
      .eq('user_id', req.user.id)
      .limit(1)
      .maybeSingle();
    if (existingTeam) {
      return res.status(400).json({ error: 'You already have a team' });
    }

    const priceMap  = await getPriceMap();
    const allIds    = [...starters, ...(bench || [])];
    const totalCost = allIds.reduce((sum, pid) => sum + priceOf(priceMap, pid), 0);
    if (totalCost > BUDGET) {
      return res.status(400).json({ error: `Squad cost $${totalCost}M exceeds the $${BUDGET}M budget` });
    }

    const { data: team, error: teamError } = await supabase
      .from('fantasy_teams')
      .insert({
        user_id:           req.user.id,
        league_id:         league_id || null,
        name:              name.trim(),
        formation,
        captain_player_id: captainId || null,
        total_points:      0,
        round_points:      0,
      })
      .select()
      .single();

    if (teamError) throw teamError;

    const rosterRows = [
      ...starters.map((pid, i) => ({
        fantasy_team_id: team.id,
        player_id:       String(pid),
        position_slot:   i + 1,
        is_starter:      true,
      })),
      ...bench.map((pid, i) => ({
        fantasy_team_id: team.id,
        player_id:       String(pid),
        position_slot:   i + 6,
        is_starter:      false,
      })),
    ];

    const { error: rosterError } = await supabase
      .from('fantasy_rosters')
      .insert(rosterRows);

    if (rosterError) throw rosterError;

    if (process.env.GLOBAL_LEAGUE_ID) {
      await supabase.from('league_members')
        .upsert(
          { league_id: process.env.GLOBAL_LEAGUE_ID, user_id: req.user.id },
          { onConflict: 'league_id,user_id', ignoreDuplicates: true }
        );
    }

    res.status(201).json(team);
  } catch (err) {
    serverError(res, err, 'FantasyTeams');
  }
});

// GET /api/fantasy-teams/mine — basic team data
router.get('/mine', auth, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('fantasy_teams')
      .select(`*, fantasy_rosters(player_id, position_slot, is_starter)`)
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!data) return res.json(null);
    if (error) throw error;
    res.json(data);
  } catch (err) {
    serverError(res, err, 'FantasyTeams');
  }
});

// GET /api/fantasy-teams/mine/full — team with full player data + season stats
router.get('/mine/full', auth, async (req, res) => {
  try {
    const result = await getFullRoster(req.user.id, { fullStats: true });
    res.json(result);
  } catch (err) {
    serverError(res, err, 'FantasyTeams');
  }
});

// GET /api/fantasy-teams/by-user/:userId — roster by userId (league member view)
router.get('/by-user/:userId', auth, async (req, res) => {
  try {
    const result = await getFullRoster(req.params.userId, { fullStats: false });
    res.json(result);
  } catch (err) {
    serverError(res, err, 'FantasyTeams');
  }
});

// PUT /api/fantasy-teams/transfers — make transfers (swap players)
router.put('/transfers', auth, async (req, res) => {
  try {
    const result = await validateTransfer(req.user.id, req.body);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ success: true });
  } catch (err) {
    serverError(res, err, 'FantasyTeams');
  }
});

// GET /api/fantasy-teams/mine/rounds — list completed rounds
router.get('/mine/rounds', auth, async (req, res) => {
  try {
    const { data: team } = await supabase
      .from('fantasy_teams')
      .select('id')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!team) return res.json([]);

    const { data, error } = await supabase
      .from('fantasy_team_rounds')
      .select('round_number, points, game_date, round_id')
      .eq('team_id', team.id)
      .order('round_number', { ascending: true });

    if (error) throw error;

    const roundIds = [...new Set((data || []).map(r => r.round_id).filter(Boolean))];
    let roundsMap = {};
    if (roundIds.length) {
      const { data: rounds } = await supabase
        .from('rounds')
        .select('id, start_date, end_date')
        .in('id', roundIds);
      roundsMap = Object.fromEntries((rounds || []).map(r => [r.id, r]));
    }

    res.json((data || []).map(r => ({
      round_number: r.round_number,
      points:       r.points,
      start_date:   roundsMap[r.round_id]?.start_date || r.game_date,
      end_date:     roundsMap[r.round_id]?.end_date || r.game_date,
    })));
  } catch (err) {
    serverError(res, err, 'FantasyTeams');
  }
});

// GET /api/fantasy-teams/mine/rounds/:num — full detail for one round
router.get('/mine/rounds/:num', auth, async (req, res) => {
  try {
    const roundNum = parseInt(req.params.num, 10);
    if (isNaN(roundNum)) return res.status(400).json({ error: 'Invalid round number' });

    const { data: team } = await supabase
      .from('fantasy_teams')
      .select('id')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!team) return res.status(404).json({ error: 'No team found' });

    const { data, error } = await supabase
      .from('fantasy_team_rounds')
      .select('round_number, points, roster_snapshot, game_date, captain_player_id, round_id')
      .eq('team_id', team.id)
      .eq('round_number', roundNum)
      .maybeSingle();

    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Round not found' });

    const roster = data.roster_snapshot || [];
    const captainId = data.captain_player_id
      ? String(data.captain_player_id)
      : (roster.find(r => r.is_captain)?.player_id || null);

    let startDate = data.game_date;
    let endDate = data.game_date;
    if (data.round_id) {
      const { data: roundInfo } = await supabase
        .from('rounds')
        .select('start_date, end_date')
        .eq('id', data.round_id)
        .maybeSingle();
      if (roundInfo) {
        startDate = roundInfo.start_date;
        endDate = roundInfo.end_date;
      }
    }

    res.json({
      round_number:      data.round_number,
      points:            data.points,
      start_date:        startDate,
      end_date:          endDate,
      captain_player_id: captainId,
      roster,
    });
  } catch (err) {
    serverError(res, err, 'FantasyTeams');
  }
});

// GET /api/fantasy-teams/mine/rounds/:num/player-stats
router.get('/mine/rounds/:num/player-stats', auth, async (req, res) => {
  try {
    const roundNum = parseInt(req.params.num, 10);
    const playerId = req.query.playerId;
    if (isNaN(roundNum) || !playerId) return res.status(400).json({ error: 'Invalid params' });

    const { data: team } = await supabase
      .from('fantasy_teams')
      .select('id')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!team) return res.status(404).json({ error: 'No team found' });

    const { data: teamRound } = await supabase
      .from('fantasy_team_rounds')
      .select('game_date, roster_snapshot, round_id')
      .eq('team_id', team.id)
      .eq('round_number', roundNum)
      .maybeSingle();
    if (!teamRound) return res.status(404).json({ error: 'Round not found' });

    const roster = teamRound.roster_snapshot || [];
    const entry = roster.find(r => String(r.player_id) === String(playerId));

    let turnDates = [];
    if (teamRound.round_id) {
      turnDates = await getRoundTurnDates(teamRound.round_id);
    }
    if (!turnDates.length && teamRound.game_date) {
      turnDates = [teamRound.game_date];
    }

    const { data: allGames } = await supabase
      .from('nba_games')
      .select('id, game_date, home_abbr, away_abbr')
      .in('game_date', turnDates);

    const gameIds = (allGames || []).map(g => g.id);

    let allStats = [];
    if (gameIds.length) {
      const { data: s } = await supabase
        .from('player_game_stats')
        .select('pts, reb, oreb, dreb, ast, stl, blk, turnovers, fg3m, fgm, fga, ftm, fta, fantasy_points, game_id')
        .eq('player_id', playerId)
        .in('game_id', gameIds);
      allStats = s || [];
    }

    let stats = null;
    if (allStats.length > 0) {
      const n = allStats.length;
      const avg = (field) => Math.round(allStats.reduce((s, r) => s + (r[field] || 0), 0) / n * 100) / 100;
      stats = {
        pts:            avg('pts'),
        reb:            avg('reb'),
        oreb:           allStats[0].oreb != null ? avg('oreb') : null,
        dreb:           allStats[0].dreb != null ? avg('dreb') : null,
        ast:            avg('ast'),
        stl:            avg('stl'),
        blk:            avg('blk'),
        to_val:         avg('turnovers'),
        fg3m:           avg('fg3m'),
        fgm:            avg('fgm'),
        fga:            avg('fga'),
        ftm:            avg('ftm'),
        fta:            avg('fta'),
        fantasy_points: avg('fantasy_points'),
        games_in_round: n,
      };
    }

    res.json({
      player_id:      playerId,
      name:           entry?.name || '',
      team:           entry?.team || '',
      position_slot:  entry?.position_slot ?? 0,
      fp:             entry?.fp ?? 0,
      used_season_avg: entry?.used_season_avg || false,
      games_played:   entry?.games_played || 0,
      stats,
    });
  } catch (err) {
    serverError(res, err, 'FantasyTeams');
  }
});

// GET /api/fantasy-teams/mine/gameday — per-player FTP + opponent for today + transfer window
router.get('/mine/gameday', auth, async (req, res) => {
  try {
    const { data: team } = await supabase
      .from('fantasy_teams')
      .select('id, formation, fantasy_rosters(player_id)')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!team) return res.json(null);

    const playerIds = (team.fantasy_rosters || []).map(r => r.player_id);

    const etStr       = new Date().toLocaleString('en-US', { timeZone: 'America/New_York' });
    const et          = new Date(etStr);
    const fmt         = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    const todayStr    = fmt(et);
    const etYesterday = new Date(et); etYesterday.setDate(et.getDate() - 1);
    const yesterdayStr = fmt(etYesterday);
    const etNext7     = new Date(et); etNext7.setDate(et.getDate() + 7);
    const nextStr     = fmt(etNext7);

    const activeRound = await getActiveRound(todayStr);
    const roundTurnDates = activeRound ? await getRoundTurnDates(activeRound.id) : [];

    const [
      { data: todayGames },
      { data: lastNightGames },
      { data: dbUpcoming },
      { data: playerRows },
      { data: roundGames },
    ] = await Promise.all([
      supabase.from('nba_games')
        .select('id, status, game_time, home_abbr, away_abbr')
        .eq('game_date', todayStr)
        .order('game_time', { ascending: true }),

      supabase.from('nba_games')
        .select('id')
        .eq('game_date', yesterdayStr),

      supabase.from('nba_games')
        .select('id, status, game_time, game_date, home_abbr, away_abbr')
        .gte('game_date', todayStr)
        .lte('game_date', nextStr)
        .neq('status', 'final')
        .order('game_date', { ascending: true })
        .order('game_time', { ascending: true }),

      playerIds.length
        ? supabase.from('nba_players').select('id, team_abbr').in('id', playerIds)
        : Promise.resolve({ data: [] }),

      roundTurnDates.length
        ? supabase.from('nba_games')
            .select('id, game_date, status')
            .in('game_date', roundTurnDates)
        : Promise.resolve({ data: [] }),
    ]);

    const lastNightGameIds = (lastNightGames || []).map(g => g.id);
    const roundGameIds     = (roundGames     || []).map(g => String(g.id));

    const [playerStatsRaw, lastNightStatsRaw] = await Promise.all([
      roundGameIds.length && playerIds.length
        ? supabase.from('player_game_stats')
            .select('player_id, game_id, pts, reb, ast, stl, blk, turnovers, fg3m, fgm, fga, ftm, fta, fantasy_points, is_live')
            .in('player_id', playerIds)
            .in('game_id', roundGameIds)
        : Promise.resolve({ data: [] }),

      lastNightGameIds.length && playerIds.length
        ? supabase.from('player_game_stats')
            .select('player_id, pts, reb, ast, stl, blk, turnovers, fg3m, fgm, fga, ftm, fta, fantasy_points')
            .in('player_id', playerIds)
            .in('game_id', lastNightGameIds)
            .eq('is_live', false)
        : Promise.resolve({ data: [] }),
    ]);

    const playerStatsMap = {};
    for (const s of (playerStatsRaw.data || [])) {
      const pid = String(s.player_id);
      if (!playerStatsMap[pid]) {
        playerStatsMap[pid] = {
          pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, to: 0,
          fg3m: 0, fgm: 0, fga: 0, ftm: 0, fta: 0,
          fantasy_points: 0, is_live: false, game_count: 0,
        };
      }
      const p = playerStatsMap[pid];
      p.pts += s.pts||0; p.reb += s.reb||0; p.ast += s.ast||0;
      p.stl += s.stl||0; p.blk += s.blk||0; p.to += s.turnovers||0;
      p.fg3m += s.fg3m||0; p.fgm += s.fgm||0; p.fga += s.fga||0;
      p.ftm += s.ftm||0; p.fta += s.fta||0;
      p.fantasy_points += s.fantasy_points||0;
      if (s.is_live) p.is_live = true;
      p.game_count++;
    }
    const playerStats = playerStatsMap;

    const yesterdayInRound = roundTurnDates.includes(yesterdayStr);
    const lastNightStats = !yesterdayInRound ? {} : Object.fromEntries((lastNightStatsRaw.data || []).map(s => [String(s.player_id), {
      pts: s.pts||0, reb: s.reb||0, ast: s.ast||0, stl: s.stl||0, blk: s.blk||0,
      to: s.turnovers||0, fg3m: s.fg3m||0, fgm: s.fgm||0, fga: s.fga||0,
      ftm: s.ftm||0, fta: s.fta||0, fantasy_points: s.fantasy_points||0,
    }]));

    const teamAbbrs  = new Set((playerRows || []).map(p => p.team_abbr).filter(Boolean));
    const teamGameMap = {};

    for (const g of (todayGames || [])) {
      if (teamAbbrs.has(g.home_abbr) && !teamGameMap[g.home_abbr]) teamGameMap[g.home_abbr] = { ...g, game_date: todayStr };
      if (teamAbbrs.has(g.away_abbr) && !teamGameMap[g.away_abbr]) teamGameMap[g.away_abbr] = { ...g, game_date: todayStr };
    }

    for (const g of (dbUpcoming || [])) {
      if (teamAbbrs.has(g.home_abbr) && !teamGameMap[g.home_abbr]) teamGameMap[g.home_abbr] = g;
      if (teamAbbrs.has(g.away_abbr) && !teamGameMap[g.away_abbr]) teamGameMap[g.away_abbr] = g;
    }

    const missingTeams = [...teamAbbrs].filter(t => !teamGameMap[t]);
    if (missingTeams.length) {
      const { getScoreboard } = require('../services/nba.service');

      const days = Array.from({ length: 8 }, (_, offset) => {
        const d = new Date(et);
        d.setDate(d.getDate() + offset);
        return { year: String(d.getFullYear()), month: String(d.getMonth()+1).padStart(2,'0'), day: String(d.getDate()).padStart(2,'0'), date: fmt(d) };
      });

      const scoreboards = await Promise.all(
        days.map(d => getScoreboard(d.year, d.month, d.day).catch(() => null))
      );

      for (let i = 0; i < days.length; i++) {
        const raw = scoreboards[i];
        if (!raw) continue;
        for (const e of (raw.events || [])) {
          const comp = e.competitions?.[0] || {};
          const home = comp.competitors?.find(c => c.homeAway === 'home');
          const away = comp.competitors?.find(c => c.homeAway === 'away');
          if (!home || !away) continue;
          if (e.status?.type?.completed === true) continue;
          const ha = home.team?.abbreviation || '';
          const aa = away.team?.abbreviation || '';
          const gameTime = e.date
            ? new Date(e.date).toLocaleTimeString('hr', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zagreb' })
            : '';
          const entry = { id: e.id, game_date: days[i].date, home_abbr: ha, away_abbr: aa, game_time: gameTime, game_iso: e.date || null, status: 'scheduled' };
          if (missingTeams.includes(ha) && !teamGameMap[ha]) teamGameMap[ha] = entry;
          if (missingTeams.includes(aa) && !teamGameMap[aa]) teamGameMap[aa] = entry;
        }
      }
    }

    let playerGames = {};
    for (const p of (playerRows || [])) {
      if (!p.team_abbr) continue;
      const game = teamGameMap[p.team_abbr];
      if (!game) continue;
      const isHome  = game.home_abbr === p.team_abbr;
      const isToday = game.game_date === todayStr;
      playerGames[String(p.id)] = {
        gameId:     game.id,
        opponent:   isHome ? game.away_abbr : game.home_abbr,
        gameTime:   isToday ? (game.game_time || '') : game.game_date,
        gameStatus: game.status,
        homeAway:   isHome ? 'home' : 'away',
        isToday,
      };
    }

    const anyLive = (todayGames || []).some(g => g.status === 'live');
    const inActiveRound = !!activeRound;

    const activeToday = (todayGames || []).some(g => g.status !== 'final');

    let firstTodayGame = null;
    if ((todayGames || []).length) {
      const sorted = [...todayGames].sort((a, b) => {
        const ta = a.game_time || '23:59';
        const tb = b.game_time || '23:59';
        const ha = parseInt(ta) < 6 ? parseInt(ta) + 24 : parseInt(ta);
        const hb = parseInt(tb) < 6 ? parseInt(tb) + 24 : parseInt(tb);
        return ha - hb || ta.localeCompare(tb);
      });
      const g = sorted[0];
      let gameIso = null;
      if (g.game_time) {
        const [hh, mm] = g.game_time.split(':').map(Number);
        const cetDate = hh < 6
          ? new Date(new Date(todayStr + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10)
          : todayStr;
        gameIso = new Date(`${cetDate}T${String(hh).padStart(2,'0')}:${String(mm||0).padStart(2,'0')}:00`).toISOString();
      }
      firstTodayGame = {
        game_date: todayStr,
        game_time: g.game_time || '',
        game_iso:  gameIso,
      };
    }

    const futureGames = Object.values(teamGameMap)
      .filter(g => g.game_date > todayStr)
      .sort((a, b) => a.game_date.localeCompare(b.game_date) || (a.game_iso||a.game_time||'').localeCompare(b.game_iso||b.game_time||''));
    const nextFutureGame = (dbUpcoming || []).find(g => g.game_date > todayStr) || futureGames[0] || null;

    const nextGame   = firstTodayGame || nextFutureGame;
    const seasonOver = !activeToday && !nextGame;

    let swapWindowOpen = false;
    if (inActiveRound && !seasonOver) {
      if (anyLive || (todayGames || []).some(g => g.status === 'final')) {
        swapWindowOpen = false;
      } else if (firstTodayGame?.game_iso) {
        const tipoff = new Date(firstTodayGame.game_iso).getTime();
        swapWindowOpen = Date.now() < tipoff - 15 * 60 * 1000;
      } else {
        swapWindowOpen = true;
      }
    }

    const swapDIso = swapWindowOpen && firstTodayGame?.game_iso
                       ? new Date(new Date(firstTodayGame.game_iso).getTime() - 15 * 60 * 1000).toISOString()
                       : null;

    res.json({
      formation:          team.formation || '2-2-1',
      playerStats,
      playerGames,
      lastNightStats,
      transferWindowOpen: !seasonOver && !anyLive && !(inActiveRound && (roundGames || []).some(g => g.status === 'live' || g.status === 'final')),
      transferLockReason: seasonOver ? 'Season ended' : anyLive ? 'Game in progress' : (inActiveRound && (roundGames || []).some(g => g.status === 'live' || g.status === 'final')) ? 'Round in progress' : '',
      swapWindowOpen,
      swapDeadlineIso:    swapDIso,
      seasonOver,
      nextGameDate:       nextGame?.game_date || null,
      nextGameTime:       nextGame?.game_time || null,
      nextGameIso:        nextGame?.game_iso || null,
      gameDayFtp:         Math.round(Object.values(playerStats).reduce((s, p) => s + (p.fantasy_points||0), 0) * 100) / 100,
    });
  } catch (err) {
    serverError(res, err, 'FantasyTeams');
  }
});

// PUT /api/fantasy-teams/mine/lineup — save formation / captain / position swaps
router.put('/mine/lineup', auth, async (req, res) => {
  try {
    const result = await updateLineup(req.user.id, req.body);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ success: true });
  } catch (err) {
    serverError(res, err, 'FantasyTeams');
  }
});

module.exports = router;
