/**
 * Route audit 2026-12-10 (CMD-E), home game location. The event page route
 * hid `address` until the host's rule was met but still sent `location_notes`
 * and `notes_for_attendees` to every group member, and the event list route
 * sent all three for every game with no check. A member who had not replied,
 * or whom the host had not confirmed, read the street address and gate notes
 * from the list. Both routes now apply the host's address rule to the three
 * fields.
 * Real handlers, real auth.js, in-memory database.
 * Pre-fix run: CMDE_PRE=<copy of the tree before this lane>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {}, default: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
import { resetCmde, routePath, bearer } from './helpers/cmdeHarness';

const { default: eventList } = await import(routePath('pages/api/home-games/events/index.js'));
const { default: eventDetail } = await import(routePath('pages/api/home-games/events/[id].js'));

const ADDRESS = '4417 Private Lane';
const GATE = 'Gate code 7731, side door';
const NOTES = 'Park behind the garage';
const USERS = ['host', 'member', 'yes', 'confirmed', 'admin', 'outsider'];

const game = (id, address_visible_to) => ({
  id, group_id: 'g-1', host_id: 'u-host', title: `Game ${id}`, status: 'scheduled', scheduled_date: '2099-01-10', start_time: '19:00',
  address: ADDRESS, location_notes: GATE, notes_for_attendees: NOTES, address_visible_to, neighborhood: 'North Side',
  commander_home_groups: { id: 'g-1', name: 'Friday Game', owner_id: 'u-owner', timezone: 'America/Chicago', state: 'IL' },
  profiles: { id: 'u-host', display_name: 'Host', avatar_url: null },
  commander_home_rsvps: [
    { id: 'r-1', user_id: 'u-yes', response: 'yes', is_confirmed: false, bringing_guests: 0, message: null },
    { id: 'r-2', user_id: 'u-confirmed', response: 'yes', is_confirmed: true, bringing_guests: 0, message: null },
    { id: 'r-3', user_id: 'u-member', response: 'maybe', is_confirmed: false, bringing_guests: 0, message: null },
  ],
});

beforeEach(() => {
  const db = resetCmde({
    commander_home_members: [
      ...['host', 'member', 'yes', 'confirmed'].map((u) => ({ id: `hm-${u}`, group_id: 'g-1', user_id: `u-${u}`, role: 'member', status: 'approved' })),
      { id: 'hm-admin', group_id: 'g-1', user_id: 'u-admin', role: 'admin', status: 'approved' },
    ],
    commander_home_games: [game('ev-rsvp', 'rsvp'), game('ev-approved', 'approved'), game('ev-all', 'all')],
  });
  for (const u of USERS) db.users[`tok-${u}`] = { id: `u-${u}`, email: `${u}@example.invalid` };
});

const list = async (u) => call(eventList, { method: 'GET', query: {}, headers: bearer(`tok-${u}`) });
const detail = async (u, id) => call(eventDetail, { method: 'GET', query: { id }, headers: bearer(`tok-${u}`) });
const fromList = (res, id) => (res.body.events || []).find((e) => e.id === id);
const hidden = (e) => { expect(e.address).toBeNull(); expect(e.location_notes).toBeNull(); expect(e.notes_for_attendees).toBeNull(); };
const shown = (e) => { expect(e.address).toBe(ADDRESS); expect(e.location_notes).toBe(GATE); expect(e.notes_for_attendees).toBe(NOTES); };

describe('GET /api/home-games/events (list)', () => {
  it('restricted: a member with no yes RSVP is not sent the location of an RSVP-only game', async () => {
    const res = await list('member');
    expect(res.statusCode).toBe(200);
    hidden(fromList(res, 'ev-rsvp'));
    hidden(fromList(res, 'ev-approved'));
    expect(JSON.stringify([fromList(res, 'ev-rsvp'), fromList(res, 'ev-approved')])).not.toContain('Private Lane');
  });

  it('restricted: a yes RSVP the host has not confirmed is not sent the location of an approved-only game', async () => {
    const res = await list('yes');
    hidden(fromList(res, 'ev-approved'));
    shown(fromList(res, 'ev-rsvp'));
  });

  it('restricted: a group admin who is not attending is not sent the address', async () => {
    const res = await list('admin');
    const e = fromList(res, 'ev-rsvp');
    expect(e.address).toBeNull();
    expect(e.location_notes).toBe(GATE);
  });

  it('allowed: the host, a confirmed guest and an everyone-in-the-group game still show the location', async () => {
    shown(fromList(await list('host'), 'ev-approved'));
    shown(fromList(await list('confirmed'), 'ev-approved'));
    shown(fromList(await list('member'), 'ev-all'));
  });

  it('unchanged: the list carries the caller\'s own reply and not the RSVP list', async () => {
    const e = fromList(await list('yes'), 'ev-rsvp');
    expect(e.my_rsvp).toBe('yes');
    expect(e.my_confirmed).toBe(false);
    expect(fromList(await list('confirmed'), 'ev-approved').my_confirmed).toBe(true);
    expect(e.commander_home_rsvps).toBeUndefined();
    expect(e.neighborhood).toBe('North Side');
  });

  it('unchanged: someone in no group gets no events', async () => {
    const res = await list('outsider');
    expect(res.body.events).toEqual([]);
  });
});

describe('GET /api/home-games/events/[id] (event page)', () => {
  it('restricted: location notes and notes for attendees are withheld with the address', async () => {
    const res = await detail('member', 'ev-rsvp');
    expect(res.statusCode).toBe(200);
    hidden(res.body.event);
    expect(JSON.stringify(res.body)).not.toContain('7731');
  });

  it('restricted: an unconfirmed yes RSVP does not unlock an approved-only game', async () => {
    hidden((await detail('yes', 'ev-approved')).body.event);
  });

  it('allowed: a yes RSVP, a confirmed guest and the host still read the location', async () => {
    shown((await detail('yes', 'ev-rsvp')).body.event);
    shown((await detail('confirmed', 'ev-approved')).body.event);
    shown((await detail('host', 'ev-approved')).body.event);
  });

  it('unchanged: a non-member is refused', async () => {
    expect((await detail('outsider', 'ev-all')).statusCode).toBe(403);
  });
});
