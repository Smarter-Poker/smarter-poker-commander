/**
 * Route audit 2026-12-10 (CMD-G), four contained fixes:
 *  - POST /api/settings/logo accepted SVG into the public club-logos bucket
 *    (an SVG can carry script and runs when its address is opened), and
 *    stored any bytes under an image type. Only PNG, JPG, WebP and GIF whose
 *    bytes match the type are stored now.
 *  - PATCH /api/admin/venues/[id]/settings stored the prepaid time price
 *    list, logo address, house rules, hard stop time and venue type exactly
 *    as sent; they are checked as PUT /api/settings checks them.
 *  - POST /api/kiosk/tournament-register matched the typed name as a pattern,
 *    so "%" read as "already registered" for every tournament with an entry.
 *  - POST /api/tables/house-rules answered any staff session; a cashier or
 *    security session changed a table's live rules. The dealer and table
 *    tablets and the floor still do.
 * Real handlers, real auth.js, in-memory database and storage.
 * Pre-fix run: CMDG_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg, routePath } from './helpers/cmdgHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {}, default: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), logAudit: vi.fn(async () => null), AuditActions: {} }));

const { default: logo } = await import(routePath('pages/api/settings/logo.js'));
const { default: adminSettings } = await import(routePath('pages/api/admin/venues/[id]/settings.js'));
const { default: kioskRegister } = await import(routePath('pages/api/kiosk/tournament-register.js'));
const { default: houseRules } = await import(routePath('pages/api/tables/house-rules.js'));

const S = {
  manager: staffRow('mgr-a', 12, 'manager'),
  brush: staffRow('brush-a', 12, 'brush'),
  dealer: staffRow('dealer-a', 12, 'dealer'),
  floor: staffRow('floor-a', 12, 'floor'),
  cashier: staffRow('cash-a', 12, 'cashier'),
  security: staffRow('sec-a', 12, 'security'),
};
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('rest-of-image')]).toString('base64');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.domain)</script></svg>').toString('base64');
const HTML = Buffer.from('<html><script>alert(1)</script></html>').toString('base64');
const TOURNEY = { id: 't-1', venue_id: 12, name: 'Daily 100', status: 'registration', current_entries: 1, max_entries: 100, buyin_amount: 100, buyin_fee: 20, starting_chips: 20000, late_registration_levels: 6, blind_structure: [], current_level: 0 };
let db;

beforeEach(() => {
  db = resetCmdg({
    commander_staff: Object.values(S),
    commander_subscriptions: [{ venue_id: 12, tier: 'charity', status: 'active', created_at: '2026-12-01T00:00:00Z' }],
    commander_venue_settings: [{ venue_id: 12, club_logo_url: null, house_rules: 'Be Kind', bulk_time_packages: [{ id: 'p1', name: '10 Hours', hours: 10, price: 100, active: true }], desk_customization: {} }],
    commander_tournaments: [{ ...TOURNEY }],
    commander_tournament_entries: [{ id: 'e-1', tournament_id: 't-1', player_name: 'John Smith', status: 'registered' }],
    commander_self_exclusions: [],
    commander_members: [],
    commander_audit_logs: [],
  });
});

const settings = () => db.tables.commander_venue_settings.find((r) => String(r.venue_id) === '12');
const upload = async (data, contentType) => call(logo, { method: 'POST', body: { data, contentType }, headers: await staffHeader(S.manager) });
const adminPatch = async (body) => call(adminSettings, { method: 'PATCH', query: { id: '12' }, body, headers: await staffHeader(S.manager) });
const register = async (player_name, staff = S.cashier) => call(kioskRegister, { method: 'POST', body: { venue_id: 12, tournament_id: 't-1', player_name }, headers: await staffHeader(staff) });
const setRule = async (row) => call(houseRules, { method: 'POST', body: { venue_id: 12, table_number: 4, rules: { straddle: true, bomb_pots: true } }, headers: await staffHeader(row) });

describe('POST /api/settings/logo stores raster images only', () => {
  it('restricted: an SVG logo is refused and nothing reaches the public bucket', async () => {
    const res = await upload(SVG, 'image/svg+xml');
    expect(res.statusCode).toBe(400);
    expect(db.storageUploaded).toEqual([]);
    expect(settings().club_logo_url).toBeNull();
  });

  it('restricted: a page sent as image/png is refused', async () => {
    const res = await upload(HTML, 'image/png');
    expect(res.statusCode).toBe(400);
    expect(db.storageUploaded).toEqual([]);
  });

  it('allowed: a real PNG is stored', async () => {
    const res = await upload(PNG, 'image/png');
    expect(res.statusCode).toBe(200);
    expect(db.storageUploaded).toHaveLength(1);
    expect(settings().club_logo_url).toMatch(/\/club-logos\/12\/logo-\d+\.png$/);
  });
});

describe('PATCH /api/admin/venues/[id]/settings checks the fields PUT /api/settings checks', () => {
  for (const [label, body] of [
    ['a time package with a negative price', { bulk_time_packages: [{ name: 'Free Money', hours: 10, price: -500 }] }],
    ['a time package list that is not a list', { bulk_time_packages: 'free' }],
    ['a logo address that runs script', { club_logo_url: 'javascript:alert(1)' }],
    ['a logo address on plain http', { club_logo_url: 'http://example.invalid/logo.png' }],
    ['house rules that are not text', { house_rules: { a: 1 } }],
    ['a hard stop time that is not a time', { hard_stop_time: 'midnight; drop' }],
    ['an unknown venue type', { venue_type: '<b>' }],
  ]) {
    it(`restricted: ${label} is refused and the stored settings are unchanged`, async () => {
      const before = JSON.parse(JSON.stringify(settings()));
      const res = await adminPatch(body);
      expect(res.statusCode).toBe(400);
      expect(settings()).toEqual(before);
    });
  }

  it('allowed: valid values are stored, a package is rebuilt in the stored shape', async () => {
    const res = await adminPatch({
      bulk_time_packages: [{ name: ' 20 Hours ', hours: '20', price: '180', extra: 'dropped' }],
      club_logo_url: 'https://example.invalid/storage/v1/object/public/club-logos/12/logo-1.png',
      house_rules: 'One Player To A Hand',
      hard_stop_time: '03:00',
      venue_type: 'charity',
      max_waitlist_size: 80,
    });
    expect(res.statusCode).toBe(200);
    expect(settings().bulk_time_packages).toEqual([{ id: 'pkg-1', name: '20 Hours', hours: 20, price: 180, active: true }]);
    expect(settings()).toMatchObject({ house_rules: 'One Player To A Hand', hard_stop_time: '03:00', venue_type: 'charity', max_waitlist_size: 80 });
  });
});

describe('POST /api/kiosk/tournament-register matches the typed name as text', () => {
  for (const who of ['brush', 'dealer', 'floor', 'security']) {
    it('refuses a kiosk reservation outside the cage for ' + who, async () => {
      const res = await register('Other Player', S[who]);
      expect(res.statusCode).toBe(403);
      expect(db.tables.commander_tournament_entries).toHaveLength(1);
    });
  }

  for (const name of ['%', 'J%', 'John_Smith']) {
    it(`restricted: "${name}" is not read as a pattern that matches an existing entry`, async () => {
      const res = await register(name);
      expect(res.statusCode).toBe(201);
      expect(db.tables.commander_tournament_entries).toHaveLength(2);
    });
  }

  it('unchanged: the same name (any letter case) is still refused as a duplicate', async () => {
    const res = await register('john smith');
    expect(res.statusCode).toBe(409);
    expect(db.tables.commander_tournament_entries).toHaveLength(1);
  });
});

describe('POST /api/tables/house-rules answers the tablets and the floor', () => {
  for (const who of ['cashier', 'security']) {
    it(`restricted: a ${who} session cannot change a table's house rules`, async () => {
      const res = await setRule(S[who]);
      expect(res.statusCode).toBe(403);
      expect(settings().desk_customization.tc_config).toBeUndefined();
    });
  }

  for (const who of ['dealer', 'brush', 'floor', 'manager']) {
    it(`allowed: a ${who} session sets the table's rules from the tablet`, async () => {
      const res = await setRule(S[who]);
      expect(res.statusCode).toBe(200);
      expect(settings().desk_customization.tc_config.table_house_rules['4']).toEqual(['straddle', 'bomb_pots']);
    });
  }

  it('unchanged: any staff session (the room TVs) still reads the rules', async () => {
    const res = await call(houseRules, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(S.security) });
    expect(res.statusCode).toBe(200);
  });
});
