/**
 * Clock Builder Phase 3: snap grid placement (overlap, edges, the timer's
 * minimum), conversion from the four zones, per-tile styling validation, the
 * board look, the stored shape and version rule, layout history (cap and
 * restore), and the readability rule. The board itself: clockLayoutPhase3Board.test.js.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import {
  CLOCK_GRID_COLS, CLOCK_GRID_ROWS, CLOCK_HISTORY_MAX, CLOCK_LOGO_POSITIONS, CLOCK_TILE_FINISHES, CLOCK_TILE_SIZES, DEFAULT_CLOCK_LAYOUT,
  applyClockLayout, clockGridIds, clockLayoutFeeds, clockLayoutWithoutGrid, clockReadabilityWarnings, clockTextReadability, cloneClockLayout,
  convertClockLayoutToGrid, effectiveClockLayout, isClockGridLayout, moveClockGridItem, normalizeClockDisplayOptions, normalizeClockLayout,
  placeClockGridTile, recordClockLayoutHistory, resizeClockGridItem, restoreClockLayoutVersion, setClockLook, setClockTileOptions,
} from '../../src/lib/commander/clockLayout';
import { cleanClockGrid, findGridSpace, gridCellsOverlap, gridFromZones, moveGridCell, resizeGridCell } from '../../src/lib/commander/clockGrid';
import { evaluateTvViewingLegibility } from '../../src/lib/commander/tvLegibility';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: presets } = await import('../../pages/api/clock-presets');

const zones = (over = {}) => ({ left: [], center: [], right: [], bottom: [], ...over });
const gridLayout = () => convertClockLayoutToGrid(cloneClockLayout());
// Every pair of cells is apart and every cell is inside the board.
const sound = grid => {
  const cells = Object.values(grid.cells);
  return cells.every(([x, y, w, h]) => x >= 0 && y >= 0 && x + w <= CLOCK_GRID_COLS && y + h <= CLOCK_GRID_ROWS)
    && cells.every((a, i) => cells.every((b, j) => i === j || !gridCellsOverlap(a, b)));
};

describe('the snap grid', () => {
  it('converts the four-zone default board in one step, keeping every tile and its order', () => {
    const layout = gridLayout();
    expect(layout.version).toBe(3);
    expect(layout.zones).toEqual(cloneClockLayout().zones);
    expect(Object.keys(layout.grid.cells).sort()).toEqual([...clockGridIds(layout)].sort());
    expect(sound(layout.grid)).toBe(true);
    const { cells } = layout.grid;
    // Left rail, the clock in the middle, the right rail, the strip beside the QR on the last row.
    expect(cells.total_entries).toEqual([0, 0, 3, 2]);
    expect(cells.timer).toEqual([3, 0, 6, 5]);
    expect(cells.blinds).toEqual([3, 5, 6, 2]);
    expect(cells.chip_leaders).toEqual([0, 7, 9, 1]);
    expect(cells.qr).toEqual([9, 7, 3, 1]);
    // Lists take more of a rail than single numbers.
    expect(cells.payouts[3]).toBeGreaterThan(cells.prize_pool[3]);
    expect(cells.timer[2] * cells.timer[3]).toBeGreaterThan(Math.max(...Object.entries(cells).filter(([id]) => id !== 'timer').map(([, c]) => c[2] * c[3])));
  });

  it('converts full rails, empty rails and a board with no strip without overlap', () => {
    const six = ['total_entries', 'players_remaining', 'average_stack', 'chips_in_play', 'rebuys', 'add_ons'];
    for (const z of [zones({ left: six, right: ['payouts', 'prize_pool', 'next_break', 'buy_in', 'guarantee', 'bounty'], bottom: ['chip_leaders'] }),
      zones({ left: six }), zones({ right: ['payouts'] }), zones({ bottom: ['announcements_ticker'] }), zones()]) {
      const layout = convertClockLayoutToGrid({ version: 1, zones: z });
      expect(layout.grid, JSON.stringify(z)).toBeTruthy();
      expect(sound(layout.grid), JSON.stringify(z)).toBe(true);
      expect(layout.zones, JSON.stringify(z)).toEqual(z);
      expect(layout.grid.cells.timer[2]).toBeGreaterThanOrEqual(5);
      expect(layout.grid.cells.timer[3]).toBeGreaterThanOrEqual(3);
    }
    // An empty rail gives its columns to the clock.
    expect(convertClockLayoutToGrid({ version: 1, zones: zones({ right: ['payouts'] }) }).grid.cells.timer).toEqual([0, 0, 9, 5]);
  });

  it('moves by whole cells and refuses the edge and occupied cells', () => {
    const layout = gridLayout();
    expect(moveClockGridItem(layout, 'total_entries', -1, 0)).toMatchObject({ ok: false, reason: 'edge' });
    expect(moveClockGridItem(layout, 'total_entries', 0, 1)).toMatchObject({ ok: false, reason: 'taken' });
    expect(moveClockGridItem(layout, 'total_entries', 1, 0)).toMatchObject({ ok: false, reason: 'taken' });
    // Free a column, then the move snaps one cell.
    const narrow = resizeClockGridItem(layout, 'total_entries', -1, 0);
    expect(narrow.ok).toBe(true);
    const moved = moveClockGridItem(narrow.layout, 'total_entries', 1, 0);
    expect(moved.ok).toBe(true);
    expect(moved.layout.grid.cells.total_entries).toEqual([1, 0, 2, 2]);
    expect(sound(moved.layout.grid)).toBe(true);
    // The original is never changed in place.
    expect(layout.grid.cells.total_entries).toEqual([0, 0, 3, 2]);
  });

  it('keeps the timer the hero: it cannot be shrunk below five columns by three rows', () => {
    let layout = gridLayout();
    expect(resizeClockGridItem(layout, 'timer', -1, 0).ok).toBe(true);
    layout = resizeClockGridItem(layout, 'timer', -1, 0).layout;
    expect(resizeClockGridItem(layout, 'timer', -1, 0)).toMatchObject({ ok: false, reason: 'minimum' });
    layout = resizeClockGridItem(layout, 'timer', 0, -2).layout;
    expect(layout.grid.cells.timer).toEqual([3, 0, 5, 3]);
    expect(resizeClockGridItem(layout, 'timer', 0, -1)).toMatchObject({ ok: false, reason: 'minimum' });
    expect(resizeClockGridItem(layout, 'blinds', -3, 0)).toMatchObject({ ok: false, reason: 'minimum' });
    expect(resizeClockGridItem(layout, 'chip_leaders', -6, 0)).toMatchObject({ ok: false, reason: 'minimum' });
    expect(resizeClockGridItem(layout, 'total_entries', -2, 0)).toMatchObject({ ok: false, reason: 'minimum' });
    // A stored timer below its minimum is not accepted: without a real hero the four zones draw instead.
    const stored = cloneClockLayout(layout);
    stored.grid.cells.timer = [3, 0, 2, 2];
    expect(normalizeClockLayout(stored)).toBeNull();
  });

  it('refuses a resize onto another frame or past the edge', () => {
    const layout = gridLayout();
    expect(resizeClockGridItem(layout, 'timer', 1, 0)).toMatchObject({ ok: false, reason: 'taken' });
    expect(resizeClockGridItem(layout, 'qr', 1, 0)).toMatchObject({ ok: false, reason: 'edge' });
    expect(moveGridCell({ cells: {} }, 'x', 1, 0)).toMatchObject({ ok: false, reason: 'missing' });
    expect(resizeGridCell({ cells: {} }, 'x', 1, 0)).toMatchObject({ ok: false, reason: 'missing' });
  });

  it('validates stored cells on read: overlaps and bad cells are placed again, no room drops the tile', () => {
    const layout = gridLayout();
    const raw = JSON.parse(JSON.stringify(layout));
    raw.grid.cells.players_remaining = [...raw.grid.cells.total_entries];
    raw.grid.cells.average_stack = [0, 0, 1.5, 1];
    raw.grid.cells.chips_in_play = 'left';
    const clean = normalizeClockLayout(raw);
    expect(sound(clean.grid)).toBe(true);
    expect(clean.zones.left).toEqual(layout.zones.left);
    // Cells for tiles that are not placed are dropped.
    raw.grid.cells.rebuys = [0, 0, 1, 1];
    expect(normalizeClockLayout(raw).grid.cells.rebuys).toBeUndefined();
    // A board with no free space for a placed tile takes it off the board rather than overlapping.
    const full = { version: 3, zones: zones({ left: ['total_entries', 'players_remaining'] }), grid: { cells: {
      timer: [0, 0, 12, 6], blinds: [0, 6, 12, 2], qr: [0, 0, 2, 1], total_entries: [0, 0, 2, 1] } } };
    const crowded = normalizeClockLayout(full);
    expect(crowded.grid.cells.qr).toBeUndefined();
    expect(crowded.zones.left).toEqual([]);
    // Without a usable timer and blinds there is no grid at all: the four zones draw instead.
    expect(normalizeClockLayout({ ...full, grid: { cells: { blinds: [0, 6, 12, 2] } } }).grid).toBeUndefined();
    expect(cleanClockGrid(null, [])).toBeNull();
    expect(cleanClockGrid({ cells: [] }, [])).toBeNull();
  });

  it('places an added tile in the first free cell and reports a full board', () => {
    const layout = resizeClockGridItem(gridLayout(), 'total_entries', 0, -1).layout;
    expect(findGridSpace(layout.grid.cells, 2, 1)).toEqual([0, 1, 2, 1]);
    const added = placeClockGridTile(layout, 'left', 'rebuys');
    expect(added.zones.left.at(-1)).toBe('rebuys');
    expect(added.grid.cells.rebuys).toEqual([0, 1, 2, 1]);
    expect(normalizeClockLayout(added)).toEqual(added);
    expect(sound(added.grid)).toBe(true);
    expect(placeClockGridTile(gridLayout(), 'left', 'rebuys')).toBeNull();
  });

  it('goes back to the four zones keeping tiles, settings and look', () => {
    const layout = setClockLook(setClockTileOptions(gridLayout(), 'total_entries', { size: 'large' }), { logo: 'right' });
    const back = clockLayoutWithoutGrid(layout);
    expect(back.grid).toBeUndefined();
    expect(back).toMatchObject({ version: 3, options: { total_entries: { size: 'large' } }, look: { logo: 'right' } });
    expect(isClockGridLayout(layout)).toBe(true);
    expect(isClockGridLayout(back)).toBe(false);
    expect(normalizeClockLayout(clockLayoutWithoutGrid(gridLayout()))).toBeNull();
  });

  it('frees the cell of a tile whose Display Options switch is turned off', () => {
    const display = applyClockLayout({}, gridLayout());
    const off = effectiveClockLayout({ ...display, show_payouts: false });
    expect(off.zones.right).not.toContain('payouts');
    expect(off.grid.cells.payouts).toBeUndefined();
  });

  it('builds the conversion from rows split by weight', () => {
    const grid = gridFromZones(zones({ left: ['a', 'b', 'c'] }), id => (id === 'b' ? 2 : 1));
    expect([grid.cells.a[3], grid.cells.b[3], grid.cells.c[3]]).toEqual([2, 4, 2]);
  });
});

describe('per-tile styling', () => {
  it('offers the approved lists in Title Case', () => {
    expect(CLOCK_TILE_SIZES.map(item => item.label)).toEqual(['Standard', 'Compact', 'Large']);
    expect(CLOCK_TILE_FINISHES.map(item => item.label)).toEqual(['Steel', 'Black Chrome', 'Teal Edge', 'Cobalt', 'High Contrast']);
    expect(CLOCK_LOGO_POSITIONS.map(item => item.label)).toEqual(['Left Side', 'Center', 'Right Side', 'Off']);
  });

  it('keeps only valid styling, never the defaults, and never on blinds panel extras', () => {
    const raw = { version: 3, zones: zones({ left: ['total_entries', 'players_remaining', 'average_stack'], center: ['next_level'] }), options: {
      total_entries: { label: '  Entries <b>Today</b>\u0007 ', size: 'large', finish: 'teal_edge' },
      players_remaining: { hideLabel: true, label: 'Ignored When Hidden', size: 'standard', finish: 'steel' },
      average_stack: { size: 'huge', finish: 'gold', hideLabel: 'yes', label: 'x'.repeat(80) },
      next_level: { finish: 'cobalt', size: 'large' } } };
    const clean = normalizeClockLayout(raw);
    expect(clean.options).toEqual({
      total_entries: { label: 'Entries b Today /b', size: 'large', finish: 'teal_edge' },
      players_remaining: { hideLabel: true },
      average_stack: { label: 'x'.repeat(40) } });
    expect(clean.version).toBe(3);
  });

  it('writes the default style as nothing, so a layout returns to version 1', () => {
    let layout = setClockTileOptions(cloneClockLayout(), 'total_entries', { size: 'large', finish: 'cobalt' });
    expect(layout.version).toBe(3);
    layout = setClockTileOptions(layout, 'total_entries', { size: '', finish: '' });
    expect(layout.version).toBe(1);
    expect(normalizeClockLayout(layout)).toBeNull();
    expect(setClockTileOptions(cloneClockLayout(), 'total_entries', { when: 'on_break' }).version).toBe(2);
  });
});

describe('board look', () => {
  it('keeps a library image with its dim, the logo position and the check TV', () => {
    const look = normalizeClockLayout({ ...cloneClockLayout(), look: { background: 'img-1', logo: 'center', screen: 85, distance: 30 } }).look;
    expect(look).toEqual({ background: 'img-1', dim: 60, logo: 'center', screen: 85, distance: 30 });
    const bad = normalizeClockLayout({ ...cloneClockLayout(), look: { background: 'https://example.com/x.png', dim: 55, logo: 'left', screen: 65, distance: 20, junk: 1 } });
    expect(bad).toBeNull();
    expect(normalizeClockLayout({ ...cloneClockLayout(), look: { background: 'img-2', dim: 20 } }).look).toEqual({ background: 'img-2', dim: 20 });
  });

  it('clears dim with the background and asks for the slides feed only when a background is set', () => {
    const layout = setClockLook(cloneClockLayout(), { background: 'img-1', dim: 40 });
    expect(clockLayoutFeeds(layout).slides).toEqual(['background']);
    const cleared = setClockLook(layout, { background: '' });
    expect(cleared.look).toBeUndefined();
    expect(cleared.version).toBe(1);
    expect(clockLayoutFeeds(cleared).slides).toEqual([]);
  });
});

describe('stored shape', () => {
  it('reads every earlier version unchanged', () => {
    const v1 = { version: 1, zones: zones({ left: ['total_entries'], right: ['payouts'], bottom: ['chip_leaders'] }) };
    const v2 = { version: 2, zones: v1.zones, options: { total_entries: { when: 'on_break' } } };
    expect(normalizeClockLayout(v1)).toEqual(v1);
    expect(normalizeClockLayout(v2)).toEqual(v2);
    expect(normalizeClockLayout(DEFAULT_CLOCK_LAYOUT)).toBeNull();
    expect(normalizeClockLayout(gridLayout())).toEqual(gridLayout());
  });

  it('is validated on write by the clock-presets API', async () => {
    const manager = staffRow('manager', 12, 'manager');
    harness.reset({ commander_staff: [manager], commander_clock_presets: [] });
    const layout = gridLayout();
    const res = await call(presets, { method: 'POST', headers: await staffHeader(manager), body: { name: 'Grid Board', display_options: {
      layout: { ...layout, grid: { ...layout.grid, cells: { ...layout.grid.cells, timer: [3, 0, 1, 1] } }, options: { total_entries: { finish: 'gold', size: 'large' } }, look: { logo: 'off' } },
      layout_history: [{ at: '2026-12-13T10:00:00Z', layout: v3Layout() }, { at: 'yesterday', layout: { nope: 1 } }, 'junk'] } } });
    expect(res.statusCode).toBe(201);
    const stored = harness.db.tables.commander_clock_presets[0].display_options;
    expect(stored.layout.options).toEqual({ total_entries: { size: 'large' } });
    expect(stored.layout.look).toEqual({ logo: 'off' });
    // A timer below its minimum makes the stored grid unusable: the four zones are kept instead.
    expect(stored.layout.grid).toBeUndefined();
    expect(stored.layout.zones).toEqual(layout.zones);
    expect(stored.layout_history).toEqual([{ at: '2026-12-13T10:00:00.000Z', layout: v3Layout() }, { at: null, layout: null }]);
  });
});
const v3Layout = () => setClockLook(cloneClockLayout(), { logo: 'right' });

describe('layout history', () => {
  beforeEach(() => vi.useRealTimers());
  it('records the new layout first and seeds the layout the preset had before', () => {
    const first = recordClockLayoutHistory({}, { layout: v3Layout() }, '2026-12-13T10:00:00.000Z');
    expect(first).toEqual([{ at: '2026-12-13T10:00:00.000Z', layout: v3Layout() }, { at: null, layout: null }]);
    const second = recordClockLayoutHistory({ layout: v3Layout(), layout_history: first }, { layout: gridLayout() }, '2026-12-13T11:00:00.000Z');
    expect(second.map(entry => entry.at)).toEqual(['2026-12-13T11:00:00.000Z', '2026-12-13T10:00:00.000Z', null]);
    // Saving without changing the layout leaves the history alone.
    expect(recordClockLayoutHistory({ layout: gridLayout(), layout_history: second }, { layout: gridLayout(), name: 'x' })).toEqual(second);
  });

  it('keeps at most ten versions, newest first', () => {
    let previous = {};
    for (let i = 0; i < 14; i++) {
      const next = { layout: { version: 1, zones: zones({ left: ['total_entries'], right: [`${['payouts', 'buy_in'][i % 2]}`] }) } };
      next.layout_history = recordClockLayoutHistory(previous, next, new Date(Date.UTC(2026, 11, 13, i)).toISOString());
      previous = next;
    }
    expect(previous.layout_history).toHaveLength(CLOCK_HISTORY_MAX);
    expect(previous.layout_history[0].at).toBe('2026-12-13T13:00:00.000Z');
    expect(previous.layout_history.at(-1).at).toBe('2026-12-13T04:00:00.000Z');
    expect(normalizeClockDisplayOptions({ layout_history: Array.from({ length: 30 }, () => ({ at: null, layout: null })) }).layout_history).toHaveLength(10);
    expect(normalizeClockDisplayOptions({ layout_history: 'none' })).not.toHaveProperty('layout_history');
  });

  it('restores a saved version into the editor, the default board as no layout', () => {
    const display = { show_payouts: true, layout: gridLayout(), sound_pack: 'bell' };
    const restored = restoreClockLayoutVersion(display, { at: null, layout: v3Layout() });
    expect(restored.layout).toEqual(v3Layout());
    expect(restored.sound_pack).toBe('bell');
    const plain = restoreClockLayoutVersion(display, { at: null, layout: null });
    expect(plain).not.toHaveProperty('layout');
    expect(plain.show_payouts).toBe(true);
  });
});

describe('readability', () => {
  it('judges text by the TV distance simulator rule at the room TV', () => {
    // A 1280 wide preview is two thirds of a 1920 TV: 24px there is 36px on the TV.
    const check = clockTextReadability(24, 1280);
    expect(check.tvPx).toBe(36);
    expect(check).toMatchObject({ screenInches: 65, distanceFeet: 20 });
    expect(check.needPx).toBe(evaluateTvViewingLegibility({ screenInches: 65, distanceFeet: 20, fontPx: 36 }).recommendedMinFontPx);
    expect(check.readable).toBe(true);
    // The same text across a bigger room is too small.
    expect(clockTextReadability(24, 1280, { distance: 50 }).readable).toBe(false);
    expect(clockTextReadability(24, 1280, { screen: 85, distance: 30 }).readable).toBe(true);
  });

  it('lists only the tiles below readable size, with their size and the size needed', () => {
    const warnings = clockReadabilityWarnings([{ id: 'total_entries', textPx: 30 }, { id: 'rebuys', textPx: 8 }, { id: 'add_ons', textPx: 0 },
      { textPx: 2 }, { id: 'not_a_tile', textPx: 2 }, { id: 'next_level', textPx: 2 }], 1920);
    expect(Object.keys(warnings)).toEqual(['rebuys']);
    expect(warnings.rebuys.tvPx).toBe(8);
    expect(warnings.rebuys.needPx).toBeGreaterThan(8);
    expect(clockReadabilityWarnings(null, 1920)).toEqual({});
  });
});
