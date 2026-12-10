/**
 * Route audit 2026-12-10 (CMD-J), the bounded-input Lows the earlier lanes
 * left:
 *  - exports/index POST stored `filters` as any JSON; now a small flat object.
 *  - exports/hendon-mob put the raw id in the Content-Disposition file name.
 *  - incidents/[id]/resolve stored notes and action text at any length;
 *    incidents/[id] PATCH stored any string as the status; incidents POST
 *    stored description, action and players list at any size.
 *  - floor-calls POST stored the caller label and description at any length.
 *  - home-games reviews POST took a fractional rating and any comment.
 *  - floor-call POST (table tablet) stored the label and table name at any
 *    length; tournaments/my took any page size; cashier/chip-preorder stored
 *    the resolution text at any length; tournaments/[id]/story stored any
 *    media_url (any scheme).
 *  - streaming config PATCH tested `holeCardSecurityLock === false`, so 0 or
 *    "off" turned the hole-card lock off from a floor session.
 * Pre-fix run: CMDJ_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdj, routePath } from './helpers/cmdjHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: exportsRoute } = await import(routePath('pages/api/exports/index.js'));
const { default: hendon } = await import(routePath('pages/api/exports/hendon-mob.js'));
const { default: resolveIncident } = await import(routePath('pages/api/incidents/[id]/resolve.js'));
const { default: incident } = await import(routePath('pages/api/incidents/[id].js'));
const { default: incidents } = await import(routePath('pages/api/incidents.js'));
const { default: floorCalls } = await import(routePath('pages/api/floor-calls.js'));
const { default: reviews } = await import(routePath('pages/api/home-games/events/[id]/reviews.js'));
const { default: streamConfig } = await import(routePath('pages/api/streaming/[tableId]/config.js'));
const { default: floorCall } = await import(routePath('pages/api/floor-call.js'));
const { default: myTournaments } = await import(routePath('pages/api/tournaments/my.js'));
const { default: chipPreorder } = await import(routePath('pages/api/cashier/chip-preorder.js'));
const { default: story } = await import(routePath('pages/api/tournaments/[id]/story.js'));

const OWNER = staffRow('own-b', 12, 'owner');
const MANAGER = staffRow('mgr-b', 12, 'manager');
const ADMIN = staffRow('adm-b', 12, 'admin');
const FLOOR = staffRow('flr-b', 12, 'floor');
const ODD_ID = 'abc";x=1';
const PLAYER = { id: '77777777-7777-4777-8777-777777777777', email: 'p@example.invalid' };

beforeEach(() => {
  resetCmdj({
    commander_staff: [OWNER, MANAGER, ADMIN, FLOOR],
    commander_export_jobs: [],
    commander_tournaments: [{ id: ODD_ID, venue_id: 12, name: 'Friday Freeze', status: 'completed' }],
    commander_tournament_entries: [],
    commander_incidents: [{ id: 'inc-1', venue_id: 12, incident_status: 'open', description: 'Chip dispute' }],
    commander_floor_calls: [],
    commander_venue_settings: [{ venue_id: 12 }],
    commander_home_game_reviews: [],
    commander_tables: [{ id: 'tbl-1', venue_id: 12, table_number: 1 }],
    commander_streams: [],
  }, {});
  harness.db.users['player-token'] = PLAYER;
});

const as = async (staff) => staffHeader(staff);

describe('exports', () => {
  it('restricted: a nested or oversized filters value is refused', async () => {
    const res = await call(exportsRoute, { method: 'POST', headers: await as(MANAGER), body: { venue_id: 12, export_type: 'players', filters: { a: { b: 'x'.repeat(5000) } } } });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_export_jobs).toHaveLength(0);
  });

  it('allowed: a small flat filters object is stored', async () => {
    const res = await call(exportsRoute, { method: 'POST', headers: await as(MANAGER), body: { venue_id: 12, export_type: 'players', filters: { tier: 'gold' } } });
    expect(res.statusCode).toBeLessThan(300);
    expect(harness.db.tables.commander_export_jobs[0].filters).toEqual({ tier: 'gold' });
  });

  it('restricted: the download name carries only safe characters', async () => {
    const res = await call(hendon, { method: 'GET', query: { tournament_id: ODD_ID }, headers: await as(MANAGER) });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toBe('attachment; filename="hendon_mob_abcx1.csv"');
  });
});

describe('incidents', () => {
  it('restricted: resolution notes past the bound are refused', async () => {
    const res = await call(resolveIncident, { method: 'POST', query: { id: 'inc-1' }, headers: await as(FLOOR), body: { resolution: 'x'.repeat(5000) } });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_incidents[0].incident_status).toBe('open');
  });

  it('restricted: an unknown status is refused', async () => {
    const res = await call(incident, { method: 'PATCH', query: { id: 'inc-1' }, headers: await as(FLOOR), body: { incident_status: 'swept_away' } });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_incidents[0].incident_status).toBe('open');
  });

  it('restricted: a report with a huge players list is refused', async () => {
    const players = Array.from({ length: 500 }, (_, i) => `Player ${i}`);
    const res = await call(incidents, { method: 'POST', headers: await as(FLOOR), body: { incident_type: 'other', description: 'Argument', players_involved: players } });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_incidents).toHaveLength(1);
  });

  it('allowed: an ordinary resolution still closes the incident', async () => {
    const res = await call(resolveIncident, { method: 'POST', query: { id: 'inc-1' }, headers: await as(FLOOR), body: { resolution: 'Chips returned to seat 4', action_taken: 'Warning given' } });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_incidents[0].incident_status).toBe('resolved');
  });
});

describe('floor calls', () => {
  it('restricted: a caller label past the bound is refused', async () => {
    const res = await call(floorCalls, { method: 'POST', headers: await as(FLOOR), body: { venue_id: 12, table_number: 1, reason: 'floor_assistance', called_by: 'x'.repeat(5000) } });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_floor_calls).toHaveLength(0);
  });
});

describe('home game reviews', () => {
  it('restricted: a fractional rating is refused', async () => {
    const res = await call(reviews, { method: 'POST', query: { id: 'game-1' }, headers: { authorization: 'Bearer player-token' }, body: { rating: 2.5, comment: 'ok' } });
    expect(res.statusCode).toBe(400);
  });
});

describe('streaming hole-card lock', () => {
  it('restricted: a floor session cannot turn the lock off with a falsy value', async () => {
    const res = await call(streamConfig, { method: 'PATCH', query: { tableId: 'tbl-1' }, headers: await as(FLOOR), body: { delay_minutes: 0, overlay_config: { showHoleCards: true, holeCardSecurityLock: 0 } } });
    expect(res.statusCode).toBe(403);
    expect(harness.db.tables.commander_streams).toHaveLength(0);
  });

  it('allowed: an admin may turn it off, stored as false', async () => {
    const res = await call(streamConfig, { method: 'PATCH', query: { tableId: 'tbl-1' }, headers: await as(ADMIN), body: { delay_minutes: 0, overlay_config: { showHoleCards: true, holeCardSecurityLock: false } } });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_streams[0].overlay_config.holeCardSecurityLock).toBe(false);
  });
});

describe('table tablet floor call and my tournaments', () => {
  it('restricted: the tablet label and table name are cut to their bounds', async () => {
    const res = await call(floorCall, { method: 'POST', headers: await as(FLOOR), body: { venue_id: 12, table_number: 1, table_name: 'T'.repeat(5000), called_by: 'C'.repeat(5000) } });
    expect(res.statusCode).toBeLessThan(300);
    const row = harness.db.tables.commander_floor_calls[0];
    expect(row.called_by.length).toBeLessThanOrEqual(80);
    expect(row.description.length).toBeLessThan(200);
  });

  it('restricted: a page size of 100000 is capped at 100', async () => {
    const res = await call(myTournaments, { method: 'GET', query: { limit: '100000' }, headers: { authorization: 'Bearer player-token' } });
    expect(res.statusCode).toBe(200);
    const window = harness.db.ranges.find((r) => r.table === 'commander_tournament_entries');
    expect(window.to - window.from + 1).toBe(100);
  });
});

describe('chip pre-order resolution', () => {
  it('restricted: the resolution text is cut to 500 characters', async () => {
    const created = await call(chipPreorder, { method: 'POST', headers: await as(FLOOR), body: { venue_id: 12, player_name: 'Pat', total_amount: 100, table_number: 1 } });
    expect(created.statusCode).toBeLessThan(300);
    const id = '44444444-4444-4444-8444-444444444444';
    harness.db.tables.commander_floor_calls[0].id = id;
    const res = await call(chipPreorder, { method: 'PATCH', headers: await as(FLOOR), body: { venue_id: 12, id, stage: 'cancelled', resolution: 'R'.repeat(5000) } });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_floor_calls[0].resolution.length).toBe(500);
  });
});

describe('tournament story media', () => {
  it('restricted: a javascript: media address is refused before anything is written', async () => {
    harness.db.tables.commander_tournament_entries.push({ id: 'en-1', tournament_id: ODD_ID, player_id: PLAYER.id, status: 'active', registered_at: new Date().toISOString() });
    harness.db.tables.social_stories = [];
    const res = await call(story, { method: 'POST', query: { id: ODD_ID }, headers: { authorization: 'Bearer player-token' }, body: { story_type: 'custom', content: 'hi', media_url: 'javascript:alert(1)' } });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.social_stories).toHaveLength(0);
  });
});
