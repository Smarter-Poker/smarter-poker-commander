/**
 * Route audit 2026-12-10 (CMD-D), POST /api/kiosk/member-signup: the email a
 * player types at the kiosk was written into a PostgREST `or` filter string.
 * An address may contain commas, so `x@y.co,address.eq.Unit7` added a
 * condition of the player's own on a column of the room's members, and
 * "already registered" (409) or not (201) was the answer: a yes/no oracle on
 * another member's home address or staff notes from a player-facing screen.
 * (The route's own escaping puts a backslash before `_`, so only columns
 * with no underscore in the name could be asked about: address, notes,
 * phone, email.) Each typed value is now its own filter parameter.
 * Real handler, real auth.js, in-memory database (its `or` evaluates the
 * `col.eq.value` parts for real, as PostgREST does; it does not evaluate
 * `ilike` inside `or`, so the "email already registered" case below fails on
 * the old route for that reason only and is not counted as a before/after).
 * Pre-fix run: CMDD_SIGNUP=<path to the copy of the route before this change>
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
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
import { resetWithExtras } from './helpers/cmdbHarness';

const { default: signup } = await import(process.env.CMDD_SIGNUP || '../../pages/api/kiosk/member-signup.js');

const BRUSH = staffRow('brush-a', 12, 'brush');

let orFilters;
beforeEach(() => {
  const db = resetWithExtras({
    commander_staff: [BRUSH],
    commander_members: [{ id: 'm-1', venue_id: 12, first_name: 'Pat', last_name: 'Player', phone: '3125550100', email: 'pat@example.com', address: 'Unit7', member_number: 'TEST-00001' }],
    poker_venues: [{ id: 12, name: 'Test Room' }],
  });
  orFilters = [];
  const from = db.client.from;
  db.client.from = (name) => {
    const b = from(name);
    const or = b.or;
    b.or = (value) => { orFilters.push(String(value)); return or.call(b, value); };
    return b;
  };
});

const post = async (body) => call(signup, {
  method: 'POST', headers: await staffHeader(BRUSH),
  body: { venue_id: 12, first_name: 'New', last_name: 'Person', phone: '7735550199', consent: true, ...body },
});
const members = () => harness.db.tables.commander_members;

describe('POST /api/kiosk/member-signup', () => {
  it('restricted: a condition smuggled in the email does not answer about another member\'s address', async () => {
    const res = await post({ email: 'x@y.co,address.eq.Unit7' });
    // Before the fix this was 409: the injected `address.eq.Unit7` matched Pat.
    expect(res.statusCode).not.toBe(409);
    expect(orFilters.join(' ')).not.toContain('address');
  });

  it('restricted: nothing typed at the kiosk reaches an `or` filter string', async () => {
    await post({ email: 'someone@example.com' });
    expect(orFilters.join(' ')).not.toContain('someone@example.com');
    expect(orFilters.join(' ')).not.toContain('7735550199');
  });

  it('allowed: a new player still registers with no membership', async () => {
    const res = await post({ email: 'new.person@example.com' });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.member).toMatchObject({ first_name: 'New', last_name: 'Person' });
    const made = members().find((m) => m.email === 'new.person@example.com');
    expect(made.notes).toContain('Optional Promotions: Not Requested');
    expect(made).toMatchObject({ venue_id: 12, phone: '7735550199', membership_active: false, time_balance_minutes: 0 });
  });

  it('records optional promotions only when the player checks that box', async () => {
    await post({ promotions: true });
    expect(members().find(m => m.phone === '7735550199').notes).toContain('Optional Promotions: Opted In');
  });

  it('allowed: an email already registered in the room is still not duplicated', async () => {
    const res = await post({ email: 'PAT@example.com' });
    expect(res.statusCode).toBe(409);
    expect(members()).toHaveLength(1);
  });

  it('allowed: a name already registered in the room is still not duplicated', async () => {
    const res = await post({ first_name: 'pat', last_name: 'PLAYER' });
    expect(res.statusCode).toBe(409);
    expect(members()).toHaveLength(1);
  });
});
