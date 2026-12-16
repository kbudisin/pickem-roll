require('dotenv').config({ override: true });
const supabase = require('../services/supabase');

const ROUNDS = [
  {
    round_number: 1,
    start_date: '2026-10-20',
    end_date: '2026-10-22',
    turns: [
      { turn_number: 1, game_date: '2026-10-20' },
      { turn_number: 2, game_date: '2026-10-21' },
      { turn_number: 3, game_date: '2026-10-22' },
    ],
  },
  {
    round_number: 2,
    start_date: '2026-10-23',
    end_date: '2026-10-25',
    turns: [
      { turn_number: 1, game_date: '2026-10-23' },
      { turn_number: 2, game_date: '2026-10-24' },
      { turn_number: 3, game_date: '2026-10-25' },
    ],
  },
  {
    round_number: 3,
    start_date: '2026-10-26',
    end_date: '2026-10-28',
    turns: [
      { turn_number: 1, game_date: '2026-10-26' },
      { turn_number: 2, game_date: '2026-10-27' },
      { turn_number: 3, game_date: '2026-10-28' },
    ],
  },
  {
    round_number: 4,
    start_date: '2026-10-29',
    end_date: '2026-10-31',
    turns: [
      { turn_number: 1, game_date: '2026-10-29' },
      { turn_number: 2, game_date: '2026-10-30' },
      { turn_number: 3, game_date: '2026-10-31' },
    ],
  },
  {
    round_number: 5,
    start_date: '2026-11-01',
    end_date: '2026-11-02',
    turns: [
      { turn_number: 1, game_date: '2026-11-01' },
      { turn_number: 2, game_date: '2026-11-02' },
    ],
  },
];

async function seedRounds() {
  console.log('Seeding rounds and turns...');

  // Drop old tables and create new ones
  // (Run the migration SQL first in Supabase dashboard, then this script populates data)

  // Clear existing rounds/turns if any
  await supabase.from('turns').delete().neq('id', '00000000-0000-0000-0000-000000000000');
  await supabase.from('rounds').delete().neq('id', '00000000-0000-0000-0000-000000000000');

  for (const round of ROUNDS) {
    const { data: roundRow, error: roundErr } = await supabase
      .from('rounds')
      .insert({
        round_number: round.round_number,
        start_date: round.start_date,
        end_date: round.end_date,
        status: 'upcoming',
        season: '2026-27',
      })
      .select('id')
      .single();

    if (roundErr) {
      console.error(`Error inserting round ${round.round_number}:`, roundErr.message);
      continue;
    }

    console.log(`Round ${round.round_number} (${round.start_date} - ${round.end_date}) → ${roundRow.id}`);

    for (const turn of round.turns) {
      const { error: turnErr } = await supabase
        .from('turns')
        .insert({
          round_id: roundRow.id,
          turn_number: turn.turn_number,
          game_date: turn.game_date,
        });

      if (turnErr) {
        console.error(`  Error inserting turn ${turn.turn_number}:`, turnErr.message);
      } else {
        console.log(`  Turn ${turn.turn_number}: ${turn.game_date}`);
      }
    }
  }

  console.log('\nDone! 5 rounds with 14 turns seeded.');
}

seedRounds().catch(err => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
