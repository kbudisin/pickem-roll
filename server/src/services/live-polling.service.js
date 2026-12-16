const cron = require('node-cron');
const { getScoreboard } = require('./nba.service');
const { parseESPNEvents, parseGameWindow, buildGameUpsertRow, processGameBoxScore } = require('./espn-parser.service');
const { getActiveRound, finalizeRound } = require('./round-finalization.service');
const { recalculateAllTeamScores, recalculateTeamScoresForGames } = require('./team-scoring.service');
const { checkMissedRoundFinalization, recoverStaleGames, backfillMissedTurns } = require('./recovery.service');
const supabase = require('./supabase');

// ─── Active polling window for today ─────────────────────────
let windowStart = null;
let windowEnd   = null;

// ─── Games finalized today (skip re-fetching from API) ────────
const finalizedGames = new Set();

// ─── Track which round has been finalized ────────────────────
let roundFinalizedId = null;

// ─── DST-aware ET helpers ─────────────────────────────────────
function getNowET() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
}

function getTodayET() {
  const et = getNowET();
  return {
    year:  String(et.getFullYear()),
    month: String(et.getMonth() + 1).padStart(2, '0'),
    day:   String(et.getDate()).padStart(2, '0'),
  };
}

function getETOffset() {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'America/New_York',
    timeZoneName: 'shortOffset',
  }).formatToParts(new Date());
  const tz = parts.find(p => p.type === 'timeZoneName')?.value || 'GMT-5';
  const match = tz.match(/GMT([+-]\d+)/);
  const h = match ? parseInt(match[1]) : -5;
  return `${h >= 0 ? '+' : '-'}${String(Math.abs(h)).padStart(2, '0')}:00`;
}

function isGameTime() {
  if (!windowStart || !windowEnd) return false;
  const now = new Date();
  return now >= windowStart && now <= windowEnd;
}

// ─── Daily schedule check ─────────────────────────────────────
async function checkTodaySchedule() {
  try {
    const { year, month, day } = getTodayET();
    const dateStr = `${year}-${month}-${day}`;

    const activeRound = await getActiveRound(dateStr);
    if (activeRound && roundFinalizedId !== activeRound.id) {
      if (finalizedGames.size > 0) {
        finalizedGames.clear();
        console.log('[Polling] New day — reset game finalization tracker');
      }
    }
    const scoreboard = await getScoreboard(year, month, day);
    const events     = parseESPNEvents(scoreboard);

    if (!events.length) {
      windowStart = null;
      windowEnd   = null;
      console.log('[Polling] No games today — polling disabled');
      return;
    }

    const parsed = parseGameWindow(events);

    if (parsed) {
      windowStart = parsed.start;
      windowEnd   = parsed.end;
    } else {
      const offset = getETOffset();
      windowStart = new Date(`${year}-${month}-${day}T18:00:00${offset}`);
      const nextDay = new Date(`${year}-${month}-${day}T00:00:00${offset}`);
      nextDay.setDate(nextDay.getDate() + 1);
      const nd = nextDay.toISOString().slice(0, 10);
      windowEnd = new Date(`${nd}T02:00:00${offset}`);
    }

    console.log(
      `[Polling] ${events.length} game(s) today — window: ` +
      `${windowStart.toLocaleTimeString('en-US', { timeZone: 'America/New_York' })} – ` +
      `${windowEnd.toLocaleTimeString('en-US', { timeZone: 'America/New_York' })} ET`
    );

    const round = await getActiveRound(dateStr);
    if (round && round.status === 'upcoming') {
      await supabase.from('rounds').update({ status: 'active' }).eq('id', round.id);
      console.log(`[Polling] Round ${round.round_number} marked as active`);
    }
  } catch (err) {
    console.error('[Polling] Schedule check error:', err.message);
  }
}

// ─── Upsert scoreboard into nba_games ────────────────────────
async function upsertScoreboard(events) {
  const today = getTodayET();
  const gameDate = `${today.year}-${today.month}-${today.day}`;

  for (const g of events) {
    if (!g.id) continue;
    await supabase
      .from('nba_games')
      .upsert(buildGameUpsertRow(g, gameDate), { onConflict: 'id' });
  }
}

// ─── Main polling function ────────────────────────────────────
async function pollLiveGames() {
  if (!isGameTime()) return;

  try {
    const { year, month, day } = getTodayET();
    const scoreboard = await getScoreboard(year, month, day);
    const events     = parseESPNEvents(scoreboard);

    const liveGames      = events.filter(g => g.state === 'in');
    const completedGames = events.filter(g => g.completed && g.state === 'post');

    if (!liveGames.length && !completedGames.length) return;

    await upsertScoreboard(events);

    if (liveGames.length) {
      console.log(`[Polling] ${liveGames.length} live game(s)`);
    }

    for (const game of liveGames) {
      await processGameBoxScore(game.id, false);
    }

    const pendingFinalize = completedGames.filter(g => !finalizedGames.has(g.id));
    for (const game of pendingFinalize) {
      const count = await processGameBoxScore(game.id, true, game);
      if (count > 0) {
        finalizedGames.add(String(game.id));
        console.log(`[Polling] Finalized game ${game.id} (${count} players)`);
      }
    }

    if (liveGames.length || pendingFinalize.length) {
      await recalculateAllTeamScores();
    }

    // ── Round finalization ──────────────────────────────────────
    const dateStr = `${year}-${month}-${day}`;

    if (
      pendingFinalize.length > 0
      && liveGames.length === 0
      && events.length > 0
      && events.every(g => g.completed)
    ) {
      const round = await getActiveRound(dateStr);
      if (round && roundFinalizedId !== round.id) {
        const isLastTurn = dateStr === round.end_date;
        if (isLastTurn) {
          await finalizeRound(round);
          roundFinalizedId = round.id;
        } else {
          console.log(`[Polling] All games done for ${dateStr} (turn within round ${round.round_number}), waiting for last turn ${round.end_date}`);
        }
      }
    }

  } catch (err) {
    console.error('[Polling] Error:', err.message);
  }
}

// ─── Start cron jobs ──────────────────────────────────────────
function startLivePolling() {
  console.log('[Polling] Live scoring service started');

  checkTodaySchedule();
  recoverStaleGames();
  backfillMissedTurns();
  checkMissedRoundFinalization();

  cron.schedule('0 11 * * *', checkTodaySchedule, { timezone: 'America/New_York' });
  cron.schedule('0 18 * * *', checkTodaySchedule, { timezone: 'America/New_York' });
  cron.schedule('*/30 * * * * *', pollLiveGames);
}

function getGameWindow() { return { windowStart, windowEnd }; }

module.exports = {
  startLivePolling,
  pollLiveGames,
  checkTodaySchedule,
  getGameWindow,
  // Re-export for consumers that still import from live-polling
  parseESPNEvents,
  processGameBoxScore,
  recalculateTeamScoresForGames,
  finalizeRound,
  getActiveRound,
  getRoundTurnDates: require('./round-finalization.service').getRoundTurnDates,
  calcSlotMultiplier: require('./scoring.service').calcSlotMultiplier,
  backfillMissedTurns,
};
