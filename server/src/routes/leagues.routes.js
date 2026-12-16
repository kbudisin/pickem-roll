const router = require('express').Router();
const { serverError } = require('../utils/http-error');
const auth   = require('../middleware/auth.middleware');
const supabase = require('../services/supabase');
const rateLimit = require('express-rate-limit');
const { uniqueTeamsByUser } = require('../services/fantasy-team.service');

// Max 5 leagues created per hour per IP
const createLeagueLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many leagues created — try again later' },
});

// POST /api/leagues — create league
router.post('/', createLeagueLimiter, auth, async (req, res) => {
  try {
    const { name, max_teams, scoring_type = 'standard', is_private = false } = req.body;

    if (!name?.trim() || name.trim().length > 50) {
      return res.status(400).json({ error: 'League name is required (max 50 characters)' });
    }

    const teamLimit = max_teams === null || max_teams === undefined
      ? null
      : Math.max(2, Math.min(Number(max_teams), 100));

    const invite_code = Math.random().toString(36).substring(2, 8).toUpperCase();

    const { data, error } = await supabase
      .from('leagues')
      .insert({
        name:         name.trim(),
        invite_code,
        owner_id:     req.user.id,
        max_teams:    teamLimit,
        scoring_type,
        is_private:   Boolean(is_private),
        status:       'open',
      })
      .select()
      .single();

    if (error) throw error;

    await supabase.from('league_members').insert({
      league_id: data.id,
      user_id:   req.user.id,
    });

    res.status(201).json(data);
  } catch (err) {
    serverError(res, err, 'Leagues');
  }
});

// GET /api/leagues/public — list open public leagues
router.get('/public', auth, async (req, res) => {
  try {
    const { search = '', limit = 20, offset = 0 } = req.query;

    let query = supabase
      .from('leagues')
      .select('id, name, scoring_type, max_teams, status, created_at, owner_id')
      .eq('status', 'open')
      .eq('is_private', false)
      .range(Number(offset), Number(offset) + Number(limit) - 1)
      .order('created_at', { ascending: false });

    if (search) {
      const safe = String(search).replace(/[,()."\\%_]/g, '');
      if (safe) query = query.ilike('name', `%${safe}%`);
    }

    const { data, error } = await query;
    if (error) throw error;

    const leaguesWithCount = await Promise.all((data || []).map(async league => {
      const { count } = await supabase
        .from('league_members')
        .select('*', { count: 'exact', head: true })
        .eq('league_id', league.id);

      return {
        ...league,
        member_count: count || 0,
        is_full: league.max_teams !== null && count >= league.max_teams,
      };
    }));

    res.json(leaguesWithCount);
  } catch (err) {
    serverError(res, err, 'Leagues');
  }
});

// POST /api/leagues/join
router.post('/join', auth, async (req, res) => {
  try {
    const { invite_code, league_id } = req.body;

    if (!invite_code && !league_id) {
      return res.status(400).json({ error: 'Provide invite_code or league_id' });
    }

    let query = supabase.from('leagues').select('*').eq('status', 'open');

    if (invite_code) {
      query = query.eq('invite_code', invite_code.toUpperCase());
    } else {
      query = query.eq('id', league_id).eq('is_private', false);
    }

    const { data: league, error: leagueError } = await query.single();

    if (leagueError || !league) {
      return res.status(404).json({ error: 'League not found or closed' });
    }

    if (league.is_private && !invite_code) {
      return res.status(403).json({ error: 'This league is private — invite code required' });
    }

    const { data: existing } = await supabase
      .from('league_members')
      .select('user_id')
      .eq('league_id', league.id)
      .eq('user_id', req.user.id)
      .maybeSingle();

    if (existing) {
      return res.status(400).json({ error: 'You are already in this league' });
    }

    if (league.max_teams !== null) {
      const { count } = await supabase
        .from('league_members')
        .select('*', { count: 'exact', head: true })
        .eq('league_id', league.id);

      if (count >= league.max_teams) {
        return res.status(400).json({ error: `League is full (${league.max_teams} teams max)` });
      }
    }

    const { error } = await supabase.from('league_members').insert({
      league_id: league.id,
      user_id:   req.user.id,
    });

    if (error) throw error;
    res.json(league);
  } catch (err) {
    serverError(res, err, 'Leagues');
  }
});

// GET /api/leagues/my/leagues — MUST stay before /:id
router.get('/my/leagues', auth, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('league_members')
      .select('league_id, leagues(*)')
      .eq('user_id', req.user.id);

    if (error) throw error;
    res.json((data || []).map(d => d.leagues).filter(Boolean));
  } catch (err) {
    serverError(res, err, 'Leagues');
  }
});

