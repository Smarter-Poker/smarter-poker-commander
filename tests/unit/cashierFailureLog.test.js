// @vitest-environment jsdom
/** Cashier failures reach the venue health panel: counted by code, never with a name, never from a stranger. */
import { createElement as h } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CASHIER_FAILURE_EVENT, attachCashierFailureLog, cageActionFor, failureCode, failureKind, summarizeCashierFailures, writeCashierFailure,
} from '../../src/lib/commander/cashierFailureLog';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));
const { CashierFailures } = await import('../../src/components/commander/settings/VenueScannerHealthDashboard');
const { isScanEvent } = await import('../../pages/api/reports/scanner-health');
const read = (p) => readFileSync(join(__dirname, '../..', p), 'utf8');
afterEach(cleanup);

const answered = async ({ method = 'POST', url, status, body, venue = 12, write = vi.fn(async () => true) }) => {
  const res = { statusCode: status, ended: null, end(...a) { this.ended = a; return this; } };
  attachCashierFailureLog({ method, url }, res, { verifiedVenueId: () => venue, write });
  res.end(JSON.stringify(body));
  await new Promise((r) => setTimeout(r, 0));
  return { res, write };
};

describe('which requests are cage requests', () => {
  it.each([
    ['POST', '/api/commander/members/scan', 'card_lookup'],
    ['POST', '/api/tournaments/abc/register?x=1', 'registration'],
    ['DELETE', '/api/commander/tournaments/abc/entries', 'cancel_registration'],
    ['POST', '/api/commander/tournaments/a/entries/b/rebuy', 'rebuy_addon'],
    ['POST', '/api/commander/tournaments/a/entries/b/pay', 'tournament_payout'],
    ['PATCH', '/api/commander/cashier', 'void'],
    ['POST', '/api/commander/cashier/prepaid', 'cage_transaction'],
  ])('%s %s is %s', (method, url, action) => expect(cageActionFor(method, url).action).toBe(action));
  it('reads and other routes are not', () => {
    for (const [m, u] of [['GET', '/api/commander/cashier'], ['POST', '/api/commander/waitlist'], ['POST', '/api/commander/cashier-other'], ['POST', '/api/commander/tournaments/a/clock']]) {
      expect(cageActionFor(m, u)).toBeNull();
    }
  });
});

describe('recording', () => {
  it('a refusal is one row with the code, and the answer still goes out unchanged', async () => {
    const { res, write } = await answered({ url: '/api/commander/tournaments/a/register', status: 400, body: { success: false, error: { code: 'TOURNAMENT_FULL', message: 'Pat Player Cannot Enter' } } });
    expect(write).toHaveBeenCalledOnce();
    const row = write.mock.calls[0][0];
    expect(row).toEqual({ venue_id: 12, event_type: CASHIER_FAILURE_EVENT, message: 'Tournament Registration Refused', detail: 'TOURNAMENT_FULL', metadata: { action: 'registration', code: 'TOURNAMENT_FULL', status: 400, kind: 'refused' } });
    expect(JSON.stringify(row)).not.toContain('Pat');
    expect(JSON.parse(res.ended[0]).error.code).toBe('TOURNAMENT_FULL');
  });
  it('success, sign-in refusals and the limiter record nothing; nor does a request with no signed session', async () => {
    for (const status of [200, 201, 401, 405, 429]) expect((await answered({ url: '/api/commander/cashier', status, body: {} })).write).not.toHaveBeenCalled();
    expect((await answered({ url: '/api/commander/cashier', status: 500, body: {}, venue: null })).write).not.toHaveBeenCalled();
  });
  it('a failed write never changes or loses the answer', async () => {
    const { res } = await answered({ url: '/api/commander/cashier', status: 500, body: { code: 'X1' }, write: async () => { throw new Error('down'); } });
    expect(res.ended).toBeTruthy();
    expect(await writeCashierFailure({ venue_id: 1 }, { env: { SUPABASE_URL: 'https://x', SUPABASE_SERVICE_ROLE_KEY: 'k' }, fetchImpl: async () => { throw new Error('down'); } })).toBe(false);
  });
  it('only a code is stored, never message text', () => {
    expect(failureCode('{"error":"Pat Player Is Banned"}')).toBe('NO_CODE');
    expect(failureCode('{"code":"DAY_CLOSED"}')).toBe('DAY_CLOSED');
    expect(failureCode('{"code":"pat player"}')).toBe('NO_CODE');
    expect(failureKind(503)).toBe('failed');
    expect(failureKind(409)).toBe('refused');
  });
});

describe('the panel', () => {
  const row = (code, kind, created_at) => ({ event_type: CASHIER_FAILURE_EVENT, message: `Card Lookup ${kind === 'failed' ? 'Failed' : 'Refused'}`, metadata: { action: 'card_lookup', code, kind }, created_at });
  it('groups by reason with our own failures first', () => {
    const s = summarizeCashierFailures([row('NOT_FOUND', 'refused', '1'), row('NOT_FOUND', 'refused', '3'), row('SERVER_ERROR', 'failed', '2'), { event_type: 'qr_scan' }]);
    expect(s).toMatchObject({ total: 3, failed: 1, refused: 2 });
    expect(s.reasons.map((r) => [r.code, r.count, r.last_at])).toEqual([['SERVER_ERROR', 1, '2'], ['NOT_FOUND', 2, '3']]);
  });
  it('an unreadable log is an error, never zero failures', () => {
    render(h(CashierFailures, { cashier: null, hours: 24 }));
    expect(screen.getByRole('alert').textContent).toContain('Could Not Be Read');
  });
  it('dealer pushes and floor calls are not scans', () => {
    expect(['dealer_push_string', 'floor_call', 'dealer_swap', 'must_move_transfer', CASHIER_FAILURE_EVENT].some(isScanEvent)).toBe(false);
    expect(['qr_scan', 'cashier_qr_register', 'velocity_anomaly_lock'].every(isScanEvent)).toBe(true);
  });
});

describe('law', () => {
  it('is attached where every mutating route passes, with the signed session only', () => {
    expect(read('src/lib/apiRateLimit.js')).toMatch(/attachCashierFailureLog\(req, res, \{ verifiedVenueId: signedSessionVenueId \}\)/);
    expect(read('src/lib/apiRateLimit.js')).toMatch(/staffSessionIsAuthentic\(parsed\) \? venueId : null/);
  });
  it('readers of the activity log as room activity leave the counters out', () => {
    for (const p of ['pages/api/activity.js', 'pages/api/floor/audit.js', 'pages/api/reports/scan-reconciliation.js', 'pages/api/reports/scanner-health.js']) {
      expect(read(p), p).toMatch(/\.neq\('event_type', CASHIER_FAILURE_EVENT\)/);
    }
  });
});
