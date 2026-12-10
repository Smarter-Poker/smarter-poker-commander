/**
 * Route audit 2026-12-10 (CMD-I):
 *  - POST /api/compliance/self-exclusion `clear` lifted every open exclusion
 *    row for the player, including a self-exclusion inside the seven-day
 *    cooling-off the Responsible Gaming route enforces and a room's venue
 *    ban, and set the member back to active whatever their status was
 *    (re-activating a banned member).
 *  - POST /api/responsible-gaming/exclusion (staff-assisted) answered any
 *    staff session, so a dealer could bar any member from play.
 * Pre-fix run: CMDI_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdi, routePath } from './helpers/cmdiHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: compliance } = await import(routePath('pages/api/compliance/self-exclusion.js'));
const { default: rg } = await import(routePath('pages/api/responsible-gaming/exclusion.js'));
const MANAGER = staffRow('mgr-a', 12, 'manager');
const DEALER = staffRow('dealer-a', 12, 'dealer');
const PLAYER = '44444444-4444-4444-8444-444444444444';
const BANNED = '55555555-5555-4555-8555-555555555555';
const DAY = 86400000;

beforeEach(() => {
  resetCmdi({
    commander_staff: [MANAGER, DEALER],
    commander_self_exclusions: [
      { id: 'ex-self', venue_id: 12, player_id: PLAYER, exclusion_type: 'self_exclusion', created_at: new Date(Date.now() - 2 * DAY).toISOString(), expires_at: new Date(Date.now() + 28 * DAY).toISOString(), lifted_at: null },
      { id: 'ex-ban', venue_id: 12, player_id: BANNED, exclusion_type: 'venue_ban', created_at: new Date(Date.now() - 30 * DAY).toISOString(), expires_at: null, lifted_at: null },
    ],
    commander_members: [{ id: BANNED, venue_id: 12, first_name: 'Ban', last_name: 'Ned', membership_status: 'banned', notes: null }],
    commander_audit_logs: [],
  });
});

const clear = async (body) => call(compliance, { method: 'POST', headers: await staffHeader(MANAGER), body: { action: 'clear', venue_id: 12, ...body } });
const exRow = (id) => harness.db.tables.commander_self_exclusions.find((r) => r.id === id);

describe('POST /api/compliance/self-exclusion clear', () => {
  it('restricted: a self-exclusion inside its cooling-off is not lifted', async () => {
    const res = await clear({ player_id: PLAYER });
    expect(res.statusCode).toBe(400);
    expect(exRow('ex-self').lifted_at).toBeNull();
  });

  it("restricted: clearing does not lift a room's venue ban or re-activate a banned member", async () => {
    await clear({ player_id: BANNED, member_id: BANNED });
    expect(exRow('ex-ban').lifted_at).toBeNull();
    expect(harness.db.tables.commander_members[0].membership_status).toBe('banned');
  });

  it('allowed: a self-exclusion past its cooling-off is lifted', async () => {
    exRow('ex-self').created_at = new Date(Date.now() - 10 * DAY).toISOString();
    const res = await clear({ player_id: PLAYER });
    expect(res.statusCode).toBe(200);
    expect(exRow('ex-self').lifted_at).not.toBeNull();
  });
});

describe('POST /api/responsible-gaming/exclusion (staff-assisted)', () => {
  const enroll = async (row) => call(rg, {
    method: 'POST',
    headers: await staffHeader(row),
    body: { staff_assisted: true, venue_id: 12, member_id: BANNED, exclusion_type: 'self', scope: 'venue', duration_days: 30 },
  });

  it('restricted: a dealer session cannot bar a member', async () => {
    const res = await enroll(DEALER);
    expect(res.statusCode).toBe(403);
    expect(harness.db.tables.commander_self_exclusions).toHaveLength(2);
  });

  it('allowed: a manager records the exclusion', async () => {
    const res = await enroll(MANAGER);
    expect(res.statusCode).toBe(201);
    expect(harness.db.tables.commander_self_exclusions).toHaveLength(3);
  });
});
