const { getTeamList, getTeamRoster, getPlayerSplits } = require('./nba.service');
const { calcFantasyPoints } = require('./scoring.service');
const supabase = require('./supabase');

const DELAY_MS = 450; // rate-limit: stay well under API limits
const sleep    = ms => new Promise(r => setTimeout(r, ms));

// East/West by abbreviation — static since 2004
const TEAM_CONFERENCE = {
  BOS: 'East', BKN: 'East', NY:   'East', PHI: 'East', TOR: 'East',
  CHI: 'East', CLE: 'East', DET:  'East', IND: 'East', MIL: 'East',
  ATL: 'East', CHA: 'East', MIA:  'East', ORL: 'East', WSH: 'East',
  DEN: 'West', MIN: 'West', OKC:  'West', POR: 'West', UTAH:'West',
  GS:  'West', LAC: 'West', LAL:  'West', PHX: 'West', SAC: 'West',
  DAL: 'West', HOU: 'West', MEM:  'West', NO:  'West', SA:  'West',
};

const TEAM_DIVISION = {
  BOS: 'Atlantic',  BKN: 'Atlantic',  NY:   'Atlantic',  PHI: 'Atlantic',  TOR: 'Atlantic',
  CHI: 'Central',   CLE: 'Central',   DET:  'Central',   IND: 'Central',   MIL: 'Central',
  ATL: 'Southeast', CHA: 'Southeast', MIA:  'Southeast', ORL: 'Southeast', WSH: 'Southeast',
  DEN: 'Northwest', MIN: 'Northwest', OKC:  'Northwest', POR: 'Northwest', UTAH:'Northwest',
  GS:  'Pacific',   LAC: 'Pacific',   LAL:  'Pacific',   PHX: 'Pacific',   SAC: 'Pacific',
  DAL: 'Southwest', HOU: 'Southwest', MEM:  'Southwest', NO:  'Southwest', SA:  'Southwest',
};

// ─── Parse teams from ESPN format ────────────────────────────────
function parseTeams(raw) {
  try {
    const items = raw?.sports?.[0]?.leagues?.[0]?.teams
               || raw?.leagues?.[0]?.teams
               || raw?.teams
               || [];

    return items.map(t => {
      const team = t.team || t;
      const abbr = team.abbreviation || '';
      return {
        id:           String(team.id),
        city:         team.location || team.city || '',
        name:         team.name     || team.shortDisplayName || '',
        abbreviation: abbr,
        conference:   TEAM_CONFERENCE[abbr] || '',
        division:     TEAM_DIVISION[abbr] || '',
      };
    }).filter(t => t.id && t.city && t.name);
  } catch (e) {
    console.error('[Seed] parseTeams error:', e.message);
    return [];
  }
}

// ─── Parse roster from ESPN format ───────────────────────────────
function parseRoster(raw, teamId) {
  try {
    // Resolve the athletes array — try every known ESPN shape
    let athletes =
      raw?.athletes                                        ||  // { athletes: [] }
      raw?.roster?.athletes                               ||  // { roster: { athletes: [] } }
      raw?.data?.athletes                                 ||  // { data: { athletes: [] } }
      raw?.data?.[0]?.athletes                            ||  // { data: [{ athletes: [] }] }
      (Array.isArray(raw?.data) ? raw.data : null)        ||  // { data: [ player, ... ] }
      raw?.roster                                         ||
      [];

    // Some APIs wrap each entry as { player: {...} } or { athlete: {...} }
    athletes = athletes.map(a => a.player || a.athlete || a);

    return athletes.map(a => {
      // ID: this API uses "playerId", ESPN uses "id"
      const id = String(a.playerId || a.id || '');
      if (!id || id === 'undefined') return null;

      // Position — object with abbreviation, or direct string
      const posAbbr = a.position?.abbreviation || a.position?.name
                   || a.pos || (typeof a.position === 'string' ? a.position : '') || '';

      const firstName = a.firstName || a.first_name || a.displayFirstName || '';
      const lastName  = a.lastName  || a.last_name  || a.displayLastName  || '';

      // Fallback: split fullName / displayName
      let fName = firstName, lName = lastName;
      if (!fName && !lName) {
        const full = (a.fullName || a.displayName || a.name || '').trim().split(' ');
        fName = full[0] || '';
        lName = full.slice(1).join(' ') || '';
      }

      return {
        id,
        first_name: fName,
        last_name:  lName,
        team_id:    String(teamId),
        team_abbr:  '', // filled by seedRosters after teams are loaded
        position:   posAbbr,
        jersey:     String(a.jersey || a.jersey_num || a.number || ''),
        active:     true,
      };
    }).filter(Boolean).filter(p => p.first_name || p.last_name);
  } catch (e) {
    console.error('[Seed] parseRoster error:', e.message);
    return [];
  }
}

