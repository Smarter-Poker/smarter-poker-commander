/**
 * Per-room on/off switches for the Wave 3 tournament tools (2026-12-14):
 * the registry, the switches API, and the server refusing a switched-off tool.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import { installDeskPatch } from './helpers/cmdRpcHarness';
import {
  TOURNAMENT_TOOLS, TOURNAMENT_TOOL_KEYS, isToolOn, normalizeToolSwitches,
} from '../../src/lib/commander/tournamentToolSwitches';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: switchesApi } = await import('../../pages/api/tournaments/tool-switches');
const { default: clock } = await import('../../pages/api/tournaments/[id]/clock');
const { default: tournamentById } = await import('../../pages/api/tournaments/[id].js');

const MANAGER = staffRow('st-mgr', 7, 'manager');
const FLOOR = staffRow('st-floor', 7, 'floor');
const OTHER_MANAGER = staffRow('st-mgr-8', 8, 'manager');
const T_ID = '33333333-3333-4333-8333-333333333333';

function seed(tools) {
  const db = harness.reset({
    commander_staff: [MANAGER, FLOOR, OTHER_MANAGER],
    poker_venues: [{ id: 7, timezone: 'America/Chicago' }],
    commander_venue_settings: [{ venue_id: 7, desk_customization: { tablet_ops: { a: 1 }, ...(tools ? { tournament_tools: tools } : {}) }, updated_at: '2026-12-14T00:00:00.000Z' }],
    commander_tournaments: [{
      id: T_ID, venue_id: 7, name: 'Main Event', status: 'running', current_level: 1,
      updated_at: '2026-12-14T01:00:00.000Z',
      blind_structure: [{ level: 1, small_blind: 100, big_blind: 200, duration: 20 }],
      settings: { clock_state: { isRunning: true } },
    }],
  });
  installDeskPatch(db);
  return db;
}

describe('tool registry', () => {
  it('has unique snake_case keys and Title Case labels', () => {
    expect(new Set(TOURNAMENT_TOOL_KEYS).size).toBe(TOURNAMENT_TOOLS.length);
    for (const t of TOURNAMENT_TOOLS) {
      expect(t.key).toMatch(/^[a-z][a-z_]*$/);
      expect(t.label).toMatch(/^[A-Z]/);
      expect(t.description.length).toBeGreaterThan(10);
    }
  });

  it('treats every tool as on unless it is explicitly false, and drops unknown keys', () => {
    expect(isToolOn({}, 'finish_eta')).toBe(true);
    expect(isToolOn(null, 'finish_eta')).toBe(true);
    expect(isToolOn({ finish_eta: false }, 'finish_eta')).toBe(false);
    expect(normalizeToolSwitches({ finish_eta: false, keep_apart: true, bogus: false, restart_gate: 'no' })).toEqual({ finish_eta: false });
  });
});

describe('GET/PUT /api/commander/tournaments/tool-switches', () => {
  beforeEach(() => seed());

  it('lists every tool as on for a room that never switched anything, except one that messages players', async () => {
    const res = await call(switchesApi, { method: 'GET', headers: await staffHeader(FLOOR) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.tools.filter((t) => !t.enabled).map((t) => t.key)).toEqual(['player_reminders']);
    expect(res.body.data.switches).toEqual({});
  });

  it('a tool that messages players is off until a manager turns it on', async () => {
    expect(isToolOn({}, 'player_reminders')).toBe(false);
    expect(isToolOn(null, 'player_reminders')).toBe(false);
    const on = await call(switchesApi, { method: 'PUT', headers: await staffHeader(MANAGER), body: { key: 'player_reminders', enabled: true } });
    expect(on.statusCode).toBe(200);
    expect(harness.db.tables.commander_venue_settings[0].desk_customization.tournament_tools).toEqual({ player_reminders: true });
    const off = await call(switchesApi, { method: 'PUT', headers: await staffHeader(MANAGER), body: { key: 'player_reminders', enabled: false } });
    expect(off.body.data.tools.find((t) => t.key === 'player_reminders').enabled).toBe(false);
  });

  it('lets a manager switch one tool off and back on without touching other room settings', async () => {
    const off = await call(switchesApi, { method: 'PUT', headers: await staffHeader(MANAGER), body: { key: 'restart_gate', enabled: false } });
    expect(off.statusCode, JSON.stringify(off.body)).toBe(200);
    let desk = harness.db.tables.commander_venue_settings[0].desk_customization;
    expect(desk.tournament_tools).toEqual({ restart_gate: false });
    expect(desk.tablet_ops).toEqual({ a: 1 });
    expect(off.body.data.tools.find((t) => t.key === 'restart_gate').enabled).toBe(false);

    const on = await call(switchesApi, { method: 'PUT', headers: await staffHeader(MANAGER), body: { key: 'restart_gate', enabled: true } });
    expect(on.statusCode).toBe(200);
    desk = harness.db.tables.commander_venue_settings[0].desk_customization;
    expect(desk.tournament_tools).toEqual({});
    expect(desk.tablet_ops).toEqual({ a: 1 });
  });

  it('refuses floor staff, unknown tools and bad values, and keeps rooms apart', async () => {
    const floor = await call(switchesApi, { method: 'PUT', headers: await staffHeader(FLOOR), body: { key: 'restart_gate', enabled: false } });
    expect(floor.statusCode).toBe(403);
    const bogus = await call(switchesApi, { method: 'PUT', headers: await staffHeader(MANAGER), body: { key: 'bogus', enabled: false } });
    expect(bogus.statusCode).toBe(400);
    const bad = await call(switchesApi, { method: 'PUT', headers: await staffHeader(MANAGER), body: { key: 'restart_gate', enabled: 'off' } });
    expect(bad.statusCode).toBe(400);
    const other = await call(switchesApi, { method: 'PUT', headers: await staffHeader(OTHER_MANAGER), body: { key: 'finish_eta', enabled: false } });
    expect(other.statusCode).toBe(200);
    expect(harness.db.tables.commander_venue_settings.find((r) => r.venue_id === 7).desk_customization.tournament_tools).toBeUndefined();
    const anon = await call(switchesApi, { method: 'GET' });
    expect(anon.statusCode).toBe(401);
  });
});

describe('a switched-off tool is refused by the server and announced to screens', () => {
  it('refuses each clock action whose tool is off, and allows it again when on', async () => {
    seed({ restart_gate: false, shot_clock_fleet: false, floor_pa_deck: false, final_table_rollback: false });
    const cases = [
      [{ action: 'table_break_ready', table_number: 1 }, 'restart_gate'],
      [{ action: 'fleet_shot_clock_activate' }, 'shot_clock_fleet'],
      [{ action: 'fleet_time_bank_grant', count: 1 }, 'shot_clock_fleet'],
      [{ action: 'broadcast_preset_announcement', preset_id: 'shuffle_up' }, 'floor_pa_deck'],
      [{ action: 'apply_heads_up_halve' }, 'final_table_rollback'],
    ];
    for (const [body] of cases) {
      const res = await call(clock, { method: 'POST', query: { id: T_ID }, headers: await staffHeader(FLOOR), body });
      expect(res.statusCode, body.action).toBe(403);
      expect(res.body.error.code, body.action).toBe('TOOL_OFF');
    }
    expect(harness.db.tables.commander_tournaments[0].settings).toEqual({ clock_state: { isRunning: true } });

    seed();
    const ok = await call(clock, { method: 'POST', query: { id: T_ID }, headers: await staffHeader(FLOOR), body: { action: 'table_break_ready', table_number: 1, dealer_seated: true } });
    expect(ok.statusCode, JSON.stringify(ok.body)).toBe(200);
  });

  it('sends the room switches with the tournament so the TV clock and public page can hide tools', async () => {
    seed({ finish_eta: false });
    const res = await call(tournamentById, { method: 'GET', query: { id: T_ID } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.tool_switches).toEqual({ finish_eta: false });
  });

  it('gates every Wave 3 screen and the seating routes in source', () => {
    const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
    const expectations = {
      'pages/commander/td/[tournamentId]/clock.js': ['finish_eta', 'final_table_rollback', 'restart_gate', 'shot_clock_fleet', 'floor_pa_deck'],
      'pages/commander/td/[tournamentId]/tables.js': ['keep_apart'],
      'pages/commander/td/[tournamentId]/index.js': ['exception_radar'],
      'pages/commander/td/[tournamentId]/reports.js': ['exception_radar'],
      'pages/commander/td/[tournamentId]/register.js': ['late_reg_stack'],
      'pages/commander/td/[tournamentId]/color-up.js': ['color_up_raceoff'],
      'pages/commander/dealer/[tableNumber].js': ['color_up_raceoff'],
      'pages/commander/tournaments/index.js': ['finish_eta'],
      'pages/commander/tournaments/[id]/public.js': ['finish_eta', 'late_reg_stack'],
      'pages/commander/tournaments/[id]/clock-display.js': ['finish_eta'],
      'src/components/commander/streaming/TournamentOverlayFeedPanel.jsx': ['finish_eta'],
      'pages/api/tournaments/[id]/seat-draw.js': ['keep_apart'],
      'pages/api/tournaments/[id]/balance-suggest.js': ['keep_apart'],
    };
    for (const [file, keys] of Object.entries(expectations)) {
      const src = read(file);
      for (const key of keys) expect(src.includes(`'${key}'`), `${file} gates ${key}`).toBe(true);
    }
  });
});
