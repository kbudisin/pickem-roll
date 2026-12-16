const supabase = require('./supabase');
const { calcSlotMultiplier } = require('./scoring.service');

// ─── Find the active round for a given date ─────────────────
async function getActiveRound(dateStr) {
  const { data } = await supabase
    .from('rounds')
    .select('id, round_number, start_date, end_date, status')
    .lte('start_date', dateStr)
    .gte('end_date', dateStr)
    .limit(1)
    .maybeSingle();
  return data || null;
}

// ─── Get all turn dates for a round ─────────────────────────
async function getRoundTurnDates(roundId) {
  const { data } = await supabase
    .from('turns')
    .select('game_date')
    .eq('round_id', roundId)
    .order('turn_number');
  return (data || []).map(t => t.game_date);
}

// ─── Build roster snapshot for a team ────────────────────────
async function buildRosterSnapshot(teamId, dateStr, captainId) {
  try {
    const { data: roster } = await supabase
      .from('fantasy_rosters')
      .select('player_id, position_slot, is_starter')
      .eq('fantasy_team_id', teamId);

    if (!roster?.length) return [];

    const playerIds = roster.map(r => r.player_id);

    const { data: players } = await supabase
      .from('nba_players')
      .select('id, first_name, last_name, position, team_id')
      .in('id', playerIds);

    const teamIds = [...new Set((players || []).map(p => p.team_id).filter(Boolean))];
    let teamsMap = {};
    if (teamIds.length) {
      const { data: teams } = await supabase
        .from('nba_teams')
        .select('id, abbreviation')
        .in('id', teamIds);
      teamsMap = Object.fromEntries((teams || []).map(t => [t.id, t.abbreviation]));
    }

    const playersMap = Object.fromEntries((players || []).map(p => [p.id, p]));

    const { data: todayGames } = await supabase
      .from('nba_games')
      .select('id')
      .eq('game_date', dateStr);

    let fpMap = {};
    if (todayGames?.length) {
      const { data: stats } = await supabase
        .from('player_game_stats')
        .select('player_id, fantasy_points')
        .in('player_id', playerIds)
        .in('game_id', todayGames.map(g => g.id));
      fpMap = Object.fromEntries(
        (stats || []).map(s => [String(s.player_id), s.fantasy_points || 0])
      );
    }

    return roster
      .sort((a, b) => a.position_slot - b.position_slot)
      .map(slot => {
        const p      = playersMap[slot.player_id] || {};
        const baseFp = fpMap[slot.player_id] || 0;
        const mult   = calcSlotMultiplier(slot.position_slot, slot.player_id, captainId || null);
        return {
          player_id:     slot.player_id,
          name:          p.first_name ? `${p.first_name} ${p.last_name}` : 'Unknown',
          position:      p.position || '—',
          team:          teamsMap[p.team_id] || '—',
          position_slot: slot.position_slot,
          fp:            Math.round(baseFp * mult * 100) / 100,
          imageUrl:      `https://a.espncdn.com/i/headshots/nba/players/full/${slot.player_id}.png`,
          imgError:      false,
        };
      });
  } catch (err) {
    console.error('[Finalization] buildRosterSnapshot error:', err.message);
    return [];
  }
}

