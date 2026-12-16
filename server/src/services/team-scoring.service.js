const supabase = require('./supabase');
const { calcSlotMultiplier } = require('./scoring.service');
const { getActiveRound, getRoundTurnDates } = require('./round-finalization.service');

// ─── ET date helper (shared with live-polling) ──────────────
function getTodayET() {
  const et = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
  return {
    year:  String(et.getFullYear()),
    month: String(et.getMonth() + 1).padStart(2, '0'),
    day:   String(et.getDate()).padStart(2, '0'),
  };
}

// ─── Recalculate all fantasy team scores (live round_points) ─
async function recalculateAllTeamScores() {
  try {
    const { year, month, day } = getTodayET();
    const dateStr = `${year}-${month}-${day}`;

    const round = await getActiveRound(dateStr);
    if (!round) return;

    const turnDates = await getRoundTurnDates(round.id);
    if (!turnDates.length) return;

    const { data: roundGames } = await supabase
      .from('nba_games')
      .select('id')
      .in('game_date', turnDates);

    if (!roundGames?.length) return;
    const gameIds = roundGames.map(g => g.id);

    const { data: teams } = await supabase
      .from('fantasy_teams')
      .select('id, captain_player_id');

    if (!teams?.length) return;

    const { data: rosters } = await supabase
      .from('fantasy_rosters')
      .select('fantasy_team_id, player_id, position_slot');

    if (!rosters?.length) return;

    const teamRosterMap = {};
    for (const row of rosters) {
      if (!teamRosterMap[row.fantasy_team_id]) teamRosterMap[row.fantasy_team_id] = [];
      teamRosterMap[row.fantasy_team_id].push({ player_id: row.player_id, position_slot: row.position_slot });
    }

    for (const team of teams) {
      const slots     = teamRosterMap[team.id] || [];
      const captainId = team.captain_player_id ? String(team.captain_player_id) : null;
      if (!slots.length) continue;

      const playerIds = slots.map(r => r.player_id);

      const { data: stats } = await supabase
        .from('player_game_stats')
        .select('player_id, fantasy_points')
        .in('player_id', playerIds)
        .in('game_id', gameIds);

      const fpMap = {};
      for (const s of (stats || [])) {
        const pid = String(s.player_id);
        fpMap[pid] = (fpMap[pid] || 0) + (s.fantasy_points || 0);
      }

      const total = slots.reduce((sum, slot) => {
        const fp   = fpMap[String(slot.player_id)] || 0;
        const mult = calcSlotMultiplier(slot.position_slot, slot.player_id, captainId);
        return sum + fp * mult;
      }, 0);

      await supabase
        .from('fantasy_teams')
        .update({
          round_points: Math.round(total * 100) / 100,
          updated_at:   new Date().toISOString(),
        })
        .eq('id', team.id);
    }
  } catch (err) {
    console.error('[Scoring] Recalculate error:', err.message);
  }
}

// ─── Recalculate team scores from specific game IDs (for recovery) ───
async function recalculateTeamScoresForGames(gameIds) {
  const { data: teams } = await supabase
    .from('fantasy_teams')
    .select('id, captain_player_id, created_at');

  if (!teams?.length) return;

  const { data: gameRows } = await supabase
    .from('nba_games')
    .select('id, game_date')
    .in('id', gameIds);
  const gameDateMap = Object.fromEntries((gameRows || []).map(g => [String(g.id), g.game_date]));

  const { data: rosters } = await supabase
    .from('fantasy_rosters')
    .select('fantasy_team_id, player_id, position_slot');

  const teamRosterMap = {};
  for (const row of (rosters || [])) {
    if (!teamRosterMap[row.fantasy_team_id]) teamRosterMap[row.fantasy_team_id] = [];
    teamRosterMap[row.fantasy_team_id].push({ player_id: row.player_id, position_slot: row.position_slot });
  }

  for (const team of teams) {
    const slots     = teamRosterMap[team.id] || [];
    const captainId = team.captain_player_id ? String(team.captain_player_id) : null;
    if (!slots.length) continue;

    const createdDate     = (team.created_at || '').slice(0, 10);
    const eligibleGameIds = gameIds.filter(gid => {
      const gd = gameDateMap[String(gid)];
      return !createdDate || !gd || gd >= createdDate;
    });

    if (!eligibleGameIds.length) {
      await supabase
        .from('fantasy_teams')
        .update({ round_points: 0, updated_at: new Date().toISOString() })
        .eq('id', team.id);
      continue;
    }

    const playerIds = slots.map(r => r.player_id);

    const { data: stats } = await supabase
      .from('player_game_stats')
      .select('player_id, fantasy_points')
      .in('player_id', playerIds)
      .in('game_id', eligibleGameIds);

    const fpMap = Object.fromEntries((stats || []).map(s => [String(s.player_id), s.fantasy_points || 0]));

    const total = slots.reduce((sum, slot) => {
      const fp   = fpMap[String(slot.player_id)] || 0;
      const mult = calcSlotMultiplier(slot.position_slot, slot.player_id, captainId);
      return sum + fp * mult;
    }, 0);

    await supabase
      .from('fantasy_teams')
      .update({ round_points: Math.round(total * 100) / 100, updated_at: new Date().toISOString() })
      .eq('id', team.id);
  }
}

module.exports = {
  recalculateAllTeamScores,
  recalculateTeamScoresForGames,
};
