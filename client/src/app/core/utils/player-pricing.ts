export interface PricingInput {
  id:          string;
  games:       number;
  fantasy_ppg: number;
}

export function buildPriceMap(players: PricingInput[]): Map<string, number> {
  const map = new Map<string, number>();
  if (players.length === 0) return map;

  const maxFp = Math.max(...players.map(p => p.fantasy_ppg), 1);

  players.forEach(p => {
    const raw   = 4.0 + (p.fantasy_ppg / maxFp) * 16.0;
    const price = Math.round(raw * 2) / 2;
    map.set(p.id, price);
  });

  return map;
}
