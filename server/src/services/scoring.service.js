const SCORING = {
  pts:      1.0,
  oreb:     1.5,  
  dreb:     1.25,  
  reb:      1.3,   // fallback when oreb/dreb not split (weighted ~25/75%)
  ast:      1.75,
  stl:      2.0,
  blk:      2.0,
  to:      -1.5,   
  missedFg: -0.75,
  missedFt: -1.0,  
  fg3mBonusTiers: [
    { min: 10, bonus: 10 },
    { min: 7,  bonus:  5 },
    { min: 5,  bonus:  3 },
    { min: 3,  bonus:  1 },
  ],
  doubleDouble:    5,
  tripleDouble:   10,
  quadrupleDouble: 50,
  teamWinPct: 0.05,
};

function calc3pmBonus(fg3m) {
  const n = fg3m || 0;
  for (const tier of SCORING.fg3mBonusTiers) {
    if (n >= tier.min) return tier.bonus;
  }
  return 0;
}

function calcMultiBonus(cats) {
  const doubles = cats.filter(v => (v || 0) >= 10).length;
  if (doubles >= 4) return SCORING.quadrupleDouble;
  if (doubles >= 3) return SCORING.tripleDouble;
  if (doubles >= 2) return SCORING.doubleDouble;
  return 0;
}

/**
 *
 * For live/single-game stats pass:
 *   { pts, oreb, dreb, ast, stl, blk, to, fg3m,
 *     fga, fgm (for missed-shot penalty),
 *     fta, ftm (for missed-FT penalty),
 *     teamWin: true/false }
 *
 * For season averages pass:
 *   { pts, reb, ast, stl, blk, to, fg3m }
 *   (oreb/dreb optional; if missing, total reb is used with weighted avg)
 *
 * @param {Object} stats
 * @returns {number} fantasy points, rounded to 2 dp
 */
function calcFantasyPoints(stats = {}) {
  let fp = 0;

  fp += (stats.pts || 0) * SCORING.pts;

  if (stats.oreb != null && stats.dreb != null) {
    fp += (stats.oreb || 0) * SCORING.oreb;
    fp += (stats.dreb || 0) * SCORING.dreb;
  } else {
    fp += (stats.reb  || 0) * SCORING.reb;
  }

  fp += (stats.ast || 0) * SCORING.ast;
  fp += (stats.stl || 0) * SCORING.stl;
  fp += (stats.blk || 0) * SCORING.blk;
  fp += (stats.to  || 0) * SCORING.to;

  const missedFg = (stats.fga || 0) - (stats.fgm || 0);
  const missedFt = (stats.fta || 0) - (stats.ftm || 0);
  if (missedFg > 0) fp += missedFg * SCORING.missedFg;
  if (missedFt > 0) fp += missedFt * SCORING.missedFt;

  fp += calc3pmBonus(stats.fg3m);

  fp += calcMultiBonus([stats.pts, stats.reb ?? (stats.oreb + stats.dreb), stats.ast, stats.stl, stats.blk]);

  if (stats.teamWin) fp += fp * SCORING.teamWinPct;

  return Math.round(fp * 100) / 100;
}

/**
 * Calculate total fantasy points for a fantasy team
 * @param {Array} playerStats  — array of objects with fantasy_points field
 * @returns {number}
 */
function calcTeamTotal(playerStats) {
  return playerStats.reduce((sum, p) => sum + (p.fantasy_points || 0), 0);
}

function calcSlotMultiplier(positionSlot, playerId, captainId) {
  if (captainId && String(playerId) === String(captainId)) return 1.5;
  if (positionSlot <= 5) return 1.0;
  if (positionSlot === 6) return 0.75;
  return 0.5;
}

module.exports = { calcFantasyPoints, calcTeamTotal, calcSlotMultiplier, SCORING, calc3pmBonus };
