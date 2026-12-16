const { getBoxScore, invalidateBoxScore } = require('./nba.service');
const { calcFantasyPoints } = require('./scoring.service');
const supabase = require('./supabase');

// ─── Parse ESPN events[] from scoreboard ─────────────────────
function parseESPNEvents(data) {
  const events = data?.events || [];
  return events.map(e => {
    const comp   = e.competitions?.[0] || {};
    const home   = comp.competitors?.find(c => c.homeAway === 'home') || {};
    const away   = comp.competitors?.find(c => c.homeAway === 'away') || {};
    const status = e.status?.type || {};
    return {
      id:         e.id || '',
      date:       e.date || null,
      state:      status.state || 'pre',
      completed:  status.completed === true,
      homeAbbr:   home.team?.abbreviation || '',
      awayAbbr:   away.team?.abbreviation || '',
      homeLogo:   home.team?.logo || '',
      awayLogo:   away.team?.logo || '',
      homeScore:  parseInt(home.score) || 0,
      awayScore:  parseInt(away.score) || 0,
      homeTeamId: home.team?.id || '',
      awayTeamId: away.team?.id || '',
      period:     e.status?.period || 0,
      clock:      e.status?.displayClock || '',
      gameTime:   e.date ? new Date(e.date).toLocaleTimeString('hr', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zagreb' }) : '',
    };
  });
}

// ─── Parse game window from ESPN events ─────────────────────
function parseGameWindow(events) {
  const times = [];
  for (const ev of events) {
    if (!ev.date) continue;
    const d = new Date(ev.date);
    if (!isNaN(d.getTime())) times.push(d);
  }
  if (!times.length) return null;

  times.sort((a, b) => a - b);
  return {
    start: new Date(times[0].getTime() - 15 * 60 * 1000),
    end:   new Date(times[times.length - 1].getTime() + 3.5 * 60 * 60 * 1000),
  };
}

// ─── Parse ESPN boxscore into player list (with IDs) ─────────
function parseBoxscorePlayers(data, _homeWon = null, winnerAbbr = null) {
  const gameRosters = data?.boxscore?.players || data?.players || [];

  if (!gameRosters.length) {
    const players = data?.players || data?.athletes || [];
    return players.map(p => {
      const stats   = buildStats(p);
      const teamWin = winnerAbbr ? (p.team || p.teamAbbr || '') === winnerAbbr : false;
      return {
        id:      String(p.id || p.athlete?.id || ''),
        name:    p.name || p.athlete?.displayName || 'Unknown',
        team:    p.team || p.teamAbbr || '',
        homeAway: p.homeAway || '',
        minutes: p.minutes || p.min || '0',
        ...stats,
        fantasy_points: calcFantasyPoints({ ...stats, teamWin }),
      };
    });
  }

  const result = [];
  for (const team of gameRosters) {
    const teamAbbr  = team.team?.abbreviation || '';
    const homeAway  = team.team?.homeAway || '';
    const teamWin   = winnerAbbr ? teamAbbr === winnerAbbr : false;
    const statGroup = team.statistics?.[0] || {};
    const keys      = statGroup.keys || [];
    const labels    = statGroup.labels || [];

    for (const ath of (statGroup.athletes || [])) {
      if (ath.didNotPlay) continue;

      const raw = ath.stats || [];
      const s   = {};
      if (keys.length) {
        keys.forEach((k, i) => { s[k] = raw[i]; });
      } else if (labels.length) {
        labels.forEach((l, i) => { s[l] = raw[i]; });
      }

      const splitShot = str => {
        const parts = (str || '0-0').toString().split('-');
        return [parseInt(parts[0]) || 0, parseInt(parts[1]) || 0];
      };

      const [fgm, fga] = splitShot(
        s.FG ||
        s['fieldGoalsMade-fieldGoalsAttempted'] ||
        s.fieldGoalsMadeFieldGoalsAttempted ||
        s.fieldGoals
      );
      const [fg3m] = splitShot(
        s['3PT'] ||
        s['threePointFieldGoalsMade-threePointFieldGoalsAttempted'] ||
        s.threePointFieldGoalsMadeThreePointFieldGoalsAttempted ||
        s.threePointFieldGoals
      );
      const [ftm, fta] = splitShot(
        s.FT ||
        s['freeThrowsMade-freeThrowsAttempted'] ||
        s.freeThrowsMadeFreeThrowsAttempted ||
        s.freeThrows
      );

      const oreb = parseInt(s.OREB || s.offensiveRebounds || 0);
      const dreb = parseInt(s.DREB || s.defensiveRebounds || 0);
      const reb  = parseInt(s.REB || s.rebounds || 0) || (oreb + dreb);

      const stats = {
        pts:  parseInt(s.PTS || s.points    || 0),
        reb, oreb, dreb,
        ast:  parseInt(s.AST || s.assists   || 0),
        stl:  parseInt(s.STL || s.steals    || 0),
        blk:  parseInt(s.BLK || s.blocks    || 0),
        to:   parseInt(s.TO  || s.turnovers || 0),
        fg3m, fgm, fga, ftm, fta,
      };

      result.push({
        id:      String(ath.athlete?.id || ''),
        name:    ath.athlete?.displayName || 'Unknown',
        team:    teamAbbr,
        homeAway,
        starter: ath.starter === true,
        minutes: s.MIN || s.minutes || raw[0] || '0',
        ...stats,
        fantasy_points: calcFantasyPoints({ ...stats, teamWin }),
      });
    }
  }
  return result;
}

function buildStats(p) {
  return {
    pts:  p.pts  || p.points              || 0,
    reb:  p.reb  || p.rebounds            || 0,
    ast:  p.ast  || p.assists             || 0,
    stl:  p.stl  || p.steals             || 0,
    blk:  p.blk  || p.blocks             || 0,
    to:   p.to   || p.turnovers          || 0,
    fg3m: p.fg3m || p.threePointers      || 0,
    fgm:  p.fgm  || p.fieldGoalsMade     || 0,
    fga:  p.fga  || p.fieldGoalsAttempted || 0,
    ftm:  p.ftm  || p.freeThrowsMade     || 0,
    fta:  p.fta  || p.freeThrowsAttempted || 0,
  };
}

// ─── Build a standard nba_games upsert row from an ESPN event ─
function buildGameUpsertRow(g, dateStr, statusOverride = null) {
  return {
    id:              String(g.id),
    game_date:       dateStr,
    home_team_id:    String(g.homeTeamId),
    away_team_id:    String(g.awayTeamId),
    home_score:      g.homeScore,
    away_score:      g.awayScore,
    status:          statusOverride || (g.completed ? 'final' : g.state === 'in' ? 'live' : 'scheduled'),
    period:          g.period,
    clock:           g.clock,
    home_abbr:       g.homeAbbr,
    away_abbr:       g.awayAbbr,
    home_logo:       g.homeLogo,
    away_logo:       g.awayLogo,
    game_time:       g.gameTime,
    updated_at:      new Date().toISOString(),
  };
}

// ─── Process box score for one game ──────────────────────────
// Returns player count on success, 0 on empty. Caller handles finalization tracking.
async function processGameBoxScore(gameId, isFinal = false, gameEvent = null) {
  const boxScore = await getBoxScore(gameId);

  let winnerAbbr = null;
  if (isFinal && gameEvent) {
    winnerAbbr = gameEvent.homeScore > gameEvent.awayScore
      ? gameEvent.homeAbbr
      : gameEvent.awayAbbr;
  }

  const players = parseBoxscorePlayers(boxScore, null, winnerAbbr);
  if (!players.length) return 0;

  const now = new Date().toISOString();
  const rows = players.filter(p => p.id).map(player => ({
    player_id:      player.id,
    game_id:        String(gameId),
    pts:            player.pts,
    reb:            player.reb,
    oreb:           player.oreb,
    dreb:           player.dreb,
    ast:            player.ast,
    stl:            player.stl,
    blk:            player.blk,
    turnovers:      player.to,
    fg3m:           player.fg3m,
    fgm:            player.fgm,
    fga:            player.fga,
    ftm:            player.ftm,
    fta:            player.fta,
    minutes:        String(player.minutes),
    fantasy_points: player.fantasy_points,
    is_live:        !isFinal,
    home_away:      player.homeAway || '',
    updated_at:     now,
  }));

  if (rows.length) {
    const { error } = await supabase
      .from('player_game_stats')
      .upsert(rows, { onConflict: 'player_id,game_id' });
    if (error) console.error(`[ESPN] Bulk upsert error for game ${gameId}:`, error.message);
  }

  if (isFinal) invalidateBoxScore(gameId);

  return players.length;
}

module.exports = {
  parseESPNEvents,
  parseGameWindow,
  parseBoxscorePlayers,
  buildStats,
  buildGameUpsertRow,
  processGameBoxScore,
};
