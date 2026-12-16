jest.mock('../services/supabase');
const { calcSlotMultiplier } = require('../services/scoring.service');

describe('calcSlotMultiplier', () => {
  const captainId = '101';

  test('captain gets 1.5x regardless of slot', () => {
    expect(calcSlotMultiplier(1, '101', captainId)).toBe(1.5);
    expect(calcSlotMultiplier(6, '101', captainId)).toBe(1.5);
    expect(calcSlotMultiplier(7, '101', captainId)).toBe(1.5);
  });

  test('starters (slots 1-5) get 1.0x', () => {
    expect(calcSlotMultiplier(1, '200', captainId)).toBe(1.0);
    expect(calcSlotMultiplier(3, '200', captainId)).toBe(1.0);
    expect(calcSlotMultiplier(5, '200', captainId)).toBe(1.0);
  });

  test('6th man (slot 6) gets 0.75x', () => {
    expect(calcSlotMultiplier(6, '200', captainId)).toBe(0.75);
  });

  test('bench (slots 7-8) gets 0.5x', () => {
    expect(calcSlotMultiplier(7, '200', captainId)).toBe(0.5);
    expect(calcSlotMultiplier(8, '200', captainId)).toBe(0.5);
  });

  test('no captain set — all non-captain multipliers apply', () => {
    expect(calcSlotMultiplier(1, '200', null)).toBe(1.0);
    expect(calcSlotMultiplier(6, '200', null)).toBe(0.75);
    expect(calcSlotMultiplier(7, '200', null)).toBe(0.5);
  });

  test('captain comparison works with numeric IDs', () => {
    expect(calcSlotMultiplier(1, 101, '101')).toBe(1.5);
    expect(calcSlotMultiplier(1, '101', 101)).toBe(1.5);
  });

  test('captain bonus applied to correct impact calculation', () => {
    const baseFP = 40;
    const captainFP = baseFP * calcSlotMultiplier(1, '101', '101');
    const starterFP = baseFP * calcSlotMultiplier(1, '200', '101');
    const sixthFP   = baseFP * calcSlotMultiplier(6, '300', '101');
    const benchFP   = baseFP * calcSlotMultiplier(7, '400', '101');

    expect(captainFP).toBe(60);   // 40 * 1.5
    expect(starterFP).toBe(40);   // 40 * 1.0
    expect(sixthFP).toBe(30);     // 40 * 0.75
    expect(benchFP).toBe(20);     // 40 * 0.5
  });
});
