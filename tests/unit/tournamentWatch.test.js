import { describe, it, expect } from 'vitest';
import { runTournamentWatch } from '../../src/lib/commander/tournamentWatch';
import { chipsIssued } from '../../src/lib/commander/chipsIssued';

// Minimal read-only Supabase stand-in for the tables the watch reads.
function fakeDb(tables) {
  const from = (name) => {
    const filters = [];
    const b = {
      select() { return b; },
      eq(c, v) { filters.push((r) => String(r[c]) === String(v)); return b; },
      neq(c, v) { filters.push((r) => r[c] !== v); return b; },
      in(c, v) { filters.push((r) => v.map(String).includes(String(r[c]))); return b; },
      gte(c, v) { filters.push((r) => String(r[c] || '') >= v); return b; },
      gt(c, v) { filters.push((r) => r[c] > v); return b; },
      is(c) { if (c === 'settings->>test_batch') filters.push((r) => !r.settings?.test_batch); return b; },
      order() { return b; }, limit() { return b; }, range() { return b; },
      then(ok, bad) {
        const rows = (tables[name] || []).filter((r) => filters.every((f) => f(r)));
        return Promise.resolve({ data: rows, error: null, count: rows.length }).then(ok, bad);
      },
    };
    return b;
  };
  return { from };
}

const T = (id, extra) => ({ id, venue_id: 7, name: `Event ${id}`, starting_chips: 20000, rebuy_chips: 20000, addon_chips: 10000, settings: {}, ...extra });
const goodRec = { variance: { over_short: 0, cash_out: { actual: 1000 } }, derivation: { effective_prize_pool: 1000, bounty_pool_collected: 0 }, discrepancies: [] };
const build = (map) => async (id) => (map[id] instanceof Error ? (() => { throw map[id]; })() : { status: 200, data: map[id] || goodRec });

describe('tournament watch', () => {
  it('counts opening stacks, rebuys and add-ons as chips issued', () => {
    const t = T('a');
    const entries = [{ id: 'e1', rebuy_count: 1, addon_taken: true }, { id: 'e2', rebuy_count: 0 }];
    expect(chipsIssued(t, entries, new Map([['e1', 25000]]))).toBe(25000 + 20000 + 10000 + 20000);
  });

  it('nightly: a balanced closeout passes; an over/short or reconciliation error fails and names the event', async () => {
    const recent = new Date().toISOString();
    const db = fakeDb({
      poker_venues: [{ id: 7, source: 'manual' }],
      commander_tournaments: [T('ok', { status: 'completed', ended_at: recent }), T('short', { status: 'completed', ended_at: recent }),
        T('old', { status: 'completed', ended_at: '2020-01-01T00:00:00Z' }), T('test', { status: 'completed', ended_at: recent, settings: { test_batch: 'x' } })],
    });
    const short = { ...goodRec, variance: { ...goodRec.variance, over_short: -40 }, discrepancies: [{ code: 'BUYIN_COUNT_MISMATCH', severity: 'error', message: 'one buy-in missing' }] };
    const r = await runTournamentWatch(db, { mode: 'money', build: build({ short }) });
    expect(r.checked).toBe(2);
    expect(r.ok).toBe(false);
    expect(r.problems.map((p) => [p.tournament_id, p.code]).sort()).toEqual([['short', 'BUYIN_COUNT_MISMATCH'], ['short', 'OVER_SHORT']]);
  });

  it('hourly: chips counted above chips issued, a payout over the pool, or a report that will not load all fail', async () => {
    const db = fakeDb({
      poker_venues: [{ id: 7, source: 'manual' }, { id: 9, source: 'floor_sandbox_probe' }],
      commander_tournaments: [T('chips', { status: 'running' }), T('paid', { status: 'running' }), T('broken', { status: 'paused' }), T('sbx', { status: 'running', venue_id: 9 })],
      commander_tournament_entries: [
        { id: 'c1', tournament_id: 'chips', status: 'active', current_chips: 30000, rebuy_count: 0 },
        { id: 'c2', tournament_id: 'chips', status: 'active', current_chips: 15000, rebuy_count: 0 },
        { id: 'p1', tournament_id: 'paid', status: 'active', current_chips: 20000, rebuy_count: 0 },
      ],
      commander_tournament_chip_history: [
        { id: 1, tournament_id: 'chips', entry_id: 'c1', chips: 20000, recorded_at: '2026-12-14T01:00:00Z' },
        { id: 2, tournament_id: 'chips', entry_id: 'c1', chips: 30000, recorded_at: '2026-12-14T02:00:00Z' },
        { id: 3, tournament_id: 'chips', entry_id: 'c2', chips: 20000, recorded_at: '2026-12-14T01:00:00Z' },
      ],
    });
    const overPaid = { ...goodRec, variance: { over_short: 0, cash_out: { actual: 1500 } } };
    const r = await runTournamentWatch(db, { mode: 'live', build: build({ paid: overPaid, broken: new Error('timeout') }) });
    expect(r.checked).toBe(3);
    expect(r.skipped_sandbox).toBe(1);
    expect(r.problems.map((p) => [p.tournament_id, p.code]).sort()).toEqual([
      ['broken', 'MONEY_REPORT_FAILED'], ['chips', 'CHIPS_OVER_ISSUED'], ['paid', 'PAID_OVER_POOL'],
    ]);
  });

  it('hourly: fewer chips than issued (busts, color-ups) is normal', async () => {
    const db = fakeDb({
      poker_venues: [{ id: 7 }],
      commander_tournaments: [T('fine', { status: 'running' })],
      commander_tournament_entries: [{ id: 'f1', tournament_id: 'fine', status: 'active', current_chips: 39000 }, { id: 'f2', tournament_id: 'fine', status: 'eliminated', current_chips: 0 }],
      commander_tournament_chip_history: [],
    });
    const r = await runTournamentWatch(db, { mode: 'live', build: build({}) });
    expect(r).toMatchObject({ ok: true, checked: 1, problems: [] });
  });

  it('says so when there are more events than one run reads', async () => {
    const many = Array.from({ length: 200 }, (_, i) => T(`e${i}`, { status: 'running' }));
    const db = fakeDb({ poker_venues: [{ id: 7, source: 'manual' }], commander_tournaments: many, commander_tournament_entries: [], commander_tournament_chip_history: [] });
    const r = await runTournamentWatch(db, { mode: 'live', build: build({}) });
    expect(r.truncated).toBe(true);
    expect(r.ok).toBe(true);
    expect(r.problems.find((p) => p.code === 'TOO_MANY_EVENTS')).toMatchObject({ severity: 'warning' });
  });
});
