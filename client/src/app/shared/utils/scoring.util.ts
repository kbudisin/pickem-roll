export function calc3pmBonus(fg3m: number): number {
  const tiers = [{ min: 10, bonus: 10 }, { min: 7, bonus: 5 }, { min: 5, bonus: 3 }, { min: 3, bonus: 1 }];
  for (const t of tiers) { if (fg3m >= t.min) return t.bonus; }
  return 0;
}

export function calcMultiBonus(cats: number[]): number {
  const doubles = cats.filter(v => (v || 0) >= 10).length;
  if (doubles >= 4) return 50;
  if (doubles >= 3) return 10;
  if (doubles >= 2) return 5;
  return 0;
}

export function getSlotMultiplier(positionSlot: number, isCaptain: boolean): number {
  if (isCaptain) return 1.5;
  if (positionSlot <= 5) return 1.0;
  if (positionSlot === 6) return 0.75;
  return 0.5;
}

export interface FpBreakdownRow { label: string; value: string; fp: number; }

export interface BreakdownInput {
  pts: number; reb: number; ast: number; stl: number; blk: number;
  to: number; fg3m: number; fgm: number; fga: number; ftm: number; fta: number;
  fantasy_points: number;
  oreb?: number | null; dreb?: number | null;
}

export function buildFpBreakdown(s: BreakdownInput): FpBreakdownRow[] {
  const rows: FpBreakdownRow[] = [];

  if (s.pts)  rows.push({ label: 'Pts',  value: String(s.pts),  fp: s.pts  * 1.0  });
  if (s.oreb != null && s.dreb != null) {
    if (s.oreb) rows.push({ label: 'Oreb', value: String(s.oreb), fp: s.oreb * 1.5  });
    if (s.dreb) rows.push({ label: 'Dreb', value: String(s.dreb), fp: s.dreb * 1.25 });
  } else if (s.reb) {
    rows.push({ label: 'Reb', value: String(s.reb), fp: s.reb * 1.3 });
  }
  if (s.ast)  rows.push({ label: 'Ast',  value: String(s.ast),  fp: s.ast  * 1.75 });
  if (s.stl)  rows.push({ label: 'Stl',  value: String(s.stl),  fp: s.stl  * 2.0  });
  if (s.blk)  rows.push({ label: 'Blk',  value: String(s.blk),  fp: s.blk  * 2.0  });
  if (s.to > 0) rows.push({ label: 'TO',  value: String(s.to),   fp: s.to   * -1.5 });

  const fg3mBonus = calc3pmBonus(s.fg3m);
  if (fg3mBonus > 0) rows.push({ label: '3PM', value: String(s.fg3m), fp: fg3mBonus });

  const missedFg = s.fga - s.fgm;
  if (missedFg > 0) rows.push({ label: 'Missed FG', value: `${s.fgm}/${s.fga}`, fp: missedFg * -0.75 });
  const missedFt = s.fta - s.ftm;
  if (missedFt > 0) rows.push({ label: 'Missed FT', value: `${s.ftm}/${s.fta}`, fp: missedFt * -1.0 });

  const multiBonus = calcMultiBonus([s.pts, s.reb, s.ast, s.stl, s.blk]);
  if (multiBonus >= 50)      rows.push({ label: 'Quad-double',   value: '×4', fp: 50 });
  else if (multiBonus >= 10) rows.push({ label: 'Triple-double', value: '×3', fp: 10 });
  else if (multiBonus >= 5)  rows.push({ label: 'Double-double', value: '×2', fp: 5  });

  const rowsTotal = rows.reduce((sum, r) => sum + r.fp, 0);
  const winBonus  = Math.round((s.fantasy_points - rowsTotal) * 100) / 100;
  if (winBonus > 0.1) rows.push({ label: 'Win Bonus (+5%)', value: '—', fp: winBonus });

  return rows;
}
