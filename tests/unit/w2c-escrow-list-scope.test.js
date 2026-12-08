/**
 * Wave 2 (2026-12-08): GET /api/escrow?home_game_id= gave any participant
 * every other player's whole escrow row (payment method, payment reference,
 * notes). Real handler, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: escrow } = await import(process.env.W2C_ESCROW || '../../pages/api/escrow/index.js');

beforeEach(() => {
  const db = harness.reset({
    commander_home_games: [{ id: 'game-1', host_id: 'host' }],
    commander_escrow_transactions: [
      { id: 'e-alice', home_game_id: 'game-1', player_id: 'alice', amount: 200, status: 'held', payment_method: 'zelle', payment_reference: 'ALICE-BANK-REF-991', notes: 'alice private note', created_at: '2026-12-08T01:00:00Z' },
      { id: 'e-bob', home_game_id: 'game-1', player_id: 'bob', amount: 300, status: 'held', payment_method: 'venmo', payment_reference: 'BOB-BANK-REF-552', notes: 'bob private note', created_at: '2026-12-08T02:00:00Z' },
    ],
    profiles: [{ id: 'alice', display_name: 'Alice' }, { id: 'bob', display_name: 'Bob' }],
  });
  db.users['t-host'] = { id: 'host' };
  db.users['t-alice'] = { id: 'alice' };
  db.users['t-carol'] = { id: 'carol' };
  // The route pages with .range(); the base mock has no range().
  const baseFrom = db.client.from;
  db.client.from = (name) => { const b = baseFrom(name); b.range = () => b; return b; };
});

const get = (token) => call(escrow, { method: 'GET', query: { home_game_id: 'game-1' }, headers: { authorization: `Bearer ${token}` } });
const byId = (res, id) => res.body.data.transactions.find((t) => t.id === id);

describe('GET /api/escrow', () => {
  it('restricted: a participant does not receive another player\'s payment reference, method or notes', async () => {
    const res = await get('t-alice');
    expect(res.statusCode).toBe(200);
    const bob = byId(res, 'e-bob');
    expect(bob.payment_reference).toBeUndefined();
    expect(bob.payment_method).toBeUndefined();
    expect(bob.notes).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('BOB-BANK-REF-552');
  });

  it('restricted: somebody with no stake in the game is refused', async () => {
    expect((await get('t-carol')).statusCode).toBe(403);
  });

  it('legitimate: a participant sees their own row in full and who else has paid', async () => {
    const res = await get('t-alice');
    expect(byId(res, 'e-alice').payment_reference).toBe('ALICE-BANK-REF-991');
    expect(byId(res, 'e-bob')).toMatchObject({ player_id: 'bob', amount: 300, status: 'held', player_name: 'Bob' });
  });

  it('legitimate: the host sees every row in full', async () => {
    const res = await get('t-host');
    expect(res.statusCode).toBe(200);
    expect(byId(res, 'e-bob').payment_reference).toBe('BOB-BANK-REF-552');
    expect(byId(res, 'e-alice').notes).toBe('alice private note');
  });
});
