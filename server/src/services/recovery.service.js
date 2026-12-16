const { getScoreboard } = require('./nba.service');
const { parseESPNEvents, buildGameUpsertRow, processGameBoxScore } = require('./espn-parser.service');
const { getActiveRound, getRoundTurnDates, finalizeRound } = require('./round-finalization.service');
const { recalculateAllTeamScores } = require('./team-scoring.service');
const supabase = require('./supabase');

// ─── ET helper ──────────────────────────────────────────────
function getNowET() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
}

// ─── Recover missed round finalization on server restart ──────
async function checkMissedRoundFinalization() {
  try {
    const etNow = getNowET();
    etNow.setDate(etNow.getDate() - 1);
    const yesterdayStr = `${etNow.getFullYear()}-${String(etNow.getMonth() + 1).padStart(2, '0')}-${String(etNow.getDate()).padStart(2, '0')}`;

    const { data: missedRound } = await supabase
      .from('rounds')
      .select('id, round_number, start_date, end_date, status')
      .eq('end_date', yesterdayStr)
      .neq('status', 'finished')
      .limit(1)
      .maybeSingle();

    if (!missedRound) return;

    const { data: existing } = await supabase
      .from('fantasy_team_rounds')
      .select('id')
      .eq('round_id', missedRound.id)
      .limit(1);
    if (existing?.length) {
      await supabase.from('rounds').update({ status: 'finished' }).eq('id', missedRound.id);
      return;
    }

    const turnDates = await getRoundTurnDates(missedRound.id);

    for (const turnDate of turnDates) {
      const [ty, tm, td] = turnDate.split('-');
      const scoreboard = await getScoreboard(ty, tm, td).catch(() => null);
      if (!scoreboard) continue;
      const events = parseESPNEvents(scoreboard);
      if (!events.length) continue;

      if (!events.every(e => e.completed)) {
        console.log(`[Startup] Games on ${turnDate} not all complete — skipping recovery`);
        return;
      }

      const gameRows = events.filter(g => g.id).map(g => buildGameUpsertRow(g, turnDate, 'final'));
      if (gameRows.length) await supabase.from('nba_games').upsert(gameRows, { onConflict: 'id' });

      console.log(`[Startup] Recovering ${events.length} game(s) for ${turnDate}…`);
      for (const game of events) {
        await processGameBoxScore(game.id, true, game);
      }
    }

    await finalizeRound(missedRound);
  } catch (err) {
    console.error('[Startup] checkMissedRoundFinalization error:', err.message);
  }
}

// ─── Backfill missed turn dates in the active round ──────────
async function backfillMissedTurns() {
  try {
    const etNow = getNowET();
    const todayStr = `${etNow.getFullYear()}-${String(etNow.getMonth()+1).padStart(2,'0')}-${String(etNow.getDate()).padStart(2,'0')}`;

    const { data: round } = await supabase
      .from('rounds')
      .select('id, round_number, start_date, end_date, status')
      .in('status', ['active', 'upcoming'])
      .lte('start_date', todayStr)
      .gte('end_date', todayStr)
      .limit(1)
      .maybeSingle();
    if (!round) return;

    const turnDates = await getRoundTurnDates(round.id);
    const pastTurnDates = turnDates.filter(d => d < todayStr);
    if (!pastTurnDates.length) return;

    for (const turnDate of pastTurnDates) {
      const { data: existingGames } = await supabase
        .from('nba_games')
        .select('id, status')
        .eq('game_date', turnDate);
      const allFinal = existingGames?.length > 0 && existingGames.every(g => g.status === 'final');

      let hasStats = false;
      if (allFinal && existingGames.length) {
        const { data: stats } = await supabase
          .from('player_game_stats')
          .select('id')
          .in('game_id', existingGames.map(g => String(g.id)))
          .limit(1);
        hasStats = stats?.length > 0;
      }

      if (hasStats) continue;

      const [ty, tm, td] = turnDate.split('-');
      const scoreboard = await getScoreboard(ty, tm, td).catch(() => null);
      if (!scoreboard) continue;
      const events = parseESPNEvents(scoreboard);
      if (!events.length) continue;
      if (!events.every(e => e.completed)) {
        console.log(`[Backfill] Games on ${turnDate} not all complete — skipping`);
        continue;
      }

      console.log(`[Backfill] Processing ${events.length} game(s) for ${turnDate} (Round ${round.round_number})…`);

      const gameRows = events.filter(g => g.id).map(g => buildGameUpsertRow(g, turnDate, 'final'));
      if (gameRows.length) await supabase.from('nba_games').upsert(gameRows, { onConflict: 'id' });

      for (const game of events) {
        await processGameBoxScore(game.id, true, game);
      }
      console.log(`[Backfill] Done for ${turnDate}`);
    }

    if (pastTurnDates.length) {
      await recalculateAllTeamScores();
    }
  } catch (err) {
    console.error('[Backfill] Error:', err.message);
  }
}

