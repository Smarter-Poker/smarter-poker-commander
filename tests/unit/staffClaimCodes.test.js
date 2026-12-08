/**
 * F2.9 (2026-12-08): staff claim codes. A code links its redeemer to a staff
 * row, so it must be hard to guess, short-lived, and one per staff member.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryDb, mockRes } from './helpers/memoryDb';

const state = { db: null, caller: null };
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => new Proxy({}, { get: (_t, prop) => state.db.client[prop] }),
}));
vi.mock('../../src/lib/commander/auth', () => ({
  verifyManagerSession: vi.fn(async (_req, venueId) => (
    String(state.caller.venue_id) === String(venueId)
      ? { staff: state.caller }
      : { error: { status: 403, code: 'FORBIDDEN', message: 'Not Authorized For This Venue' } }
  )),
}));
vi.mock('../../src/lib/commander/staffAudit', () => ({ recordStaffAction: async () => {} }));
vi.mock('../../src/lib/commander/writeGuard', () => ({ noteWrite: (r) => r }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));

async function generate(body) {
  const { default: handler } = await import('../../pages/api/staff/generate-claim.js');
  const res = mockRes();
  await handler({ method: 'POST', headers: {}, socket: {}, body }, res);
  return res;
}

beforeEach(() => {
  vi.resetModules();
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  state.caller = { id: 'mgr-1', venue_id: 42, role: 'manager' };
  state.db = createMemoryDb({
    commander_staff: [
      { id: 'dlr-1', venue_id: 42, role: 'dealer', is_active: true, display_name: 'Dana Dealer', linked_user_id: null },
      { id: 'own-1', venue_id: 42, role: 'owner', is_active: true, display_name: 'Olive Owner', linked_user_id: null },
    ],
    staff_claim_tokens: [],
    poker_venues: [{ id: 42, name: 'Lucky River' }],
  });
});

describe('legitimate', () => {
  it('a manager gets a claim code and link for a dealer', async () => {
    const res = await generate({ venue_id: 42, staff_id: 'dlr-1' });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.claim_url).toBe(`https://smarter.poker/claim/${res.body.data.token}`);
    expect(res.body.data.staff_name).toBe('Dana Dealer');
    // Fits staff_claim_tokens.token varchar(8) and survives the redeem route's toUpperCase().
    expect(res.body.data.token).toHaveLength(8);
    expect(res.body.data.token.toUpperCase()).toBe(res.body.data.token);
  });
});

describe('restricted', () => {
  it('the code has about 39 bits, not 24: eight characters from a 30-letter alphabet with no look-alikes', async () => {
    const seen = new Set();
    for (let i = 0; i < 40; i++) {
      const res = await generate({ venue_id: 42, staff_id: 'dlr-1' });
      expect(res.body.data.token).toMatch(/^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{8}$/);
      seen.add(res.body.data.token);
    }
    expect(seen.size).toBe(40);
    // 40 codes of hex-only would have no letter past F; the alphabet is really used.
    expect([...seen].join('')).toMatch(/[G-Z]/);
  });

  it('the code lives 24 hours, not 7 days', async () => {
    const before = Date.now();
    const res = await generate({ venue_id: 42, staff_id: 'dlr-1' });
    const life = new Date(res.body.data.expires_at).getTime() - before;
    expect(life).toBeGreaterThan(23 * 3600 * 1000);
    expect(life).toBeLessThanOrEqual(24 * 3600 * 1000 + 5000);
  });

  it('issuing a new code expires the earlier unused one for that staff member', async () => {
    const first = await generate({ venue_id: 42, staff_id: 'dlr-1' });
    await new Promise((r) => setTimeout(r, 5));
    await generate({ venue_id: 42, staff_id: 'dlr-1' });
    const old = state.db.tables.staff_claim_tokens.find((t) => t.token === first.body.data.token);
    expect(new Date(old.expires_at).getTime()).toBeLessThanOrEqual(Date.now());
    const live = state.db.tables.staff_claim_tokens.filter((t) => new Date(t.expires_at).getTime() > Date.now());
    expect(live).toHaveLength(1);
  });

  it('a manager cannot issue a claim code for an owner row; an owner can', async () => {
    const refused = await generate({ venue_id: 42, staff_id: 'own-1' });
    expect(refused.statusCode).toBe(403);
    expect(state.db.tables.staff_claim_tokens).toHaveLength(0);
    state.caller = { id: 'own-1', venue_id: 42, role: 'owner' };
    expect((await generate({ venue_id: 42, staff_id: 'own-1' })).statusCode).toBe(201);
  });

  it('a manager of another venue gets nothing', async () => {
    state.caller = { id: 'mgr-9', venue_id: 77, role: 'manager' };
    expect((await generate({ venue_id: 42, staff_id: 'dlr-1' })).statusCode).toBe(403);
    expect(state.db.tables.staff_claim_tokens).toHaveLength(0);
  });
});
