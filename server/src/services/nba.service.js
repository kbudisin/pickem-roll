const axios = require('axios');

const espn = axios.create({
  baseURL: 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba',
});

const espnWeb = axios.create({
  baseURL: 'https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba',
});

// ─── in-memory cache ───────────────────────────────────────────
const _cache = new Map();

function cached(key, ttlMs, fetchFn) {
  const hit = _cache.get(key);
  if (hit && Date.now() < hit.expiresAt) {
    return Promise.resolve(hit.data);
  }
  return fetchFn().then(data => {
    _cache.set(key, { data, expiresAt: Date.now() + ttlMs });
    return data;
  });
}

const TTL = {
  SCOREBOARD:  30  * 1000,   // 30 sec
  BOXSCORE:    30  * 1000,   // 30 sec
  INJURIES:    60  * 60 * 1000, // 1h
  STANDINGS:   30  * 60 * 1000, // 30 min
  TEAM_ROSTER: 24  * 60 * 60 * 1000, // 24h
};

// ─── Scoreboard ───────────────────────────────────────────────
function getScoreboard(year, month, day) {
  return cached(`scoreboard:${year}-${month}-${day}`, TTL.SCOREBOARD, async () => {
    const { data } = await espn.get('/scoreboard', {
      params: { dates: `${year}${month}${day}` },
    });
    return data;
  });
}

// ─── Box Score (live player stats per game) ───────────────────
function getBoxScore(gameId) {
  return cached(`boxscore:${gameId}`, TTL.BOXSCORE, async () => {
    const { data } = await espn.get(`/summary`, { params: { event: gameId } });
    return data;
  });
}

// Invalidate boxscore cache (call after game ends so final stats load fresh)
function invalidateBoxScore(gameId) {
  _cache.delete(`boxscore:${gameId}`);
}

// ─── Teams ────────────────────────────────────────────────────
function getTeamList() {
  return cached('teamlist', TTL.TEAM_ROSTER, async () => {
    const { data } = await espn.get('/teams');
    return data;
  });
}

function getTeamRoster(teamId) {
  return cached(`roster:${teamId}`, TTL.TEAM_ROSTER, async () => {
    const { data } = await espn.get(`/teams/${teamId}/roster`);
    return data;
  });
}

// ─── Players ──────────────────────────────────────────────────
function getPlayerStats(playerId) {
  return cached(`stats:${playerId}`, TTL.STANDINGS, async () => {
    const { data } = await espnWeb.get(`/athletes/${playerId}/splits`, {
      params: { season: '2027' },
    });
    return { data };
  });
}

function getPlayerSplits(playerId, year = '2027', category = 'perGame') {
  return cached(`splits:${playerId}:${year}:${category}`, TTL.STANDINGS, async () => {
    const { data } = await espnWeb.get(`/athletes/${playerId}/splits`, {
      params: { season: year },
    });
    return { data };
  });
}

// ─── Injuries ─────────────────────────────────────────────────
function getInjuries() {
  return cached('injuries', TTL.INJURIES, async () => {
    const { data } = await espn.get('/injuries');
    return data;
  });
}

module.exports = {
  getScoreboard,
  getBoxScore,
  invalidateBoxScore,
  getTeamList,
  getTeamRoster,
  getPlayerStats,
  getPlayerSplits,
  getInjuries,
};
