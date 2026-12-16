const supabase = require('./supabase');
const { getActiveRound, getRoundTurnDates } = require('./round-finalization.service');
const { getPriceMap, priceOf, BUDGET } = require('./pricing.service');

const { SEASON, TZ_ET } = require('../config/constants');

// ─── Shared roster loader (used by /mine/full and /by-user/:userId) ──
async function getFullRoster(userId, { fullStats = false } = {}) {
  const { data: team, error: teamErr } = await supabase
    .from('fantasy_teams')
    .select(`*, fantasy_rosters(player_id, position_slot, is_starter)`)
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!team) return null;
  if (teamErr) throw teamErr;

  const roster = team.fantasy_rosters || [];
  const playerIds = roster.map(r => r.player_id);

  if (!playerIds.length) {
    return { ...teamShape(team), roster: [] };
  }

  const { data: players } = await supabase
    .from('nba_players')
    .select('id, first_name, last_name, position, team_id, jersey')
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

  const statFields = fullStats
    ? 'player_id, games, pts, reb, ast, stl, blk, fantasy_ppg, fg_pct, fg3_pct'
    : 'player_id, fantasy_ppg';

  const { data: stats } = await supabase
    .from('player_season_avgs')
    .select(statFields)
    .in('player_id', playerIds)
    .eq('season', SEASON);

  const playersMap = Object.fromEntries((players || []).map(p => [p.id, p]));
  const statsMap   = Object.fromEntries((stats   || []).map(s => [s.player_id, s]));

  const enrichedRoster = roster
    .sort((a, b) => a.position_slot - b.position_slot)
    .map(slot => {
      const p = playersMap[slot.player_id] || {};
      const s = statsMap[slot.player_id]   || {};
      const base = {
        player_id:     slot.player_id,
        position_slot: slot.position_slot,
        is_starter:    slot.is_starter,
        name:          p.first_name ? `${p.first_name} ${p.last_name}` : 'Unknown',
        position:      p.position  || '—',
        team:          teamsMap[p.team_id] || '—',
        imageUrl:      `https://a.espncdn.com/i/headshots/nba/players/full/${slot.player_id}.png`,
        avgFp:         s.fantasy_ppg || 0,
      };
      if (fullStats) {
        base.team_id = p.team_id ? String(p.team_id) : null;
        base.jersey  = p.jersey || '';
        base.stats = {
          games:  s.games  || 0,
          pts:    s.pts    || 0,
          reb:    s.reb    || 0,
          ast:    s.ast    || 0,
          stl:    s.stl    || 0,
          blk:    s.blk    || 0,
          fg_pct: s.fg_pct || 0,
        };
      }
      return base;
    });

  const result = { ...teamShape(team), roster: enrichedRoster };
  if (fullStats) {
    result.formation         = team.formation         || '2-2-1';
    result.captain_player_id = team.captain_player_id || null;
  }
  return result;
}

function teamShape(team) {
  return {
    id:           team.id,
    name:         team.name,
    total_points: team.total_points,
    round_points: team.round_points,
  };
}

// ─── Transfer validation ─────────────────────────────────────────
async function validateTransfer(userId, { team_id, remove_player_id, add_player_id, position_slot }) {
  const { data: team } = await supabase
    .from('fantasy_teams')
    .select('id')
    .eq('id', team_id)
    .eq('user_id', userId)
    .single();

  if (!team) return { error: 'Not your team', status: 403 };

  // Transfer window check
  const todayStr = etTodayStr();
  const { data: todayGames } = await supabase
    .from('nba_games')
    .select('status')
    .eq('game_date', todayStr);

  if ((todayGames || []).some(g => g.status === 'live')) {
    return { error: 'Transfer window is locked', status: 403 };
  }

  const activeRound = await getActiveRound(todayStr);
  if (activeRound) {
    const turnDates = await getRoundTurnDates(activeRound.id);
    if (turnDates.length) {
      const { data: roundGames } = await supabase
        .from('nba_games').select('status')
        .in('game_date', turnDates)
        .in('status', ['live', 'final'])
        .limit(1);
      if (roundGames?.length) {
        return { error: 'Transfers locked during round — only lineup swaps allowed', status: 403 };
      }
    }
  }

  // Budget check
  const { data: rosterRows } = await supabase
    .from('fantasy_rosters')
    .select('player_id')
    .eq('fantasy_team_id', team_id);

  const priceMap     = await getPriceMap();
  const currentTotal = (rosterRows || []).reduce((s, r) => s + priceOf(priceMap, r.player_id), 0);
  const newTotal     = currentTotal - priceOf(priceMap, remove_player_id) + priceOf(priceMap, add_player_id);

  if (newTotal > BUDGET && newTotal > currentTotal) {
    return { error: `Transfer would put squad at $${newTotal}M — over the $${BUDGET}M budget`, status: 400 };
  }

  if ((rosterRows || []).some(r => String(r.player_id) === String(add_player_id))) {
    return { error: 'Player is already in your squad', status: 400 };
  }

  // Execute
  const { error } = await supabase
    .from('fantasy_rosters')
    .update({ player_id: String(add_player_id) })
    .eq('fantasy_team_id', team_id)
    .eq('player_id', String(remove_player_id))
    .eq('position_slot', position_slot);

  if (error) throw error;
  return { success: true };
}

