/**
 * Route audit 2026-12-10 (CMD-I): POST /api/notifications/send took any
 * platform account as player_id (push, the profile's email, the profile's
 * phone), and copied the body's metadata onto the row, where `metadata.email`
 * is the address the email dispatcher sends to. A direct send now needs a
 * player this room knows, caller metadata never carries delivery keys, and
 * the title and message are bounded.
 * Pre-fix run: CMDI_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdi, routePath } from './helpers/cmdiHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));

const { default: send } = await import(routePath('pages/api/notifications/send.js'));
const MANAGER = staffRow('mgr-a', 12, 'manager');
const MEMBER = '11111111-1111-4111-8111-111111111111';
const MEMBER_USER = '44444444-4444-4444-8444-444444444444';
const GUEST = '22222222-2222-4222-8222-222222222222';
const STRANGER = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  resetCmdi({
    commander_staff: [MANAGER],
    commander_members: [{ id: MEMBER, user_id: MEMBER_USER, venue_id: 12, first_name: 'Pat', last_name: 'Player', membership_status: 'active' }],
    commander_waitlist: [{ id: 'w-1', venue_id: 12, player_id: GUEST, status: 'seated' }],
    commander_player_stats: [{ id: 'ps-9', venue_id: 99, player_id: STRANGER }],
    commander_notifications: [],
  });
});

const direct = async (body) => call(send, {
  method: 'POST',
  headers: await staffHeader(MANAGER),
  body: { type: 'custom', channels: ['in_app'], message: 'Your Table Is Ready', ...body },
});
const rows = () => harness.db.tables.commander_notifications;

describe('POST /api/notifications/send direct sends', () => {
  it("restricted: a player another room knows (and this one does not) cannot be messaged", async () => {
    const res = await direct({ player_id: STRANGER });
    expect(res.statusCode).toBe(403);
    expect(rows()).toHaveLength(0);
  });

  it('restricted: metadata cannot name the address the email goes to', async () => {
    const res = await direct({ player_id: MEMBER, metadata: { email: 'someone@example.com', phone: '+15555550123', source: 'composer' } });
    expect(res.statusCode).toBe(201);
    const meta = rows()[0].metadata;
    expect(meta.email).toBeUndefined();
    expect(meta.source).toBe('composer');
  });

  it('restricted: an unbounded message is refused', async () => {
    const res = await direct({ player_id: MEMBER, message: 'x'.repeat(5000) });
    expect(res.statusCode).toBe(400);
    expect(rows()).toHaveLength(0);
  });

  it('allowed: a member of the room and a waitlist guest are messaged', async () => {
    expect((await direct({ player_id: MEMBER })).statusCode).toBe(201);
    expect((await direct({ player_id: GUEST })).statusCode).toBe(201);
    expect(rows()).toHaveLength(2);
  });
});