// ─── Parse per-game averages from RapidAPI splits format ─────────
// Real response: { data: { labels: [...], names: [...], splitCategories: [{ splits: [{ displayName:"All Splits", stats:[...] }] }] } }
function parsePlayerSplits(raw) {
  try {
    const d = raw?.data;
    if (!d) return null;

    // Labels: ["GP","MIN","FG","FG%","3PT","3P%","FT","FT%","OR","DR","REB","AST","BLK","STL","PF","TO","PTS"]
    const labels = (d.labels || []).map(l => l.toUpperCase());
    if (!labels.length) return null;

    // Find "All Splits" / "Total" row in first splitCategory
    const splitCats = d.splitCategories || [];
    const mainCat   = splitCats.find(c => c.name === 'split') || splitCats[0];
    if (!mainCat) return null;

    const totalSplit = mainCat.splits?.find(s =>
      s.abbreviation === 'Total' || s.displayName === 'All Splits'
    ) || mainCat.splits?.[0];

    if (!totalSplit?.stats) return null;

    const statsArr = totalSplit.stats; // array of strings

    // Helper: find stat value by label, parse as float (handles "X-Y" format → take X)
    const byLabel = (...keys) => {
      for (const key of keys) {
        const idx = labels.indexOf(key.toUpperCase());
        if (idx !== -1 && statsArr[idx] !== undefined) {
          const val = String(statsArr[idx]).split('-')[0]; // "10.4-17.9" → "10.4"
          const n = parseFloat(val);
          if (!isNaN(n)) return n;
        }
      }
      return 0;
    };

    const gp     = byLabel('GP');
    const min    = byLabel('MIN');
    const pts    = byLabel('PTS');
    const reb    = byLabel('REB');
    const ast    = byLabel('AST');
    const stl    = byLabel('STL');
    const blk    = byLabel('BLK');
    const to     = byLabel('TO');
    const fg3m   = byLabel('3PT');   // "1.1-2.9" → 1.1 (made per game)
    const fgPct  = byLabel('FG%');
    const fg3Pct = byLabel('3P%');
    const ftPct  = byLabel('FT%');

    if (!pts && !reb && !ast) return null; // truly empty player

    const fantasy_ppg = calcFantasyPoints({ pts, reb, ast, stl, blk, to, fg3m });

    return {
      games:      Math.round(gp),
      pts,
      reb,
      ast,
      stl,
      blk,
      fg_pct:     fgPct,
      fg3_pct:    fg3Pct,
      ft_pct:     ftPct,
      min,
      fantasy_ppg,
    };
  } catch (e) {
    console.error('[Seed] parsePlayerSplits error:', e.message);
    return null;
  }
}

// ═══════════════════════════════════════════════════════════════
// STEP 1 — Seed Teams
// ═══════════════════════════════════════════════════════════════
async function seedTeams() {
  console.log('[Seed] Fetching NBA team list...');
  const raw   = await getTeamList();
  const teams = parseTeams(raw);

  if (!teams.length) {
    console.warn('[Seed] ⚠ No teams parsed. Raw keys:', Object.keys(raw || {}));
    // Log first-level to debug ESPN shape
    if (raw?.sports) console.log('[Seed] sports[0] keys:', Object.keys(raw.sports[0] || {}));
    throw new Error('No teams returned from API — check endpoint shape');
  }

  const { error } = await supabase
    .from('nba_teams')
    .upsert(teams, { onConflict: 'id' });

  if (error) throw new Error(`Teams upsert failed: ${error.message}`);

  console.log(`[Seed] ✓ ${teams.length} teams upserted`);
  return teams;
}

