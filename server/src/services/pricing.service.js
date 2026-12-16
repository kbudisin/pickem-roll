// ─── Server-side player pricing ───────────────────────────────
// Reads price directly from nba_players.price — same value the client sees.
// Cached 1h.

const supabase = require('./supabase');

const BUDGET = 100; // $100M — must match client create-team BUDGET

let _cache = { map: null, expiresAt: 0 };

async function getPriceMap() {
  if (_cache.map && Date.now() < _cache.expiresAt) return _cache.map;

  const { data } = await supabase
    .from('nba_players')
    .select('id, price');

  const map = {};
  for (const r of (data || [])) {
    map[String(r.id)] = r.price ?? 4;
  }

  _cache = { map, expiresAt: Date.now() + 60 * 60 * 1000 };
  return map;
}

// Unknown player → minimum price
function priceOf(map, playerId) {
  return map[String(playerId)] ?? 4;
}

module.exports = { getPriceMap, priceOf, BUDGET };
