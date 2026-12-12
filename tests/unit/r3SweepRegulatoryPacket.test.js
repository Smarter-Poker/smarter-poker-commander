/**
 * r3 sweep (2026-12-11): GET /api/commander/exports/regulatory-packet.
 *  1. The business day honours the venue's rollover hour.
 *  2. Cash rows past the first 1,000 are read (PostgREST max_rows), so a CTR
 *     built from the 1,001st row is still flagged.
 *  3. Today's tournament payouts are found however many tournaments the room
 *     has, and a W-2G row states backup withholding only when the winner
 *     refused a taxpayer ID.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';

const state = vi.hoisted(() => ({ sb: null, rolloverHour: 0 }));

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.sb }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/commander/auth', () => {
  const manager = async () => ({ id: 'st-1', venue_id: 10, role: 'manager' });
  return { guardManager: manager, guardStaff: manager };
});
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: state.rolloverHour }),
}));

function res() {
  return {
    statusCode: 200, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    send(b) { this.body = b; return this; },
  };
}

async function run(date = '2026-12-02') {
  vi.resetModules();
  const { default: handler } = await import('../../pages/api/exports/regulatory-packet.js');
  const r = res();
  await handler({ method: 'GET', query: { date, format: 'json' }, headers: {} }, r);
  return r;
}

// The route keeps its client after the first call: load it fresh per test.
beforeEach(() => { state.rolloverHour = 0; vi.resetModules(); });

describe('regulatory packet business day', () => {
  it('starts the day at the venue rollover hour', async () => {
    state.rolloverHour = 4;
    state.sb = createMaxRowsSupabase({
      commander_cash_transactions: [
        // 2:00 AM Central on Dec 3 belongs to business day Dec 2 with a 4 AM rollover.
        { id: 1, venue_id: 10, type: 'buy_in', amount: 11000, payment_method: 'cash', player_name: 'Late Night', created_at: '2026-12-03T08:00:00.000Z', voided_at: null },
        // 1:00 AM Central on Dec 2 belongs to business day Dec 1.
        { id: 2, venue_id: 10, type: 'buy_in', amount: 500, payment_method: 'cash', player_name: 'Early', created_at: '2026-12-02T07:00:00.000Z', voided_at: null },
      ],
    });
    const r = await run();
    expect(r.statusCode).toBe(200);
    const s = r.body.data.eod_summary;
    expect(s.business_day_start).toBe('2026-12-02T10:00:00.000Z');
    expect(s.business_day_end).toBe('2026-12-03T10:00:00.000Z');
    expect(s.totals.transaction_count).toBe(1);
    expect(s.totals.title31_ctr_count).toBe(1);
  });
});

describe('regulatory packet reads every cash row', () => {
  it('flags a CTR that only the rows past the first 1,000 complete', async () => {
    const rows = [];
    for (let i = 1; i <= 1500; i += 1) {
      rows.push({ id: i, venue_id: 10, type: 'buy_in', amount: 10, payment_method: 'cash', player_name: 'Grinder', created_at: `2026-12-02T15:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:00.000Z`, voided_at: null });
    }
    state.sb = createMaxRowsSupabase({ commander_cash_transactions: rows });
    const r = await run();
    expect(r.statusCode).toBe(200);
    expect(r.body.data.eod_summary.totals.transaction_count).toBe(1500);
    expect(r.body.data.eod_summary.totals.total_buy_ins_usd).toBe(15000);
    expect(r.body.data.eod_summary.totals.title31_ctr_count).toBe(1);
    expect(r.body.data.eod_summary.rows_truncated).toBe(false);
  });
});

describe('regulatory packet tournament payouts', () => {
  function bigRoom(tinStatus) {
    const tournaments = [];
    const entries = [];
    for (let i = 1; i <= 600; i += 1) tournaments.push({ id: `t-${String(i).padStart(4, '0')}`, venue_id: 10, name: `Event ${i}`, buyin_amount: 100 });
    // 2,500 old paid entries on older events, then today's winner on the newest event.
    for (let i = 1; i <= 2500; i += 1) {
      entries.push({ id: `e-${String(i).padStart(5, '0')}`, tournament_id: `t-${String((i % 590) + 1).padStart(4, '0')}`, player_name: `Old ${i}`, payout_amount: 300, total_invested: 100, paid_at: '2026-01-05T20:00:00.000Z', eliminated_at: null, payout_status: 'paid' });
    }
    entries.push({ id: 'e-today', tournament_id: 't-0600', player_id: 'p-1', player_name: 'Alice Winner', finish_position: 1, payout_amount: 10000, total_invested: 500, paid_at: '2026-12-02T22:00:00.000Z', eliminated_at: null, payout_status: 'paid' });
    return createMaxRowsSupabase({
      commander_tournaments: tournaments,
      commander_tournament_entries: entries,
      commander_tax_events: tinStatus === undefined ? [] : [{ id: 'tax-1', venue_id: 10, entry_id: 'e-today', tin_status: tinStatus }],
    });
  }

  it('finds today\'s W-2G payout in a room with 600 tournaments and 2,500 older paid entries', async () => {
    state.sb = bigRoom(undefined);
    const r = await run();
    expect(r.statusCode).toBe(200);
    const w2g = r.body.data.compliance_thresholds.w2g;
    expect(w2g.w2g_flagged_count).toBe(1);
    expect(w2g.flagged[0].player_name).toBe('Alice Winner');
    expect(w2g.flagged[0].tin_status).toBe('unrecorded');
    expect(w2g.flagged[0].backup_withholding_usd).toBe(0);
    expect(w2g.flagged[0].backup_withholding_if_refused_usd).toBe(2400);
  });

  it('states no backup withholding for a furnished TIN and 24% of the full winnings for a refusal', async () => {
    state.sb = bigRoom('on_file');
    let r = await run();
    expect(r.body.data.compliance_thresholds.w2g.flagged[0].backup_withholding_usd).toBe(0);
    state.sb = bigRoom('refused');
    r = await run();
    expect(r.body.data.compliance_thresholds.w2g.flagged[0].backup_withholding_usd).toBe(2400);
  });
});

describe('Systems page packet download', () => {
  it('lets the route pick the venue business day unless a day is chosen', async () => {
    const { regulatoryPacketUrl } = await import('../../src/components/commander/ops/SystemSecurityOpsPanel.jsx');
    expect(regulatoryPacketUrl('')).toBe('/api/commander/exports/regulatory-packet?format=zip');
    expect(regulatoryPacketUrl('2026-12-02')).toBe('/api/commander/exports/regulatory-packet?date=2026-12-02&format=zip');
  });

  it('names the day it packed in a header', async () => {
    state.sb = createMaxRowsSupabase({});
    vi.resetModules();
    const { default: handler } = await import('../../pages/api/exports/regulatory-packet.js');
    const r = res();
    await handler({ method: 'GET', query: { date: '2026-12-02', format: 'zip' }, headers: {} }, r);
    expect(r.statusCode).toBe(200);
    expect(r.headers['X-Packet-Business-Date']).toBe('2026-12-02');
  });
});
