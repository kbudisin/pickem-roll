jest.mock('../services/supabase');
const { priceOf, BUDGET } = require('../services/pricing.service');

describe('priceOf', () => {
  const priceMap = {
    '101': 20,    // max price
    '102': 4,     // min price
    '103': 12.5,  // mid-range
    '104': 8,
  };

  test('returns correct price for known player', () => {
    expect(priceOf(priceMap, '101')).toBe(20);
    expect(priceOf(priceMap, '102')).toBe(4);
    expect(priceOf(priceMap, '103')).toBe(12.5);
  });

  test('returns minimum price ($4) for unknown player', () => {
    expect(priceOf(priceMap, '999')).toBe(4);
    expect(priceOf(priceMap, 'nonexistent')).toBe(4);
  });

  test('handles numeric player IDs (coerced to string)', () => {
    expect(priceOf(priceMap, 101)).toBe(20);
    expect(priceOf(priceMap, 104)).toBe(8);
  });

  test('handles empty price map', () => {
    expect(priceOf({}, '101')).toBe(4);
  });
});

describe('BUDGET', () => {
  test('is $100M', () => {
    expect(BUDGET).toBe(100);
  });
});

describe('budget validation logic', () => {
  const priceMap = {
    '1': 20, '2': 18, '3': 15, '4': 12, '5': 10,
    '6': 8, '7': 7, '8': 6,
  };

  test('8-player squad within budget', () => {
    const ids = ['1', '2', '3', '4', '5', '6', '7', '8'];
    const total = ids.reduce((sum, id) => sum + priceOf(priceMap, id), 0);
    // 20+18+15+12+10+8+7+6 = 96
    expect(total).toBe(96);
    expect(total).toBeLessThanOrEqual(BUDGET);
  });

  test('detects over-budget squad', () => {
    const ids = ['1', '2', '3', '4', '5', '1', '2', '3'];
    const total = ids.reduce((sum, id) => sum + priceOf(priceMap, id), 0);
    // 20+18+15+12+10+20+18+15 = 128
    expect(total).toBe(128);
    expect(total).toBeGreaterThan(BUDGET);
  });

  test('transfer budget check: passes when new total <= budget', () => {
    const currentIds = ['1', '2', '3', '4', '5', '6', '7', '8']; // 96
    const currentTotal = currentIds.reduce((s, id) => s + priceOf(priceMap, id), 0);
    const removeId = '8'; // $6
    const addId = '999';  // $4 (unknown = minimum)
    const newTotal = currentTotal - priceOf(priceMap, removeId) + priceOf(priceMap, addId);
    // 96 - 6 + 4 = 94
    expect(newTotal).toBe(94);
    expect(newTotal <= BUDGET).toBe(true);
  });

  test('transfer budget check: passes when over budget but not increasing', () => {
    const currentTotal = 105; // already over budget
    const removePrice = 10;
    const addPrice = 8;
    const newTotal = currentTotal - removePrice + addPrice; // 103
    // Over budget (103 > 100) BUT not increasing (103 < 105) → should pass
    expect(newTotal > BUDGET && newTotal <= currentTotal).toBe(true);
  });
});
