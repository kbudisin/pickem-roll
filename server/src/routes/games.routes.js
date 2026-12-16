const router   = require('express').Router();
const { serverError } = require('../utils/http-error');
const auth     = require('../middleware/auth.middleware');
const supabase = require('../services/supabase');

// ─── GET /api/games?date=YYYY-MM-DD ──────────────────────────────
// Returns games for a given date from DB.
// If no date provided, uses the most recent date with games.
router.get('/', auth, async (req, res) => {
  try {
    let dateStr = req.query.date;

    if (!dateStr) {
      const { data: latest } = await supabase
        .from('nba_games')
        .select('game_date')
        .eq('status', 'final')
        .order('game_date', { ascending: false })
        .limit(1)
        .maybeSingle();
      dateStr = latest?.game_date;
    }

    if (!dateStr) return res.json({ date: null, games: [], prevDate: null, nextDate: null });

    const { data: games, error } = await supabase
      .from('nba_games')
      .select('id, home_abbr, away_abbr, home_logo, away_logo, home_score, away_score, status, game_time')
      .eq('game_date', dateStr)
      .order('game_time', { ascending: true });

    if (error) throw error;

    // Find prev/next dates that have games
    const [{ data: prevRow }, { data: nextRow }] = await Promise.all([
      supabase.from('nba_games').select('game_date').eq('status', 'final')
        .lt('game_date', dateStr).order('game_date', { ascending: false }).limit(1).maybeSingle(),
      supabase.from('nba_games').select('game_date')
        .gt('game_date', dateStr).order('game_date', { ascending: true }).limit(1).maybeSingle(),
    ]);

    const mapped = (games || []).map(g => ({
      id:        g.id,
      homeTeam:  g.home_abbr     || '',
      awayTeam:  g.away_abbr     || '',
      homeLogo:  g.home_logo     || '',
      awayLogo:  g.away_logo     || '',
      homeScore: g.home_score    || 0,
      awayScore: g.away_score || 0,
      status:    g.status === 'final' ? 'Final' : g.status === 'live' ? 'Live' : 'Scheduled',
      completed: g.status === 'final',
      live:      g.status === 'live',
      time:      g.game_time || '',
    }));

    res.json({
      date:     dateStr,
      games:    mapped,
      prevDate: prevRow?.game_date || null,
      nextDate: nextRow?.game_date || null,
    });
  } catch (err) {
    serverError(res, err, 'Games');
  }
});

module.exports = router;
