/**
 * migrate-round-snapshots.js
 *
 * Popravlja roster_snapshot za stare runde:
 *   - Čita base FP iz player_game_stats za svaki game_date
 *   - Primjenjuje position_slot multiplikatore (×0.75 sixth, ×0.5 bench)
 *   - Primjenjuje captain multiplikator (×1.5) koristeći captain_player_id iz runde
 *
 * Pokretanje (jednom):
 *   cd server
 *   node scripts/migrate-round-snapshots.js
 *
 * UVJET: Prije pokretanja, u Supabaseu postavi captain_player_id
 *        za svaku rundu u fantasy_team_rounds tablici.
 */

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const supabase = require('../src/services/supabase');

function calcSlotMultiplier(positionSlot, playerId, captainId) {
  if (captainId && String(playerId) === String(captainId)) return 1.5;
  if (positionSlot <= 5)  return 1.0;
  if (positionSlot === 6) return 0.75;
  return 0.5;
}

async function migrateRoundSnapshots() {
  console.log('Učitavam sve runde...');

  const { data: rounds, error: roundsErr } = await supabase
    .from('fantasy_team_rounds')
    .select('id, team_id, round_number, game_date, captain_player_id, roster_snapshot')
    .order('round_number', { ascending: true });

  if (roundsErr) { console.error('Greška pri dohvatu rundi:', roundsErr.message); process.exit(1); }
  if (!rounds?.length) { console.log('Nema rundi za migraciju.'); return; }

  console.log(`Pronađeno ${rounds.length} runde(i).\n`);

  let updated = 0;
  let skipped = 0;

  for (const round of rounds) {
    const { id, round_number, game_date, captain_player_id, roster_snapshot } = round;

    if (!roster_snapshot?.length) {
      console.log(`  Runda ${round_number} (${game_date}): nema snapshota, preskačem.`);
      skipped++;
      continue;
    }

    // Dohvati sve igre za taj datum
    const { data: games } = await supabase
      .from('nba_games')
      .select('id')
      .eq('game_date', game_date);

    if (!games?.length) {
      console.log(`  Runda ${round_number} (${game_date}): nema igara u bazi za taj datum, preskačem.`);
      skipped++;
      continue;
    }

    const gameIds    = games.map(g => g.id);
    const playerIds  = roster_snapshot.map(p => String(p.player_id));

    // Dohvati base FP za sve igrače te runde
    const { data: stats } = await supabase
      .from('player_game_stats')
      .select('player_id, fantasy_points')
      .in('player_id', playerIds)
      .in('game_id', gameIds);

    const fpMap = Object.fromEntries(
      (stats || []).map(s => [String(s.player_id), s.fantasy_points || 0])
    );

    // Primijeni multiplikatore
    const updatedSnapshot = roster_snapshot.map(entry => {
      const baseFp = fpMap[String(entry.player_id)] ?? entry.fp;
      const mult   = calcSlotMultiplier(entry.position_slot, entry.player_id, captain_player_id);
      return {
        ...entry,
        fp: Math.round(baseFp * mult * 100) / 100,
      };
    });

    const { error: updateErr } = await supabase
      .from('fantasy_team_rounds')
      .update({ roster_snapshot: updatedSnapshot })
      .eq('id', id);

    if (updateErr) {
      console.error(`  Runda ${round_number} (${game_date}): greška pri upisu —`, updateErr.message);
    } else {
      const captainNote = captain_player_id ? `kapetan: ${captain_player_id}` : 'bez kapetana';
      console.log(`  Runda ${round_number} (${game_date}): ✓ ažurirano (${captainNote})`);
      updated++;
    }
  }

  console.log(`\nGotovo. Ažurirano: ${updated}, Preskočeno: ${skipped}`);
}

migrateRoundSnapshots().catch(err => {
  console.error('Neočekivana greška:', err);
  process.exit(1);
});
