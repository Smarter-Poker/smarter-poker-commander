/** A room opens through the recorded Open Day flow, never a settings save. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmde } from './helpers/cmdeHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {}, default: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), logAudit: vi.fn(async () => null), AuditActions: {} }));
vi.mock('../../src/lib/commander/staffAudit', () => ({ recordStaffAction: vi.fn(async () => null) }));

import settings from '../../pages/api/settings.js';
import adminSettings from '../../pages/api/admin/venues/[id]/settings.js';
import presets from '../../pages/api/room-presets.js';
import closeDay from '../../pages/api/close-day.js';

const OWNER = staffRow('owner-room-authority', 12, 'owner');
const OTHER = staffRow('owner-other-room', 99, 'owner');
const NOW = '2026-12-10T16:00:00.000Z';
const OPENING = { opened_at: '2026-12-10T15:00:00.000Z', business_date: '2026-12-10', opening_bank: 1250, opened_by: OWNER.id };
let db;
const stored = () => db.tables.commander_venue_settings.find((row) => String(row.venue_id) === '12');
const write = async (handler, body, query = {}, method = 'POST', staff = OWNER) => call(handler, { method, body, query, headers: await staffHeader(staff) });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('No external HTTP in room opening fixture'); }));
  db = resetCmde({
    commander_staff: [OWNER, OTHER],
    commander_venue_settings: [{ venue_id: 12, room_open: false, desk_customization: { tc_config: { vault_state: { cash: 5000 } } } }],
    commander_room_presets: [{ id: 'preset-a', venue_id: 12, name: 'Fixture Preset', tables: { tables: [{ count: 1, game_type: 'nlh' }], tournaments: [], promotions: [] } }],
  });
});

afterEach(() => { expect(globalThis.fetch).not.toHaveBeenCalled(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('settings do not own room opening', () => {
  for (const [name, handler, method, query] of [
    ['staff', settings, 'PUT', {}], ['admin', adminSettings, 'PATCH', { id: '12' }],
  ]) {
    it(`${name} settings refuse opening before any settings or desk write`, async () => {
      const res = await write(handler, { room_open: true, desk_customization: { accent: '#FFFFFF' } }, query, method);
      expect(res.statusCode).toBe(409);
      expect(res.body.error.code).toBe('OPEN_DAY_REQUIRED');
      expect(stored().room_open).toBe(false);
      expect(db.writes).toHaveLength(0);
    });

    it(`${name} settings accept an unchanged open flag without writing it back`, async () => {
      stored().room_open = true;
      const res = await write(handler, { room_open: true, max_waitlist_size: 60 }, query, method);
      expect(res.statusCode).toBe(200);
      expect(stored().max_waitlist_size).toBe(60);
      expect(db.writes.filter((w) => w.table === 'commander_venue_settings').every((w) => !Object.hasOwn(w.payload, 'room_open'))).toBe(true);
    });

    it(`${name} settings preserve the existing explicit close action`, async () => {
      stored().room_open = true;
      const res = await write(handler, { room_open: false }, query, method);
      expect(res.statusCode).toBe(200);
      expect(stored().room_open).toBe(false);
    });
  }
});

describe('presets and reopen require the canonical opening', () => {
  it.each([false, true])('preset cannot bypass Open Day when flag is %s and record is absent', async (roomOpen) => {
    stored().room_open = roomOpen;
    const res = await write(presets, {}, { id: 'preset-a', action: 'apply' });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('OPEN_DAY_REQUIRED');
    expect(db.writes).toHaveLength(0);
  });

  it('a preset applies to an already recorded open room without replaying its flag', async () => {
    stored().room_open = true;
    stored().desk_customization.tc_config.last_open_day = structuredClone(OPENING);
    const res = await write(presets, {}, { id: 'preset-a', action: 'apply' });
    expect(res.statusCode).toBe(200);
    expect(stored().desk_customization.tc_config.last_open_day).toEqual(OPENING);
    expect(db.writes.some((w) => w.table === 'commander_venue_settings')).toBe(false);
  });

  it.each([
    null,
    { ...OPENING, opened_at: '2026-02-30T15:00:00Z' },
    { ...OPENING, opened_at: '2026-12-10T15:00:00' },
    { ...OPENING, opened_at: '2026-12-11T15:00:00Z' },
    { ...OPENING, business_date: '2026-02-30' },
    { ...OPENING, opening_bank: null },
    { ...OPENING, opening_bank: -1 },
  ])('owner reopen cannot invent missing or invalid opening data: %j', async (record) => {
    stored().desk_customization.tc_config.last_open_day = record;
    const res = await write(closeDay, { action: 'reopen_day', venue_id: 12 });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('OPEN_DAY_REQUIRED');
    expect(stored().room_open).toBe(false);
    expect(db.writes).toHaveLength(0);
  });

  it('owner reopen preserves the genuine opening and its bank', async () => {
    stored().desk_customization.tc_config.last_open_day = structuredClone(OPENING);
    const res = await write(closeDay, { action: 'reopen_day', venue_id: 12 });
    expect(res.statusCode).toBe(200);
    expect(stored().room_open).toBe(true);
    expect(stored().desk_customization.tc_config.last_open_day).toEqual(OPENING);
  });

  it('a different venue owner still cannot reopen this room', async () => {
    const res = await write(closeDay, { action: 'reopen_day', venue_id: 12 }, {}, 'POST', OTHER);
    expect(res.statusCode).toBe(403);
    expect(db.writes).toHaveLength(0);
  });
});
