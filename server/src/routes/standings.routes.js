const router = require('express').Router();
const { serverError } = require('../utils/http-error');
const auth = require('../middleware/auth.middleware');
const supabase = require('../services/supabase');
const { uniqueTeamsByUser } = require('../services/fantasy-team.service');

// GET /api/standings/:leagueId
router.get('/:leagueId', auth, async (req, res) => {
  try {
    const { data: members, error: membErr } = await supabase
      .from('league_members')
      .select('user_id, profiles(username, avatar_url)')
      .eq('league_id', req.params.leagueId);

    if (membErr) throw membErr;
    if (!members?.length) return res.json([]);

    const userIds = members.map(m => m.user_id);

    const { data: teams, error: teamsErr } = await supabase
      .from('fantasy_teams')
      .select('id, user_id, name, total_points, round_points')
      .in('user_id', userIds)
      .order('created_at', { ascending: false });

    if (teamsErr) throw teamsErr;

    const uniqueTeams = uniqueTeamsByUser(teams);

    const profileMap = Object.fromEntries(members.map(m => [m.user_id, m.profiles]));

    const standings = uniqueTeams
      .sort((a, b) => (b.total_points || 0) - (a.total_points || 0))
      .map((team, idx) => ({
        rank: idx + 1,
        ...team,
        profiles: profileMap[team.user_id] || null,
      }));

    res.json(standings);
  } catch (err) {
    serverError(res, err, 'Standings');
  }
});

module.exports = router;
