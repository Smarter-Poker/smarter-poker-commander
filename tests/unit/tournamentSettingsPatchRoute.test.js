import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));

const { default: handler } = await import('../../pages/api/tournaments/[id].js');

const TD = staffRow('st-td', 7, 'floor');
const DEALER = staffRow('st-dealer', 7, 'dealer');
const OTHER_TD = staffRow('st-td-2', 8, 'floor');
const T_ID = '11111111-1111-4111-8111-111111111111';

function seed() {
  return harness.reset({
    commander_staff: [TD, DEALER, OTHER_TD],
    commander_tournaments: [{
      id: T_ID, venue_id: 7, name: 'Main Event', status: 'running', max_entries: 200,
      updated_at: '2026-12-14T00:00:00.000Z',
      settings: { shot_clock_seconds: 30, clock_state: { level: 6, running: true } },
    }],
  });
}

describe('PUT /api/commander/tournaments/[id] settings_patch', () => {
  beforeEach(() => { seed(); });

  it('changes only the sent key and keeps every other setting and the live clock', async () => {
    const res = await call(handler, {
      method: 'PUT', query: { id: T_ID }, headers: await staffHeader(TD),
      body: { settings_patch: { keep_apart_groups: [['Ann Lee', 'Bo Lee']] } },
    });
    expect(res.statusCode).toBe(200);
    const row = harness.db.tables.commander_tournaments[0];
    expect(row.settings).toEqual({
      shot_clock_seconds: 30,
      clock_state: { level: 6, running: true },
      keep_apart_groups: [['Ann Lee', 'Bo Lee']],
    });
    expect(row.updated_at).not.toBe('2026-12-14T00:00:00.000Z');
  });

  it('stores the event theme independently of both the prize inventory and a stale editor', async () => {
    const row = harness.db.tables.commander_tournaments[0];
    row.tournament_type = 'mystery_bounty';
    row.settings.mystery_bounty = { tiers: [{ amount: 500, remaining_count: 2 }] };
    const current = () => harness.db.tables.commander_tournaments[0].settings;
    const original = { ...row.settings };
    const update = async (body) => call(handler, {
      method: 'PUT', query: { id: T_ID }, headers: await staffHeader(TD), body,
    });
    for (const id of ['emerald', 'platinum', 'ruby', 'arctic', 'noir', 'cobalt']) {
      const res = await update({ settings_patch: { mystery_chest_theme: id } });
      expect(res.statusCode).toBe(200);
      expect(current()).toEqual({ ...original, mystery_chest_theme: id });
    }
    expect((await update({ settings_patch: { mystery_chest_theme: '../rogue' } })).statusCode).toBe(400);
    expect((await update({ settings: { ...original, mystery_chest_theme: 'emerald' } })).statusCode).toBe(200);
    expect(current().mystery_chest_theme).toBe('cobalt');
    expect((await update({ settings: original })).statusCode).toBe(200);
    expect(current().mystery_chest_theme).toBe('cobalt');
  });

  it('refuses the clock state, mixed bodies, dealers and other rooms', async () => {
    const clock = await call(handler, { method: 'PUT', query: { id: T_ID }, headers: await staffHeader(TD), body: { settings_patch: { clock_state: {} } } });
    expect(clock.statusCode).toBe(400);
    const mixed = await call(handler, { method: 'PUT', query: { id: T_ID }, headers: await staffHeader(TD), body: { name: 'X', settings_patch: { a: 1 } } });
    expect(mixed.statusCode).toBe(400);
    const dealer = await call(handler, { method: 'PUT', query: { id: T_ID }, headers: await staffHeader(DEALER), body: { settings_patch: { a: 1 } } });
    expect(dealer.statusCode).toBe(403);
    const other = await call(handler, { method: 'PUT', query: { id: T_ID }, headers: await staffHeader(OTHER_TD), body: { settings_patch: { a: 1 } } });
    expect([403, 404]).toContain(other.statusCode);
    expect(harness.db.tables.commander_tournaments[0].settings).toEqual({ shot_clock_seconds: 30, clock_state: { level: 6, running: true } });
  });
});
