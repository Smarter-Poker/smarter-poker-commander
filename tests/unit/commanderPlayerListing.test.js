import { expect, it } from 'vitest';
import { createMemoryDb } from './helpers/memoryDb';
import { loadLeagueBoard } from '../../src/lib/commander/leagueBoard';

it('checks eligibility again after retirement, keeping finalized funding and cage records', async () => {
  const league = { id: 'season', venue_id: 12, scoring_system: { funding_source: 'dues' } };
  const rows = ['First', 'Guest'].map((player_name, i) => ({
    id: String(i), league_id: league.id, player_key: 'n:' + player_name, player_name,
    events_played: 1, points: 10 - i, tournament_id: 'event', finish_position: i + 1,
    dues_paid: true, dues_amount: 25, withheld_amount: 5,
  }));
  const tables = ['commander_league_standings', 'commander_league_memberships', 'commander_league_event_results'];
  const db = createMemoryDb(Object.fromEntries(tables.map(t => [t, rows.map(r => ({ ...r }))])));
  const read = (forSettlement = false) => loadLeagueBoard(db.client, league, {
    sync: false, includeIntegrity: false, useCache: true, forSettlement,
  });
  expect((await read()).standings[0].player_name).toBe('First');
  for (const table of tables) db.tables[table][0].commander_unlisted = true;
  const board = await read();
  expect(board.standings).toHaveLength(1);
  expect(board.standings[0]).toMatchObject({ player_name: 'Guest', rank: 1 });
  expect(board.events[0].winner_name).toBeNull();
  expect(board.summary).toMatchObject({ total_players: 1, dues_collected: 50, accrued_prize_pool: 60 });
  expect((await read(true)).standings[0]).toMatchObject({ player_name: 'First', rank: 1 });
  expect(db.writes).toEqual([]);
});
