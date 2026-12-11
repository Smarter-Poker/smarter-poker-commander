import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { call, harness } from './helpers/w2cHarness';
import arrive from '../../pages/api/waitlist/arrive';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const headers = { authorization: 'Bearer player-token' };
const now = '2026-12-10T20:00:00.000Z';
const future = '2026-12-10T20:01:00.000Z';
const signal = venue_id => call(arrive, { method: 'POST', headers, body: { venue_id } });

beforeEach(() => {
  harness.reset({ commander_waitlist: [] });
  harness.db.users['player-token'] = { id: 'member' };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
  const from = harness.db.client.from;
  harness.db.client.from = table => {
    const q = from(table);
    if (table === 'commander_waitlist') {
      q.not = (column, operator, value) => {
        expect([column, operator, value]).toEqual(['checked_in_at', 'is', null]);
        return q.in('id', harness.db.tables[table].filter(row => !!row.checked_in_at).map(row => row.id));
      };
      // Translate the production PostgREST boolean filter for the in-memory DB.
      q.or = filter => {
        expect(filter).toBe(`and(status.eq.waiting,or(hold_expires_at.is.null,hold_expires_at.gt."${now}")),and(status.eq.called,or(call_expires_at.is.null,call_expires_at.gt."${now}"))`);
        return q.in('id', harness.db.tables[table].filter(row => {
          const deadline = row.status === 'called' ? row.call_expires_at : row.hold_expires_at;
          return ['waiting', 'called'].includes(row.status) && (!deadline || deadline > now);
        }).map(row => row.id));
      };
    }
    return q;
  };
});

afterEach(() => vi.useRealTimers());

function add(id, fields = {}) {
  const row = { id, venue_id: 12, player_id: 'member', status: 'waiting', checked_in_at: null, ...fields };
  harness.db.tables.commander_waitlist.push(row);
  return row;
}

it('rejects arrival when there is no current entry in the selected room', async () => {
  add('other-venue', { venue_id: 34 });
  add('other-member', { player_id: 'someone-else' });
  add('seated', { status: 'seated' });
  const res = await signal(12);
  expect(res.statusCode).toBe(409);
  expect(res.body).toMatchObject({ success: false, error: { code: 'NO_ACTIVE_ENTRY' } });
  expect(harness.db.tables.commander_waitlist.every(row => row.checked_in_at === null)).toBe(true);
});

it('checks in only live entries and returns the saved check-in for a repeat request', async () => {
  const waiting = add('waiting', { hold_expires_at: future, call_expires_at: now });
  const called = add('called', { status: 'called', call_expires_at: future, hold_expires_at: now });
  const elapsedHold = add('elapsed-hold', { hold_expires_at: now });
  const elapsedCall = add('elapsed-call', { status: 'called', call_expires_at: now });
  const first = await signal(12);
  expect(first.body.data).toMatchObject({ arrived: true, entries_updated: 2, checked_in_at: now });
  expect([waiting.checked_in_at, called.checked_in_at, elapsedHold.checked_in_at, elapsedCall.checked_in_at]).toEqual([now, now, null, null]);
  const original = '2026-12-10T19:59:00.000Z';
  waiting.checked_in_at = called.checked_in_at = original;
  const repeat = await signal(12);
  expect(repeat.body.data).toMatchObject({ arrived: true, entries_updated: 0, checked_in_at: original });
});
