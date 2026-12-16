export interface FormationSlotDef { pos: string; x: number; y: number; }

export const ALL_FORMATION_KEYS = ['1-3-1', '1-2-2', '2-2-1', '2-1-2', '3-1-1'] as const;

export const FORMATIONS: Record<string, FormationSlotDef[]> = {
  '2-2-1': [
    { pos: 'PG', x: 82,  y: 195 }, { pos: 'SG', x: 218, y: 195 },
    { pos: 'SF', x: 65,  y: 108 }, { pos: 'PF', x: 235, y: 108 },
    { pos: 'C',  x: 150, y: 50  },
  ],
  '1-3-1': [
    { pos: 'PG', x: 150, y: 192 },
    { pos: 'SF', x: 58,  y: 130 }, { pos: 'SF', x: 150, y: 138 }, { pos: 'PF', x: 242, y: 130 },
    { pos: 'C',  x: 150, y: 52  },
  ],
  '1-2-2': [
    { pos: 'PG', x: 150, y: 192 },
    { pos: 'SF', x: 72,  y: 130 }, { pos: 'PF', x: 228, y: 130 },
    { pos: 'C',  x: 78,  y: 52  }, { pos: 'C',  x: 222, y: 52  },
  ],
  '2-1-2': [
    { pos: 'PG', x: 78,  y: 198 }, { pos: 'SG', x: 222, y: 198 },
    { pos: 'SF', x: 150, y: 118 },
    { pos: 'C',  x: 78,  y: 48  }, { pos: 'C',  x: 222, y: 48  },
  ],
  '3-1-1': [
    { pos: 'PG', x: 52,  y: 185 }, { pos: 'SG', x: 150, y: 192 }, { pos: 'SG', x: 248, y: 185 },
    { pos: 'PF', x: 150, y: 112 },
    { pos: 'C',  x: 150, y: 48  },
  ],
};
