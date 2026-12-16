const router = require('express').Router();
const { serverError } = require('../utils/http-error');
const { runFullSeed, runStatsSeed } = require('../services/seed.service');
const { getScoreboard, getPlayerSplits, getPlayerStats } = require('../services/nba.service');
const { parseESPNEvents, buildGameUpsertRow, processGameBoxScore } = require('../services/espn-parser.service');
const { finalizeRound } = require('../services/round-finalization.service');
const { recalculateTeamScoresForGames } = require('../services/team-scoring.service');
const supabase = require('../services/supabase');
const axios = require('axios');

// Protect with a secret header so it's not publicly accessible
function checkSecret(req, res, next) {
  const secret = req.headers['x-seed-secret'];
  if (!process.env.SEED_SECRET || secret !== process.env.SEED_SECRET) {
    return res.status(401).json({ error: 'Unauthorized — provide x-seed-secret header' });
  }
  next();
}

// POST /api/seed/teams-rosters
// Seeds all 30 teams + rosters (~30 sec)
router.post('/teams-rosters', checkSecret, async (req, res) => {
  res.json({ message: 'Full seed started. Check server logs.' });
  runFullSeed()
    .then(() => console.log('[Seed Route] Full seed complete'))
    .catch(err => console.error('[Seed Route] Full seed error:', err.message));
});

// POST /api/seed/stats
// Seeds player season stats — run AFTER teams-rosters (~3-5 min)
router.post('/stats', checkSecret, async (req, res) => {
  const season = req.body?.season || '2026-27';
  res.json({ message: `Stats seed started for season ${season}. Check server logs.` });
  runStatsSeed(season)
    .then(() => console.log('[Seed Route] Stats seed complete'))
    .catch(err => console.error('[Seed Route] Stats seed error:', err.message));
});

// GET /api/seed/status — check how many players/teams are in DB
router.get('/status', checkSecret, async (req, res) => {
  const [{ count: teamCount }, { count: playerCount }, { count: statsCount }] =

    await Promise.all([
      supabase.from('nba_teams').select('*', { count: 'exact', head: true }),
      supabase.from('nba_players').select('*', { count: 'exact', head: true }),
      supabase.from('player_season_avgs').select('*', { count: 'exact', head: true }),
    ]);

  res.json({
    nba_teams:           teamCount  || 0,
    nba_players:         playerCount || 0,
    player_season_avgs:  statsCount  || 0,
  });
});

// POST /api/seed/backfill-games?date=2026-05-25
// Fetches scoreboard + box scores from ESPN for any date, upserts stats,
// recalculates team scores with multipliers, and finalizes the round.
// Add ?force=true to re-finalize a round that was already saved.
router.post('/backfill-games', checkSecret, async (req, res) => {
  try {
    // Resolve date — query param, body, or yesterday ET
    let dateStr = req.query.date || req.body?.date;
    if (!dateStr) {
      const et = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
      et.setDate(et.getDate() - 1);
      dateStr = et.toISOString().slice(0, 10);
    }

    const [year, month, day] = dateStr.split('-');

    // Fetch scoreboard from ESPN
    const scoreboard = await getScoreboard(year, month, day);
    const events     = parseESPNEvents(scoreboard);
    const completed  = events.filter(e => e.completed);

    if (!completed.length) {
      return res.json({ message: `No completed games found for ${dateStr}`, games: 0 });
    }

    res.json({ message: `Backfill started for ${dateStr} — ${completed.length} game(s). Check server logs.` });

    // 1) Bulk upsert all completed games to nba_games as 'final'
    const gameRows = completed.filter(g => g.id).map(g => buildGameUpsertRow(g, dateStr, 'final'));
    if (gameRows.length) await supabase.from('nba_games').upsert(gameRows, { onConflict: 'id' });

    // 2) Fetch box scores and upsert player stats (is_live = false)
    for (const game of completed) {
      await processGameBoxScore(game.id, true, game);
    }

    // 3) Recalculate team scores with position_slot multipliers for all roster players
    const gameIds = completed.map(g => String(g.id));
    await recalculateTeamScoresForGames(gameIds);

    // 4) Finalize round (snapshot + roll round_points into total_points)
    const force = req.query.force === 'true' || req.body?.force === true;
    const { data: existing } = await supabase
      .from('fantasy_team_rounds')
      .select('id')
      .eq('game_date', dateStr)
      .limit(1);

    if (!existing?.length || force) {
      const action = force && existing?.length ? 'Force re-finalizing' : 'Finalizing';
      console.log(`[Backfill] ${action} round for ${dateStr}…`);
      await finalizeRound(dateStr);
    } else {
      console.log(`[Backfill] Round for ${dateStr} already finalized — use ?force=true to re-finalize`);
    }

    console.log(`[Backfill] Done for ${dateStr}`);
  } catch (err) {
    console.error('[Backfill] Error:', err.message);
  }
});

