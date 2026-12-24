/**
 * CTRs are recorded and chased without anyone opening a report, and one member
 * is one person whatever name was typed (2026-12-24).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness } from './helpers/w2cHarness';

vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async (_db, venueId) => {
    if (venueId === 99) throw new Error('settings unavailable');
    return { timeZone: 'America/Chicago', rolloverHour: 6 };
  },
}));

const { runNightlyCtrTracking } = await import('../../src/lib/commander/ctrTracking');
const { evaluateTitle31DailyCash } = await import('../../src/lib/commander/complianceGuard');

const BOB = '[MEMBER:aaaaaaaa-0000-4000-8000-000000000001]';
const ANN = '[MEMBER:bbbbbbbb-0000-4000-8000-000000000002]';
const cash = (id, player_name, amount, notes = '', extra = {}) => ({
  id, venue_id: 7, player_name, type: 'buy_in', amount, payment_method: 'cash', notes, voided_at: null,
  created_at: `2026-12-22T${String(18 + (id % 5)).padStart(2, '0')}:00:00.000Z`, ...extra,
});

describe('one person, however the name was typed', () => {
  it('two spellings of one member add up to the CTR they are', () => {
    const day = evaluateTitle31DailyCash([cash(1, 'Bob Smith', 7000, `${BOB} Buy In`), cash(2, 'Robert Smith', 4000, `${BOB} Tournament`)]);
    expect(day.ctr_entries).toHaveLength(1);
    expect(day.ctr_entries[0]).toMatchObject({ player_key: 'name:bob smith', player_name: 'Bob Smith', cash_in_usd: 11000, cash_in_count: 2 });
  });

  it('a row with no member tag still joins its name, so no total is ever smaller than before', () => {
    const day = evaluateTitle31DailyCash([cash(1, 'Bob Smith', 6000, BOB), cash(2, 'Robert Smith', 3000, BOB), cash(3, 'robert smith', 2000)]);
    expect(day.players).toHaveLength(1);
    expect(day.players[0].cash_in_usd).toBe(11000);
  });

  it('"Walk-In" does not turn two members into one person', () => {
    const day = evaluateTitle31DailyCash([cash(1, 'Walk-In', 6000, BOB), cash(2, 'Walk-In', 6000, ANN)]);
    expect(day.players).toHaveLength(2);
    expect(day.ctr_count).toBe(0);
  });

  it('the key does not move when a later row is added', () => {
    const first = [cash(1, 'Bob Smith', 11000, BOB)];
    expect(evaluateTitle31DailyCash(first).players[0].player_key).toBe('name:bob smith');
    expect(evaluateTitle31DailyCash([cash(4, 'Robert Smith', 100, BOB), ...first]).players[0].player_key).toBe('name:bob smith');
  });
});

describe('the nightly pass', () => {
  const now = new Date('2026-12-24T11:10:00.000Z'); // 05:10 in Chicago, business day still Dec 23
  let recorded;
  beforeEach(() => {
    recorded = [];
    const db = harness.reset({
      commander_cash_transactions: [
        cash(1, 'Bob Smith', 7000, BOB), cash(2, 'Robert Smith', 4000, BOB),
        cash(3, 'Small Fry', 200),
      ],
      commander_ctr_filings: [
        { id: 'f-late', venue_id: 8, business_date: '2026-12-01', due_date: '2026-12-16', player_key: 'name:late', player_name: 'Late Player', total_cash_in: 12000, total_cash_out: 0, filed_at: null },
        { id: 'f-soon', venue_id: 8, business_date: '2026-12-10', due_date: '2026-12-25', player_key: 'name:soon', player_name: 'Soon Player', total_cash_in: 0, total_cash_out: 15000, filed_at: null },
        { id: 'f-done', venue_id: 8, business_date: '2026-12-01', due_date: '2026-12-16', player_key: 'name:done', player_name: 'Done Player', total_cash_in: 12000, total_cash_out: 0, filed_at: '2026-12-05T00:00:00Z' },
      ],
      commander_incidents: [],
    });
    const target = db || harness.db;
    target.rpcHandlers.commander_record_ctr_candidates = (args) => { recorded.push(args); return { data: [], error: null }; };
  });
  const run = () => runNightlyCtrTracking(harness.client(), { now });

  it('records the closed day nobody opened, and logs both deadline stages for an idle room', async () => {
    const result = await run();
    expect(result).toMatchObject({ ok: true, venues: 2, ctrs_recorded: 1, alerts_logged: 2, open_overdue: 1, errors: [] });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ p_venue_id: 7, p_business_date: '2026-12-22' });
    expect(recorded[0].p_candidates).toEqual([{ player_key: 'name:bob smith', player_name: 'Bob Smith', total_cash_in: 11000, total_cash_out: 0 }]);
    expect(harness.db.tables.commander_incidents.map((i) => i.severity).sort()).toEqual(['critical', 'high']);
  });

  it('running it again logs nothing twice', async () => {
    await run();
    expect((await run()).alerts_logged).toBe(0);
    expect(harness.db.tables.commander_incidents).toHaveLength(2);
  });

  it('a venue that cannot be read fails the run and does not stop the others', async () => {
    harness.db.tables.commander_cash_transactions.push(cash(9, 'X', 1, '', { venue_id: 99 }));
    const result = await run();
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual([{ venue_id: 99, error: 'CTR recording: settings unavailable' }]);
    expect(result.ctrs_recorded).toBe(1);
  });

  it('a failed write is an error, never a quiet pass', async () => {
    harness.db.rpcHandlers.commander_record_ctr_candidates = () => ({ data: null, error: { message: 'write refused' } });
    expect((await run()).errors[0].error).toContain('write refused');
  });
});
