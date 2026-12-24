/**
 * Clock preset locking, sharing between rooms and usage counts (2026-12-13).
 * The rules live in src/lib/commander/clockPresetSharing.js; the routes are
 * pages/api/clock-presets.js, clock-preset-share.js and clock-preset-usage.js.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import {
  buildClockPresetExport, clockImageForVenue, clockPresetLastUsed, formatClockLastUsed, isClockPresetLocked,
  mayEditClockPreset, mayManageClockPresetLocks, nextClockPresetUsage, parseClockPresetImport,
  readClockPresetUsage, summarizeClockTileUsage,
} from '../../src/lib/commander/clockPresetSharing';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: presets } = await import('../../pages/api/clock-presets');
const { default: share } = await import('../../pages/api/clock-preset-share');
const { default: usageRoute } = await import('../../pages/api/clock-preset-usage');

const P1 = 'a0000000-0000-4000-8000-0000000000a1';
const P2 = 'a0000000-0000-4000-8000-0000000000a2';
const OTHER = 'a0000000-0000-4000-8000-0000000000b1';
const USER = 'c0000000-0000-4000-8000-0000000000c1';
const ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor'];
const LOCKERS = ['owner', 'manager', 'admin'];
const lockedOptions = () => ({ show_payouts: true, lock: { locked: true, by_role: 'manager', at: '2026-12-13T10:00:00.000Z' } });

function seed(extra = {}) {
  const staff = ROLES.map((role, i) => staffRow(`s-${role}`, 12, role, { linked_user_id: i === 4 ? USER : null }));
  harness.reset({
    commander_staff: [...staff, staffRow('s-dealer', 12, 'dealer')],
    commander_clock_presets: [
      { id: P1, venue_id: 12, name: 'Friday', theme: { accent: '#1054AE' }, display_options: lockedOptions(), is_default: false, updated_at: '2026-12-13T10:00:00.000Z' },
      { id: P2, venue_id: 12, name: 'Open', theme: {}, display_options: { show_payouts: true }, is_default: true, updated_at: '2026-12-13T09:00:00.000Z' },
      { id: OTHER, venue_id: 99, name: 'Elsewhere', theme: {}, display_options: {}, is_default: false, updated_at: null },
    ],
    ...extra,
  });
}
const as = role => staffHeader(harness.db.tables.commander_staff.find(row => row.role === role));
const row = id => harness.db.tables.commander_clock_presets.find(p => p.id === id);

describe('lock rules', () => {
  beforeEach(() => seed());

  it('names who may lock and who may change a locked preset', () => {
    const locked = { display_options: lockedOptions() };
    for (const role of ROLES) {
      expect(mayManageClockPresetLocks({ role }), role).toBe(LOCKERS.includes(role));
      expect(mayEditClockPreset({ role }, locked), role).toBe(LOCKERS.includes(role));
      expect(mayEditClockPreset({ role }, { display_options: {} }), role).toBe(true);
    }
    expect(mayEditClockPreset({ role: 'dealer' }, { display_options: {} })).toBe(false);
    expect(isClockPresetLocked(locked)).toBe(true);
    expect(isClockPresetLocked({ display_options: { lock: { locked: 'yes' } } })).toBe(false);
  });

  for (const role of ['dualrate', 'floor']) {
    it(`refuses every change to a locked preset for ${role} with 403, and leaves it as it was`, async () => {
      const headers = await as(role);
      const before = JSON.stringify(row(P1));
      const put = body => call(presets, { method: 'PUT', headers, query: { id: P1 }, body });
      for (const body of [
        { name: 'Renamed' },
        { theme: { accent: '#BDD0E2' } },
        { display_options: { layout: { zones: { left: ['rebuys'], center: [], right: [], bottom: [] } } } },
        { display_options: { show_payouts: false, lock: { locked: false } } },
      ]) {
        const res = await put(body);
        expect(res.statusCode, JSON.stringify(body)).toBe(403);
        expect(res.body.error.code).toBe('PRESET_LOCKED');
        expect(res.body.error.message).toBe('This Preset Is Locked. Only An Owner Or Manager Can Change It');
      }
      const unlock = await put({ locked: false });
      expect(unlock.statusCode).toBe(403);
      expect(unlock.body.error.message).toBe('Locking Presets Is Not Available For Your Role');
      const lockOther = await call(presets, { method: 'PUT', headers, query: { id: P2 }, body: { locked: true } });
      expect(lockOther.statusCode).toBe(403);
      const del = await call(presets, { method: 'DELETE', headers, query: { id: P1 } });
      expect(del.statusCode).toBe(403);
      expect(del.body.error.code).toBe('PRESET_LOCKED');
      expect(JSON.stringify(row(P1))).toBe(before);
      expect(isClockPresetLocked(row(P2))).toBe(false);
    });

    it(`still lets ${role} use a locked preset as the room default`, async () => {
      const res = await call(presets, { method: 'PUT', headers: await as(role), query: { id: P1 }, body: { id: P1, is_default: true } });
      expect(res.statusCode).toBe(200);
      expect(row(P1).is_default).toBe(true);
      expect(row(P2).is_default).toBe(false);
      expect(isClockPresetLocked(row(P1))).toBe(true);
    });
  }

  for (const role of LOCKERS) {
    it(`lets ${role} edit, unlock, lock and delete a locked preset`, async () => {
      const headers = await as(role);
      let res = await call(presets, { method: 'PUT', headers, query: { id: P1 }, body: { name: 'Friday Main', display_options: { show_payouts: false } } });
      expect(res.statusCode).toBe(200);
      expect(row(P1).name).toBe('Friday Main');
      expect(isClockPresetLocked(row(P1))).toBe(true);
      res = await call(presets, { method: 'PUT', headers, query: { id: P1 }, body: { locked: false } });
      expect(res.statusCode).toBe(200);
      expect(isClockPresetLocked(row(P1))).toBe(false);
      expect(row(P1).display_options.show_payouts).toBe(false);
      res = await call(presets, { method: 'PUT', headers, query: { id: P2 }, body: { locked: true } });
      expect(res.statusCode).toBe(200);
      expect(row(P2).display_options.lock).toMatchObject({ locked: true, by_role: role });
      res = await call(presets, { method: 'PUT', headers, query: { id: P1 }, body: { locked: true } });
      res = await call(presets, { method: 'DELETE', headers, query: { id: P1 } });
      expect(res.statusCode).toBe(200);
      expect(row(P1)).toBeUndefined();
    });
  }

  it('keeps unlocked presets open to every supervisor, as before', async () => {
    for (const role of ['dualrate', 'floor']) {
      const headers = await as(role);
      const res = await call(presets, { method: 'PUT', headers, query: { id: P2 }, body: { name: `By ${role}`, theme: { accent: '#BDD0E2' } } });
      expect(res.statusCode, role).toBe(200);
      expect(row(P2).name).toBe(`By ${role}`);
    }
    const created = await call(presets, { method: 'POST', headers: await as('floor'), body: { name: 'New' } });
    expect(created.statusCode).toBe(201);
    expect(isClockPresetLocked(created.body.data)).toBe(false);
    const del = await call(presets, { method: 'DELETE', headers: await as('floor'), query: { id: P2 } });
    expect(del.statusCode).toBe(200);
    const dealer = await call(presets, { method: 'PUT', headers: await as('dealer'), query: { id: P2 }, body: { name: 'x' } });
    expect(dealer.statusCode).toBe(403);
  });

  it('never takes a lock or usage from a request body', async () => {
    const floor = await as('floor');
    await call(presets, { method: 'PUT', headers: floor, query: { id: P2 }, body: { display_options: { show_payouts: true, lock: { locked: true }, usage: { loads: 999 } } } });
    expect(isClockPresetLocked(row(P2))).toBe(false);
    expect(row(P2).display_options.usage.loads).toBe(0);
    const made = await call(presets, { method: 'POST', headers: floor, body: { name: 'Sneaky', display_options: { lock: { locked: true }, usage: { loads: 5 } } } });
    expect(isClockPresetLocked(made.body.data)).toBe(false);
    expect(made.body.data.display_options.usage).toMatchObject({ saves: 1, loads: 0 });
    // A manager saving content keeps the stored lock even if the body drops it.
    await call(presets, { method: 'PUT', headers: await as('manager'), query: { id: P1 }, body: { display_options: { show_payouts: false } } });
    expect(isClockPresetLocked(row(P1))).toBe(true);
    const bad = await call(presets, { method: 'PUT', headers: await as('manager'), query: { id: P1 }, body: { locked: 'yes' } });
    expect(bad.statusCode).toBe(400);
  });

  it('answers 409 instead of undoing a lock that landed while a save was in flight', async () => {
    const db = harness.db;
    const baseFrom = db.client.from;
    let reads = 0;
    db.client.from = (name) => {
      const builder = baseFrom(name);
      if (name !== 'commander_clock_presets') return builder;
      const baseUpdate = builder.update;
      builder.update = (...args) => {
        if (++reads === 1) {
          // Another manager locks it between this save's read and its write.
          Object.assign(row(P2), { display_options: { ...row(P2).display_options, lock: { locked: true } }, updated_at: '2026-12-13T11:00:00.000Z' });
        }
        return baseUpdate.apply(builder, args);
      };
      return builder;
    };
    const res = await call(presets, { method: 'PUT', headers: await as('floor'), query: { id: P2 }, body: { name: 'Late Save' } });
    db.client.from = baseFrom;
    expect(res.statusCode).toBe(409);
    expect(row(P2).name).toBe('Open');
    expect(isClockPresetLocked(row(P2))).toBe(true);
  });
});

describe('import validation', () => {
  const file = (preset, over = {}) => JSON.stringify({ format: 'smarter-poker-clock-preset', version: 1, preset, ...over });

  it('rebuilds an import key by key and drops everything unknown or unsafe', () => {
    const raw = JSON.parse(`{"format":"smarter-poker-clock-preset","version":1,"preset":{
      "__proto__":{"polluted":true},"id":"x","venue_id":99,"is_default":true,
      "name":"  Friday\\u0000 Night  ",
      "theme":{"background":"#0D192E","accent":"red;background:url(https://evil.example/x)","text":"expression(alert(1))","constructor":"#fff","blinds":"#FFFFFF"},
      "display_options":{"show_payouts":"yes","show_prize_pool":false,"announcer_voice":"<script>","sound_pack":"chime",
        "screen_cycle_interval":1,"logo_url":"javascript:alert(1)","background_image_url":"https://kuklfnapbkmacvwxktbh.supabase.co/storage/v1/object/public/venue-assets/99/bg.jpg",
        "chip_denominations":[{"value":25,"color":"#FFFFFF","label":"25","onclick":"x"},{"value":-1,"color":"#FFFFFF"},"junk",{"value":100,"color":"url(x)"}],
        "layout":{"zones":{"left":["rebuys","rebuys","nope"],"center":[],"right":[],"bottom":[]}},
        "lock":{"locked":true},"usage":{"loads":99},"html":"<b>x</b>"}}}`);
    const out = parseClockPresetImport(raw, 12);
    expect(out.ok).toBe(true);
    expect(out.preset).toEqual({
      name: 'Friday Night',
      theme: { background: '#0D192E', blinds: '#FFFFFF' },
      display_options: {
        show_prize_pool: false, sound_pack: 'chime',
        chip_denominations: [{ value: 25, color: '#FFFFFF', label: '25' }],
        layout: { version: 1, zones: { left: ['rebuys'], center: [], right: [], bottom: [] } },
      },
    });
    expect({}.polluted).toBeUndefined();
  });

  it('refuses malformed files with a Title Case reason', () => {
    expect(parseClockPresetImport('not json', 12)).toEqual({ ok: false, error: 'This File Is Not A Clock Preset' });
    expect(parseClockPresetImport('[]', 12).ok).toBe(false);
    expect(parseClockPresetImport(file({ name: 'x' }, { format: 'other' }), 12).ok).toBe(false);
    expect(parseClockPresetImport(file({ name: 'x' }, { version: 2 }), 12).error).toBe('This Clock Preset File Version Is Not Supported');
    expect(parseClockPresetImport(file({ name: '   ' }), 12).error).toBe('The Imported Preset Has No Name');
    expect(parseClockPresetImport(file({ name: 'x'.repeat(70000) }), 12).error).toBe('This File Is Too Large For A Clock Preset');
    expect(parseClockPresetImport(file({ name: 'x'.repeat(200) }), 12).preset.name).toHaveLength(80);
  });

  it('keeps https images only, and Smarter Poker storage only for the target room', () => {
    const own = 'https://kuklfnapbkmacvwxktbh.supabase.co/storage/v1/object/public/venue-assets/12/logo.png';
    expect(clockImageForVenue(own, 12)).toBe(own);
    expect(clockImageForVenue(own, 99)).toBeUndefined();
    expect(clockImageForVenue('https://smarter.poker/venues/99/logo.png', 12)).toBeUndefined();
    expect(clockImageForVenue('https://room.example/bg.jpg', 12)).toBe('https://room.example/bg.jpg');
    expect(clockImageForVenue('http://room.example/bg.jpg', 12)).toBeUndefined();
    expect(clockImageForVenue('data:image/png;base64,AAAA', 12)).toBeUndefined();
    expect(clockImageForVenue('https://user:pw@room.example/x.png', 12)).toBeUndefined();
  });

  it('exports content only and imports the export back unchanged', () => {
    const preset = { id: P1, venue_id: 12, name: 'Friday', is_default: true, theme: { background: '#000000', accent: '#1054AE' },
      display_options: { show_payouts: false, logo_url: 'https://kuklfnapbkmacvwxktbh.supabase.co/storage/v1/object/public/a/12/l.png',
        layout: { version: 1, zones: { left: ['rebuys'], center: ['next_level'], right: [], bottom: [] } }, ...lockedOptions(), usage: { loads: 4 } } };
    const exported = buildClockPresetExport(preset, '2026-12-13T12:00:00.000Z');
    expect(Object.keys(exported.preset).sort()).toEqual(['display_options', 'name', 'theme']);
    expect(exported.preset.display_options.lock).toBeUndefined();
    expect(exported.preset.display_options.usage).toBeUndefined();
    const back = parseClockPresetImport(JSON.stringify(exported), 12);
    expect(back.preset).toEqual(exported.preset);
    expect(parseClockPresetImport(JSON.stringify(exported), 99).preset.display_options.logo_url).toBeUndefined();
  });

  it('creates the import in the caller room only, unlocked and not default, through the API', async () => {
    seed();
    const headers = await as('floor');
    const res = await call(share, { method: 'POST', headers, body: { action: 'import', file: file({ name: 'Imported', theme: { accent: '#1054AE' }, display_options: { lock: { locked: true } } }) } });
    expect(res.statusCode).toBe(201);
    const made = row(res.body.data.id);
    expect(made).toMatchObject({ venue_id: 12, name: 'Imported', is_default: false });
    expect(isClockPresetLocked(made)).toBe(false);
    const bad = await call(share, { method: 'POST', headers, body: { action: 'import', file: '{"format":"nope"}' } });
    expect(bad.statusCode).toBe(400);
    const huge = await call(share, { method: 'POST', headers, body: { action: 'import', file: 'x'.repeat(70000) } });
    expect(huge.statusCode).toBe(413);
    const dealer = await call(share, { method: 'POST', headers: await as('dealer'), body: { action: 'import', file: file({ name: 'D' }) } });
    expect(dealer.statusCode).toBe(403);
  });
});

describe('copy to another room', () => {
  const copy = async (role, body) => call(share, { method: 'POST', headers: await as(role), body: { action: 'copy', ...body } });

  it('refuses without a signed in account or a supervisor role in the target room', async () => {
    seed();
    let res = await copy('manager', { preset_id: P1, target_venue_id: 20 });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.message).toBe('Copying To Another Room Needs A Signed In Account');
    res = await copy('floor', { preset_id: P1, target_venue_id: 20 });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.message).toBe('You Cannot Create Clock Presets In That Room');
    harness.db.tables.commander_staff.push(staffRow('s-dealer-20', 20, 'dealer', { linked_user_id: USER }));
    harness.db.tables.commander_staff.push(staffRow('s-old-21', 21, 'manager', { linked_user_id: USER, is_active: false }));
    expect((await copy('floor', { preset_id: P1, target_venue_id: 20 })).statusCode).toBe(403);
    expect((await copy('floor', { preset_id: P1, target_venue_id: 21 })).statusCode).toBe(403);
    expect((await copy('floor', { preset_id: P1, target_venue_id: 12 })).statusCode).toBe(400);
    expect(harness.db.tables.commander_clock_presets.filter(p => p.venue_id !== 12 && p.venue_id !== 99)).toEqual([]);
  });

  it('copies into a room where the account is a supervisor, without lock, usage or the source room images', async () => {
    seed({ poker_venues: [{ id: 20, name: 'North Room' }, { id: 30, name: 'East Room' }] });
    Object.assign(row(P1).display_options, {
      usage: { loads: 7 },
      logo_url: 'https://kuklfnapbkmacvwxktbh.supabase.co/storage/v1/object/public/venue-assets/12/logo.png',
      background_image_url: 'https://room.example/felt.jpg',
    });
    harness.db.tables.commander_staff.push(staffRow('s-floor-20', 20, 'floor', { linked_user_id: USER }));
    harness.db.tables.commander_subscriptions = [{ id: 'sub', venue_id: 30, owner_id: USER, status: 'active' }];
    const rooms = await call(share, { method: 'GET', headers: await as('floor') });
    expect(rooms.body.data.rooms).toEqual([
      { venue_id: 30, name: 'East Room', role: 'owner' },
      { venue_id: 20, name: 'North Room', role: 'floor' },
    ]);
    const res = await copy('floor', { preset_id: P1, target_venue_id: '20' });
    expect(res.statusCode).toBe(201);
    const made = row(res.body.data.id);
    expect(made).toMatchObject({ venue_id: 20, name: 'Friday', is_default: false });
    expect(isClockPresetLocked(made)).toBe(false);
    expect(made.display_options.usage).toMatchObject({ saves: 1, loads: 0 });
    expect(made.display_options.logo_url).toBeUndefined();
    expect(made.display_options.background_image_url).toBe('https://room.example/felt.jpg');
    expect((await copy('floor', { preset_id: P1, target_venue_id: 30 })).statusCode).toBe(201);
    // A preset of another room is not this room's to copy.
    expect((await copy('floor', { preset_id: OTHER, target_venue_id: 20 })).statusCode).toBe(404);
  });
});

describe('usage counts', () => {
  it('counts saves and loads, tallies the tiles a screen showed, and reports Last Used', () => {
    let usage = nextClockPresetUsage({}, 'save', '2026-12-13T10:00:00.000Z');
    expect(usage).toEqual({ saves: 1, loads: 0, last_saved_at: '2026-12-13T10:00:00.000Z', last_loaded_at: null, tiles: {} });
    const options = { show_payouts: false, usage, layout: { zones: { left: ['rebuys'], center: ['next_level'], right: ['payouts'], bottom: [] } } };
    usage = nextClockPresetUsage(options, 'load', '2026-12-13T11:00:00.000Z');
    expect(usage).toMatchObject({ saves: 1, loads: 1, last_loaded_at: '2026-12-13T11:00:00.000Z', tiles: { rebuys: 1, next_level: 1 } });
    expect(usage.tiles.payouts).toBeUndefined();
    expect(clockPresetLastUsed({ display_options: { usage } })).toBe('2026-12-13T11:00:00.000Z');
    expect(readClockPresetUsage({ display_options: { usage: { loads: -3, saves: 'x', tiles: { nope: 4, rebuys: 2.5 } } } }))
      .toEqual({ saves: 0, loads: 0, last_saved_at: null, last_loaded_at: null, tiles: {} });
    const now = Date.parse('2026-12-13T12:00:00.000Z');
    expect(formatClockLastUsed(null, now)).toBe('Never');
    expect(formatClockLastUsed('2026-12-13T11:59:40.000Z', now)).toBe('Just Now');
    expect(formatClockLastUsed('2026-12-13T11:00:00.000Z', now)).toBe('1 Hr Ago');
    expect(formatClockLastUsed('2026-12-11T12:00:00.000Z', now)).toBe('2 Days Ago');
    const summary = summarizeClockTileUsage([{ display_options: { ...options, usage } }, { display_options: {} }]);
    expect(summary.loads).toBe(1);
    expect(summary.tiles[0]).toMatchObject({ id: 'next_level', loads: 1, presets: 2 });
    expect(summary.tiles.find(t => t.id === 'rebuys')).toMatchObject({ presets: 1, loads: 1 });
  });

  it('records a screen load for the room preset only, and a save on every content write', async () => {
    seed();
    const headers = await as('floor');
    let res = await call(usageRoute, { method: 'POST', headers, body: { preset_id: P2 } });
    expect(res.statusCode).toBe(200);
    res = await call(usageRoute, { method: 'POST', headers, body: { preset_id: P2 } });
    expect(res.body.data.loads).toBe(2);
    expect(row(P2).display_options.usage.tiles.chip_leaders).toBe(2);
    expect(row(P2).updated_at).toBe('2026-12-13T09:00:00.000Z');
    expect((await call(usageRoute, { method: 'POST', headers, body: { preset_id: OTHER } })).statusCode).toBe(404);
    expect((await call(usageRoute, { method: 'POST', headers, body: { preset_id: 'nope' } })).statusCode).toBe(400);
    expect(row(OTHER).display_options.usage).toBeUndefined();
    // A locked preset is still counted when a screen loads it.
    expect((await call(usageRoute, { method: 'POST', headers, body: { preset_id: P1 } })).statusCode).toBe(200);
    expect(isClockPresetLocked(row(P1))).toBe(true);
    await call(presets, { method: 'PUT', headers, query: { id: P2 }, body: { name: 'Saved Again' } });
    expect(row(P2).display_options.usage).toMatchObject({ saves: 1, loads: 2 });
    // Choosing a default is not a content save.
    await call(presets, { method: 'PUT', headers, query: { id: P1 }, body: { is_default: true } });
    expect(readClockPresetUsage(row(P1)).saves).toBe(0);
  });

  it('shows the tile summary to the owner only, scoped to the room', async () => {
    seed();
    await call(usageRoute, { method: 'POST', headers: await as('floor'), body: { preset_id: P2 } });
    for (const role of ['manager', 'floor', 'dealer']) {
      expect((await call(usageRoute, { method: 'GET', headers: await as(role) })).statusCode, role).toBe(403);
    }
    const res = await call(usageRoute, { method: 'GET', headers: await as('owner') });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.presets).toBe(2);
    expect(res.body.data.loads).toBe(1);
    expect(res.body.data.preset_usage.map(p => p.name)).toEqual(['Open', 'Friday']);
    expect(JSON.stringify(res.body.data)).not.toContain('Elsewhere');
  });
});
