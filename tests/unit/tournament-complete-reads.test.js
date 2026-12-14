import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildReconciliation } from '../../pages/api/tournaments/[id]/reconciliation';
import { readTournamentRows } from '../../src/lib/commander/readTournamentRows';

const h = vi.hoisted(() => ({
  tournament: null,
  rows: {},
  reads: [],
  pageCap: 1000,
  fail: null
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from(table) {
      let rows = h.rows[table] || [];
      let cursor;
      let pattern;
      let options = {};
      let ordered;
      let requested;
      const q = {
        select(_fields, opts = {}) { options = opts; return q; },
        eq(field, value) { rows = rows.filter(row => row[field] === value); return q; },
        is(field, value) { rows = rows.filter(row => (row[field] ?? null) === value); return q; },
        neq(field, value) { rows = rows.filter(row => row[field] !== value); return q; },
        ilike(field, value) { pattern = value; rows = rows.filter(row => row[field]?.startsWith(value.slice(0, -1))); return q; },
        gte(field, value) { rows = rows.filter(row => row[field] >= value); return q; },
        lte(field, value) { rows = rows.filter(row => row[field] <= value); return q; },
        order(field) { ordered = field; return q; },
        limit(value) { requested = value; return q; },
        gt(field, value) { cursor = value; rows = rows.filter(row => row[field] > value); return q; },
        maybeSingle() { return Promise.resolve({ data: h.tournament, error: null }); },
        then(resolve, reject) {
          const read = { table, cursor, pattern };
          h.reads.push(read);
          const keys = { id: row => row.id, created_at: row => row.created_at, registered_at: row => row.registered_at };
          const orderedRows = [...rows].sort((a, b) => keys[ordered](a) < keys[ordered](b) ? -1 : 1);
          const result = h.fail?.(read)
            ? { data: null, error: { code: '53300', message: 'Read unavailable' } }
            : { data: orderedRows.slice(0, Math.min(h.pageCap, requested)), error: null, count: options.count ? rows.length : null };
          return Promise.resolve(result).then(resolve, reject);
        }
      };
      return q;
    }
  })
}));

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const timestamp = '2026-12-10T22:00:00Z';
const staff = { venue_id: 42 };
const entries = 'commander_tournament_entries';
const ledger = 'commander_cash_transactions';

beforeEach(() => {
  h.tournament = { id: 'fixture', venue_id: 42, status: 'completed', tournament_type: 'freezeout',
    buyin_amount: 10, rebuy_amount: 10, actual_start: timestamp, ended_at: timestamp };
  h.rows = {
    [entries]: Array.from({ length: 1080 }, (_, i) => ({
      id: id(i), tournament_id: 'fixture', player_name: `Player ${i}`, registered_at: timestamp,
      status: 'eliminated', rebuy_count: i === 1079 ? 1 : 0,
      finish_position: i === 1079 ? 1 : null, payout_amount: i === 1079 ? 10810 : 0,
      paid_at: i === 1079 ? timestamp : null
    })),
    [ledger]: Array.from({ length: 1080 }, (_, i) => ({
      id: id(i), venue_id: 42, tournament_id: 'fixture', player_name: `Player ${i}`,
      type: 'buy_in', amount: 10, created_at: timestamp, notes: `Tournament Buy-in (ID: ${id(i)})`
    })).concat([
      { id: id(1080), venue_id: 42, tournament_id: 'fixture', player_name: 'Player 1079',
        type: 'cash_out', amount: 10810, created_at: timestamp, notes: `Payout (ID: ${id(1079)})` },
      { id: id(1081), venue_id: 42, tournament_id: null, player_name: 'Player 1079',
        type: 'buy_in', amount: 10, created_at: timestamp, notes: `Tournament Rebuy: Player 1079 (ID: ${id(1079)})` }
    ])
  };
  h.reads = [];
  h.pageCap = 1000;
  h.fail = null;
});

