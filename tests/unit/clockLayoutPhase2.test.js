/**
 * Clock Builder Phase 2: tile settings (stored shape, validation on write and
 * read), Show When rules, Custom Text tokens, the facts the new tiles read,
 * the clock feed's extras and late registration report, and name privacy on
 * the public feed. The board itself: clockLayoutPhase2Board.test.js.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import {
  CLOCK_SAMPLE_MOMENTS, CLOCK_SHOW_WHEN, CLOCK_TEXT_MAX, CLOCK_TEXT_TOKENS, CLOCK_TILES, DEFAULT_CLOCK_LAYOUT, applyClockLayout, buildClockFacts,
  clockLayoutFeeds, clockSampleFacts, clockShowWhen, clockTile, effectiveClockLayout, factoryClockLayout, normalizeClockDisplayOptions,
  normalizeClockLayout, renderClockText, sanitizeClockText, setClockTileOptions,
} from '../../src/lib/commander/clockLayout';
import { CLOCK_EXTRA_TILES, entryClockExtras, lateRegistrationFeed, mysteryClockExtras, requestedClockExtras } from '../../src/lib/commander/clockExtras';
import { clockAnnouncementLines, clockSlideImages, clockSponsorsFromSlides } from '../../src/lib/commander/useClockTileFeeds';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
// The feed hook's pure helpers are tested here; its transport is the shared fetch, covered in the browser spec.
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));

const { default: presets } = await import('../../pages/api/clock-presets');
const { default: clock } = await import('../../pages/api/tournaments/[id]/clock');

const zones = (over = {}) => ({ left: [], center: [], right: [], bottom: [], ...over });
const select = (id, facts, options) => clockTile(id).select(facts, options);
const read = file => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

describe('stored shape', () => {
  it('writes a layout without settings exactly as version 1, and one with settings as version 2', () => {
    const plain = { version: 1, zones: zones({ left: ['rebuys'] }) };
    expect(normalizeClockLayout(plain)).toEqual(plain);
    expect(normalizeClockLayout({ ...plain, options: {} })).toEqual(plain);
    expect(normalizeClockLayout({ ...plain, options: { rebuys: { when: 'always' } } })).toEqual(plain);
    expect(normalizeClockLayout({ ...plain, version: 2, options: { rebuys: { when: 'on_break' } } }))
      .toEqual({ version: 2, zones: plain.zones, options: { rebuys: { when: 'on_break' } } });
  });

  it('keeps the default board the default: no layout stored, no settings invented', () => {
    expect(normalizeClockLayout(DEFAULT_CLOCK_LAYOUT)).toBeNull();
    expect(normalizeClockLayout({ ...DEFAULT_CLOCK_LAYOUT, options: { bogus: { when: 'on_break' } } })).toBeNull();
    expect(applyClockLayout({ show_payouts: true }, factoryClockLayout())).not.toHaveProperty('layout');
    expect(effectiveClockLayout({})).toEqual({ version: 1, zones: factoryClockLayout().zones });
  });

  it('stores a rule on a default tile as a custom layout, and Reset clears it', () => {
    const ruled = applyClockLayout({}, setClockTileOptions(factoryClockLayout(), 'prize_pool', { when: 'in_money' }));
    expect(ruled.layout).toEqual({ version: 2, zones: factoryClockLayout().zones, options: { prize_pool: { when: 'in_money' } } });
    expect(applyClockLayout(ruled, setClockTileOptions(effectiveClockLayout(ruled), 'prize_pool', { when: 'always' }))).not.toHaveProperty('layout');
  });

  it('drops unknown rules, settings a tile does not take, settings of tiles that are not placed, and unsafe text', () => {
    const clean = normalizeClockLayout({ zones: zones({ left: ['custom_text', 'total_entries'], right: ['custom_image'] }), options: {
      custom_text: { when: 'sometimes', text: `  Hello\n<script>alert(1)</script>\u0007 ${'x'.repeat(300)}`, image: 'img-1', extra: true },
      total_entries: { text: 'Not Allowed', image: 'img-1', when: 'final_table' },
      custom_image: { image: '../../etc/passwd' }, rebuys: { when: 'on_break' }, __proto__: { when: 'on_break' } } });
    expect(Object.keys(clean.options)).toEqual(['custom_text', 'total_entries']);
    expect(clean.options.total_entries).toEqual({ when: 'final_table' });
    expect(Object.keys(clean.options.custom_text)).toEqual(['text']);
    expect(clean.options.custom_text.text).toHaveLength(CLOCK_TEXT_MAX);
    expect(clean.options.custom_text.text).not.toMatch(/[<>\n\u0007]/);
    expect(clean.options.custom_text.text.startsWith('Hello script alert(1) /script')).toBe(true);
    for (const bad of [null, 'x', 7, [], { custom_text: 'x' }, { custom_text: [] }]) {
      expect(normalizeClockLayout({ zones: zones({ left: ['custom_text'] }), options: bad })).toEqual({ version: 1, zones: zones({ left: ['custom_text'] }) });
    }
    expect(normalizeClockLayout({ zones: zones({ right: ['custom_image'] }), options: { custom_image: { image: 'clock-image-m1x' } } }).options.custom_image).toEqual({ image: 'clock-image-m1x' });
  });

  it('keeps settings through the switch helpers and the reader used by every screen', () => {
    const saved = { show_payouts: false, layout: { version: 2, zones: zones({ left: ['custom_text'], right: ['prize_pool'] }), options: { custom_text: { text: 'Hi' } } } };
    expect(normalizeClockDisplayOptions(saved).layout).toEqual(saved.layout);
    expect(effectiveClockLayout(saved).options).toEqual({ custom_text: { text: 'Hi' } });
  });
});

describe('clock-presets API validates settings on write', () => {
  const manager = staffRow('manager', 12, 'manager');
  beforeEach(() => harness.reset({ commander_staff: [manager], commander_clock_presets: [] }));
  it('stores only clean settings', async () => {
    const res = await call(presets, { method: 'POST', headers: await staffHeader(manager), body: { name: 'Room Board', display_options: {
      layout: { version: 2, zones: zones({ left: ['custom_text', 'nope'], bottom: ['announcements_ticker', 'chip_leaders'] }),
        options: { custom_text: { text: '<img src=x onerror=1> Welcome {players_remaining}', when: 'on_break', junk: 1 }, announcements_ticker: { when: 'never' }, nope: { when: 'on_break' } } } } } });
    expect(res.statusCode).toBe(201);
    expect(harness.db.tables.commander_clock_presets[0].display_options.layout).toEqual({ version: 2, zones: zones({ left: ['custom_text'], bottom: ['announcements_ticker'] }),
      options: { custom_text: { when: 'on_break', text: 'img src=x onerror=1 Welcome {players_remaining}' } } });
  });
});

describe('Show When', () => {
  it('offers exactly the fixed list, in Title Case', () => {
    expect(CLOCK_SHOW_WHEN.map(rule => rule.label)).toEqual(['Always', 'Registration Open', 'Near The Bubble', 'In The Money', 'On Break', 'Final Table', 'Level Before Color Up']);
    expect(CLOCK_SAMPLE_MOMENTS.map(moment => moment.label)).toEqual(['Level 1', 'Bubble', 'Break', 'Final Table', 'Large Numbers']);
  });

  it('reads real facts only: a moment the feed did not report is not happening', () => {
    for (const rule of CLOCK_SHOW_WHEN) expect(clockShowWhen(rule.id, {}), rule.id).toBe(rule.id === 'always');
    expect(clockShowWhen(undefined, {})).toBe(true);
    expect(clockShowWhen('made_up', { onBreak: true })).toBe(false);
    const field = (playersRemaining, placesPaid = 30) => ({ playersRemaining, placesPaid });
    expect([34, 33, 31, 30].map(n => clockShowWhen('near_bubble', field(n)))).toEqual([false, true, true, false]);
    expect([221, 220, 201].map(n => clockShowWhen('near_bubble', field(n, 200)))).toEqual([false, true, true]);
    expect([31, 30, 1, 0].map(n => clockShowWhen('in_money', field(n)))).toEqual([false, true, true, false]);
    expect(clockShowWhen('in_money', { playersRemaining: 5 })).toBe(false);
    expect(clockShowWhen('registration_open', { registrationOpen: true })).toBe(true);
    expect(clockShowWhen('on_break', { onBreak: true })).toBe(true);
    expect(clockShowWhen('final_table', { finalTable: true })).toBe(true);
    expect(clockShowWhen('before_color_up', { levelBeforeColorUp: true })).toBe(true);
  });

  it('derives the moments from the feed', () => {
    const structure = [{ small_blind: 100, big_blind: 200, duration: 20 }, { is_break: true, duration: 10, label: 'Color Up' }, { small_blind: 200, big_blind: 400, duration: 20 }, { is_break: true, duration: 10 }];
    const at = (levelIndex, extra = {}) => buildClockFacts({ tournament: { late_registration_levels: 1, status: 'running' }, blindStructure: structure, levelIndex, started: true, ...extra });
    expect(at(0)).toMatchObject({ levelBeforeColorUp: true, onBreak: false, finalTable: false, handForHand: false, registrationOpen: true });
    expect(at(1)).toMatchObject({ levelBeforeColorUp: false, onBreak: true });
    expect(at(2)).toMatchObject({ levelBeforeColorUp: false, onBreak: false, registrationOpen: false });
    expect(at(2, { alerts: { on_break: true, final_table: true, hand_for_hand: true } })).toMatchObject({ onBreak: true, finalTable: true, handForHand: true });
    expect(buildClockFacts({ started: false }).registrationOpen).toBe(true);
  });

  it('gives every sample moment the rule it is named for', () => {
    const on = moment => CLOCK_SHOW_WHEN.filter(rule => rule.id !== 'always' && clockShowWhen(rule.id, clockSampleFacts(moment))).map(rule => rule.id);
    expect(on('level')).toEqual(['registration_open']);
    expect(on('bubble')).toEqual(['near_bubble']);
    expect(on('break')).toEqual(['registration_open', 'on_break']);
    expect(on('final_table')).toEqual(['in_money', 'final_table']);
    expect(clockSampleFacts('large').totalChips).toBeGreaterThan(1e9);
  });
});

describe('Custom Text', () => {
  it('fills live tokens from the same facts the tiles read and leaves unknown words as typed', () => {
    const facts = { playersRemaining: 64, totalEntries: 128, placesPaid: 15, prizePool: 12500, level: 4, blindsText: '300 / 600' };
    expect(renderClockText('{players_remaining} Of {total_entries} Left, {places_paid} Paid, {prize_pool} Pool', facts)).toBe('64 Of 128 Left, 15 Paid, $12,500 Pool');
    expect(renderClockText('Level {level}: {blinds}', facts)).toBe('Level 4: 300 / 600');
    expect(renderClockText('{first_place} {nope} {Players_Remaining} {custom_text}', facts)).toBe('-- {nope} {Players_Remaining} {custom_text}');
    expect(renderClockText('', facts)).toBe('');
    expect(CLOCK_TEXT_TOKENS.map(token => token.id)).toEqual(expect.arrayContaining(['players_remaining', 'places_paid', 'prize_pool', 'level', 'blinds']));
    for (const token of CLOCK_TEXT_TOKENS) expect(token.label, token.id).toMatch(/^[A-Z]/);
  });

  it('cleans what a room types', () => {
    expect(sanitizeClockText('  a\t\n b <b>c</b>  ')).toBe('a b b c /b');
    expect(sanitizeClockText('x'.repeat(500))).toHaveLength(CLOCK_TEXT_MAX);
    for (const bad of [null, undefined, 7, {}, []]) expect(sanitizeClockText(bad)).toBe('');
  });

  it('hides on a live TV with no text, and shows a placeholder only in the preview', () => {
    expect(select('custom_text', buildClockFacts({}), {})).toBeNull();
    expect(select('custom_text', buildClockFacts({}), { text: 'Good Luck' })).toBe('Good Luck');
    expect(select('custom_text', clockSampleFacts(), {})).toBe('Your Text Here');
  });
});

describe('facts for the new tiles', () => {
  const extras = {
    reentries: 0, last_eliminated: { name: 'Jordan P.', place: 12 }, seating: { tables: 3, seated: 25, open_seats: 2 },
    league: { name: 'Winter League', standings: [{ rank: 1, name: 'Alex R.', points: 1250 }, { name: '', points: 5 }, { name: 'Sam T.', points: 900 }] },
    mystery_bounty: { tiers: [{ amount: 10000, remaining: 1 }, { amount: 500, remaining: 0 }, { amount: 100, remaining: 12 }] },
    next_tournament: { name: 'Saturday Deepstack', scheduled_start: '2026-12-19T19:00:00-06:00', buyin_amount: 100, buyin_fee: 20, time_zone: 'America/Chicago' },
  };
  it('turns the feed extras into tile values', () => {
    const facts = buildClockFacts({ extras, alerts: { hand_for_hand: true } });
    expect(select('re_entries', facts)).toBe('0');
    expect(select('last_eliminated', facts)).toBe('Jordan P.');
    expect(select('hand_for_hand', facts)).toBe('In Progress');
    expect(select('seating', facts)).toEqual([{ label: 'Tables', value: '3' }, { label: 'Seats Filled', value: '25' }, { label: 'Open Seats', value: '2' }]);
    expect(select('league_standings', facts)).toEqual([{ label: '1. Alex R.', value: '1,250' }, { label: '2. Sam T.', value: '900' }]);
    expect(clockTile('league_standings').heading(facts)).toBe('Winter League');
    expect(select('mystery_bounties', facts)).toEqual([{ label: '$10,000', value: '1 Left' }, { label: '$100', value: '12 Left' }]);
    expect(select('next_tournament', facts)).toEqual({ lines: ['Saturday Deepstack', 'Sat 7:00 PM · $100 + $20'] });
  });

  it('hides every new tile when its record is absent, null or empty', () => {
    const ids = ['re_entries', 'last_eliminated', 'hand_for_hand', 'seating', 'league_standings', 'mystery_bounties', 'next_tournament', 'sponsor_logos', 'announcements_ticker', 'custom_text', 'custom_image'];
    for (const input of [{}, { extras: {} }, { extras: { reentries: null, last_eliminated: null, seating: null, league: null, mystery_bounty: null, next_tournament: null }, alerts: {}, feeds: { sponsors: [], announcements: [], slideImages: {} } },
      { extras: { last_eliminated: { name: '  ' }, seating: { tables: 0 }, league: { standings: [] }, mystery_bounty: { tiers: [{ amount: 100, remaining: 0 }] }, next_tournament: { name: '' } } }]) {
      const facts = buildClockFacts(input);
      for (const id of ids) expect(select(id, facts, { image: 'missing' }), `${id} ${JSON.stringify(input)}`).toBeNull();
    }
  });

  it('reads sponsors, announcements and images from the room feeds', () => {
    const facts = buildClockFacts({ feeds: { sponsors: [{ name: 'Felt Co', image: null }], announcements: ['Dinner At Six'], slideImages: { 'img-1': 'https://example.test/a.png' } } });
    expect(select('sponsor_logos', facts)).toEqual([{ name: 'Felt Co', image: null }]);
    expect(select('announcements_ticker', facts)).toEqual(['Dinner At Six']);
    expect(select('custom_image', facts, { image: 'img-1' })).toEqual({ src: 'https://example.test/a.png' });
    expect(select('custom_image', facts, { image: 'other' })).toBeNull();
    expect(select('custom_image', facts, {})).toBeNull();
  });

  it('names the feeds a layout needs, and none for the default board', () => {
    expect(clockLayoutFeeds(null)).toEqual({ extras: [], slides: [], announcements: [] });
    expect(clockLayoutFeeds({ zones: zones({ left: ['total_entries', 'rebuys'] }) })).toEqual({ extras: [], slides: [], announcements: [] });
    expect(clockLayoutFeeds({ zones: zones({ left: ['re_entries', 'seating'], right: ['sponsor_logos', 'custom_image', 'next_tournament'], bottom: ['announcements_ticker'] }) }))
      .toEqual({ extras: ['re_entries', 'seating', 'next_tournament'], slides: ['sponsor_logos', 'custom_image'], announcements: ['announcements_ticker'] });
    expect(CLOCK_TILES.filter(tile => tile.feed === 'extras').map(tile => tile.id).sort()).toEqual([...CLOCK_EXTRA_TILES].sort());
  });

  it('uses the room\'s existing sponsor slides, schedules and expiry', () => {
    const slides = [
      { id: 'a', title: 'Felt Co Ad', sponsor_name: 'Felt Co', category: 'sponsor', image_url: 'https://example.test/a.png', active: true, duration_seconds: 12 },
      { id: 'b', title: 'Break Ad', category: 'sponsor', active: true, schedule_mode: 'tournament_break' },
      { id: 'c', title: 'Off', category: 'sponsor', active: false },
      { id: 'd', title: 'Flyer', category: 'flyer', image_url: 'data:image/png;base64,AAAA', active: false },
      { id: 'e', title: 'Ended', category: 'sponsor', active: true, ends_at: '2020-01-01T00:00:00Z' },
    ];
    expect(clockSponsorsFromSlides(slides)).toEqual([{ id: 'a', name: 'Felt Co', image: 'https://example.test/a.png', seconds: 12 }]);
    expect(clockSponsorsFromSlides(slides, { onBreak: true }).map(s => s.id)).toEqual(['a', 'b']);
    expect(clockSlideImages(slides)).toEqual({ a: 'https://example.test/a.png', d: 'data:image/png;base64,AAAA' });
    expect(clockAnnouncementLines([{ message: ' Dinner  At Six ' }, { title: 'Title Only' }, { message: 'Old', expires_at: '2020-01-01T00:00:00Z' }, { message: '' }, null], Date.parse('2026-12-13T00:00:00Z')))
      .toEqual(['Dinner At Six', 'Title Only']);
  });
});

describe('late registration follows the clock, unscheduled breaks included', () => {
  const structure = [{ duration: 20 }, { duration: 20 }, { is_break: true, duration: 10 }, { duration: 20 }];
  const now = Date.parse('2026-12-13T20:00:00Z');
  const feed = (over = {}) => lateRegistrationFeed({ tournament: { status: 'running', late_registration_levels: 2 }, blindStructure: structure,
    currentLevelIndex: 0, remainingSeconds: 300, clockState: { isRunning: true }, nowMs: now, ...over });

  it('counts the rest of this level, the levels left and the break after the last one', () => {
    expect(feed()).toEqual({ at_ms: now, open: true, seconds_left: 300 + 1200 + 600, counting: true });
    expect(feed({ currentLevelIndex: 1, remainingSeconds: 60 })).toMatchObject({ open: true, seconds_left: 660 });
    expect(feed({ currentLevelIndex: 2, remainingSeconds: 45 })).toMatchObject({ open: true, seconds_left: 45 });
    expect(feed({ currentLevelIndex: 3, remainingSeconds: 45 })).toMatchObject({ open: false, seconds_left: null, counting: false });
  });

  it('adds an unscheduled break\'s remaining time and keeps counting through it', () => {
    const onBreak = { isRunning: false, on_break: true, break_ends_at: new Date(now + 240000).toISOString() };
    expect(feed({ clockState: onBreak })).toMatchObject({ open: true, seconds_left: 2100 + 240, counting: true });
    expect(feed({ clockState: { isRunning: false, on_break: true } })).toMatchObject({ seconds_left: 2100, counting: false });
    expect(feed({ tournament: { status: 'paused', late_registration_levels: 2 }, clockState: { isRunning: false } })).toMatchObject({ open: true, seconds_left: 2100, counting: false });
  });

  it('reports nothing it does not know', () => {
    expect(lateRegistrationFeed({ tournament: { status: 'running', late_registration_levels: 0 } })).toBeNull();
    expect(feed({ tournament: { status: 'registration', late_registration_levels: 2 } })).toMatchObject({ open: true, seconds_left: null });
    expect(feed({ tournament: { status: 'completed', late_registration_levels: 2 } })).toMatchObject({ open: false, seconds_left: null });
    expect(feed({ remainingSeconds: null })).toMatchObject({ open: true, seconds_left: null });
  });

  it('is what the tile shows: counted down from the report while counting, held while stopped', () => {
    const facts = (report, nowMs) => buildClockFacts({ tournament: { late_registration_levels: 2, status: 'running' }, blindStructure: structure, levelIndex: 0,
      levelSeconds: 300, started: true, nowMs, lateRegistration: report });
    expect(select('late_registration', facts({ open: true, seconds_left: 2340, counting: true, at_ms: now }, now + 40000))).toBe('38:20');
    expect(select('late_registration', facts({ open: true, seconds_left: 2340, counting: false, at_ms: now }, now + 40000))).toBe('39:00');
    expect(select('late_registration', facts({ open: false, seconds_left: null, counting: false, at_ms: now }, now))).toBe('Closed');
    expect(select('late_registration', facts({ open: true, seconds_left: null, counting: false, at_ms: now }, now))).toBe('Through Level 2');
    // An older feed without the report keeps the schedule-based countdown.
    expect(select('late_registration', facts(undefined, now))).toBe('25:00');
  });
});

describe('entry records and name privacy', () => {
  const entries = [
    { id: 1, player_name: 'Alex Rivera', status: 'active', table_number: 1, seat_number: 1 },
    { id: 2, player_name: 'Sam Taylor', status: 'seated', table_number: 1, seat_number: 2, metadata: { is_reentry: true } },
    { id: 3, player_name: 'Jordan Patel', status: 'eliminated', finish_position: 9, eliminated_at: '2026-12-13T20:00:00Z', is_reentry: true },
    { id: 4, player_name: 'Riley Morgan Stone', status: 'eliminated', finish_position: 8, eliminated_at: '2026-12-13T20:05:00Z', metadata: { ticket_name: 'Riley Stone' } },
    { id: 5, player_name: 'Casey Void', status: 'cancelled', metadata: { is_reentry: true }, eliminated_at: '2026-12-13T21:00:00Z' },
    { id: 6, player_name: 'Pat Lee', status: 'registered', table_number: 2, seat_number: 4 },
    { id: 7, player_name: 'Bagged Player', status: 'bagged' },
  ];
  it('counts separate re-entry records, finds the latest elimination and sums open seats', () => {
    const out = entryClockExtras(entries, { seatsByTable: { 1: 8 }, defaultSeats: 9 });
    expect(out.reentries).toBe(2);
    expect(out.last_eliminated).toEqual({ name: 'Riley S.', place: 8 });
    expect(out.seating).toEqual({ tables: 2, seated: 3, open_seats: 6 + 8 });
  });

  it('gives a stranger the public alias and the room its own full name', () => {
    expect(entryClockExtras(entries, { tiles: ['last_eliminated'] })).toEqual({ last_eliminated: { name: 'Riley S.', place: 8 } });
    expect(entryClockExtras(entries, { tiles: ['last_eliminated'], fullNames: true }).last_eliminated.name).toBe('Riley Stone');
    expect(entryClockExtras([], {})).toEqual({ reentries: 0, last_eliminated: null, seating: null });
    expect(entryClockExtras(entries, { tiles: ['re_entries'] })).toEqual({ reentries: 2 });
  });

  it('lists only mystery bounty tiers that still have envelopes, largest first', () => {
    expect(mysteryClockExtras({ tiers: [{ amount: 100, remaining: 5 }, { amount: 5000, remaining: 0 }, { amount: 1000, remaining: 1 }] }))
      .toEqual({ tiers: [{ amount: 1000, remaining: 1 }, { amount: 100, remaining: 5 }] });
    for (const none of [null, {}, { tiers: [] }, { tiers: [{ amount: 100, remaining: 0 }] }]) expect(mysteryClockExtras(none)).toBeNull();
    expect(requestedClockExtras('seating, RE_ENTRIES ,drop table,payouts')).toEqual(['re_entries', 'seating']);
    expect(requestedClockExtras(undefined)).toEqual([]);
  });
});

describe('the public clock feed', () => {
  const T = 'tournament-phase2';
  const other = staffRow('floor-9', 99, 'floor'), own = staffRow('floor-7', 7, 'floor');
  beforeEach(() => harness.reset({
    commander_staff: [other, own],
    commander_tournaments: [{ id: T, venue_id: 7, name: 'Open', status: 'running', current_level: 0, current_entries: 4, players_remaining: 2,
      late_registration_levels: 1, buyin_amount: 100, tournament_type: 'freezeout',
      blind_structure: [{ small_blind: 100, big_blind: 200, duration: 20 }, { is_break: true, duration: 10 }, { small_blind: 200, big_blind: 400, duration: 20 }],
      settings: { clock_state: { isRunning: true, levelStartedAt: new Date(Date.now() - 60000).toISOString() } } }],
    commander_tournament_entries: [
      { id: 'e1', tournament_id: T, player_name: 'Alex Rivera', status: 'active', table_number: 1, seat_number: 1 },
      { id: 'e2', tournament_id: T, player_name: 'Sam Taylor', status: 'active', table_number: 1, seat_number: 2, metadata: { is_reentry: true } },
      { id: 'e3', tournament_id: T, player_name: 'Jordan Patel', status: 'eliminated', finish_position: 3, eliminated_at: '2026-12-13T20:00:00Z' },
    ],
    commander_tables: [], commander_leagues: [], commander_league_standings: [], poker_venues: [{ id: 7, name: 'Room', timezone: 'America/Chicago' }],
  }));
  const get = (query, headers = {}) => call(clock, { method: 'GET', query: { id: T, ...query }, headers });

  it('reports late registration on every read and extras only when asked, only the tiles asked for', async () => {
    const plain = await get({});
    expect(plain.statusCode).toBe(200);
    expect(plain.body.data).not.toHaveProperty('extras');
    expect(plain.body.data.clock.lateRegistration).toMatchObject({ open: true, counting: true });
    expect(plain.body.data.clock.lateRegistration.seconds_left).toBeGreaterThan(1700);
    expect(plain.body.data.clock.lateRegistration.seconds_left).toBeLessThanOrEqual(1740);
    const asked = await get({ include: 'extras', tiles: 're_entries,seating,unknown' });
    expect(asked.body.data.extras).toEqual({ reentries: 1, seating: { tables: 1, seated: 2, open_seats: 7 } });
    expect((await get({ include: 'extras' })).body.data.extras).toEqual({});
  });

  it('gives a stranger the alias of the last player eliminated, and the room\'s own staff the name', async () => {
    const stranger = await get({ include: 'extras', tiles: 'last_eliminated' });
    expect(stranger.body.data.extras.last_eliminated).toEqual({ name: 'Jordan P.', place: 3 });
    expect(JSON.stringify(stranger.body)).not.toContain('Jordan Patel');
    const otherRoom = await get({ include: 'extras', tiles: 'last_eliminated' }, await staffHeader(other));
    expect(otherRoom.body.data.extras.last_eliminated.name).toBe('Jordan P.');
    const ownRoom = await get({ include: 'extras', tiles: 'last_eliminated' }, await staffHeader(own));
    expect(ownRoom.body.data.extras.last_eliminated.name).toBe('Jordan Patel');
  });

  it('shows the live mystery count on a wall tile without revealing sealed prize amounts', async () => {
    const event = harness.db.tables.commander_tournaments[0];
    event.tournament_type = 'mystery_bounty';
    event.settings.mystery_bounty = { enabled: true, tiers: [{ amount: 987654, total_count: 5, drawn_count: 2 }] };
    const res = await get({ include: 'extras', tiles: 'mystery_bounties' });
    expect(res.statusCode).toBe(200);
    const extras = res.body.data.extras;
    expect(extras.mystery_bounty).toEqual({ remaining_envelopes: 3 });
    expect(select('mystery_bounties', buildClockFacts({ extras }))).toEqual([{ label: 'Remaining', value: '3' }]);
    expect(JSON.stringify(res.body)).not.toContain('987654');
    expect(mysteryClockExtras({remaining_envelopes:0})).toBeNull();
  });

  it('leaves a record that does not exist out instead of inventing one', async () => {
    const res = await get({ include: 'extras', tiles: 'mystery_bounties,next_tournament,league_standings' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.extras.mystery_bounty).toBeNull();
    expect(res.body.data.extras.next_tournament ?? null).toBeNull();
    expect(res.body.data.extras.league ?? null).toBeNull();
  });
});

describe('wiring', () => {
  it('the TV asks for room records through the shared hook and passes the feed\'s own late registration and alerts', () => {
    const tv = read('pages/commander/tournaments/[id]/clock-display.js');
    expect(tv).toContain('useClockTileFeeds({');
    expect(tv).toContain('extras: tileFeeds.extras, feeds: tileFeeds.feeds, lateRegistration: clock.late_registration');
    expect(tv).toContain('late_registration: clockInfo.lateRegistration');
    expect(read('pages/api/tournaments/[id]/floor-view.js')).toContain('late_registration: lateRegistrationFeed(');
    const hook = read('src/lib/commander/useClockTileFeeds.js');
    expect(hook).toContain('/api/commander/displays/slides?venue_id=');
    expect(hook).toContain('/api/commander/announcements?venue_id=');
  });

  it('the guided tour on Tournament Clocks covers the Elements builder', () => {
    const page = read('pages/commander/displays/index.js');
    for (const title of ['Build The Clock', 'Room Tiles', 'Custom Text And Image', 'Show When']) expect(page).toContain(`title: '${title}'`);
    expect(page).toContain(`target: '[data-tour="cs-elements"]'`);
    expect(read('src/components/commander/displays/ClockElementsBuilder.jsx')).toContain('data-tour="cs-elements"');
  });

  it('no em dash or emoji in what the new files show', () => {
    for (const file of ['src/lib/commander/clockLayout.js', 'src/lib/commander/clockExtras.js', 'src/lib/commander/useClockTileFeeds.js',
      'src/components/commander/displays/ClockElementsBuilder.jsx', 'src/components/commander/displays/TournamentClockBoard.jsx']) {
      expect(read(file), file).not.toMatch(/[—\u{1F300}-\u{1FAFF}]/u);
    }
  });
});
