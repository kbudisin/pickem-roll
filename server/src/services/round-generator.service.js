const supabase = require('./supabase');
const { getScoreboard } = require('./nba.service');
const { SEASON } = require('../config/constants');

const ALL_TEAMS = [
  'ATL','BOS','BRK','CHI','CHA','CLE','DAL','DEN','DET','GSW',
  'HOU','IND','LAC','LAL','MEM','MIA','MIL','MIN','NOP','NYK',
  'OKC','ORL','PHI','PHX','POR','SAC','SAS','TOR','UTA','WAS',
];

const ESPN_ABBR_MAP = {
  'WSH': 'WAS', 'BKN': 'BRK', 'NY': 'NYK', 'GS': 'GSW',
  'UTAH': 'UTA', 'SA': 'SAS', 'NO': 'NOP',
};

const MAX_REST = 1;
const LOOK_AHEAD_DAYS = 21;
const MAX_ROUND_DAYS = 5;

function dateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDays(dateString, n) {
  const d = new Date(dateString + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return dateStr(d);
}

function parseTeamsFromScoreboard(data) {
  const teams = new Set();
  for (const e of (data?.events || [])) {
    const comp = e.competitions?.[0] || {};
    for (const c of (comp.competitors || [])) {
      const raw = c.team?.abbreviation;
      if (raw) teams.add(ESPN_ABBR_MAP[raw] || raw);
    }
  }
  return teams;
}

async function fetchSchedule(startDate, days) {
  const schedule = {};
  for (let i = 0; i < days; i++) {
    const d = addDays(startDate, i);
    const [y, m, day] = d.split('-');
    try {
      const data = await getScoreboard(y, m, day);
      const teams = parseTeamsFromScoreboard(data);
      if (teams.size > 0) {
        schedule[d] = [...teams];
      }
    } catch {
      // no games or API error — skip
    }
    // Rate limit
    await new Promise(r => setTimeout(r, 400));
  }
  return schedule;
}

function groupIntoRounds(schedule, maxRest = MAX_REST) {
  const dates = Object.keys(schedule).sort();
  const rounds = [];
  let i = 0;

  while (i < dates.length) {
    const turnDates = [];
    const covered = new Set();

    for (let j = i; j < dates.length && turnDates.length < MAX_ROUND_DAYS; j++) {
      turnDates.push(dates[j]);
      schedule[dates[j]].forEach(t => covered.add(t));

      const rest = ALL_TEAMS.filter(t => !covered.has(t));
      if (rest.length <= maxRest) {
        rounds.push({
          dates: [...turnDates],
          teams_covered: covered.size,
          rest: rest,
        });
        i = j + 1;
        break;
      }

      if (j === dates.length - 1 || turnDates.length === MAX_ROUND_DAYS) {
        rounds.push({
          dates: [...turnDates],
          teams_covered: covered.size,
          rest: ALL_TEAMS.filter(t => !covered.has(t)),
        });
        i = j + 1;
        break;
      }
    }

    if (turnDates.length === 0) {
      i++;
    }
  }

  return rounds;
}

async function generateUpcomingRounds() {
  try {
    // Find the last round's end_date
    const { data: lastRound } = await supabase
      .from('rounds')
      .select('round_number, end_date')
      .order('round_number', { ascending: false })
      .limit(1)
      .maybeSingle();

    const lastRoundNum = lastRound?.round_number || 0;
    const startDate = lastRound ? addDays(lastRound.end_date, 1) : null;

    if (!startDate) {
      console.log('[RoundGen] No existing rounds — skipping auto-generation');
      return { generated: 0 };
    }

    // Don't generate too far ahead
    const today = dateStr(new Date());
    const maxDate = addDays(today, LOOK_AHEAD_DAYS);

    if (startDate > maxDate) {
      console.log(`[RoundGen] Next round starts ${startDate}, too far ahead — skipping`);
      return { generated: 0 };
    }

    // Check if there's already a round covering the start date
    const { data: existing } = await supabase
      .from('turns')
      .select('game_date')
      .eq('game_date', startDate)
      .limit(1);

    if (existing?.length) {
      console.log(`[RoundGen] Turn for ${startDate} already exists — skipping`);
      return { generated: 0 };
    }

    console.log(`[RoundGen] Fetching schedule from ${startDate} (${LOOK_AHEAD_DAYS} days)…`);
    const schedule = await fetchSchedule(startDate, LOOK_AHEAD_DAYS);
    const gameDays = Object.keys(schedule).sort();

    if (!gameDays.length) {
      console.log('[RoundGen] No game days found in range');
      return { generated: 0 };
    }

    const rounds = groupIntoRounds(schedule);
    if (!rounds.length) {
      console.log('[RoundGen] No rounds could be formed');
      return { generated: 0 };
    }

    let generated = 0;
    for (const round of rounds) {
      const roundNum = lastRoundNum + generated + 1;
      const roundStartDate = round.dates[0];
      const roundEndDate = round.dates[round.dates.length - 1];

      // Don't generate rounds that start too far in the future
      if (roundStartDate > maxDate) break;

      const { data: roundRow, error: roundErr } = await supabase
        .from('rounds')
        .insert({
          round_number: roundNum,
          start_date: roundStartDate,
          end_date: roundEndDate,
          status: 'upcoming',
          season: SEASON,
        })
        .select('id')
        .single();

      if (roundErr) {
        console.error(`[RoundGen] Error inserting round ${roundNum}:`, roundErr.message);
        break;
      }

      for (let t = 0; t < round.dates.length; t++) {
        await supabase.from('turns').insert({
          round_id: roundRow.id,
          turn_number: t + 1,
          game_date: round.dates[t],
        });
      }

      console.log(`[RoundGen] Round ${roundNum}: ${roundStartDate} → ${roundEndDate} (${round.dates.length} turns, ${round.teams_covered}/30, rest: ${round.rest.length ? round.rest.join(',') : 'none'})`);
      generated++;
    }

    console.log(`[RoundGen] Generated ${generated} new round(s)`);
    return { generated };
  } catch (err) {
    console.error('[RoundGen] Error:', err.message);
    return { generated: 0, error: err.message };
  }
}

module.exports = { generateUpcomingRounds, groupIntoRounds, fetchSchedule };
