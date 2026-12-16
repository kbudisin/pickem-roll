const router  = require('express').Router();
const { serverError } = require('../utils/http-error');
const { getScoreboard, getBoxScore, getInjuries } = require('../services/nba.service');
const { calcFantasyPoints } = require('../services/scoring.service');
const { parseESPNEvents: parseESPNEventsRaw, parseBoxscorePlayers, buildGameUpsertRow } = require('../services/espn-parser.service');
const supabase = require('../services/supabase');
const { recalculateTeamScoresForGames } = require('../services/team-scoring.service');

// ─── ET date helpers ──────────────────────────────────────────
function getETDate(offsetDays = 0) {
  const etStr = new Date().toLocaleString('en-US', { timeZone: 'America/New_York' });
  const et    = new Date(etStr);
  et.setDate(et.getDate() + offsetDays);
  return {
    year:  String(et.getFullYear()),
    month: String(et.getMonth() + 1).padStart(2, '0'),
    day:   String(et.getDate()).padStart(2, '0'),
  };
}

// ─── Map shared ESPN events to dashboard format ─────────────
function parseESPNEvents(data) {
  return parseESPNEventsRaw(data).map(e => ({
    id:        e.id,
    homeTeam:  e.homeAbbr || '—',
    awayTeam:  e.awayAbbr || '—',
    homeScore: e.homeScore,
    awayScore: e.awayScore,
    homeLogo:  e.homeLogo,
    awayLogo:  e.awayLogo,
    status:    e.completed ? 'Final' : e.state === 'in' ? `Q${e.period} ${e.clock}` : e.gameTime,
    completed: e.completed,
    live:      e.state === 'in',
    time:      e.gameTime,
  }));
}

