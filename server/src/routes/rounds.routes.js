const router = require('express').Router();
const { serverError } = require('../utils/http-error');
const supabase = require('../services/supabase');
const { generateUpcomingRounds } = require('../services/round-generator.service');
const { getScoreboard } = require('../services/nba.service');

// GET /api/rounds — all rounds with turns
router.get('/', async (_req, res) => {
  try {
    const { data: rounds, error } = await supabase
      .from('rounds')
      .select('id, round_number, start_date, end_date, status, season')
      .order('round_number');

    if (error) throw error;

    const { data: turns } = await supabase
      .from('turns')
      .select('round_id, turn_number, game_date')
      .order('turn_number');

    const turnsByRound = {};
    for (const t of (turns || [])) {
      if (!turnsByRound[t.round_id]) turnsByRound[t.round_id] = [];
      turnsByRound[t.round_id].push({ turn_number: t.turn_number, game_date: t.game_date });
    }

    res.json((rounds || []).map(r => ({
      ...r,
      turns: turnsByRound[r.id] || [],
    })));
  } catch (err) {
    serverError(res, err, 'Rounds');
  }
});

// GET /api/rounds/current — active or next upcoming round
router.get('/current', async (_req, res) => {
  try {
    const etStr = new Date().toLocaleString('en-US', { timeZone: 'America/New_York' });
    const et = new Date(etStr);
    const todayStr = `${et.getFullYear()}-${String(et.getMonth()+1).padStart(2,'0')}-${String(et.getDate()).padStart(2,'0')}`;

    // Active round (today falls within start-end)
    let { data: round } = await supabase
      .from('rounds')
      .select('id, round_number, start_date, end_date, status')
      .lte('start_date', todayStr)
      .gte('end_date', todayStr)
      .limit(1)
      .maybeSingle();

    // If no active round, get next upcoming
    if (!round) {
      const { data: next } = await supabase
        .from('rounds')
        .select('id, round_number, start_date, end_date, status')
        .gt('start_date', todayStr)
        .order('start_date')
        .limit(1)
        .maybeSingle();
      round = next;
    }

    if (!round) return res.json(null);

    // Get turns for this round
    const { data: turns } = await supabase
      .from('turns')
      .select('turn_number, game_date')
      .eq('round_id', round.id)
      .order('turn_number');

    // Build teams lookup: abbreviation → team_id
    const { data: teamsArr } = await supabase
      .from('nba_teams')
      .select('id, abbreviation');
    const abbrToId = {};
    for (const t of (teamsArr || [])) abbrToId[t.abbreviation] = String(t.id);

    // Get games from DB per turn date
    const turnDates = (turns || []).map(t => t.game_date);
    const { data: games } = await supabase
      .from('nba_games')
      .select('game_date, home_team_id, away_team_id, home_abbr, away_abbr')
      .in('game_date', turnDates);

    const gamesPerDate = {};
    const matchupsPerDate = {};
    for (const g of (games || [])) {
      gamesPerDate[g.game_date] = (gamesPerDate[g.game_date] || 0) + 1;
      if (!matchupsPerDate[g.game_date]) matchupsPerDate[g.game_date] = [];
      matchupsPerDate[g.game_date].push({
        home_team_id: String(g.home_team_id),
        away_team_id: String(g.away_team_id),
        home_abbr:    g.home_abbr,
        away_abbr:    g.away_abbr,
      });
    }

    // For dates with no DB games, fetch ESPN scoreboard
    const missingDates = turnDates.filter(d => !matchupsPerDate[d]);
    for (const d of missingDates) {
      try {
        const [y, m, day] = d.split('-');
        const data = await getScoreboard(y, m, day);
        for (const ev of (data?.events || [])) {
          const comp = ev.competitions?.[0];
          if (!comp) continue;
          const home = comp.competitors?.find(c => c.homeAway === 'home');
          const away = comp.competitors?.find(c => c.homeAway === 'away');
          if (!home || !away) continue;
          const homeAbbr = home.team?.abbreviation || '';
          const awayAbbr = away.team?.abbreviation || '';
          if (!matchupsPerDate[d]) matchupsPerDate[d] = [];
          gamesPerDate[d] = (gamesPerDate[d] || 0) + 1;
          matchupsPerDate[d].push({
            home_team_id: abbrToId[homeAbbr] || '',
            away_team_id: abbrToId[awayAbbr] || '',
            home_abbr:    homeAbbr,
            away_abbr:    awayAbbr,
          });
        }
      } catch { /* ESPN unavailable — skip */ }
    }

    res.json({
      ...round,
      today: todayStr,
      turns: (turns || []).map(t => ({
        turn_number: t.turn_number,
        game_date:   t.game_date,
        game_count:  gamesPerDate[t.game_date] || 0,
        is_today:    t.game_date === todayStr,
        is_past:     t.game_date < todayStr,
        matchups:    matchupsPerDate[t.game_date] || [],
      })),
    });
  } catch (err) {
    serverError(res, err, 'Rounds');
  }
});

// POST /api/rounds/generate — trigger automatic round generation
router.post('/generate', async (req, res) => {
  try {
    const secret = req.headers['x-seed-secret'];
    if (secret !== process.env.SEED_SECRET) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const result = await generateUpcomingRounds();
    res.json(result);
  } catch (err) {
    serverError(res, err, 'Round generation');
  }
});

module.exports = router;
