/**
 * Clock Builder Phase 1: the tile registry, the saved layout and its two
 * validators (clock-presets API on write, every reader on read), the values
 * tiles read from the feed. The board and its fallback: clockLayoutBoard.test.js.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import {
  CLOCK_TILES, CLOCK_TILE_CATEGORIES, CLOCK_TILE_PENDING, CLOCK_ZONES, DEFAULT_CLOCK_LAYOUT,
  applyClockLayout, applyClockLayoutFlag, buildClockFacts, clockSampleFacts, clockTile,
  effectiveClockLayout, factoryClockLayout, normalizeClockDisplayOptions, normalizeClockLayout, normalizeClockPreset,
} from '../../src/lib/commander/clockLayout';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: presets } = await import('../../pages/api/clock-presets');
const { default: clock } = await import('../../pages/api/tournaments/[id]/clock');

const zones = (over = {}) => ({ left: [], center: [], right: [], bottom: [], ...over });
const select = (id, facts) => clockTile(id).select(facts);

describe('tile registry', () => {
  it('describes every tile once with a Title Case label, a known category, legal zones, a selector and a sample', () => {
    const zoneIds = CLOCK_ZONES.map(zone => zone.id);
    expect(new Set(CLOCK_TILES.map(tile => tile.id)).size).toBe(CLOCK_TILES.length);
    expect(new Set(CLOCK_TILES.map(tile => tile.label)).size).toBe(CLOCK_TILES.length);
    for (const tile of CLOCK_TILES) {
      expect(tile.id, tile.id).toMatch(/^[a-z][a-z_]*$/);
      expect(tile.label, tile.id).toMatch(/^[A-Z][A-Za-z]*([ -][A-Z][A-Za-z]*)*$/);
      expect(CLOCK_TILE_CATEGORIES, tile.id).toContain(tile.category);
      expect(tile.zones.length, tile.id).toBeGreaterThan(0);
      for (const zone of tile.zones) expect(zoneIds, tile.id).toContain(zone);
      expect(typeof tile.select, tile.id).toBe('function');
      expect(typeof tile.sample, tile.id).toBe('object');
    }
    for (const category of CLOCK_TILE_CATEGORIES) expect(CLOCK_TILES.some(tile => tile.category === category), category).toBe(true);
  });

  it('gives every tile a sample value, so the editor preview never shows an empty tile', () => {
    const sample = clockSampleFacts();
    for (const tile of CLOCK_TILES) {
      const value = tile.select(sample);
      expect(value === null || value === undefined, tile.id).toBe(false);
      expect(value, tile.id).not.toBe(CLOCK_TILE_PENDING);
    }
  });

  it('hides every added tile when the feed sent nothing, and never invents a number', () => {
    const empty = buildClockFacts({});
    const always = ['next_break', 'prize_pool', 'payouts', 'chip_leaders'];
    for (const tile of CLOCK_TILES) {
      if (always.includes(tile.id)) continue;
      const value = tile.select(empty);
      expect(value === null || value === undefined, `${tile.id} -> ${value}`).toBe(true);
    }
    expect(select('next_break', empty)).toBe('--:--');
  });

  it('keeps the default layout inside the registry and its caps', () => {
    for (const zone of CLOCK_ZONES) {
      const ids = DEFAULT_CLOCK_LAYOUT.zones[zone.id];
      expect(ids.length).toBeLessThanOrEqual(zone.max);
      for (const id of ids) expect(clockTile(id).zones, id).toContain(zone.id);
    }
    expect(normalizeClockLayout(DEFAULT_CLOCK_LAYOUT)).toBeNull();
  });
});

describe('layout normalization', () => {
  it('treats a missing or malformed layout as the default board', () => {
    for (const bad of [undefined, null, '', 'left', 7, [], {}, { zones: null }, { zones: [] }, { zones: { left: [] } },
      { zones: zones({ right: 'payouts' }) }, { zones: zones({ bottom: null }) }]) {
      expect(normalizeClockLayout(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('drops unknown ids, duplicates and tiles placed where they do not belong, and enforces each cap', () => {
    const layout = normalizeClockLayout({ version: 99, extra: 'x', zones: {
      left: ['rebuys', 'not_a_tile', 'rebuys', 42, null, { id: 'buy_in' }, 'chip_leaders', 'next_level', 'buy_in'],
      center: ['next_level', 'payouts', 'chip_denominations', 'next_level'],
      right: ['rebuys', 'payouts', 'buy_in', 'guarantee', 'overlay', 'bounty', 'first_place', 'places_paid', 'next_payout'],
      bottom: ['chip_leaders', 'chip_leaders', 'total_entries'],
    } });
    expect(layout).toEqual({ version: 1, zones: {
      left: ['rebuys', 'buy_in'],
      center: ['next_level', 'chip_denominations'],
      right: ['payouts', 'guarantee', 'overlay', 'bounty', 'first_place', 'places_paid'],
      bottom: ['chip_leaders'],
    } });
    const seen = CLOCK_ZONES.flatMap(zone => layout.zones[zone.id]);
    expect(new Set(seen).size).toBe(seen.length);
    for (const zone of CLOCK_ZONES) expect(layout.zones[zone.id].length).toBeLessThanOrEqual(zone.max);
  });

  it('readers validate the layout and keep the colour normalisation they already had', () => {
    const preset = normalizeClockPreset({ id: 'p', theme: { accent: '#800080' }, display_options: {
      show_payouts: true, chip_denominations: [{ value: 25, color: '#FFD700' }],
      layout: { zones: zones({ left: ['game_type', 'bogus'] }) } } });
    expect(preset.display_options.layout).toEqual({ version: 1, zones: zones({ left: ['game_type'] }) });
    expect(preset.theme.accent).not.toBe('#800080');
    expect(preset.display_options.chip_denominations[0].color).not.toBe('#FFD700');
    expect(normalizeClockPreset({ id: 'p', display_options: { show_payouts: false, layout: 'broken' } }).display_options).toEqual({ show_payouts: false });
    expect(normalizeClockPreset({ id: 'p', display_options: { layout: DEFAULT_CLOCK_LAYOUT } }).display_options).toEqual({});
    expect(normalizeClockDisplayOptions({ show_icm: true })).toEqual({ show_icm: true });
    expect(normalizeClockPreset(null)).toBeNull();
  });
});

describe('editing rules', () => {
  it('shows the saved switches as the starting layout and stores a switch-only change without a layout', () => {
    expect(effectiveClockLayout({}).zones).toEqual(factoryClockLayout().zones);
    expect(effectiveClockLayout({ show_prize_pool: false, show_chip_colors: true }).zones)
      .toMatchObject({ right: ['payouts', 'next_break'], center: ['next_level', 'chip_denominations'] });
    const noPrize = factoryClockLayout();
    noPrize.zones.right = ['payouts', 'next_break'];
    expect(applyClockLayout({ sound_pack: 'bell' }, noPrize)).toEqual({ sound_pack: 'bell',
      show_prize_pool: false, show_payouts: true, show_next_round: true, show_chip_colors: false });
  });

  it('stores a custom layout, keeps its switches in step and resets to the out-of-box board', () => {
    const edited = factoryClockLayout();
    edited.zones.left = ['players_remaining', 'total_entries', 'rebuys'];
    edited.zones.right = ['first_place', 'next_break'];
    const saved = applyClockLayout({ show_payouts: true, layout: 'stale' }, edited);
    expect(saved.layout.zones).toEqual(edited.zones);
    expect(saved).toMatchObject({ show_payouts: false, show_prize_pool: false, show_next_round: true, show_chip_colors: false });
    expect(effectiveClockLayout(saved).zones).toEqual(edited.zones);
    const reset = applyClockLayout(saved, factoryClockLayout());
    expect(reset).not.toHaveProperty('layout');
    expect(reset).toMatchObject({ show_payouts: true, show_prize_pool: true, show_next_round: true, show_chip_colors: false });
    expect(applyClockLayout(saved, { zones: 'broken' })).not.toHaveProperty('layout');
  });

  it('turning a Display Options switch back on returns its tile to a custom layout', () => {
    const custom = { show_payouts: false, layout: { version: 1, zones: zones({ left: ['rebuys'], right: ['next_break'] }) } };
    const on = applyClockLayoutFlag(custom, 'show_payouts', true);
    expect(on.show_payouts).toBe(true);
    expect(on.layout.zones.right).toEqual(['next_break', 'payouts']);
    expect(applyClockLayoutFlag(on, 'show_payouts', false)).toMatchObject({ show_payouts: false, layout: on.layout });
    expect(applyClockLayoutFlag({ show_icm: false }, 'show_icm', true)).toEqual({ show_icm: true });
    const full = { layout: { version: 1, zones: zones({ right: ['buy_in', 'guarantee', 'overlay', 'bounty', 'first_place', 'places_paid'] }) } };
    expect(applyClockLayoutFlag(full, 'show_prize_pool', true).show_prize_pool).toBe(false);
  });
});

describe('tile values come from the feed', () => {
  const blindStructure = [
    { small_blind: 100, big_blind: 200, duration: 20 },
    { small_blind: 200, big_blind: 400, duration: 20 },
    { is_break: true, duration: 10, color_up: 25 },
    { small_blind: 300, big_blind: 600, duration: 20 },
    { small_blind: 400, big_blind: 800, duration: 20 },
  ];
  const payouts = [{ place: 1, amount: 500 }, { place: 2, amount: 300 }, { place: 3, amount: 200 }];
  const live = (over = {}) => buildClockFacts({
    tournament: { status: 'running', starting_chips: 15000, allows_rebuys: true, allows_addon: false, buyin_amount: 100, buyin_fee: 20,
      guaranteed_pool: 5000, bounty_amount: 25, late_registration_levels: 2, actual_start: '2026-12-13T18:00:00Z' },
    stats: { players_eliminated: 6, total_rebuys: 4, total_addons: 9, tables_active: 2, overlay_amount: 1200, bounty_pool: 400, late_reg_open: true },
    blindStructure, levelIndex: 0, levelNumber: 1, levelSeconds: 600, nowMs: Date.parse('2026-12-13T19:01:05Z'),
    payouts, playersRemaining: 10, bigBlind: 200, gameType: "Pot Limit Omaha", started: true, ...over });

  it('formats real values and derives only arithmetic from them', () => {
    const facts = { ...live(), averageStack: 30000, totalEntries: 16, playersRemaining: 10, totalChips: 300000 };
    expect(select('average_big_blinds', facts)).toBe('150');
    expect(select('average_big_blinds', { averageStack: 2500, bigBlind: 200 })).toBe('12.5');
    expect(select('starting_stack', facts)).toBe('15,000');
    expect(select('players_eliminated', facts)).toBe('6');
    expect(select('rebuys', facts)).toBe('4');
    expect(select('add_ons', facts)).toBeNull();
    expect(select('tables_remaining', facts)).toBe('2');
    expect(select('places_paid', facts)).toBe('3');
    expect(select('players_to_money', facts)).toBe('7');
    expect(select('first_place', facts)).toBe('$500');
    expect(select('next_payout', facts)).toBe(CLOCK_TILE_PENDING);
    expect(select('buy_in', facts)).toBe('$100 + $20');
    expect(select('guarantee', facts)).toBe('$5,000');
    expect(select('overlay', facts)).toBe('$1,200');
    expect(select('bounty', facts)).toBe('$25');
    expect(select('bounty_pool', facts)).toBe('$400');
    expect(select('game_type', facts)).toBe('Pot Limit Omaha');
    expect(select('elapsed_time', facts)).toBe('1:01:05');
    expect(select('current_time', facts)).toMatch(/^\d{1,2}:\d{2} [AP]M$/);
    expect(select('upcoming_levels', facts)).toEqual([
      { label: 'Level 2', value: '200 / 400' }, { label: 'Break', value: '10 Min' }, { label: 'Level 3', value: '300 / 600' }]);
    // 10:00 left in level 1, then all of level 2, reaches the color-up break and the end of late registration.
    expect(select('time_to_color_up', facts)).toBe('30:00');
    expect(select('late_registration', facts)).toBe('30:00');
  });

  it('reports the money bubble, the next payout and a closed registration from the same real inputs', () => {
    const inMoney = { ...live({ playersRemaining: 2, levelIndex: 3, levelNumber: 3, stats: { late_reg_open: false } }), playersRemaining: 2 };
    expect(select('players_to_money', inMoney)).toBe('In The Money');
    expect(select('next_payout', inMoney)).toBe('$300');
    expect(select('late_registration', inMoney)).toBe('Closed');
    expect(select('time_to_color_up', inMoney)).toBeNull();
    expect(select('upcoming_levels', inMoney)).toEqual([{ label: 'Level 4', value: '400 / 800' }]);
    const beforeStart = live({ started: false, stats: {}, levelSeconds: 1200, tournament: { status: 'registration', late_registration_levels: 2 } });
    expect(select('late_registration', beforeStart)).toBe('Through Level 2');
    expect(select('elapsed_time', beforeStart)).toBe('--:--');
    expect(select('overlay', beforeStart)).toBeNull();
    expect(select('bounty_pool', beforeStart)).toBeNull();
  });
});

describe('clock-presets API validates the layout on every write', () => {
  const manager = staffRow('manager', 12, 'manager');
  beforeEach(() => harness.reset({ commander_staff: [manager],
    commander_clock_presets: [{ id: 'saved', venue_id: 12, name: 'Friday', theme: {}, display_options: { show_payouts: true }, is_default: false }],
    commander_tournaments: [{ id: 'a0000000-0000-4000-8000-000000000001', venue_id: 12, name: 'Nightly', status: 'scheduled', settings: { clock_preset_id: 'saved' } }] }));
  const dirty = { zones: { left: ['rebuys', 'rebuys', 'nope', 'chip_leaders'], center: ['next_level'], right: ['payouts', 'buy_in'], bottom: [] } };
  const cleaned = { version: 1, zones: { left: ['rebuys'], center: ['next_level'], right: ['payouts', 'buy_in'], bottom: [] } };

  it('stores a cleaned layout on PUT and POST, and no layout when it is malformed or the default', async () => {
    const headers = await staffHeader(manager);
    const put = body => call(presets, { method: 'PUT', headers, query: { id: 'saved' }, body });
    let res = await put({ display_options: { show_payouts: true, layout: dirty } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.display_options.layout).toEqual(cleaned);
    expect(harness.db.tables.commander_clock_presets[0].display_options.layout).toEqual(cleaned);
    res = await put({ display_options: { show_payouts: true, layout: { zones: 'nope' } } });
    // Usage counts (clockPresetSharing.js) ride along as a server-owned key.
    const content = () => { const { usage: _usage, ...rest } = harness.db.tables.commander_clock_presets[0].display_options; return rest; };
    expect(content()).toEqual({ show_payouts: true });
    res = await put({ display_options: { layout: DEFAULT_CLOCK_LAYOUT } });
    expect(content()).toEqual({});
    res = await call(presets, { method: 'POST', headers, body: { name: 'Built', display_options: { layout: dirty } } });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.display_options.layout).toEqual(cleaned);
  });

  it('publishes only the validated layout and room totals on the public clock feed', async () => {
    harness.db.tables.commander_clock_presets[0].display_options = { show_payouts: true, private: 'omit', layout: dirty };
    harness.db.tables.commander_tournament_entries = [
      { id: 'e1', tournament_id: 'a0000000-0000-4000-8000-000000000001', status: 'active', table_number: 3, rebuy_count: 2, addon_taken: true },
      { id: 'e2', tournament_id: 'a0000000-0000-4000-8000-000000000001', status: 'eliminated', table_number: 3, rebuy_count: 1, addon_taken: false },
    ];
    const res = await call(clock, { query: { id: 'a0000000-0000-4000-8000-000000000001', include: 'preset,payouts' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.preset.display_options).toEqual({ show_payouts: true, layout: cleaned });
    expect(res.body.data.payouts).toMatchObject({ total_rebuys: 3, total_addons: 1, players_eliminated: 1, tables_active: 1 });
    harness.db.tables.commander_clock_presets[0].display_options.layout = 'broken';
    expect((await call(clock, { query: { id: 'a0000000-0000-4000-8000-000000000001', include: 'preset' } })).body.data.preset.display_options).toEqual({ show_payouts: true });
  });

  it('the live TV, both editors and the API all read presets through the layout-aware normalisers', () => {
    const read = file => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    for (const file of ['pages/commander/clock-setup.js', 'pages/commander/tournaments/[id]/clock-display.js']) {
      expect(read(file), file).toMatch(/import \{[^}]*\bnormalizeClockPreset\b[^}]*\} from '[./]+\/src\/lib\/commander\/clockLayout'/);
    }
    expect(read('pages/api/clock-presets.js')).toMatch(/import \{ normalizeClockDisplayOptions \} from '\.\.\/\.\.\/src\/lib\/commander\/clockLayout'/);
    expect(read('pages/commander/tournaments/[id]/clock-display.js')).toContain('layout={displayOpts.layout} facts={clockFacts}');
  });
});