// ─── Lineup update with captain/swap locks ───────────────────────
async function updateLineup(userId, { formation, captain_player_id, slots }) {
  const { data: team } = await supabase
    .from('fantasy_teams')
    .select('id')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!team) return { error: 'No team found', status: 404 };

  const todayStr    = etTodayStr();
  const activeRound = await getActiveRound(todayStr);

  // Captain lock
  if (captain_player_id && activeRound) {
    const turnDates = await getRoundTurnDates(activeRound.id);
    if (turnDates.length) {
      const { data: roundGames } = await supabase
        .from('nba_games').select('id').in('game_date', turnDates);
      const roundGameIds = (roundGames || []).map(g => String(g.id));
      if (roundGameIds.length) {
        const { data: capStats } = await supabase
          .from('player_game_stats').select('id')
          .eq('player_id', String(captain_player_id))
          .in('game_id', roundGameIds)
          .limit(1);
        if (capStats?.length) {
          return { error: 'Cannot set captain — player already played in this round', status: 400 };
        }
      }
    }
  }

  // Swap lock: bench→starter blocked if player already played
  if (activeRound && slots?.length) {
    const turnDates = await getRoundTurnDates(activeRound.id);
    if (turnDates.length) {
      const { data: roundGameRows } = await supabase
        .from('nba_games').select('id').in('game_date', turnDates);
      const gameIds = (roundGameRows || []).map(g => String(g.id));

      if (gameIds.length) {
        const { data: rosterNow } = await supabase
          .from('fantasy_rosters')
          .select('player_id, position_slot')
          .eq('fantasy_team_id', team.id);

        const currentSlotMap = Object.fromEntries(
          (rosterNow || []).map(r => [String(r.player_id), r.position_slot])
        );

        const changingIds = slots
          .filter(s => {
            const oldSlot = currentSlotMap[String(s.player_id)];
            return oldSlot !== undefined && oldSlot !== s.position_slot
              && oldSlot >= 6 && s.position_slot <= 5;
          })
          .map(s => String(s.player_id));

        if (changingIds.length) {
          const { data: playedStats } = await supabase
            .from('player_game_stats')
            .select('player_id')
            .in('player_id', changingIds)
            .in('game_id', gameIds)
            .limit(1);

          if (playedStats?.length) {
            return { error: 'Cannot move a player who already played in this round', status: 400 };
          }
        }
      }
    }
  }

  // Update team metadata
  const { error: teamErr } = await supabase
    .from('fantasy_teams')
    .update({ formation, captain_player_id: captain_player_id || null })
    .eq('id', team.id);

  if (teamErr) throw teamErr;

  // Two-phase position update to avoid UNIQUE constraint conflicts
  for (const s of (slots || [])) {
    await supabase
      .from('fantasy_rosters')
      .update({ position_slot: s.position_slot + 100 })
      .eq('fantasy_team_id', team.id)
      .eq('player_id', String(s.player_id));
  }
  for (const s of (slots || [])) {
    await supabase
      .from('fantasy_rosters')
      .update({ position_slot: s.position_slot, is_starter: s.position_slot <= 5 })
      .eq('fantasy_team_id', team.id)
      .eq('player_id', String(s.player_id));
  }

  return { success: true };
}

// ─── ET date helper ──────────────────────────────────────────────
function etTodayStr() {
  const etStr = new Date().toLocaleString('en-US', { timeZone: TZ_ET });
  const et    = new Date(etStr);
  return `${et.getFullYear()}-${String(et.getMonth()+1).padStart(2,'0')}-${String(et.getDate()).padStart(2,'0')}`;
}

// ─── "Most recent team per user" dedup helper ────────────────────
function uniqueTeamsByUser(teams) {
  const seen = new Set();
  return (teams || []).filter(t => {
    if (seen.has(t.user_id)) return false;
    seen.add(t.user_id);
    return true;
  });
}

module.exports = {
  getFullRoster,
  validateTransfer,
  updateLineup,
  etTodayStr,
  uniqueTeamsByUser,
};