// GET /api/leagues/:id — detail with members + team standings
router.get('/:id', auth, async (req, res) => {
  try {
    const { data: league, error } = await supabase
      .from('leagues')
      .select('*, league_members(user_id, profiles(username))')
      .eq('id', req.params.id)
      .single();

    if (error) throw error;

    const members = league.league_members || [];
    const userIds = members.map(m => m.user_id);

    // One team per user — find by user_id regardless of league_id
    const { data: teams } = userIds.length
      ? await supabase
          .from('fantasy_teams')
          .select('user_id, name, total_points, round_points')
          .in('user_id', userIds)
          .order('created_at', { ascending: false })
      : { data: [] };

    const uniqueTeams = uniqueTeamsByUser(teams);

    const teamsMap = Object.fromEntries(uniqueTeams.map(t => [t.user_id, t]));

    const enrichedMembers = members
      .map(m => ({
        user_id:  m.user_id,
        username: m.profiles?.username || 'Unknown',
        team:     teamsMap[m.user_id] || null,
      }))
      .sort((a, b) => (b.team?.total_points || 0) - (a.team?.total_points || 0));

    res.json({ ...league, league_members: enrichedMembers });
  } catch (err) {
    serverError(res, err, 'Leagues');
  }
});

// GET /api/leagues/:id/messages
router.get('/:id/messages', auth, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('league_messages')
      .select('id, content, created_at, user_id, profiles(username)')
      .eq('league_id', req.params.id)
      .order('created_at', { ascending: true })
      .limit(100);

    if (error) throw error;
    res.json(data || []);
  } catch (err) {
    serverError(res, err, 'Leagues');
  }
});

// POST /api/leagues/:id/messages
router.post('/:id/messages', auth, async (req, res) => {
  try {
    const { content } = req.body;
    if (!content?.trim() || content.trim().length > 500) return res.status(400).json({ error: 'Message is required (max 500 characters)' });

    const { data: member } = await supabase
      .from('league_members')
      .select('user_id')
      .eq('league_id', req.params.id)
      .eq('user_id', req.user.id)
      .maybeSingle();

    if (!member) return res.status(403).json({ error: 'Not a member of this league' });

    const { data, error } = await supabase
      .from('league_messages')
      .insert({ league_id: req.params.id, user_id: req.user.id, content: content.trim() })
      .select('id, content, created_at, user_id')
      .single();

    if (error) throw error;

    const { data: profile } = await supabase
      .from('profiles').select('username').eq('id', req.user.id).maybeSingle();

    res.status(201).json({ ...data, profiles: { username: profile?.username || 'User' } });
  } catch (err) {
    serverError(res, err, 'Leagues');
  }
});

// DELETE /api/leagues/:id/leave
router.delete('/:id/leave', auth, async (req, res) => {
  try {
    const { data: league } = await supabase
      .from('leagues')
      .select('owner_id')
      .eq('id', req.params.id)
      .maybeSingle();

    if (league?.owner_id === req.user.id) {
      return res.status(400).json({ error: 'League owner cannot leave. Delete the league instead.' });
    }

    const { error } = await supabase
      .from('league_members')
      .delete()
      .eq('league_id', req.params.id)
      .eq('user_id', req.user.id);

    if (error) throw error;
    res.json({ success: true });
  } catch (err) {
    serverError(res, err, 'Leagues');
  }
});

module.exports = router;
