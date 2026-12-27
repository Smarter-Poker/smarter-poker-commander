/**
 * Security leftovers lane (2026-12-10): pure helpers and source pins for the
 * fixes that have no cheap handler harness (home-game routes run through the
 * user-scoped RPC bridge; seat draws need a full tournament).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fieldsError, isHttpUrl } from '../../src/lib/commander/inputBounds';
import { homeEventInputError, homeGroupInputError } from '../../src/lib/commander/homeGameInput';
import { venuePostInputError } from '../../src/lib/commander/venuePostInput';
import { secureShuffle, securePick } from '../../src/lib/commander/secureShuffle';
import { timecardEditError } from '../../pages/api/time-clock.js';

const src = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('inputBounds', () => {
  it('accepts only http(s) addresses', () => {
    expect(isHttpUrl('https://cdn.example.invalid/a.png')).toBe(true);
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://x', '', 42, `https://x/${'a'.repeat(2100)}`]) {
      expect(isHttpUrl(bad)).toBe(false);
    }
  });
  it('checks each rule type', () => {
    expect(fieldsError({ a: 'x'.repeat(11) }, { a: { type: 'text', max: 10 } })).toMatch(/At Most/);
    expect(fieldsError({ a: '7' }, { a: { type: 'number', integer: true, min: 1, max: 9 } })).toBeNull();
    expect(fieldsError({ a: true }, { a: { type: 'number' } })).toMatch(/Number/);
    expect(fieldsError({ a: 'yes' }, { a: { type: 'bool' } })).toMatch(/True Or False/);
    expect(fieldsError({ a: { x: 'y'.repeat(100) } }, { a: { type: 'json', maxBytes: 50 } })).toMatch(/Too Large/);
    expect(fieldsError({ a: [] }, { a: { type: 'json', maxBytes: 50 } })).toMatch(/Object/);
    expect(fieldsError({}, { a: { type: 'text', max: 5, required: true } })).toMatch(/Required/);
    expect(fieldsError({ a: '2026-13-45' }, { a: { type: 'date' } })).toMatch(/Date/);
  });
});

describe('home-game groups and events', () => {
  it('refuses oversized settings, text and seat counts', () => {
    expect(homeEventInputError({ settings: { x: 'y'.repeat(9000) } })).toMatch(/Too Large/);
    expect(homeEventInputError({ max_players: 5000 })).toMatch(/At Most/);
    expect(homeEventInputError({ special_rules: 'x'.repeat(3000) })).toMatch(/At Most/);
    expect(homeGroupInputError({ name: 'Friday Game', profile_photo_url: 'javascript:alert(1)' })).toMatch(/Web Address/);
  });
  it('accepts an ordinary event and group', () => {
    expect(homeEventInputError({ title: 'Friday', scheduled_date: '2026-12-18', start_time: '7:00 PM', max_players: 9, buyin_min: 100, settings: {} })).toBeNull();
    expect(homeGroupInputError({ name: 'Friday Game', profile_photo_url: 'https://cdn.example.invalid/logo.png', max_players: 9 })).toBeNull();
  });
  it('home game posts keep only http(s) media', () => {
    const route = src('pages/api/home-games/[id]/posts.js');
    expect(route).toMatch(/filter\(u => isHttpUrl\(u\)\)/);
    expect(route).toMatch(/!isHttpUrl\(video_url\)/);
  });
  it('only the event host sees the address on RSVP reads and no approval DM includes it', () => {
    const route = src('pages/api/home-games/rsvps/[id].js');
    expect(route).toContain('const viewerEvent = isEventHost ? event : { ...event, address: null');
    expect(route).not.toContain('${event.address}');
    expect(route).toContain('contact me directly');
  });
});

describe('venue posts', () => {
  it('requires content on create but not on edit', () => {
    expect(venuePostInputError({})).toMatch(/Required/);
    expect(venuePostInputError({}, { partial: true })).toBeNull();
    expect(venuePostInputError({ content: 'x', image_urls: Array(11).fill('https://a.example.invalid/x') })).toMatch(/At Most 10/);
  });
});

describe('seat draws', () => {
  it('shuffle and pick use the injected generator, never Math.random', () => {
    const calls = [];
    const rand = (n) => { calls.push(n); return 0; };
    expect(secureShuffle([1, 2, 3, 4], rand)).toEqual([2, 3, 4, 1]);
    expect(calls).toEqual([4, 3, 2]);
    expect(securePick(['a', 'b'], () => 1)).toBe('b');
    expect(securePick([], () => 0)).toBeUndefined();
  });
  it('the seat-draw routes no longer call Math.random', () => {
    for (const p of ['pages/api/tournaments/[id]/seat-draw.js', 'pages/api/tournaments/[id]/resume-day.js', 'pages/api/tournaments/[id]/balance-suggest.js']) {
      expect(src(p)).not.toMatch(/Math\.random/);
    }
  });
  it('the default shuffle is a permutation', () => {
    const out = secureShuffle([...Array(50).keys()]);
    expect([...out].sort((a, b) => a - b)).toEqual([...Array(50).keys()]);
  });
});

describe('timecard corrections', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  it('refuses a non-time, a future time, a long break and long notes', () => {
    expect(timecardEditError({ clock_in: 'soon' }, now)).toMatch(/Clock-In/);
    expect(timecardEditError({ clock_out: '2026-12-11T12:00:00Z' }, now)).toMatch(/Clock-Out/);
    expect(timecardEditError({ break_minutes: 5000 }, now)).toMatch(/Break/);
    expect(timecardEditError({ notes: 'x'.repeat(2000) }, now)).toMatch(/Notes/);
    expect(timecardEditError({ clock_in: '2026-12-10T08:00:00Z', clock_out: '2026-12-10T11:00:00Z', break_minutes: 30 }, now)).toBeNull();
  });
});

describe('source pins', () => {
  it('registration no longer carries a service-role user enumerator', () => {
    const route = src('pages/api/create-subscription.js');
    expect(route).not.toMatch(/listUsers|auth\/v1\/admin\/users/);
  });
  it('the online qualifier import is capped', () => {
    expect(src('pages/api/tournaments/[id]/merge-flights.js')).toMatch(/rawQualifiers\.length > MAX_ONLINE_QUALIFIER_ROWS/);
  });
  it('system info sends named log columns only', () => {
    expect(src('pages/api/system-info.js')).toMatch(/from\('commander_system_log'\)\s*\n\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*\.select\('id, action, performed_by_name, created_at'\)/);
  });
  it('venue post edits are scoped by the verified session, not a second parse of the header', () => {
    const route = src('pages/api/venues/[id]/posts/[postId].js');
    expect(route).not.toMatch(/JSON\.parse\(staffSession\)/);
    expect(route).toMatch(/denyCrossVenue\(res, _staff/);
  });
});
