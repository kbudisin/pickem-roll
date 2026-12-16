const { calcFantasyPoints, calc3pmBonus, SCORING } = require('../services/scoring.service');

describe('calcFantasyPoints', () => {
  test('returns 0 for empty stats', () => {
    expect(calcFantasyPoints({})).toBe(0);
    expect(calcFantasyPoints()).toBe(0);
  });

  test('calculates base stats correctly', () => {
    const fp = calcFantasyPoints({ pts: 30, ast: 10, stl: 2, blk: 1, to: 3, oreb: 2, dreb: 8 });
    // base: 30 + 3 + 10 + 17.5 + 4 + 2 - 4.5 = 62
    // triple-double (pts 30, reb 10, ast 10) → +10
    expect(fp).toBe(72);
  });

  test('uses reb fallback when oreb/dreb not provided', () => {
    const withSplit = calcFantasyPoints({ pts: 10, oreb: 3, dreb: 7 });
    // base: 10 + 4.5 + 8.75 = 23.25, double-double (pts 10, reb 10) → +5
    expect(withSplit).toBe(28.25);

    const withTotal = calcFantasyPoints({ pts: 10, reb: 10 });
    // base: 10 + 13 = 23, double-double → +5
    expect(withTotal).toBe(28);
  });

  test('applies missed shot penalties', () => {
    const fp = calcFantasyPoints({ pts: 20, fgm: 7, fga: 15, ftm: 4, fta: 6 });
    // 20 + (15-7)*(-0.75) + (6-4)*(-1.0) = 20 - 6 - 2 = 12
    expect(fp).toBe(12);
  });

  test('no penalty when all shots made', () => {
    const fp = calcFantasyPoints({ pts: 10, fgm: 5, fga: 5, ftm: 0, fta: 0 });
    expect(fp).toBe(10);
  });

  test('applies team win bonus (+5%)', () => {
    const without = calcFantasyPoints({ pts: 20 });
    const withWin = calcFantasyPoints({ pts: 20, teamWin: true });
    expect(withWin).toBe(21); // 20 + 20*0.05 = 21
    expect(withWin).toBeGreaterThan(without);
  });

  test('win bonus applies to negative score', () => {
    const fp = calcFantasyPoints({ to: 10, teamWin: true });
    // -15 + (-15)*0.05 = -15.75
    expect(fp).toBe(-15.75);
  });
});

describe('calc3pmBonus', () => {
  test('no bonus for 0-2 threes', () => {
    expect(calc3pmBonus(0)).toBe(0);
    expect(calc3pmBonus(1)).toBe(0);
    expect(calc3pmBonus(2)).toBe(0);
  });

  test('tier 1: 3-4 threes = +1', () => {
    expect(calc3pmBonus(3)).toBe(1);
    expect(calc3pmBonus(4)).toBe(1);
  });

  test('tier 2: 5-6 threes = +3', () => {
    expect(calc3pmBonus(5)).toBe(3);
    expect(calc3pmBonus(6)).toBe(3);
  });

  test('tier 3: 7-9 threes = +5', () => {
    expect(calc3pmBonus(7)).toBe(5);
    expect(calc3pmBonus(9)).toBe(5);
  });

  test('tier 4: 10+ threes = +10', () => {
    expect(calc3pmBonus(10)).toBe(10);
    expect(calc3pmBonus(15)).toBe(10);
  });
});

describe('double-double / triple-double bonuses', () => {
  test('double-double: 2 categories >= 10 → +5', () => {
    const fp = calcFantasyPoints({ pts: 20, reb: 10 });
    // base: 20 + 10*1.3 = 33, + 5 (dd) = 38
    expect(fp).toBe(38);
  });

  test('triple-double: 3 categories >= 10 → +10', () => {
    const fp = calcFantasyPoints({ pts: 20, reb: 10, ast: 10 });
    // 20 + 10*1.3 + 10*1.75 = 50.5, + 10 (td) = 60.5
    expect(fp).toBe(60.5);
  });

  test('no bonus when only 1 category >= 10', () => {
    const fp = calcFantasyPoints({ pts: 15, reb: 5 });
    // 15 + 5*1.3 = 21.5, no bonus
    expect(fp).toBe(21.5);
  });

  test('quadruple-double: 4 categories >= 10 → +50', () => {
    const fp = calcFantasyPoints({ pts: 10, reb: 10, ast: 10, stl: 10 });
    // 10 + 10*1.3 + 10*1.75 + 10*2 = 60.5, + 50 = 110.5
    expect(fp).toBe(110.5);
  });
});

describe('full game scenario', () => {
  test('LeBron-style stat line', () => {
    const fp = calcFantasyPoints({
      pts: 32, oreb: 1, dreb: 9, ast: 8, stl: 2, blk: 1, to: 4,
      fg3m: 4, fgm: 12, fga: 22, ftm: 4, fta: 5,
      teamWin: true,
    });
    // pts: 32, reb: 1*1.5+9*1.25=12.75, ast: 14, stl: 4, blk: 2, to: -6
    // missed fg: (22-12)*-0.75=-7.5, missed ft: (5-4)*-1=-1
    // 3pm bonus: 4 threes → +1
    // base = 32+12.75+14+4+2-6-7.5-1+1 = 51.25
    // no dd (pts 32, reb 10 → dd +5) → 56.25
    // win bonus: 56.25*1.05 = 59.0625 → 59.06
    expect(fp).toBe(59.06);
  });

  test('Steph Curry 3-point explosion', () => {
    const fp = calcFantasyPoints({
      pts: 45, oreb: 0, dreb: 5, ast: 6, stl: 1, blk: 0, to: 2,
      fg3m: 10, fgm: 16, fga: 28, ftm: 3, fta: 3,
      teamWin: true,
    });
    // pts: 45, reb: 0+6.25, ast: 10.5, stl: 2, blk: 0, to: -3
    // missed fg: 12*-0.75=-9, missed ft: 0
    // 3pm: 10 → +10
    // base = 45+6.25+10.5+2+0-3-9+10 = 61.75
    // no dd (pts 45, no other >=10)
    // win: 61.75*1.05 = 64.8375 → 64.84
    expect(fp).toBe(64.84);
  });

  test('DNP / zero stats', () => {
    const fp = calcFantasyPoints({
      pts: 0, oreb: 0, dreb: 0, ast: 0, stl: 0, blk: 0, to: 0,
      fg3m: 0, fgm: 0, fga: 0, ftm: 0, fta: 0,
    });
    expect(fp).toBe(0);
  });
});