// ─── Recover stale 'scheduled' games that should be final ────
async function recoverStaleGames() {
  try {
    const axios = require('axios');
    const etNow = getNowET();
    const todayStr = `${etNow.getFullYear()}-${String(etNow.getMonth()+1).padStart(2,'0')}-${String(etNow.getDate()).padStart(2,'0')}`;

    const { data: staleGames } = await supabase
      .from('nba_games')
      .select('id, game_date')
      .eq('status', 'scheduled')
      .lt('game_date', todayStr);

    if (!staleGames?.length) return;

    const byDate = {};
    for (const g of staleGames) {
      if (!byDate[g.game_date]) byDate[g.game_date] = [];
      byDate[g.game_date].push(g);
    }

    console.log(`[Recovery] Found ${staleGames.length} stale game(s) across ${Object.keys(byDate).length} date(s)`);

    for (const [dateStr, games] of Object.entries(byDate)) {
      const espnDate = dateStr.replace(/-/g, '');
      try {
        const { data } = await axios.get(
          `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${espnDate}`
        );
        const events = parseESPNEvents(data);
        const completed = events.filter(e => e.completed);
        if (!completed.length) continue;

        const gameRows = completed.filter(g => g.id).map(g => buildGameUpsertRow(g, dateStr, 'final'));
        if (gameRows.length) await supabase.from('nba_games').upsert(gameRows, { onConflict: 'id' });
        for (const g of completed) {
          await processGameBoxScore(g.id, true, g);
        }
        console.log(`[Recovery] Processed ${completed.length} game(s) for ${dateStr}`);
        await new Promise(r => setTimeout(r, 200));
      } catch (err) {
        console.error(`[Recovery] Error on ${dateStr}:`, err.message);
      }
    }

    const staleDates = [...new Set(staleGames.map(g => g.game_date))];
    const { data: affectedRounds } = await supabase
      .from('rounds')
      .select('id, round_number, start_date, end_date, status')
      .lte('start_date', staleDates[staleDates.length - 1])
      .gte('end_date', staleDates[0]);

    for (const round of (affectedRounds || [])) {
      const turnDates = await getRoundTurnDates(round.id);
      if (turnDates.every(d => d >= todayStr)) continue;
      if (turnDates.some(d => d >= todayStr)) {
        console.log(`[Recovery] Round ${round.round_number} still has games today/future — not finalizing`);
        continue;
      }

      const { data: roundGames } = await supabase
        .from('nba_games')
        .select('status')
        .in('game_date', turnDates);
      const allFinal = roundGames?.length > 0 && roundGames.every(g => g.status === 'final');
      if (!allFinal) continue;

      console.log(`[Recovery] Re-finalizing round ${round.round_number}…`);
      await finalizeRound(round);
    }
  } catch (err) {
    console.error('[Recovery] Error:', err.message);
  }
}

module.exports = {
  checkMissedRoundFinalization,
  backfillMissedTurns,
  recoverStaleGames,
};
