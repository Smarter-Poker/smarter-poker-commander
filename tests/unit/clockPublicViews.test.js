/**
 * Tournament Clock Builder Phase 5 (2026-12-13): the phone view behind the
 * clock QR and the clock tiles stream overlay. Both draw from the public feeds
 * read with no credential; these tests pin the view model, the overlay
 * options and link, the public feed's preset choice and name privacy.
 *
 * Rules: src/lib/commander/clockPublicView.js
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import {
  CORE_PUBLIC_TILES, OVERLAY_TILE_CHOICES, buildClockOverlayPath, formatPublicClock, layoutTileIds, liveRemaining, overlayCards,
  parseOverlayOptions, publicClockQuery, publicClockView, requestedOverlayTiles,
} from '../../src/lib/commander/clockPublicView';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
const { default: clock } = await import('../../pages/api/tournaments/[id]/clock');

const read = file => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const P_OWN = 'a0000000-0000-4000-8000-0000000000a1';
const P_OTHER = 'a0000000-0000-4000-8000-0000000000b1';

const clockPayload = (over = {}) => ({
  server_now_ms: Date.UTC(2026, 11, 13, 22, 0),
  is_bba: true,
  tournament: { id: 't1', name: 'Friday Deepstack', status: 'running', current_level: 0, current_entries: 120, players_remaining: 40,
    average_stack: 45000, total_chips_in_play: 1800000, venue_name: 'Riverside', venue_logo_url: null },
  clock: { isRunning: true, isPaused: false, handForHand: false, timeRemaining: 754, onBreak: false },
  currentBlind: { level: 7, smallBlind: 400, bigBlind: 800, ante: 800, duration: 20, isBreak: false },
  nextBlind: { level: 8, smallBlind: 500, bigBlind: 1000, ante: 1000, duration: 20, isBreak: false },
  blindStructure: [{ level: 7, smallBlind: 400, bigBlind: 800, ante: 800, duration: 20 }, { level: 8, smallBlind: 500, bigBlind: 1000, ante: 1000, duration: 20 }],
  payouts: { prize_pool: 12000, places: [{ position: 1, amount: 4000 }, { position: 2, amount: 2500 }, { position: 3, amount: 1500 }],
    players_eliminated: 80, total_rebuys: 0, tables_active: 5 },
  preset: { id: P_OWN, theme: { accent: '#1054AE' }, display_options: { layout: { version: 1,
    zones: { left: ['players_remaining', 'players_eliminated', 'last_eliminated'], center: [], right: ['payouts', 'first_place', 'sponsor_logos'], bottom: ['chip_leaders'] } } } },
  extras: { last_eliminated: { name: 'Jordan P.', place: 81 } },
  chips: { players: [{ player_name: 'Alex R.', chips: 120000 }, { player_name: 'Sam T.', chips: 90000 }] },
  ...over,
});

describe('the phone and overlay view model', () => {
  it('reads level, time, blinds, next level, field, payouts and the room tiles from the public feed only', () => {
    const view = publicClockView({ tournament: { buyin_amount: 100 } }, clockPayload());
    expect(view).toMatchObject({ status: 'Live', level: 7, remainingSeconds: 754, levelMinutes: 20, blinds: '400 / 800', ante: 'BBA 800',
      playersRemaining: 40, totalEntries: 120, averageStack: 45000, averageBigBlinds: 56.3, prizePool: 12000 });
    expect(view.nextLevel).toMatchObject({ title: 'Next: Level 8', blinds: '500 / 1,000', ante: 'BBA 1,000', minutes: 20 });
    expect(view.payouts).toEqual([{ place: 1, amount: '$4,000', seat: false }, { place: 2, amount: '$2,500', seat: false }, { place: 3, amount: '$1,500', seat: false }]);
    // Core tiles are drawn by the page itself; sponsors need a room credential, so they are left out.
    expect(view.tiles.map(t => t.id)).toEqual(['players_eliminated', 'last_eliminated', 'first_place', 'chip_leaders']);
    expect(view.tiles.find(t => t.id === 'last_eliminated').value).toBe('Jordan P.');
    expect(view.tiles.find(t => t.id === 'chip_leaders').rows).toEqual([{ label: '1. Alex R.', value: '120,000' }, { label: '2. Sam T.', value: '90,000' }]);
    for (const core of CORE_PUBLIC_TILES) expect(view.tiles.some(t => t.id === core)).toBe(false);
  });

  it('honours a tile Show When rule and hides what the feed did not send', () => {
    const payload = clockPayload();
    payload.preset.display_options.layout = { version: 2, zones: { left: ['first_place', 'bounty'], center: [], right: [], bottom: [] }, options: { first_place: { when: 'on_break' } } };
    expect(publicClockView(null, payload).tiles).toEqual([]);
    const onBreak = clockPayload({ clock: { isRunning: true, onBreak: true, timeRemaining: 300 }, currentBlind: { level: null, isBreak: true, duration: 10, label: 'Break' } });
    onBreak.preset.display_options.layout = payload.preset.display_options.layout;
    const view = publicClockView(null, onBreak);
    expect(view.tiles.map(t => t.id)).toEqual(['first_place']);
    expect(view).toMatchObject({ status: 'Break', onBreak: true, level: null, ante: null });
  });

  it('shows paused clocks as held and counts running clocks down from the confirmed time', () => {
    const paused = publicClockView(null, clockPayload({ clock: { isRunning: true, isPaused: true, pauseReason: 'Floor Ruling', timeRemaining: 500 } }));
    expect(paused).toMatchObject({ status: 'Paused', paused: true, running: false, pauseReason: 'Floor Ruling' });
    expect(liveRemaining(paused, 0, 60_000)).toBe(500);
    const running = publicClockView(null, clockPayload());
    expect(liveRemaining(running, 1_000, 11_500)).toBe(744);
    expect(liveRemaining(running, 0, 10_000_000)).toBe(0);
    expect(formatPublicClock(754)).toBe('12:34');
    expect(formatPublicClock(3725)).toBe('1:02:05');
    expect(formatPublicClock(null)).toBe('--:--');
  });

  it('asks the feed only for what the placed tiles need', () => {
    expect(publicClockQuery([])).toBe('include=payouts,preset');
    expect(publicClockQuery(['last_eliminated', 'chip_leaders', 'first_place', 'seating'])).toBe('include=payouts,preset,chips,extras&tiles=last_eliminated,seating');
    expect(publicClockQuery([], { presetId: P_OWN })).toBe(`include=payouts,preset&preset_id=${P_OWN}`);
    expect(publicClockQuery([], { presetId: 'bad' })).toBe('include=payouts,preset');
    expect(layoutTileIds(null)).toContain('payouts');
  });
});

describe('the clock tiles overlay', () => {
  it('reads placement, corner, tiles and preset from the URL, falling back safely', () => {
    expect(parseOverlayOptions({})).toEqual({ position: 'lower_third', corner: 'top_right', tiles: [], presetId: null });
    expect(parseOverlayOptions({ position: 'corner', corner: 'bottom_left', tiles: 'prize_pool,sponsor_logos,nope,payouts,prize_pool', preset: P_OWN }))
      .toEqual({ position: 'corner', corner: 'bottom_left', tiles: ['prize_pool', 'payouts'], presetId: P_OWN });
    expect(parseOverlayOptions({ position: 'sideways', corner: 'middle', preset: 'x' })).toMatchObject({ position: 'lower_third', corner: 'top_right', presetId: null });
    expect(requestedOverlayTiles('custom_image,announcements_ticker,next_blinds')).toEqual(['next_blinds']);
  });

  it('fills its cards from the chosen tiles, else the preset, within each placement limit', () => {
    const view = publicClockView(null, clockPayload());
    expect(overlayCards(view, { tiles: ['players_remaining', 'average_stack', 'prize_pool', 'next_blinds'] }).map(c => [c.id, c.value])).toEqual([
      ['players_remaining', '40 / 120'], ['average_stack', '45,000'], ['prize_pool', '$12,000'], ['next_blinds', '500 / 1,000']]);
    expect(overlayCards(view, { tiles: ['players_remaining', 'average_stack', 'prize_pool', 'next_blinds'], position: 'corner' })).toHaveLength(3);
    expect(overlayCards(view, { layout: view.layout }).map(c => c.id)).toEqual(['players_remaining', 'players_eliminated', 'last_eliminated', 'payouts']);
    expect(overlayCards(view, { tiles: ['players_remaining', 'average_stack', 'prize_pool', 'next_blinds', 'payouts'] })).toHaveLength(4);
    expect(overlayCards(view, {}).map(c => c.id)).toEqual(['next_blinds', 'players_remaining', 'average_stack', 'prize_pool']);
  });

  it('builds the overlay link the streaming page copies', () => {
    expect(buildClockOverlayPath({ tournamentId: 't1', position: 'corner', corner: 'bottom_right', tiles: ['prize_pool', 'bad'], presetId: P_OWN, bg: 'chroma' }))
      .toBe('/commander/displays/stream-overlay?mode=clock&tournamentId=t1&position=corner&corner=bottom_right&tiles=prize_pool&bg=chroma');
    expect(buildClockOverlayPath({ venueId: '7', presetId: P_OWN }))
      .toBe(`/commander/displays/stream-overlay?mode=clock&venueId=7&position=lower_third&preset=${P_OWN}&bg=transparent`);
    expect(OVERLAY_TILE_CHOICES.every(t => t.label && t.label !== t.id)).toBe(true);
  });

  it('is wired: the stream overlay page has a clock mode and the clock QR opens the phone view', () => {
    expect(read('pages/commander/displays/stream-overlay.js')).toContain("=== 'clock') return <ClockTilesOverlay />");
    const tv = read('pages/commander/tournaments/[id]/clock-display.js');
    expect(tv).toContain('/commander/tournaments/${id}/phone');
    expect(tv).toContain('<ClockQr target={phonePageUrl}');
    // The phone and the overlay read the public feeds with no credential: names stay the public alias.
    for (const f of ['pages/commander/tournaments/[id]/phone.js', 'src/components/commander/streaming/ClockTilesOverlay.jsx']) {
      const src = read(f);
      expect(src, f).not.toMatch(/commanderFetch|tvCredentialHeaders|x-staff-session|x-device-credential/);
      expect(src, f).toContain("credentials: 'omit'");
    }
    expect(read('pages/_app.js')).toContain("'/commander/tournaments/[id]/phone'");
  });
});

describe('the public clock feed for phones and streams', () => {
  const T = 'tournament-phase5';
  const own = staffRow('floor-7', 7, 'floor');
  beforeEach(() => harness.reset({
    commander_staff: [own],
    commander_tournaments: [{ id: T, venue_id: 7, name: 'Open', status: 'running', current_level: 0, current_entries: 3, players_remaining: 2,
      blind_structure: [{ small_blind: 100, big_blind: 200, duration: 20 }], tournament_type: 'freezeout',
      settings: { clock_preset_id: P_OWN, clock_state: { isRunning: true, levelStartedAt: new Date(Date.now() - 60000).toISOString() } } }],
    commander_tournament_entries: [
      { id: 'e1', tournament_id: T, player_name: 'Alex Rivera', status: 'active', current_chips: 6000, table_number: 1 },
      { id: 'e2', tournament_id: T, player_name: 'Sam Taylor', status: 'active', current_chips: 3000, table_number: 1 },
      { id: 'e3', tournament_id: T, player_name: 'Jordan Patel', status: 'eliminated', finish_position: 3, eliminated_at: '2026-12-13T20:00:00Z' },
    ],
    commander_clock_presets: [
      { id: P_OWN, venue_id: 7, theme: { accent: '#1054AE' }, display_options: { layout: { version: 1, zones: { left: ['first_place'], center: [], right: [], bottom: [] } } } },
      { id: 'a0000000-0000-4000-8000-0000000000a2', venue_id: 7, theme: {}, display_options: { layout: { version: 1, zones: { left: ['guarantee'], center: [], right: [], bottom: [] } } } },
      { id: P_OTHER, venue_id: 99, theme: {}, display_options: { layout: { version: 1, zones: { left: ['bounty'], center: [], right: [], bottom: [] } } } },
    ],
    commander_tables: [], poker_venues: [{ id: 7, name: 'Room', timezone: 'America/Chicago' }],
  }));
  const get = (query, headers = {}) => call(clock, { method: 'GET', query: { id: T, ...query }, headers });

  it('serves the event preset, another preset of the same room on request, and never another room\'s', async () => {
    expect((await get({ include: 'preset' })).body.data.preset.id).toBe(P_OWN);
    expect((await get({ include: 'preset', preset_id: 'a0000000-0000-4000-8000-0000000000a2' })).body.data.preset.display_options.layout.zones.left).toEqual(['guarantee']);
    expect((await get({ include: 'preset', preset_id: P_OTHER })).body.data.preset).toBeNull();
    expect((await get({ include: 'preset', preset_id: 'not-a-uuid' })).body.data.preset.id).toBe(P_OWN);
  });

  it('gives a phone or stream with no credential the public alias only', async () => {
    const res = await get({ include: 'payouts,preset,chips,extras', tiles: 'last_eliminated' });
    const body = JSON.stringify(res.body);
    expect(res.body.data.chips.players.map(p => p.player_name)).toEqual(['Alex R.', 'Sam T.']);
    expect(res.body.data.extras.last_eliminated.name).toBe('Jordan P.');
    for (const full of ['Alex Rivera', 'Sam Taylor', 'Jordan Patel']) expect(body).not.toContain(full);
    const view = publicClockView(null, res.body.data, { tileIds: ['chip_leaders', 'last_eliminated'] });
    expect(JSON.stringify(view)).not.toMatch(/Rivera|Taylor|Patel/);
    // The room's own staff session still sees full names; the phone and overlay never send one.
    const staff = await get({ include: 'chips' }, await staffHeader(own));
    expect(staff.body.data.chips.players[0].player_name).toBe('Alex Rivera');
  });
});

describe('browser bundle', () => {
  it('names the same extras tiles as the server without importing the server readers', async () => {
    const { CLOCK_EXTRA_TILES } = await import('../../src/lib/commander/clockExtras');
    expect(publicClockQuery(CLOCK_EXTRA_TILES)).toBe(`include=payouts,preset,extras&tiles=${CLOCK_EXTRA_TILES.join(',')}`);
    expect(read('src/lib/commander/clockPublicView.js')).not.toMatch(/from '\.\/clockExtras'/);
  });
});

describe('next break on the phone and the overlay', () => {
  const withNextBreak = (rows) => {
    const payload = clockPayload({ blindStructure: rows });
    payload.preset.display_options.layout = { version: 1, zones: { left: ['next_break'], center: [], right: [], bottom: [] } };
    return publicClockView(null, payload);
  };
  it('counts to the next scheduled break the way the TV does', () => {
    const view = withNextBreak([{ level: 7, smallBlind: 400, bigBlind: 800, duration: 20 }, { level: 8, smallBlind: 500, bigBlind: 1000, duration: 20 }, { isBreak: true, duration: 10 }]);
    // 754 seconds left in level 7, then 20 minutes of level 8.
    expect(view.tiles).toEqual([{ id: 'next_break', label: 'Next Break', form: 'stat', value: '32:34' }]);
  });
  it('leaves the tile out when no break is ahead instead of showing a placeholder', () => {
    expect(withNextBreak([{ level: 7, smallBlind: 400, bigBlind: 800, duration: 20 }, { level: 8, smallBlind: 500, bigBlind: 1000, duration: 20 }]).tiles).toEqual([]);
  });
});
