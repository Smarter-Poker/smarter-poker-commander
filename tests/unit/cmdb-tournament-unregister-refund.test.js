/**
 * Route audit 2026-12-10 (CMD-B), DELETE /api/tournaments/[id]/entries: staff
 * who cancel a registration before the start also void the player's buy-in
 * in the cage ledger. That answered any staff session (dealer, brush,
 * security) and any signed-in account linked to a staff row of any role, so
 * a buy-in of any size could be voided with no cage or floor role involved.
 * Cancelling somebody else's entry now needs a Tournament Director or cage
 * role. A player still cancels their own entry before the start.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDB_ENTRIES=<path to the origin/main copy>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

import { resetWithExtras } from './helpers/cmdbHarness';

const { default: entries } = await import(process.env.CMDB_ENTRIES || '../../pages/api/tournaments/[id]/entries.js');

const DEALER = staffRow('dealer-a', 12, 'dealer', { linked_user_id: 'user-dealer' });
const BRUSH = staffRow('brush-a', 12, 'brush');
const SECURITY = staffRow('sec-a', 12, 'security');
const FLOOR = staffRow('floor-a', 12, 'floor');
const CASHIER = staffRow('cashier-a', 12, 'cashier', { linked_user_id: 'user-cashier' });

beforeEach(() => {
  resetWithExtras({
    commander_staff: [DEALER, BRUSH, SECURITY, FLOOR, CASHIER],
    commander_tournaments: [{ id: 't-1', venue_id: 12, status: 'registration' }],
    commander_tournament_entries: [
      { id: 'e-1', tournament_id: 't-1', player_id: 'user-pat', player_name: 'Pat Player', status: 'registered', commander_tournaments: { venue_id: 12, status: 'registration' } },
      { id: 'e-2', tournament_id: 't-1', player_id: 'user-dealer', player_name: 'Dee Dealer', status: 'registered', commander_tournaments: { venue_id: 12, status: 'registration' } },
    ],
    // 220, not 5,000: lane CMD-C put the room's Dual Custody Threshold (500 when unset) on this
    // refund; this file is about roles (cmdc-tournament-dual-custody covers the threshold).
    commander_cash_transactions: [
      { id: 'c-1', venue_id: 12, tournament_id: 't-1', type: 'buy_in', amount: 220, player_name: 'Pat Player', created_at: '2026-12-10T18:00:00Z', idempotency_key: 'tournament_register:e-1', voided_at: null },
      { id: 'c-2', venue_id: 12, tournament_id: 't-1', type: 'buy_in', amount: 220, player_name: 'Dee Dealer', created_at: '2026-12-10T18:05:00Z', idempotency_key: 'tournament_register:e-2', voided_at: null },
    ],
  });
  harness.db.users['token-dealer'] = { id: 'user-dealer' };
  harness.db.users['token-cashier'] = { id: 'user-cashier' };
});

const entry = (id) => harness.db.tables.commander_tournament_entries.find((e) => e.id === id);
const cashRow = (id) => harness.db.tables.commander_cash_transactions.find((c) => c.id === id);
const cancel = (headers, entryId = 'e-1') => call(entries, { method: 'DELETE', query: { id: 't-1' }, body: { entry_id: entryId }, headers });

describe('DELETE /api/tournaments/[id]/entries', () => {
  for (const [label, row] of [['dealer', DEALER], ['brush', BRUSH], ['security', SECURITY]]) {
    it(`restricted: a ${label} session cannot cancel a player's entry and void the buy-in`, async () => {
      const res = await cancel(await staffHeader(row));
      expect(res.statusCode).toBe(403);
      expect(entry('e-1').status).toBe('registered');
      expect(cashRow('c-1').voided_at).toBe(null);
    });
  }

  it("restricted: a dealer's own sign-in (no staff session) cannot cancel another player's entry", async () => {
    const res = await cancel({ authorization: 'Bearer token-dealer' });
    expect(res.statusCode).toBe(403);
    expect(entry('e-1').status).toBe('registered');
    expect(cashRow('c-1').voided_at).toBe(null);
  });

  it("restricted: a dealer's own sign-in cancels their own entry as a player, and no buy-in is voided", async () => {
    const res = await cancel({ authorization: 'Bearer token-dealer' }, 'e-2');
    expect(res.statusCode).toBe(200);
    expect(entry('e-2').status).toBe('cancelled');
    expect(cashRow('c-2').voided_at).toBe(null);
  });

  for (const [label, headers] of [['floor session', () => staffHeader(FLOOR)], ['cashier session', () => staffHeader(CASHIER)], ["cashier's own sign-in", async () => ({ authorization: 'Bearer token-cashier' })]]) {
    it(`allowed: a ${label} cancels the entry and the buy-in is refunded`, async () => {
      const res = await cancel(await headers());
      expect(res.statusCode).toBe(200);
      expect(entry('e-1').status).toBe('cancelled');
      expect(cashRow('c-1').voided_at).toBeTruthy();
      expect(cashRow('c-2').voided_at).toBe(null);
    });
  }
});