// ─── GET /api/dashboard/last-night ───────────────────────────
router.get('/last-night', async (req, res) => {
  try {
    let games     = [];
    let topPlayer = null;
    let dateLabel = '';

    // ── Find most recent game date directly from DB ───────────
    const { data: latestGame } = await supabase
      .from('nba_games')
      .select('game_date')
      .eq('status', 'final')
      .order('game_date', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (latestGame?.game_date) {
      const ds = latestGame.game_date;
      const [year, month, day] = ds.split('-');

      const { data: dbGames } = await supabase
        .from('nba_games')
        .select('id, home_abbr, away_abbr, home_logo, away_logo, home_score, away_score, status, game_time')
        .eq('game_date', ds);

      if (dbGames?.length) {
        games = dbGames
          .filter(g => g.home_abbr && g.away_abbr)
          .map(g => ({
            id:        g.id,
            homeTeam:  g.home_abbr,
            awayTeam:  g.away_abbr,
            homeLogo:  g.home_logo      || '',
            awayLogo:  g.away_logo      || '',
            homeScore: g.home_score     || 0,
            awayScore: g.away_score     || 0,
            status:    'Final',
            completed: true,
            live:      false,
            time:      g.game_time      || '',
          }));
        dateLabel = `${day}.${month}.${year}`;
        topPlayer = await getTopPlayerFromDb(dbGames.map(g => g.id), dbGames);
        if (!topPlayer) {
          const mappedGames = dbGames.map(g => ({
            id: g.id, homeTeam: g.home_abbr, awayTeam: g.away_abbr,
            homeLogo: g.home_logo, awayLogo: g.away_logo,
          }));
          topPlayer = await getTopPlayerFromBoxscores(mappedGames);
        }
      }
    }

    if (!games.length) // fallback: scan backwards up to 5 days via API
    // ── Scan backwards up to 5 days ──────────────────────────
    for (let offset = -1; offset >= -5; offset--) {
      const d  = getETDate(offset);
      const ds = `${d.year}-${d.month}-${d.day}`;

      // ── Check nba_games in DB ─────────────────────────────
      const { data: dbGames } = await supabase
        .from('nba_games')
        .select('id, home_abbr, away_abbr, home_logo, away_logo, home_score, away_score, status, game_time')
        .eq('game_date', ds);

      if (dbGames?.length) {
        const allFinal = dbGames.every(g => g.status === 'final');

        if (allFinal) {
          // Complete data — read everything from DB
          games = dbGames.map(g => ({
            id:        g.id,
            homeTeam:  g.home_abbr      || '',
            awayTeam:  g.away_abbr      || '',
            homeLogo:  g.home_logo      || '',
            awayLogo:  g.away_logo      || '',
            homeScore: g.home_score     || 0,
            awayScore: g.away_score     || 0,
            status:    'Final',
            completed: true,
            live:      false,
            time:      g.game_time      || '',
          }));

          dateLabel = `${d.day}.${d.month}.${d.year}`;
          topPlayer = await getTopPlayerFromDb(dbGames.map(g => g.id), dbGames);
          break;
        }

        // Games exist but not all final (server crashed mid-game)
        // Fall through to API fallback, then heal the DB
      }

      // ── API fallback (skip pre-season dates) ───────────────
      if (ds < '2026-10-20') continue;
      const raw = await getScoreboard(d.year, d.month, d.day).catch(() => null);
      if (!raw) continue;
      const completed = parseESPNEvents(raw).filter(g => g.completed);
      if (!completed.length) continue;

      games     = completed;
      dateLabel = `${d.day}.${d.month}.${d.year}`;

      // Heal DB — upsert final scores so next request reads from DB
      for (const g of completed) {
        await supabase.from('nba_games').upsert(
          buildGameUpsertRow(g, ds, 'final'),
          { onConflict: 'id' }
        );
      }

      // Top player — try DB first, fallback to boxscore API
      topPlayer = await getTopPlayerFromDb(completed.map(g => g.id), completed.map(g => ({
        home_abbr: g.homeTeam, away_abbr: g.awayTeam,
        home_logo: g.homeLogo, away_logo: g.awayLogo,
      })));

      if (!topPlayer) {
        topPlayer = await getTopPlayerFromBoxscores(completed);
      }
      break;
    }

    res.json({ games, topPlayer, date: dateLabel });
  } catch (err) {
    console.error('[Dashboard] last-night error:', err.message);
    serverError(res, err, 'Dashboard');
  }
});

// ─── Helper: top player from player_game_stats ───────────────
async function getTopPlayerFromDb(gameIds, gamesForLogo) {
  if (!gameIds?.length) return null;

  // Build winner map: gameId → winning team abbreviation (from game data)
  const winnerMap = {};
  for (const g of gamesForLogo) {
    const gid       = String(g.id || '');
    const homeAbbr  = g.home_abbr  || g.homeTeam || '';
    const awayAbbr  = g.away_abbr  || g.awayTeam || '';
    const homeScore = g.home_score ?? g.homeScore ?? 0;
    const awayScore = g.away_score ?? g.awayScore ?? 0;
    winnerMap[gid]  = homeScore > awayScore ? homeAbbr : awayAbbr;
  }

  // Fetch top candidates without nested join (no FK in DB)
  const { data: rows } = await supabase
    .from('player_game_stats')
    .select('player_id, game_id, home_away, pts, reb, oreb, dreb, ast, stl, blk, turnovers, fg3m, fgm, fga, ftm, fta')
    .in('game_id', gameIds)
    .eq('is_live', false)
    .order('fantasy_points', { ascending: false })
    .limit(15);

  if (!rows?.length) return null;

  // Fetch player info separately
  const playerIds = [...new Set(rows.map(r => r.player_id).filter(Boolean))];
  const { data: players } = await supabase
    .from('nba_players')
    .select('id, first_name, last_name, team_abbr, position')
    .in('id', playerIds);
  const playerMap = {};
  for (const p of (players || [])) playerMap[p.id] = p;

  // Recalculate FP correctly for each candidate
  let best = null;
  for (const r of rows) {
    const gid        = String(r.game_id || '');
    const player     = playerMap[r.player_id];
    const teamAbbr   = player?.team_abbr || '';
    const winnerAbbr = winnerMap[gid] || null;
    const teamWin    = winnerAbbr ? teamAbbr === winnerAbbr : false;

    const rawStats = {
      pts: r.pts || 0, reb: r.reb || 0, oreb: r.oreb || 0, dreb: r.dreb || 0,
      ast: r.ast || 0, stl: r.stl || 0, blk: r.blk || 0, to: r.turnovers || 0,
      fg3m: r.fg3m || 0, fgm: r.fgm || 0, fga: r.fga || 0,
      ftm: r.ftm || 0, fta: r.fta || 0, teamWin,
    };
    const fp = calcFantasyPoints(rawStats);
    if (!best || fp > best.fp) best = { r, fp, teamAbbr, teamWin, gid, player };
  }

  if (!best) return null;
  const { r, fp, teamAbbr, teamWin, gid, player } = best;

  let teamLogo = '';
  for (const g of gamesForLogo) {
    if (String(g.id || '') !== gid) continue;
    const homeAbbr = g.home_abbr || g.homeTeam || '';
    const awayAbbr = g.away_abbr || g.awayTeam || '';
    teamLogo = (homeAbbr === teamAbbr ? g.home_logo || g.homeLogo : g.away_logo || g.awayLogo) || '';
    break;
  }
  if (!teamLogo) {
    for (const g of gamesForLogo) {
      const homeAbbr = g.home_abbr || g.homeTeam || '';
      const awayAbbr = g.away_abbr || g.awayTeam || '';
      if (homeAbbr === teamAbbr) { teamLogo = g.home_logo || g.homeLogo || ''; break; }
      if (awayAbbr === teamAbbr) { teamLogo = g.away_logo || g.awayLogo || ''; break; }
    }
  }

  return {
    playerId: String(r.player_id || ''),
    name:     player ? `${player.first_name} ${player.last_name}` : 'Unknown',
    team:     teamAbbr,
    teamLogo,
    teamWon:  teamWin,
    position: player?.position || '—',
    points:   fp,
    stats: {
      pts:  r.pts       || 0, reb:  r.reb       || 0,
      oreb: r.oreb      ?? null, dreb: r.dreb    ?? null,
      ast:  r.ast       || 0, stl:  r.stl       || 0,
      blk:  r.blk       || 0, to:   r.turnovers || 0,
      fg3m: r.fg3m      || 0, fgm:  r.fgm       || 0,
      fga:  r.fga       || 0, ftm:  r.ftm        || 0,
      fta:  r.fta       || 0,
    },
  };
}

// ─── Helper: top player from boxscore API (last resort) ──────
async function getTopPlayerFromBoxscores(games) {
  const boxResults = await Promise.allSettled(games.map(g => getBoxScore(g.id)));

  let best = null;
  for (const result of boxResults) {
    if (result.status !== 'fulfilled') continue;
    for (const p of parseBoxscorePlayers(result.value)) {
      if (!best || p.fantasy_points > best.fantasy_points) best = p;
    }
  }

  if (!best) return null;

  let teamLogo = best.teamLogo || '';
  if (!teamLogo) {
    for (const g of games) {
      if (g.homeTeam === best.team) { teamLogo = g.homeLogo; break; }
      if (g.awayTeam === best.team) { teamLogo = g.awayLogo; break; }
    }
  }

  return {
    playerId: best.id || '',
    name:     best.name,
    team:     best.team,
    teamLogo,
    position: '—',
    points:   best.fantasy_points,
    stats: {
      pts:  best.pts  || 0, reb:  best.reb  || 0, ast:  best.ast  || 0,
      stl:  best.stl  || 0, blk:  best.blk  || 0, to:   best.to   || 0,
      fg3m: best.fg3m || 0, fgm:  best.fgm  || 0, fga:  best.fga  || 0,
      ftm:  best.ftm  || 0, fta:  best.fta  || 0,
    },
  };
}

// ─── GET /api/dashboard/boxscore/:gameId ─────────────────────
router.get('/boxscore/:gameId', async (req, res) => {
  try {
    const gameId = req.params.gameId;

    // Look up home/away from nba_games — authoritative source
    const { data: gameInfo } = await supabase
      .from('nba_games')
      .select('home_abbr, away_abbr')
      .eq('id', gameId)
      .maybeSingle();

    const sort = arr => arr.sort((a, b) => b.fantasy_points - a.fantasy_points);

    const splitByTeam = (players, homeAbbr, awayAbbr) => ({
      homePlayers: sort(players.filter(p => p.team === homeAbbr)),
      awayPlayers: sort(players.filter(p => p.team === awayAbbr)),
    });

    // Try DB — use if rows exist and game is not currently live
    const { data: dbPlayers } = await supabase
      .from('player_game_stats')
      .select('player_id, pts, reb, ast, stl, blk, turnovers, fg3m, fgm, fga, ftm, fta, minutes, fantasy_points, home_away, is_live, starter')
      .eq('game_id', gameId);

    const gameIsLive = dbPlayers?.some(p => p.is_live === true);

    if (dbPlayers?.length && !gameIsLive) {
      // Fetch player info separately (no FK constraint in DB)
      const pids = [...new Set(dbPlayers.map(r => r.player_id).filter(Boolean))];
      const { data: nbaPlayers } = await supabase
        .from('nba_players')
        .select('id, first_name, last_name, team_abbr, position, jersey')
        .in('id', pids);
      const pMap = {};
      for (const p of (nbaPlayers || [])) pMap[p.id] = p;

      const players = dbPlayers.map(r => ({
        id:             String(r.player_id),
        name:           pMap[r.player_id] ? `${pMap[r.player_id].first_name} ${pMap[r.player_id].last_name}` : 'Unknown',
        jersey:         pMap[r.player_id]?.jersey    || '',
        team:           pMap[r.player_id]?.team_abbr || '',
        position:       pMap[r.player_id]?.position  || '—',
        minutes:        r.minutes || '0',
        pts:            r.pts            || 0,
        reb:            r.reb            || 0,
        ast:            r.ast            || 0,
        stl:            r.stl            || 0,
        blk:            r.blk            || 0,
        to:             r.turnovers      || 0,
        fg3m:           r.fg3m           || 0,
        fgm:            r.fgm            || 0,
        fga:            r.fga            || 0,
        ftm:            r.ftm            || 0,
        fta:            r.fta            || 0,
        fantasy_points: r.fantasy_points || 0,
        starter:        r.starter        || false,
      }));

      if (gameInfo?.home_abbr) {
        return res.json({ ...splitByTeam(players, gameInfo.home_abbr, gameInfo.away_abbr) });
      }

      // Fallback: nba_games not found, use home_away field from DB
      const hasHomeAway = dbPlayers.some(p => p.home_away);
      if (hasHomeAway) {
        return res.json({
          homePlayers: sort(players.filter((p, i) => dbPlayers[i]?.home_away === 'home')),
          awayPlayers: sort(players.filter((p, i) => dbPlayers[i]?.home_away === 'away')),
          fromDb: true,
        });
      }

      // Last resort: first two unique teams in result order
      const teams = [...new Set(players.map(p => p.team))];
      return res.json({
        homePlayers: sort(players.filter(p => p.team === teams[0])),
        awayPlayers: sort(players.filter(p => p.team === (teams[1] || ''))),
        fromDb: true,
      });
    }

    // Game is live or not yet in DB — fetch from ESPN API
    const data    = await getBoxScore(gameId);
    const players = parseBoxscorePlayers(data);

    if (!players.length) {
      return res.json({ homePlayers: [], awayPlayers: [] });
    }

    // Fire-and-forget: user's boxscore click triggered a fresh ESPN fetch —
    // write it to Supabase immediately so My Team Realtime doesn't wait for next cron cycle
    if (gameIsLive && players.some(p => p.id)) {
      setImmediate(async () => {
        try {
          for (const p of players) {
            if (!p.id) continue;
            await supabase.from('player_game_stats').upsert({
              player_id:      p.id,
              game_id:        String(gameId),
              pts:            p.pts    || 0,
              reb:            p.reb    || 0,
              oreb:           p.oreb   || 0,
              dreb:           p.dreb   || 0,
              ast:            p.ast    || 0,
              stl:            p.stl    || 0,
              blk:            p.blk    || 0,
              turnovers:      p.to     || 0,
              fg3m:           p.fg3m   || 0,
              fgm:            p.fgm    || 0,
              fga:            p.fga    || 0,
              ftm:            p.ftm    || 0,
              fta:            p.fta    || 0,
              minutes:        String(p.minutes || '0'),
              fantasy_points: p.fantasy_points,
              is_live:        true,
              home_away:      p.homeAway || '',
              updated_at:     new Date().toISOString(),
            }, { onConflict: 'player_id,game_id' });
          }
          await recalculateTeamScoresForGames([String(gameId)]);
        } catch (err) {
          console.error('[Boxscore] Background Supabase sync error:', err.message);
        }
      });
    }

    if (gameInfo?.home_abbr) {
      return res.json(splitByTeam(players, gameInfo.home_abbr, gameInfo.away_abbr));
    }

    // Fallback: try homeAway field from ESPN response, then team order
    const homePlayer = players.find(p => p.homeAway === 'home');
    const homeAbbr   = homePlayer?.team || players[0]?.team || '';
    const awayAbbr   = players.find(p => p.team !== homeAbbr)?.team || '';

    res.json(splitByTeam(players, homeAbbr, awayAbbr));
  } catch (err) {
    console.error('[Dashboard] boxscore error:', err.message);
    serverError(res, err, 'Dashboard');
  }
});

// ─── GET /api/dashboard/today ─────────────────────────────────
router.get('/today', async (req, res) => {
  try {
    const scoresOnly = req.query.scores_only === 'true';

    // ── Try DB first (populated by cron during live window) ──────
    const todayET   = getETDate(0);
    const todayStr  = `${todayET.year}-${todayET.month}-${todayET.day}`;

    const { data: dbGames } = await supabase
      .from('nba_games')
      .select('id, home_team_id, away_team_id, home_abbr, away_abbr, home_logo, away_logo, home_score, away_score, status, period, clock, game_time')
      .eq('game_date', todayStr)
      .order('game_time', { ascending: true });

    if (dbGames?.length) {
      // Sort with overnight awareness: CET times < 06:00 are next-day games
      dbGames.sort((a, b) => {
        const ha = parseInt(a.game_time || '23') < 6 ? parseInt(a.game_time) + 24 : parseInt(a.game_time || '23');
        const hb = parseInt(b.game_time || '23') < 6 ? parseInt(b.game_time) + 24 : parseInt(b.game_time || '23');
        return ha - hb || (a.game_time || '').localeCompare(b.game_time || '');
      });
      const games = dbGames
        .filter(g => g.home_abbr && g.away_abbr)
        .map(g => ({
          id:        g.id,
          homeTeam:  g.home_abbr,
          awayTeam:  g.away_abbr,
          homeLogo:  g.home_logo,
          awayLogo:  g.away_logo,
          homeScore: g.home_score  || 0,
          awayScore: g.away_score || 0,
          status:    g.status === 'live'
                       ? (g.clock ? `Q${g.period} ${g.clock}` : `Q${g.period}`)
                       : g.status === 'final' ? 'Final' : g.game_time,
          completed: g.status === 'final',
          live:      g.status === 'live',
          time:      g.game_time,
        }));

      const dateLabel = `${todayET.day}.${todayET.month}.`;

      if (scoresOnly) {
        return res.json({ games, date: dateLabel });
      }

      // Fetch injuries — use ESPN team IDs stored in nba_games
      const todayTeamIds = new Set();
      const teamIdToAbbr = {};
      for (const g of dbGames) {
        if (g.home_team_id) { todayTeamIds.add(String(g.home_team_id)); teamIdToAbbr[g.home_team_id] = g.home_abbr; }
        if (g.away_team_id) { todayTeamIds.add(String(g.away_team_id)); teamIdToAbbr[g.away_team_id] = g.away_abbr; }
      }

      let injuries = [];
      if (todayTeamIds.size) {
        const injRaw     = await getInjuries().catch(() => null);
        const teamBlocks = injRaw?.injuries || [];
        for (const teamBlock of teamBlocks) {
          const tid = String(teamBlock.id || '');
          if (!todayTeamIds.has(tid)) continue;
          const teamAbbr = teamIdToAbbr[tid] || '';
          for (const inj of (teamBlock.injuries || [])) {
            const player = inj.athlete?.displayName || '';
            if (!player) continue;
            const detailMatch = (inj.shortComment || '').match(/\(([^)]+)\)/);
            injuries.push({
              player,
              team:   teamAbbr,
              status: inj.status || '',
              detail: detailMatch?.[1] || '',
            });
          }
        }
        const rank = s => {
          const l = (s || '').toLowerCase();
          if (l.includes('out'))      return 0;
          if (l.includes('doubtful')) return 1;
          if (l.includes('question')) return 2;
          if (l.includes('probable')) return 3;
          return 4;
        };
        injuries.sort((a, b) => rank(a.status) - rank(b.status));
      }

      return res.json({ games, injuries, date: dateLabel });
    }

    // ── Fallback: no DB data yet — call API ───────────────────────
    let scoreboardRaw = null;
    let chosenDate    = getETDate(0);

    for (let offset = 0; offset <= 7; offset++) {
      const d   = getETDate(offset);
      const raw = await getScoreboard(d.year, d.month, d.day).catch(() => null);
      if (!raw) continue;
      const events = parseESPNEvents(raw);
      const hasActive = events.some(g => !g.completed);
      if (hasActive || (offset === 0 && events.length)) {
        scoreboardRaw = raw;
        chosenDate    = d;
        break;
      }
    }

    const games = scoreboardRaw ? parseESPNEvents(scoreboardRaw) : [];

    // Derive date label from the actual game start time in Zagreb timezone
    let dateLabel = `${chosenDate.day}.${chosenDate.month}.`;
    const firstEventDate = scoreboardRaw?.events?.[0]?.date;
    if (firstEventDate) {
      const zagStr = new Date(firstEventDate).toLocaleString('en-US', { timeZone: 'Europe/Zagreb' });
      const zagD   = new Date(zagStr);
      dateLabel = `${String(zagD.getDate()).padStart(2, '0')}.${String(zagD.getMonth() + 1).padStart(2, '0')}.`;
    }

    if (scoresOnly) {
      return res.json({ games, date: dateLabel });
    }

    // ── Collect today's team IDs + abbr map from scoreboard ──────
    const todayTeamIds  = new Set();
    const teamIdToAbbr  = {};
    for (const e of (scoreboardRaw?.events || [])) {
      const comp = e.competitions?.[0] || {};
      for (const competitor of (comp.competitors || [])) {
        const tid  = String(competitor.team?.id || '');
        const abbr = competitor.team?.abbreviation || '';
        if (tid) { todayTeamIds.add(tid); teamIdToAbbr[tid] = abbr; }
      }
    }

    // ── Fetch all injuries, filter + parse to today's teams ──────
    let injuries = [];
    if (todayTeamIds.size) {
      const raw        = await getInjuries().catch(() => null);
      const teamBlocks = raw?.injuries || [];

      for (const teamBlock of teamBlocks) {
        const tid = String(teamBlock.id || '');
        if (!todayTeamIds.has(tid)) continue;

        const teamAbbr = teamIdToAbbr[tid] || '';

        for (const inj of (teamBlock.injuries || [])) {
          const player = inj.athlete?.displayName || '';
          if (!player) continue;

          // Extract injury type from "(hamstring) is questionable..." pattern
          const detailMatch = (inj.shortComment || '').match(/\(([^)]+)\)/);
          const detail      = detailMatch?.[1] || '';

          injuries.push({
            player,
            team:   teamAbbr,
            status: inj.status || '',
            detail,
          });
        }
      }

      // Sort: Out → Doubtful → Questionable → Probable → rest
      const rank = s => {
        const l = (s || '').toLowerCase();
        if (l.includes('out'))      return 0;
        if (l.includes('doubtful')) return 1;
        if (l.includes('question')) return 2;
        if (l.includes('probable')) return 3;
        return 4;
      };
      injuries.sort((a, b) => rank(a.status) - rank(b.status));
    }

    res.json({ games, injuries, date: dateLabel });
  } catch (err) {
    console.error('[Dashboard] today error:', err.message);
    serverError(res, err, 'Dashboard');
  }
});

module.exports = router;