// ═══════════════════════════════════════════════════════════════
// STEP 2 — Seed Rosters (one request per team)
// ═══════════════════════════════════════════════════════════════
async function seedRosters(teams) {
  let total = 0;
  const allPlayerIds = [];

  for (const team of teams) {
    await sleep(DELAY_MS);
    try {
      console.log(`[Seed]  Roster → ${team.city} ${team.name} (id: ${team.id})`);
      const raw     = await getTeamRoster(team.id);
      const players = parseRoster(raw, team.id).map(p => ({
        ...p,
        team_abbr: team.abbreviation || '',
      }));

      if (!players.length) {
        console.warn(`[Seed]  ⚠ No players parsed for team ${team.id}`);
        continue;
      }

      const { error } = await supabase
        .from('nba_players')
        .upsert(players, { onConflict: 'id' });

      if (error) {
        console.error(`[Seed]  ✗ Roster upsert team ${team.id}:`, error.message);
      } else {
        console.log(`[Seed]  ✓ ${players.length} players`);
        total += players.length;
        allPlayerIds.push(...players.map(p => p.id));
      }
    } catch (err) {
      console.error(`[Seed]  ✗ Team ${team.id}:`, err.message);
    }
  }

  console.log(`[Seed] ✓ Total players seeded: ${total}`);
  return allPlayerIds;
}

// ═══════════════════════════════════════════════════════════════
// STEP 3 — Seed Player Season Stats (separate, takes ~3-5 min)
// ═══════════════════════════════════════════════════════════════
async function seedPlayerStats(season = '2026-27') {
  // Load all player IDs from DB
  const { data: players, error } = await supabase
    .from('nba_players')
    .select('id, first_name, last_name')
    .order('id');

  if (error) throw new Error(`Loading players failed: ${error.message}`);
  if (!players?.length) throw new Error('No players in DB — run roster seed first');

  console.log(`[Seed] Seeding stats for ${players.length} players (season ${season})...`);
  let success = 0, failed = 0;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    await sleep(DELAY_MS);

    try {
      if (i % 25 === 0) {
        console.log(`[Seed] Stats progress: ${i}/${players.length}`);
      }

      const raw   = await getPlayerSplits(p.id, '2027', 'perGame');
      const stats = parsePlayerSplits(raw);

      if (!stats) {
        // No stats available — still upsert zeros so the row exists
        await supabase.from('player_season_avgs').upsert({
          player_id:   p.id,
          season,
          updated_at:  new Date().toISOString(),
        }, { onConflict: 'player_id,season' });
        failed++;
        continue;
      }

      await supabase.from('player_season_avgs').upsert({
        player_id:   p.id,
        season,
        ...stats,
        updated_at:  new Date().toISOString(),
      }, { onConflict: 'player_id,season' });

      success++;
    } catch (err) {
      console.error(`[Seed] Stats error player ${p.id} (${p.first_name} ${p.last_name}):`, err.message);
      failed++;
    }
  }

  console.log(`[Seed] ✓ Stats done — ${success} ok, ${failed} empty/failed`);
}

// ═══════════════════════════════════════════════════════════════
// FULL SEED — Teams + Rosters (fast, ~30 sec)
// ═══════════════════════════════════════════════════════════════
async function runFullSeed() {
  const start = Date.now();
  console.log('[Seed] ═══ Starting full seed ═══');
  const teams = await seedTeams();
  await seedRosters(teams);
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`[Seed] ═══ Seed complete in ${elapsed}s ═══`);
}

// ═══════════════════════════════════════════════════════════════
// STATS ONLY — run after full seed
// ═══════════════════════════════════════════════════════════════
async function runStatsSeed(season = '2026-27') {
  const start = Date.now();
  console.log('[Seed] ═══ Starting stats seed ═══');
  await seedPlayerStats(season);
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`[Seed] ═══ Stats seed complete in ${elapsed}s ═══`);
}

