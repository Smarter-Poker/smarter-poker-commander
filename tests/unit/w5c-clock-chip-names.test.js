/**
 * Security wave 5 (2026-12-09): GET /api/tournaments/[id]/clock?include=chips
 * is public (the room TV, the stream overlay and the World Hub clock page read
 * it), and it handed every caller each entrant's full name with table, seat and
 * stack. The entries list and the chip history give a stranger the "First L."
 * alias; the clock now does the same. Full names stay for the room's own staff
 * session or paired floor device.
 * Real handler, real auth.js and deviceCredential.js, in-memory database.
 * Pre-fix run: W5C_CLOCK=<path to the origin/main copy> npx vitest run <this file>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({ fetchVenueTimeZone: async () => 'America/Chicago' }));

const { signDeviceCredential } = await import('../../src/lib/commander/deviceCredential');
const { default: clock } = await import(process.env.W5C_CLOCK || '../../pages/api/tournaments/[id]/clock.js');

const TD_A = staffRow('td-a', 12, 'manager');
const TD_B = staffRow('td-b', 34, 'manager');
const device = (venue_id, table_number) => ({ 'x-device-credential': signDeviceCredential({ kind: 'tablet', venue_id, table_number, version: 0 }) });

beforeEach(() => {
  harness.reset({
    commander_staff: [TD_A, TD_B],
    commander_venue_settings: [],
    commander_tournaments: [{
      id: 't-1', venue_id: 12, name: 'Friday Deepstack', status: 'registering', current_level: 0,
      current_entries: 2, players_remaining: 2, blind_structure: [{ small_blind: 100, big_blind: 200, duration: 20 }],
      settings: {}, updated_at: '2026-12-09T01:00:00Z',
    }],
    commander_tournament_entries: [
      { id: 'e-1', tournament_id: 't-1', player_name: 'Patricia Longname', status: 'seated', table_number: 1, seat_number: 4, current_chips: 52000, rebuy_count: 0, addon_taken: false },
      { id: 'e-2', tournament_id: 't-1', player_name: 'Robert Quinn', status: 'active', table_number: 2, seat_number: 7, current_chips: 31000, rebuy_count: 0, addon_taken: false },
    ],
  });
});

const names = (res) => (res.body?.data?.chips?.players || []).map((p) => p.player_name);
const get = (headers = {}) => call(clock, { method: 'GET', query: { id: 't-1', include: 'chips,payouts' }, headers });

describe('GET /api/tournaments/[id]/clock?include=chips', () => {
  it('restricted: an anonymous caller gets aliases, never full names', async () => {
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(names(res)).toEqual(['Patricia L.', 'Robert Q.']);
    expect(JSON.stringify(res.body)).not.toContain('Longname');
    // The public board keeps what a public board needs.
    expect(res.body.data.chips.players[0]).toMatchObject({ table_number: 1, seat_number: 4, chips: 52000 });
  });

  it('publishes counts without exposing the draw history or prize inventory on the clock', async () => {
    const event = harness.db.tables.commander_tournaments[0];
    event.tournament_type = 'mystery_bounty';
    const tiers = [{ amount: 250, total_count: 4, drawn_count: 1, label: 'Private tier' }];
    const draws = [{ winner_name: 'Patricia Longname', drawn_by: 'private-staff', winner_entry_id: 'private-id' }];
    for (const settings of [{ mystery_bounty: { tiers, draws } },
      { mystery_bounty_envelopes: tiers, mystery_bounty_draws: draws }]) {
      event.settings = settings;
      const res = await get();
      expect(res.statusCode).toBe(200);
      expect(res.body.data.meta.mystery_bounty_summary).toEqual({
        total_envelopes: 4, drawn_envelopes: 1, remaining_envelopes: 3
      });
      expect(res.body.data.wave3_telemetry.mystery_vault).toEqual(res.body.data.meta.mystery_bounty_summary);
      expect(JSON.stringify(res.body)).not.toMatch(/Longname|private-staff|private-id|Private tier|topRemainingBounty|livePullEv/);
    }
  });

  it('restricts operational telemetry to staff of the event venue', async () => {
    harness.db.tables.commander_tournaments[0].settings = {
      break_readiness_checks:{first:'private-check'}, global_time_bank_grants:[{granted_by:'private-staff'}]
    };
    for (const headers of [{},await staffHeader(TD_B),device(12,1),await staffHeader(TD_A)]) {
      const r = await call(clock,{method:'GET',query:{id:'t-1',include:'telemetry'},headers});
      const info = r.body.data.wave3_telemetry;
      if (headers['x-staff-session'] && headers['x-staff-session'].includes(TD_A.id)) {
        expect(info.fleet_shot_clock.time_bank_grants).toEqual([{granted_by:'private-staff'}]);
      } else {
        expect(info.exception_radar).toBeNull();
        expect(JSON.stringify(info)).not.toMatch(/private-check|private-staff/);
      }
    }
  });

  it('shows only a recent committed chest amount and ignores a forged legacy reveal', async () => {
    const event = harness.db.tables.commander_tournaments[0];
    event.tournament_type = 'mystery_bounty';
    const draw = {chest:2, amount_usd:70, drawn_at:new Date(Date.now()-3000).toISOString(), winner_name:'Private Winner', drawn_by:'Private Staff'};
    event.settings = {mystery_bounty:{draws:[draw]},latest_mystery_reveal:{...draw,amount:9999,revealed_at:draw.drawn_at}};
    const res = await get();
    expect(res.body.data.meta.mystery_bounty_reveal).toEqual({amount:70,expires_at:new Date(Date.parse(draw.drawn_at)+12000).toISOString()});
    expect(JSON.stringify(res.body)).not.toMatch(/Private Winner|Private Staff|"amount":9999/);
    draw.drawn_at = new Date(Date.now()-14000).toISOString();
    const expired = await get();
    expect(expired.body.data.meta.mystery_bounty_reveal).toBeNull();
  });

  it('restricted: staff of another room get aliases', async () => {
    const res = await get(await staffHeader(TD_B));
    expect(res.statusCode).toBe(200);
    expect(names(res)).toEqual(['Patricia L.', 'Robert Q.']);
  });

  it('restricted: a device paired to another room, or a forged credential, gets aliases', async () => {
    expect(names(await get(device(34, 1)))).toEqual(['Patricia L.', 'Robert Q.']);
    expect(names(await get({ 'x-device-credential': 'abc.def' }))).toEqual(['Patricia L.', 'Robert Q.']);
  });

  it('legitimate: the room\'s own staff session sees full names', async () => {
    const res = await get(await staffHeader(TD_A));
    expect(res.statusCode).toBe(200);
    expect(names(res)).toEqual(['Patricia Longname', 'Robert Quinn']);
  });

  it('legitimate: a tablet paired to the room sees full names', async () => {
    const res = await get(device(12, 1));
    expect(names(res)).toEqual(['Patricia Longname', 'Robert Quinn']);
  });

  it('legitimate: without include=chips nothing changes and the clock still answers', async () => {
    const res = await call(clock, { method: 'GET', query: { id: 't-1' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.chips).toBeUndefined();
    expect(res.body.data.currentBlind).toMatchObject({ smallBlind: 100, bigBlind: 200 });
  });
});