describe('Complete tournament reads', () => {
  it.each([['mystery_bounty', 20, false], ['bounty', 16, true], ['pko', 16, true]])(
    'matches the drawer to the payment location for %s', async (format, total, atTable) => {
      Object.assign(h.tournament, { tournament_type: format, bounty_amount: 2 });
      h.rows[entries] = h.rows[entries].slice(0, 2);
      Object.assign(h.rows[entries][0], { status: 'winner', finish_position: 1, payout_amount: 16, paid_at: timestamp });
      Object.assign(h.rows[entries][1], { finish_position: 2, bounty_winnings: 4, paid_at: timestamp });
      h.rows[ledger] = h.rows[ledger].slice(0, 2);
      for (const [i, amount] of (atTable ? [16] : [16, 4]).entries()) {
        h.rows[ledger].push({ ...h.rows[ledger][i], id: id(i + 2), type: 'cash_out',
          amount, notes: 'Tournament Payout (ID: ' + id(i) + ')' });
      }
      const { data } = await buildReconciliation('fixture', staff);
      expect(data.expected_out).toMatchObject({ total, total_including_bounties: 20, bounty_paid_at_table: atTable });
      expect(data.variance.cash_out.variance).toBe(0);
      expect(data.balanced).toBe(true);
      if (!atTable) {
        h.rows[ledger].pop();
        const missing = await buildReconciliation('fixture', staff);
        expect(missing.data.discrepancies).toContainEqual(expect.objectContaining({
          code: 'PAID_ENTRY_NO_CASH_TX', entry_id: id(1), expected: 4
        }));
      }
    });

  it('includes the final-page finisher and money even under a server cap below the requested count', async () => {
    h.pageCap = 357;
    const { data, error } = await buildReconciliation('fixture', staff, { includeStandings: true });
    expect(error).toBeUndefined();
    expect(data.counts.entries).toBe(1080);
    expect(data.standings).toEqual([{ entry_id: id(1079), player_name: 'Player 1079', finish_position: 1, payout_amount: 10810, paid: true }]);
    expect(data.actual_in.total).toBe(10810);
    expect(data.actual_out.total).toBe(10810);
    expect(data.balanced).toBe(true);
    expect(data.transactions.find(row => row.id === id(1081)).linked_by).toBe('notes');
  });

  it.each([
    ['entry continuation', read => read.table === entries && read.cursor != null, /Entries/],
    ['linked drawer continuation', read => read.table === ledger && read.cursor != null, /Complete Tournament Cash Drawer/],
    ['historical notes sweep', read => read.pattern != null, /Complete Tournament Cash Drawer/]
  ])('does not publish a partial or balanced report after a failed %s', async (_name, fail, message) => {
    h.fail = fail;
    const result = await buildReconciliation('fixture', staff, { includeStandings: true });
    expect(result).toMatchObject({ status: 500, error: { code: 'DB_ERROR', message: expect.stringMatching(message) } });
    expect(result.data).toBeUndefined();
  });

  it('does not attribute the same name-only cash-out to multiple paid entries', async () => {
    const cash = (i, name, notes = null) => ({
      id: id(i), venue_id: 42, tournament_id: 'fixture', player_name: name,
      type: 'cash_out', amount: 10, created_at: timestamp, notes
    });
    h.rows[entries] = [
      { ...h.rows[entries][0], player_name: 'Same Name', payout_amount: 10, paid_at: timestamp },
      { ...h.rows[entries][1], player_name: 'same name', payout_amount: 10, paid_at: timestamp },
    ];
    h.rows[ledger] = h.rows[ledger].slice(0, 2).concat([
      cash(2, 'Same Name'),
      cash(3, 'Unknown Player'),
    ]);
    const { data } = await buildReconciliation('fixture', staff);
    expect(data.actual_out.total).toBe(20);
    expect(data.balanced).toBe(false);
    expect(data.discrepancies).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'CASH_OUT_ENTRY_AMBIGUOUS', transaction_id: id(2) }),
    ]));

    h.rows[ledger] = h.rows[ledger].slice(0, 2).concat([
      cash(2, 'Same Name', `Payout (ID: ${id(0)})`),
      cash(3, 'Same Name', `Payout (ID: ${id(1)})`),
    ]);
    const exact = await buildReconciliation('fixture', staff);
    expect(exact.data.balanced).toBe(true);
  });

  it('rejects a stalled cursor without exposing any intermediate rows', async () => {
    const q = { order: () => q, limit: () => q, gt: () => q,
      then: (resolve, reject) => Promise.resolve({ data: [{ id: id(1) }], count: 2 }).then(resolve, reject) };
    expect(await readTournamentRows(() => q)).toMatchObject({ data: null, error: { code: 'INCOMPLETE_READ' } });
  });
});