// ═══════════════════════════════════════════════════════════════
// RECALC fantasy_ppg from actual game stats
// ═══════════════════════════════════════════════════════════════
async function recalcFantasyPpg(season = '2026-27') {
  // Clean up broken game rows (missing team abbreviations)
  try {
    const { data: allGames } = await supabase.from('nba_games').select('id, home_abbr, away_abbr');
    const brokenIds = (allGames || []).filter(g => !g.home_abbr || !g.away_abbr).map(g => g.id);
    if (brokenIds.length) {
      await supabase.from('nba_games').delete().in('id', brokenIds);
      console.log(`[Seed] Cleaned up ${brokenIds.length} broken nba_games rows (missing team data)`);
    }
  } catch (e) { console.error('[Seed] cleanup error:', e.message); }

  console.log('[Seed] Recalculating season avgs from player_game_stats...');

  let statsRows = [];
  let from = 0;
  const PAGE = 1000;
  while (true) {
    const { data: page, error: statsErr } = await supabase
      .from('player_game_stats')
      .select('player_id, fantasy_points, pts, reb, ast, stl, blk, turnovers, fg3m, fgm, fga, ftm, fta, minutes')
      .range(from, from + PAGE - 1);
    if (statsErr) { console.error('[Seed] recalcFantasyPpg failed:', statsErr.message); return; }
    if (!page?.length) break;
    statsRows.push(...page);
    if (page.length < PAGE) break;
    from += PAGE;
  }
  console.log(`[Seed] Loaded ${statsRows.length} player_game_stats rows`);

  const playerMap = {};
  for (const s of statsRows) {
    const pid = String(s.player_id);
    if (!playerMap[pid]) playerMap[pid] = { fp: 0, pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, fgm: 0, fga: 0, fg3m: 0, ftm: 0, fta: 0, min: 0, games: 0 };
    const m = playerMap[pid];
    m.fp   += (s.fantasy_points || 0);
    m.pts  += (s.pts  || 0);
    m.reb  += (s.reb  || 0);
    m.ast  += (s.ast  || 0);
    m.stl  += (s.stl  || 0);
    m.blk  += (s.blk  || 0);
    m.fgm  += (s.fgm  || 0);
    m.fga  += (s.fga  || 0);
    m.fg3m += (s.fg3m || 0);
    m.ftm  += (s.ftm  || 0);
    m.fta  += (s.fta  || 0);
    m.min  += (parseFloat(s.minutes) || 0);
    m.games += 1;
  }

  const avg = (val, g) => g > 0 ? Math.round((val / g) * 100) / 100 : 0;
  const pct = (made, att) => att > 0 ? Math.min(Math.round((made / att) * 1000) / 10, 99.9) : 0;

  let updated = 0;
  for (const [pid, d] of Object.entries(playerMap)) {
    const g = d.games;
    const { error: upErr } = await supabase
      .from('player_season_avgs')
      .upsert({
        player_id:   pid,
        season,
        fantasy_ppg: avg(d.fp, g),
        games:       g,
        pts:         avg(d.pts, g),
        reb:         avg(d.reb, g),
        ast:         avg(d.ast, g),
        stl:         avg(d.stl, g),
        blk:         avg(d.blk, g),
        fg_pct:      pct(d.fgm, d.fga),
        fg3_pct:     pct(d.fg3m, d.fga),
        ft_pct:      pct(d.ftm, d.fta),
        min:         avg(d.min, g),
        updated_at:  new Date().toISOString(),
      }, { onConflict: 'player_id,season' });
    if (upErr) {
      if (updated === 0) console.error(`[Seed] upsert error sample:`, upErr.message);
    } else {
      updated++;
    }
  }

  console.log(`[Seed] ✓ season avgs updated for ${updated}/${Object.keys(playerMap).length} players from ${statsRows.length} game stats`);
}

module.exports = { runFullSeed, runStatsSeed, recalcFantasyPpg, seedTeams, seedRosters, seedPlayerStats };
