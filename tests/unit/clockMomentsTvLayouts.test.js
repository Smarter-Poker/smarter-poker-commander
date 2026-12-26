// @vitest-environment jsdom
/**
 * Clock moments, per-TV layouts, portrait screens and the blinds panel on a
 * break (2026-12-14). Pure rules plus the real clock feeds, device config route
 * and board, on the in-memory database.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import {
  CLOCK_MOMENT_KINDS, CLOCK_MOMENT_STALE_MS, CLOCK_MOMENT_TIMING, cleanClockMoments, clockMomentContent, clockMomentSettings,
  clockMomentSnapshot, createClockMomentLedger, detectClockMoments, pickClockMoments, setClockMoments, stepClockMoments,
} from '../../src/lib/commander/clockMoments';
import {
  applyClockPortraitView, clockPortraitView, cleanTvClockView, portraitClockLayout, resetClockPortrait, resolveTvClockScreen,
  storedClockPortrait, tvClockIsPortrait,
} from '../../src/lib/commander/clockTvView';
import { cleanClockPortraits, isClockGridLayout, normalizeClockPreset } from '../../src/lib/commander/clockLayout';
import { addClockScreen } from '../../src/lib/commander/clockScreens';
import { clockScreenKindLayout } from '../../src/lib/commander/clockScreens';
import { gridCellsOverlap } from '../../src/lib/commander/clockGrid';
import { sanitizeForeignClockPreset } from '../../src/lib/commander/clockPresetSharing';
import { clockBlindsText, clockBreakBlinds, clockShowsNextRoundLine } from '../../src/lib/commander/clockBreakBlinds';
import TournamentClockBoard from '../../src/components/commander/displays/TournamentClockBoard';
import ClockMomentLayer from '../../src/components/commander/displays/ClockMomentLayer';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { default: clockFeed } = await import('../../pages/api/tournaments/[id]/clock');
const { default: floorView } = await import('../../pages/api/tournaments/[id]/floor-view');
const { default: deviceConfig } = await import('../../pages/api/displays/[deviceId]/config');

const reading = (over = {}) => clockMomentSnapshot({
  levelIndex: 3, levelNumber: 4, blindsText: '200 / 400', playersRemaining: 40, placesPaid: 15, playersEliminated: 20, atMs: 1000, ...over,
});
const kinds = list => list.map(m => m.kind);
const memoryStorage = () => {
  const data = new Map();
  return { getItem: k => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), data };
};

describe('moment detection', () => {
  it('fires each moment once on its real change, never on the first reading', () => {
    expect(detectClockMoments(null, reading())).toEqual([]);
    expect(kinds(detectClockMoments(reading(), reading({ levelIndex: 4, levelNumber: 5, atMs: 2000 })))).toEqual(['level_up']);
    expect(kinds(detectClockMoments(reading(), reading({ levelIndex: 4, onBreak: true, breakMinutes: 15, atMs: 2000 })))).toEqual(['break_start']);
    // Leaving a break plays Break End (with the new level), not a second Level Up.
    const back = detectClockMoments(reading({ levelIndex: 4, onBreak: true }), reading({ levelIndex: 5, levelNumber: 5, atMs: 2000 }));
    expect(back).toEqual([expect.objectContaining({ kind: 'break_end', levelNumber: 5, blindsText: '200 / 400' })]);
    expect(kinds(detectClockMoments(reading({ playersRemaining: 17 }), reading({ playersRemaining: 17, handForHand: true, atMs: 2000 })))).toEqual(['bubble']);
    // One player from the money is the bubble too, even without hand for hand.
    expect(kinds(detectClockMoments(reading({ playersRemaining: 17, playersEliminated: 23 }), reading({ playersRemaining: 16, playersEliminated: 24, atMs: 2000 })))).toEqual(['bubble', 'knockout']);
    expect(kinds(detectClockMoments(reading({ playersRemaining: 16 }), reading({ playersRemaining: 15, atMs: 2000 })))).toEqual(['in_money', 'knockout']);
    expect(kinds(detectClockMoments(reading({ playersRemaining: 10 }), reading({ playersRemaining: 9, atMs: 2000 })))).toEqual(['final_table', 'knockout']);
    expect(kinds(detectClockMoments(reading({ playersRemaining: 30 }), reading({ playersRemaining: 30, finalTable: true, atMs: 2000 })))).toEqual(['final_table']);
  });

  it('counts knockouts, names one only from the feed, and never fires for late entries or before the start', () => {
    const one = detectClockMoments(reading({ playersRemaining: 40 }), reading({ playersRemaining: 39, playersEliminated: 21, lastEliminated: 'Sam R.', atMs: 2000 }));
    expect(one).toEqual([expect.objectContaining({ kind: 'knockout', key: 'ko:e21', count: 1, players: 39, name: 'Sam R.' })]);
    const two = detectClockMoments(reading({ playersRemaining: 40 }), reading({ playersRemaining: 38, playersEliminated: 22, lastEliminated: 'Sam R.', atMs: 2000 }));
    expect(two[0]).toMatchObject({ count: 2, name: null });
    expect(clockMomentContent(two[0]).title).toBe('2 Players Eliminated');
    expect(detectClockMoments(reading({ playersRemaining: 40 }), reading({ playersRemaining: 44, atMs: 2000 }))).toEqual([]);
    expect(detectClockMoments(reading({ started: false }), reading({ started: false, playersRemaining: 30, atMs: 2000 }))).toEqual([]);
  });

  it('ignores a pair of readings further apart than the stale limit (a long disconnect)', () => {
    expect(detectClockMoments(reading(), reading({ levelIndex: 4, atMs: 1000 + CLOCK_MOMENT_STALE_MS + 1 }))).toEqual([]);
    expect(detectClockMoments(reading(), reading({ levelIndex: 4, atMs: 1000 + CLOCK_MOMENT_STALE_MS }))).toHaveLength(1);
  });

  it('plays the bigger moment first, a knockout only alone, at most two, and only switched-on kinds', () => {
    const found = detectClockMoments(reading({ playersRemaining: 10 }), reading({ playersRemaining: 9, levelIndex: 4, atMs: 2000 }));
    expect(kinds(found)).toEqual(['final_table', 'level_up', 'knockout']);
    expect(kinds(pickClockMoments(found, clockMomentSettings({})))).toEqual(['final_table', 'level_up']);
    const off = clockMomentSettings({ moments: { off: ['final_table', 'level_up'] } });
    expect(kinds(pickClockMoments(found, off))).toEqual(['knockout']);
    expect(pickClockMoments(found, clockMomentSettings({ moments: { off: CLOCK_MOMENT_KINDS.map(k => k.id) } }))).toEqual([]);
  });
});

describe('de-duplication across reconnects and reloads', () => {
  it('a reconnect with the same facts, and a reload, never replay a moment', () => {
    const storage = memoryStorage();
    const settings = clockMomentSettings({});
    let ledger = createClockMomentLedger(storage, 'event-1');
    expect(stepClockMoments(ledger, null, reading(), settings)).toEqual([]);
    expect(kinds(stepClockMoments(ledger, reading(), reading({ levelIndex: 4, atMs: 2000 }), settings))).toEqual(['level_up']);
    // The same reading again (a poll, a reconnect): nothing.
    expect(stepClockMoments(ledger, reading({ levelIndex: 4, atMs: 2000 }), reading({ levelIndex: 4, atMs: 3000 }), settings)).toEqual([]);
    // A reconnect that re-reads the old level first and then the new one: the key is already shown.
    expect(stepClockMoments(ledger, reading({ atMs: 3500 }), reading({ levelIndex: 4, atMs: 4000 }), settings)).toEqual([]);
    // A reload: a new page, the same TV storage. The saved reading stands in for the first one.
    ledger = createClockMomentLedger(storage, 'event-1');
    expect(stepClockMoments(ledger, null, reading({ levelIndex: 4, atMs: 5000 }), settings)).toEqual([]);
    // A change that happened while the page was reloading plays once.
    expect(kinds(stepClockMoments(createClockMomentLedger(storage, 'event-1'), null, reading({ levelIndex: 5, atMs: 6000 }), settings))).toEqual(['level_up']);
    expect(stepClockMoments(createClockMomentLedger(storage, 'event-1'), null, reading({ levelIndex: 5, atMs: 7000 }), settings)).toEqual([]);
    // Another tournament has its own memory.
    expect(createClockMomentLedger(storage, 'event-2').lastSnapshot()).toBeNull();
  });

  it('a switched-off moment that happened is remembered, so switching it back on does not play it late', () => {
    const ledger = createClockMomentLedger(memoryStorage(), 'event-3');
    stepClockMoments(ledger, reading(), reading({ levelIndex: 4, atMs: 2000 }), clockMomentSettings({ moments: { off: ['level_up'] } }));
    expect(stepClockMoments(ledger, reading(), reading({ levelIndex: 4, atMs: 2500 }), clockMomentSettings({}))).toEqual([]);
  });

  it('survives unreadable or blocked storage', () => {
    const broken = { getItem: () => '{not json', setItem: () => { throw new Error('full'); } };
    const ledger = createClockMomentLedger(broken, 'x');
    expect(kinds(stepClockMoments(ledger, reading(), reading({ levelIndex: 4, atMs: 2000 }), clockMomentSettings({})))).toEqual(['level_up']);
  });
});

describe('moment settings', () => {
  it('defaults the chip strip notice on and preserves the opt-out across other edits', () => {
    expect(clockMomentSettings({}).eliminationTicker).toBe(true);
    const off = setClockMoments({}, { eliminationTicker: false });
    expect(clockMomentSettings(setClockMoments(off, { intensity: 'subtle' })).eliminationTicker).toBe(false);
    expect(setClockMoments(off, { eliminationTicker: true })).toEqual({});
  });
  it('stores only what differs from the defaults and validates on every path', () => {
    expect(cleanClockMoments(undefined)).toBeNull();
    expect(cleanClockMoments({ intensity: 'full', off: [] })).toBeNull();
    expect(cleanClockMoments({ intensity: 'loud', off: ['level_up', 'nope', 'level_up', 'knockout'], extra: 1 })).toEqual({ off: ['level_up', 'knockout'] });
    expect(cleanClockMoments({ intensity: 'subtle' })).toEqual({ intensity: 'subtle' });
    let options = setClockMoments({ show_payouts: true }, { kind: 'bubble', on: false });
    expect(options.moments).toEqual({ off: ['bubble'] });
    options = setClockMoments(options, { intensity: 'subtle' });
    expect(options.moments).toEqual({ intensity: 'subtle', off: ['bubble'] });
    options = setClockMoments(setClockMoments(options, { kind: 'bubble', on: true }), { intensity: 'full' });
    expect(options).toEqual({ show_payouts: true });
    // The one reader path (presets API, every screen) and import or copy keep only valid settings.
    expect(normalizeClockPreset({ id: 'p', theme: {}, display_options: { moments: { intensity: 'subtle', off: ['x'] } } }).display_options.moments).toEqual({ intensity: 'subtle' });
    expect(normalizeClockPreset({ id: 'p', theme: {}, display_options: { moments: { off: ['bogus'] } } }).display_options).not.toHaveProperty('moments');
    const shared = sanitizeForeignClockPreset({ name: 'A', theme: {}, display_options: { moments: { off: ['knockout'], evil: '<script>' } } }, 12);
    expect(shared.display_options.moments).toEqual({ off: ['knockout'] });
  });

  it('keeps every moment under four seconds and the timer clear within one and a half', () => {
    for (const timing of Object.values(CLOCK_MOMENT_TIMING)) {
      expect(timing.totalMs).toBeLessThan(4000);
      expect(timing.heroMs).toBeLessThanOrEqual(1500);
    }
  });
});

describe('per-TV choice', () => {
  const screens = { version: 1, list: [
    { id: 'main', kind: 'main', name: 'Main Clock', trigger: 'rotation', seconds: 20 },
    { id: 'rail-1', kind: 'custom', name: 'Rail', trigger: 'manual' },
    { id: 'break-1', kind: 'break', name: 'Break', trigger: 'on_break' },
  ] };
  it('validates the stored choice and orders forced, this TV, then the triggers', () => {
    expect(cleanTvClockView(null)).toBeNull();
    expect(cleanTvClockView({ preset_id: 'not-a-uuid', screen_id: 'Bad Id!', portrait: 'sideways' })).toBeNull();
    expect(cleanTvClockView({ preset_id: '00000000-0000-4000-8000-0000000000AA', screen_id: 'rail-1', portrait: 'always', x: 1 }))
      .toEqual({ preset_id: '00000000-0000-4000-8000-0000000000aa', screen_id: 'rail-1', portrait: 'always' });
    const options = { screens };
    expect(resolveTvClockScreen(options, { onBreak: true }, { tvScreenId: 'rail-1' })).toMatchObject({ source: 'tv', screen: { id: 'rail-1' } });
    expect(resolveTvClockScreen(options, { onBreak: true }, { tvScreenId: 'rail-1', forcedId: 'main' })).toMatchObject({ source: 'forced', screen: { id: 'main' } });
    // A screen this preset does not have: the preset's own triggers.
    expect(resolveTvClockScreen(options, { onBreak: true }, { tvScreenId: 'gone' })).toMatchObject({ source: 'trigger', screen: { id: 'break-1' } });
    expect(tvClockIsPortrait(null, 'portrait')).toBe(true);
    expect(tvClockIsPortrait({ portrait: 'never' }, 'portrait')).toBe(false);
    expect(tvClockIsPortrait({ portrait: 'always' }, 'landscape')).toBe(true);
    expect(tvClockIsPortrait({}, 'landscape')).toBe(false);
  });
});

describe('per-TV preset in both clock feeds and the device settings route', () => {
  const event = '00000000-0000-4000-8000-000000000051';
  const railPreset = '00000000-0000-4000-8000-0000000000a1';
  const otherRoom = '00000000-0000-4000-8000-0000000000b2';
  const manager = staffRow('mgr-m', 12, 'manager');
  const floor = staffRow('floor-m', 12, 'floor');
  beforeEach(() => {
    harness.reset({
      commander_staff: [manager, floor],
      commander_tournaments: [{ id: event, venue_id: 12, name: 'Friday', status: 'running', settings: { clock_preset_id: 'event-preset' } }],
      commander_clock_presets: [
        { id: 'event-preset', venue_id: 12, name: 'Event', is_default: false, theme: {}, display_options: {} },
        { id: railPreset, venue_id: 12, name: 'Rail', is_default: false, theme: {}, display_options: { moments: { intensity: 'subtle' }, portraits: { version: 1, layouts: { main: portraitClockLayout(null) } } } },
        { id: otherRoom, venue_id: 34, name: 'Other Room', is_default: false, theme: {}, display_options: {} },
      ],
      commander_table_displays: [{ id: 'd-9', venue_id: 12, device_id: 'tv-12-rail', device_name: 'Rail TV', device_type: 'tv', display_mode: 'clock', rotation_screens: [], rotation_interval: 30, config: { orientation: 'portrait' } }],
      commander_tables: [],
    });
  });

  it('serves this TV\'s preset first, then the usual order, from this room only', async () => {
    const own = await call(clockFeed, { query: { id: event, include: 'preset', tv_preset: railPreset } });
    expect(own.statusCode).toBe(200);
    expect(own.body.data.preset.id).toBe(railPreset);
    expect(own.body.data.preset_rule).toMatchObject({ source: 'tv' });
    expect(own.body.data.preset.display_options.moments).toEqual({ intensity: 'subtle' });
    expect(isClockGridLayout(own.body.data.preset.display_options.portraits.layouts.main)).toBe(true);
    const staff = await call(floorView, { headers: await staffHeader(floor), query: { id: event, include: 'clock,preset', tv_preset: railPreset } });
    expect(staff.body.data.preset.id).toBe(railPreset);
    // Without a choice, another room's preset or junk: the event's own preset, as before.
    for (const tv of [undefined, otherRoom, 'junk']) {
      const res = await call(clockFeed, { query: { id: event, include: 'preset', ...(tv ? { tv_preset: tv } : {}) } });
      expect(res.body.data.preset.id).toBe('event-preset');
    }
  });

  it('stores the choice on the device, refuses another room\'s preset, and clears it', async () => {
    const send = async body => call(deviceConfig, { method: 'PATCH', query: { deviceId: 'tv-12-rail' }, headers: await staffHeader(manager), body });
    let res = await send({ clock_view: { preset_id: railPreset, screen_id: 'main', portrait: 'always' } });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_table_displays[0].config).toEqual({ orientation: 'portrait', clock_view: { preset_id: railPreset, screen_id: 'main', portrait: 'always' } });
    res = await send({ clock_view: { preset_id: otherRoom } });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.message).toBe('That Clock Preset Is Not In This Room');
    expect((await send({ clock_view: 'main' })).statusCode).toBe(400);
    res = await send({ clock_view: null });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_table_displays[0].config).toEqual({ orientation: 'portrait' });
  });
});

describe('portrait versions', () => {
  const inside = ([x, y, w, h]) => x >= 0 && y >= 0 && x + w <= 12 && y + h <= 8;
  it('stacks the landscape layout: timer on top, blinds under it, tiles below, nothing overlapping', () => {
    for (const source of [null, clockScreenKindLayout('break'), clockScreenKindLayout('payouts'), clockScreenKindLayout('schedule')]) {
      const layout = portraitClockLayout(source);
      expect(isClockGridLayout(layout)).toBe(true);
      const cells = Object.entries(layout.grid.cells);
      expect(layout.grid.cells.timer).toEqual([0, 0, 12, 3]);
      expect(layout.grid.cells.blinds[1]).toBe(3);
      for (const [, cell] of cells) expect(inside(cell)).toBe(true);
      for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) expect(gridCellsOverlap(cells[i][1], cells[j][1])).toBe(false);
    }
    // Tile settings travel with the tiles.
    expect(portraitClockLayout(clockScreenKindLayout('break')).options.color_up_notice).toEqual({ size: 'large', finish: 'teal_edge' });
    // Four tiles or fewer: the blinds take the whole width.
    const few = portraitClockLayout({ version: 1, zones: { left: ['total_entries'], center: ['next_level'], right: ['prize_pool'], bottom: [] } });
    expect(few.grid.cells.blinds).toEqual([0, 3, 12, 2]);
  });

  it('generates until the room edits it, keeps the edit per screen, and resets', () => {
    const base = addClockScreen({}, 'break').displayOptions;
    const breakId = base.screens.list[1].id;
    expect(storedClockPortrait(base, 'main')).toBeNull();
    const view = clockPortraitView(base, breakId);
    expect(view.layout).toEqual(portraitClockLayout(clockScreenKindLayout('break')));
    const edited = { ...view.layout, grid: { ...view.layout.grid, cells: { ...view.layout.grid.cells, qr: [10, 7, 2, 1] } } };
    const saved = applyClockPortraitView(base, breakId, { ...view, layout: edited });
    expect(storedClockPortrait(saved, breakId).grid.cells.qr).toEqual([10, 7, 2, 1]);
    expect(storedClockPortrait(saved, 'main')).toBeNull();
    // The landscape screen is untouched.
    expect(saved.screens).toEqual(base.screens);
    expect(resetClockPortrait(saved, breakId)).toEqual(base);
    // A portrait of a screen the preset no longer has is dropped by the validator.
    expect(cleanClockPortraits(saved.portraits, ['main'])).toBeNull();
    expect(normalizeClockPreset({ id: 'p', theme: {}, display_options: { portraits: { version: 1, layouts: { ghost: edited } } } }).display_options).not.toHaveProperty('portraits');
  });
});

describe('the blinds panel on a break', () => {
  const structure = [
    { small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
    { is_break: true, duration: 15, label: 'Break' },
    { small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
  ];
  it('shows the level after the break instead of 0 / 0, and nothing changes otherwise', () => {
    const onBreak = clockBreakBlinds({ onBreak: true, currentRow: structure[1], blinds: structure[1], nextBlinds: structure[2], blindStructure: structure, levelIndex: 1 });
    expect(onBreak).toEqual({ title: 'Next Level', row: structure[2] });
    expect(clockBlindsText(onBreak.row)).toBe('200 / 400');
    expect(clockBreakBlinds({ currentRow: structure[0], blinds: structure[0], blindStructure: structure, levelIndex: 0 })).toBeNull();
    // A manual break inside a level that has blinds keeps that level's blinds.
    expect(clockBreakBlinds({ onBreak: true, currentRow: structure[0], blinds: structure[0], blindStructure: structure, levelIndex: 0 })).toBeNull();
    // The last row is a break: no next level, the board draws what it drew before.
    expect(clockBreakBlinds({ onBreak: true, currentRow: structure[1], blinds: {}, blindStructure: structure.slice(0, 2), levelIndex: 1 })).toBeNull();
    // Only the feed's next level known (public TV without the structure).
    expect(clockBreakBlinds({ onBreak: true, currentRow: null, blinds: { small_blind: 0, big_blind: 0, is_break: true }, nextBlinds: { small_blind: 300, big_blind: 600 } }).row.big_blind).toBe(600);
    expect(clockBlindsText({ small_bet: 400, big_bet: 800 })).toBe('400 / 800 Limits');
  });

  it('does not repeat the next level on the line under the panel during a break (integration pass)', () => {
    const shown = clockBreakBlinds({ onBreak: true, currentRow: structure[1], blinds: structure[1], nextBlinds: structure[2], blindStructure: structure, levelIndex: 1 });
    // The feed sends the next level as a fresh object; the same blinds are the same round.
    expect(clockShowsNextRoundLine(shown, { ...structure[2] })).toBe(false);
    // A different round, a break next, or no break at all keeps the line exactly as before.
    expect(clockShowsNextRoundLine(shown, { small_blind: 300, big_blind: 600, ante: 600 })).toBe(true);
    expect(clockShowsNextRoundLine(null, structure[1])).toBe(true);
    expect(clockShowsNextRoundLine(null, structure[2])).toBe(true);
    expect(clockShowsNextRoundLine(null, {})).toBe(false);
    expect(clockShowsNextRoundLine(null, null)).toBe(false);
    // The clock screen draws the line through this rule.
    const src = readFileSync(resolve(__dirname, '../../pages/commander/tournaments/[id]/clock-display.js'), 'utf8');
    expect(src).toContain('clockShowsNextRoundLine(breakBlinds, nextBlinds)');
  });
});

describe('drawn on the board and as a moment', () => {
  let root, host;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    window.matchMedia = query => ({ matches: query.includes('reduce') ? Boolean(window.__reduce) : false, addEventListener() {}, removeEventListener() {} });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); window.__reduce = false; vi.unstubAllGlobals(); vi.useRealTimers(); });
  const props = { countdown: '15:00', level: 2, totalEntries: 128, playersRemaining: 64, averageStack: 30000, totalChips: 1920000,
    prizePool: 5000, payouts: [], nextBreak: '60:00', leaders: [] };

  it('titles the break panel Next Level and keeps Current Blinds otherwise, on the default board and a screen layout', () => {
    act(() => root.render(React.createElement(TournamentClockBoard, { ...props, blinds: '200 / 400', blindsTitle: 'Next Level' })));
    const panel = () => host.querySelector('[data-clock-section="blinds"]');
    expect(panel().querySelector('h2').textContent).toBe('Next Level');
    expect(panel().textContent).toContain('200 / 400');
    expect(panel().textContent).not.toContain('0 / 0');
    act(() => root.render(React.createElement(TournamentClockBoard, { ...props, blinds: '200 / 400', blindsTitle: 'Next Level', layout: clockScreenKindLayout('break') })));
    expect(panel().querySelector('h2').textContent).toBe('Next Level');
    act(() => root.render(React.createElement(TournamentClockBoard, { ...props, blinds: '100 / 200' })));
    expect(panel().querySelector('h2').textContent).toBe('Current Blinds');
    expect(panel().querySelector('h2').hasAttribute('data-clock-blinds-title')).toBe(false);
  });

  it('draws Full with the centre band, Subtle and reduced motion with the top band only, and finishes on time', () => {
    vi.useFakeTimers();
    const done = vi.fn();
    const moment = { kind: 'level_up', key: 'level:4', levelNumber: 5, blindsText: '300 / 600' };
    act(() => root.render(React.createElement(ClockMomentLayer, { moment, onDone: done })));
    expect(host.querySelector('[data-clock-moment="level_up"]').getAttribute('data-clock-moment-mode')).toBe('full');
    expect(host.querySelector('[data-clock-moment-hero]').textContent).toContain('Level 5');
    expect(host.textContent).toContain('300 / 600');
    act(() => { vi.advanceTimersByTime(CLOCK_MOMENT_TIMING.full.totalMs + 60); });
    expect(done).toHaveBeenCalledWith('level:4');
    act(() => root.render(React.createElement(ClockMomentLayer, { moment: { ...moment, key: 'k2' }, intensity: 'subtle' })));
    expect(host.querySelector('[data-clock-moment-hero]')).toBeNull();
    expect(host.querySelector('[data-clock-moment-dock]')).not.toBeNull();
    window.__reduce = true;
    act(() => root.unmount());
    root = createRoot(host);
    act(() => root.render(React.createElement(ClockMomentLayer, { moment: { ...moment, key: 'k3' }, intensity: 'full' })));
    act(() => { vi.advanceTimersByTime(1); });
    expect(host.querySelector('[data-clock-moment]').getAttribute('data-clock-moment-mode')).toBe('reduced');
    expect(host.querySelector('[data-clock-moment-hero]')).toBeNull();
  });

  it('words every moment in Title Case with Spanish for the TV', async () => {
    const { tvTranslate } = await import('../../src/lib/commander/tvBilingual');
    const tr = text => tvTranslate(text, 'es');
    for (const kind of CLOCK_MOMENT_KINDS) {
      const english = clockMomentContent({ kind: kind.id, levelNumber: 3, blindsText: '1 / 2', breakMinutes: 10, players: 9, paid: 9, count: 1 });
      const spanish = clockMomentContent({ kind: kind.id, levelNumber: 3, blindsText: '1 / 2', breakMinutes: 10, players: 9, paid: 9, count: 1 }, tr);
      for (const part of [english.eyebrow, english.title]) expect(part).toMatch(/^([A-Z0-9][^ ]*)( [A-Z0-9][^ ]*)*$/);
      expect(spanish.eyebrow).not.toBe(english.eyebrow);
      expect(spanish.title).not.toBe(english.title);
    }
  });
});
