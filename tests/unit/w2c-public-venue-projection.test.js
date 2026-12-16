/**
 * Wave 2 (2026-12-08): GET /api/venues and GET /api/venues/[id] are public and
 * answered with the whole poker_venues row: the owner's account id, the
 * primary contact's account id, retirement notes, scraper bookkeeping and the
 * room's internal settings. The detail route also returned whole game rows
 * (dealer staff id, settings). Real handlers, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: list } = await import(process.env.W2C_VENUES || '../../pages/api/venues/index.js');
const { default: detail } = await import(process.env.W2C_VENUE || '../../pages/api/venues/[id].js');
const { PUBLIC_VENUE_COLUMNS } = await import('../../src/lib/commander/publicVenue');

const PRIVATE = {
  claimed_by: 'owner-account-uuid',
  primary_contact_id: 'contact-account-uuid',
  retired_by: 'admin-account-uuid',
  retired_reason: 'Internal Note About This Room',
  scrape_url: 'https://internal.example.invalid/scrape',
  scrape_html_hash: 'abc123',
  onboarding_step: 3,
  staff_pin_required: true,
  commission_type: 'internal-commission',
  waitlist_settings: { internal: true },
  tournament_settings: { internal: true },
  a_column_added_next_year: 'must not publish itself',
};
const PUBLIC = {
  id: 12, name: 'Test Room', slug: 'test-room', city: 'Austin', state: 'TX', address: '1 Main St',
  phone: '512-555-0100', website: 'https://room.example.invalid', latitude: 30.2, longitude: -97.7,
  trust_score: 4.5, is_active: true, is_claimed: true, commander_enabled: true, timezone: 'America/Chicago',
  logo_url: 'https://cdn.example.invalid/logo.png', hours_weekday: '10-2', poker_tables: 12,
};

beforeEach(() => {
  harness.reset({
    poker_venues: [{ ...PUBLIC, ...PRIVATE }],
    commander_games: [{ id: 'g1', venue_id: 12, game_type: 'NLH', stakes: '1/3', status: 'running', current_players: 6, max_players: 9, dealer_staff_id: 'staff-uuid', settings: { internal: true }, created_at: new Date().toISOString() }],
    commander_waitlist: [],
    commander_venue_settings: [],
    commander_tournaments: [],
    commander_promotions: [],
  });
});

const leaked = (payload) => Object.keys(PRIVATE).filter((k) => JSON.stringify(payload).includes(`"${k}"`));

describe('GET /api/venues', () => {
  it('restricted: no private column of the venue row is returned', async () => {
    const res = await call(list, { query: {} });
    expect(res.statusCode).toBe(200);
    expect(leaked(res.body)).toEqual([]);
    expect(JSON.stringify(res.body)).not.toContain('owner-account-uuid');
  });

  it('legitimate: the directory fields and computed fields are all still there', async () => {
    const res = await call(list, { query: {} });
    const venue = res.body.data.venues[0];
    for (const [k, v] of Object.entries(PUBLIC)) expect(venue[k]).toEqual(v);
    expect(venue.active_games).toBe(1);
    expect(venue.stakes_spread).toEqual(['1/3']);
    expect(venue.rating).toBe(4.5);
  });
});

describe('GET /api/venues/[id]', () => {
  it('restricted: no private column of the venue row, and no dealer id or settings on a game', async () => {
    const res = await call(detail, { query: { id: '12' } });
    expect(res.statusCode).toBe(200);
    expect(leaked(res.body)).toEqual([]);
    expect(res.body.data.currentGames[0].dealer_staff_id).toBeUndefined();
    expect(res.body.data.currentGames[0].settings).toBeUndefined();
  });

  it('legitimate: the venue page still gets the room and its running games', async () => {
    const res = await call(detail, { query: { id: '12' } });
    for (const [k, v] of Object.entries(PUBLIC)) expect(res.body.data.venue[k]).toEqual(v);
    expect(res.body.data.currentGames[0]).toMatchObject({ id: 'g1', game_type: 'NLH', stakes: '1/3', current_players: 6 });
  });
});

describe('the allowlist', () => {
  it('names no account id, retirement, scraper or internal settings column', () => {
    expect(PUBLIC_VENUE_COLUMNS.filter((c) => /claimed_by|contact|retired|scrape|onboarding|commission|settings|pin|source|search_vector/.test(c))).toEqual([]);
  });
});