// ─── Finalize a round: average FP across turns, snapshot, roll totals ──
async function finalizeRound(round) {
  try {
    console.log(`[Finalization] Finalizing round ${round.round_number} (${round.start_date} → ${round.end_date})…`);

    // ── 1. Dohvati turn datume i utakmice runde ──────────────
    const turnDates = await getRoundTurnDates(round.id);
    if (!turnDates.length) return;

    const { data: roundGames } = await supabase
      .from('nba_games')
      .select('id, game_date, home_team_id, away_team_id')
      .in('game_date', turnDates);

    if (!roundGames?.length) return;

    // ── 2. Mapiraj NBA tim → utakmice koje je igrao u rundi ──
    const teamGamesMap = {};
    for (const g of roundGames) {
      if (!teamGamesMap[g.home_team_id]) teamGamesMap[g.home_team_id] = [];
      if (!teamGamesMap[g.away_team_id]) teamGamesMap[g.away_team_id] = [];
      teamGamesMap[g.home_team_id].push(g.id);
      teamGamesMap[g.away_team_id].push(g.id);
    }

    const allGameIds = roundGames.map(g => g.id);

    // ── 3. Dohvati sve fantasy timove ────────────────────────
    const { data: teams } = await supabase
      .from('fantasy_teams')
      .select('id, round_points, total_points, captain_player_id');

    if (!teams?.length) return;

    for (const team of teams) {
      const captainId = team.captain_player_id ? String(team.captain_player_id) : null;

      // ── 4. Roster i info o igračima ────────────────────────
      const { data: roster } = await supabase
        .from('fantasy_rosters')
        .select('player_id, position_slot, is_starter')
        .eq('fantasy_team_id', team.id);

      if (!roster?.length) continue;

      const playerIds = roster.map(r => r.player_id);

      const { data: players } = await supabase
        .from('nba_players')
        .select('id, first_name, last_name, position, team_id, price')
        .in('id', playerIds);

      const playersMap = Object.fromEntries((players || []).map(p => [p.id, p]));

      const teamIds = [...new Set((players || []).map(p => p.team_id).filter(Boolean))];
      let teamsMap = {};
      if (teamIds.length) {
        const { data: nbaTeams } = await supabase
          .from('nba_teams')
          .select('id, abbreviation')
          .in('id', teamIds);
        teamsMap = Object.fromEntries((nbaTeams || []).map(t => [t.id, t.abbreviation]));
      }

      // ── 5. Statistike igrača u rundi (total FP + broj utakmica) ──
      const { data: allStats } = await supabase
        .from('player_game_stats')
        .select('player_id, game_id, fantasy_points')
        .in('player_id', playerIds)
        .in('game_id', allGameIds);

      const playerFpMap = {};
      for (const s of (allStats || [])) {
        const pid = String(s.player_id);
        if (!playerFpMap[pid]) playerFpMap[pid] = { total: 0, count: 0 };
        playerFpMap[pid].total += (s.fantasy_points || 0);
        playerFpMap[pid].count += 1;
      }

      // ── 6. Sezonski prosjeci (fallback za timove koji nisu igrali) ──
      const { data: seasonAvgs } = await supabase
        .from('player_season_avgs')
        .select('player_id, fantasy_ppg')
        .in('player_id', playerIds);

      const seasonAvgMap = Object.fromEntries(
        (seasonAvgs || []).map(s => [String(s.player_id), s.fantasy_ppg || 0])
      );

      // ── 7. Izračunaj prosječne FP po igraču × slot multiplier ──
      let teamTotalFp = 0;
      const rosterSnapshot = roster
        .sort((a, b) => a.position_slot - b.position_slot)
        .map(slot => {
          const p = playersMap[slot.player_id] || {};
          const nbaTeamId = p.team_id;
          const nbaTeamGames = nbaTeamId ? (teamGamesMap[nbaTeamId] || []) : [];
          const playerStats = playerFpMap[String(slot.player_id)];

          // Tim nije igrao → koristi sezonski prosjek
          // Igrao ali nema stats (DNP) → 0
          // Ima stats → prosjek po utakmici
          let baseFp;
          if (nbaTeamGames.length === 0) {
            baseFp = seasonAvgMap[String(slot.player_id)] || 0;
          } else if (playerStats && playerStats.count > 0) {
            baseFp = playerStats.total / playerStats.count;
          } else {
            baseFp = 0;
          }

          const mult = calcSlotMultiplier(slot.position_slot, slot.player_id, captainId);
          const fp = Math.round(baseFp * mult * 100) / 100;
          teamTotalFp += fp;

          return {
            player_id: slot.player_id,
            name: p.first_name ? `${p.first_name} ${p.last_name}` : 'Unknown',
            position: p.position || '—',
            team: teamsMap[p.team_id] || '—',
            position_slot: slot.position_slot,
            fp,
            base_fp: Math.round(baseFp * 100) / 100,
            games_played: playerStats?.count || 0,
            used_season_avg: nbaTeamGames.length === 0,
            imageUrl: `https://a.espncdn.com/i/headshots/nba/players/full/${slot.player_id}.png`,
          };
        });

      teamTotalFp = Math.round(teamTotalFp * 100) / 100;

      // ── 8. Spremi snapshot runde (DELETE + INSERT = idempotentno) ──
      await supabase
        .from('fantasy_team_rounds')
        .delete()
        .eq('team_id', team.id)
        .eq('round_number', round.round_number);

      const { error: insertErr } = await supabase
        .from('fantasy_team_rounds')
        .insert({
          team_id:           team.id,
          round_number:      round.round_number,
          round_id:          round.id,
          points:            teamTotalFp,
          roster_snapshot:   rosterSnapshot,
          game_date:         round.end_date,
          captain_player_id: team.captain_player_id || null,
        });

      if (insertErr) throw new Error(`insert fantasy_team_rounds: ${insertErr.message}`);

      // ── 9. Preračunaj total_points = SUM svih rundi (nikad +=) ──
      const { data: allRounds } = await supabase
        .from('fantasy_team_rounds')
        .select('points')
        .eq('team_id', team.id);

      const newTotal = Math.round(
        (allRounds || []).reduce((s, r) => s + (r.points || 0), 0) * 100
      ) / 100;

      await supabase
        .from('fantasy_teams')
        .update({
          total_points: newTotal,
          round_points: 0,
          updated_at:   new Date().toISOString(),
        })
        .eq('id', team.id);
    }

    // ── 10. Označi rundu kao završenu ────────────────────────
    await supabase
      .from('rounds')
      .update({ status: 'finished' })
      .eq('id', round.id);

    console.log(`[Finalization] Round ${round.round_number} finalized — ${teams.length} team(s) snapshotted`);
  } catch (err) {
    console.error('[Finalization] finalizeRound error:', err.message);
    throw err;
  }
}

module.exports = {
  getActiveRound,
  getRoundTurnDates,
  buildRosterSnapshot,
  finalizeRound,
};