// POST /api/seed/finalize-round?date=2026-06-08
// Finalizes a round using stats already in the DB. Use when stats exist but round wasn't snapshotted.
router.post('/finalize-round', checkSecret, async (req, res) => {
  try {
    let dateStr = req.query.date || req.body?.date;
    if (!dateStr) {
      return res.status(400).json({ error: 'Provide ?date=YYYY-MM-DD' });
    }

    // Check already finalized
    const { data: existing } = await supabase
      .from('fantasy_team_rounds')
      .select('id')
      .eq('game_date', dateStr)
      .limit(1);

    if (existing?.length) {
      return res.json({ message: `Round for ${dateStr} already finalized` });
    }

    // Get game IDs for this date
    const { data: games } = await supabase
      .from('nba_games')
      .select('id')
      .eq('game_date', dateStr);

    if (!games?.length) {
      return res.status(404).json({ error: `No games found for ${dateStr}` });
    }

    const gameIds = games.map(g => g.id);

    // Compute round_points for each team from existing stats
    const { data: rosters } = await supabase
      .from('fantasy_rosters')
      .select('fantasy_team_id, player_id')
      .eq('is_starter', true);

    const teamMap = {};
    for (const row of (rosters || [])) {
      if (!teamMap[row.fantasy_team_id]) teamMap[row.fantasy_team_id] = [];
      teamMap[row.fantasy_team_id].push(row.player_id);
    }

    for (const [teamId, playerIds] of Object.entries(teamMap)) {
      const { data: stats } = await supabase
        .from('player_game_stats')
        .select('fantasy_points')
        .in('player_id', playerIds)
        .in('game_id', gameIds);

      const total = Math.round(
        (stats || []).reduce((s, r) => s + (r.fantasy_points || 0), 0) * 100
      ) / 100;

      await supabase
        .from('fantasy_teams')
        .update({ round_points: total })
        .eq('id', teamId);
    }

    await finalizeRound(dateStr);
    res.json({ message: `Round finalized for ${dateStr}` });
  } catch (err) {
    serverError(res, err, 'Seed');
  }
});

// GET /api/seed/debug-player/:id — inspect raw splits + stats API response
router.get('/debug-player/:id', checkSecret, async (req, res) => {
  try {
    const id = req.params.id;
    const [splitsRaw, statsRaw] = await Promise.allSettled([
      getPlayerSplits(id, '2025', 'perGame'),
      getPlayerStats(id),
    ]);
    res.json({
      splits: splitsRaw.status === 'fulfilled' ? splitsRaw.value : { error: splitsRaw.reason?.message },
      stats:  statsRaw.status  === 'fulfilled' ? statsRaw.value  : { error: statsRaw.reason?.message  },
    });
  } catch (err) {
    serverError(res, err, 'Seed');
  }
});

// POST /api/seed/schedule
// Seeds ALL regular-season games (Oct 20 – Apr 13) from ESPN scoreboard API.
// Games are inserted as 'scheduled'; existing games are NOT overwritten.
router.post('/schedule', checkSecret, async (req, res) => {

  const season   = req.body?.season || '2026-27';
  const startStr = req.body?.start  || '2026-10-20';
  const endStr   = req.body?.end    || '2027-04-13';

  res.json({ message: `Schedule seed started (${startStr} → ${endStr}). Check server logs.` });

  (async () => {
    let totalInserted = 0;
    let totalSkipped  = 0;
    let daysCovered   = 0;

    const start = new Date(startStr + 'T12:00:00Z');
    const end   = new Date(endStr   + 'T12:00:00Z');

    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const dateStr = d.toISOString().slice(0, 10);
      const espnDate = dateStr.replace(/-/g, '');
      daysCovered++;

      try {
        const { data } = await axios.get(
          `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${espnDate}`
        );

        const events = data?.events || [];
        if (!events.length) continue;

        for (const ev of events) {
          const comp = ev.competitions?.[0] || {};
          const home = comp.competitors?.find(c => c.homeAway === 'home') || {};
          const away = comp.competitors?.find(c => c.homeAway === 'away') || {};
          const statusObj = ev.status?.type || {};

          const gameId = String(ev.id || '');
          if (!gameId) continue;

          let status = 'scheduled';
          if (statusObj.completed) status = 'final';
          else if (statusObj.state === 'in') status = 'live';

          const gameTime = ev.date
            ? new Date(ev.date).toLocaleTimeString('hr', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zagreb' })
            : '';

          const row = {
            id:              gameId,
            game_date:       dateStr,
            home_team_id:    String(home.team?.id || ''),
            away_team_id:    String(away.team?.id || ''),
            home_score:      parseInt(home.score) || 0,
            away_score:      parseInt(away.score) || 0,
            status,
            period:          ev.status?.period || 0,
            clock:           ev.status?.displayClock || '',
            home_abbr:       home.team?.abbreviation || '',
            away_abbr:       away.team?.abbreviation || '',
            home_logo:       home.team?.logo || '',
            away_logo:       away.team?.logo || '',
            game_time:       gameTime,
            updated_at:      new Date().toISOString(),
          };

          const { error } = await supabase
            .from('nba_games')
            .upsert(row, { onConflict: 'id', ignoreDuplicates: false });

          if (error) {
            console.error(`[Schedule] upsert error for game ${gameId}:`, error.message);
          } else {
            totalInserted++;
          }
        }

        if (daysCovered % 20 === 0) {
          console.log(`[Schedule] Progress: ${daysCovered} days, ${totalInserted} games so far…`);
        }

        // Small delay to be nice to ESPN
        await new Promise(r => setTimeout(r, 100));
      } catch (err) {
        console.error(`[Schedule] Error on ${dateStr}:`, err.message);
      }
    }

    console.log(`[Schedule] Done! ${daysCovered} days, ${totalInserted} games inserted/updated, ${totalSkipped} skipped`);
  })().catch(err => console.error('[Schedule] Fatal:', err.message));
});

module.exports = router;
