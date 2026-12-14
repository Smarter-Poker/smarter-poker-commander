/**
 * Split Clock and the Dealer And Floor View (2026-12-13):
 * src/lib/commander/compactClock.js, CompactClock.jsx, SplitClockDisplay.jsx.
 * Each half reads only its own tournament's feed and preset.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import CompactClock from '../../src/components/commander/displays/CompactClock';
import {
  compactAnteText, compactBlindsText, compactClockFromFeed, compactNextText, compactSecondsAt, compactStatusText,
  formatCompactCountdown, pickSplitTournaments,
} from '../../src/lib/commander/compactClock';

const A = 'a0000000-0000-4000-8000-00000000000a';
const B = 'b0000000-0000-4000-8000-00000000000b';
const feed = (id, over = {}) => ({
  success: true,
  data: {
    tournament: { id, name: id === A ? 'Friday Main Event' : 'Turbo Satellite', status: 'running', current_level: 3, players_remaining: id === A ? 87 : 12, current_entries: id === A ? 120 : 30, average_stack: id === A ? 41379 : 25000 },
    clock: { isRunning: true, isPaused: false, timeRemaining: id === A ? 754 : 99, levelDuration: id === A ? 20 : 10, onBreak: false },
    currentBlind: id === A ? { level: 4, smallBlind: 300, bigBlind: 600, ante: 600 } : { level: 9, smallBlind: 1000, bigBlind: 2000, ante: 250 },
    nextBlind: id === A ? { isBreak: true, duration: 15 } : { smallBlind: 1500, bigBlind: 3000, ante: 3000 },
    payouts: { prize_pool: id === A ? 24000 : 3000 },
    preset: { id: `preset-${id}`, theme: id === A ? { background: '#000000', accent: '#1054AE' } : { background: '#2A0A0A', accent: '#EF4444' }, display_options: {} },
    preset_rule: { source: id === A ? 'schedule' : 'tournament', next_change_ms: id === A ? 1765501200000 : null },
    ...over,
  },
});

describe('compact clock from one feed', () => {
  it('formats blinds, antes and the next level', () => {
    expect(compactBlindsText({ smallBlind: 300, bigBlind: 600 })).toBe('300 / 600');
    expect(compactBlindsText({ small_blind: 1000, big_blind: 2000 })).toBe('1,000 / 2,000');
    expect(compactBlindsText({ smallBet: 200, bigBet: 400 })).toBe('200 / 400 Limits');
    expect(compactAnteText({ bigBlind: 600, ante: 600 })).toBe('Big Blind Ante 600');
    expect(compactAnteText({ bigBlind: 2000, ante: 250 })).toBe('Ante 250');
    expect(compactAnteText({ bigBlind: 200, ante: 0 })).toBe('');
    expect(compactNextText({ isBreak: true, duration: 15 })).toBe('Break · 15 Min');
    expect(compactNextText({ small_blind: 400, big_blind: 800, ante: 800 })).toBe('400 / 800 · Big Blind Ante 800');
    expect(formatCompactCountdown(754)).toBe('12:34');
    expect(formatCompactCountdown(3725)).toBe('1:02:05');
  });

  it('counts down only while running', () => {
    const c = compactClockFromFeed(feed(A), 1000);
    expect(compactSecondsAt(c, 1000)).toBe(754);
    expect(compactSecondsAt(c, 11000)).toBe(744);
    const paused = compactClockFromFeed(feed(A, { clock: { isRunning: true, isPaused: true, timeRemaining: 300 } }), 1000);
    expect(compactSecondsAt(paused, 60000)).toBe(300);
    expect(compactStatusText(paused)).toBe('Paused');
    expect(compactSecondsAt(c, 1e12)).toBe(0);
  });

  it('refuses unusable feeds', () => {
    expect(compactClockFromFeed(null)).toBeNull();
    expect(compactClockFromFeed({ success: false })).toBeNull();
    expect(compactClockFromFeed({ success: true, data: { clock: {} } })).toBeNull();
  });
});

describe('split clock data isolation', () => {
  it('two tournaments keep their own preset, level, time, blinds and players', () => {
    const left = compactClockFromFeed(feed(A), 0);
    const right = compactClockFromFeed(feed(B), 0);
    expect(left).toMatchObject({ id: A, title: 'Friday Main Event', presetId: `preset-${A}`, level: 4, seconds: 754, blinds: '300 / 600', ante: 'Big Blind Ante 600', next: 'Break · 15 Min', nextIsBreak: true });
    expect(right).toMatchObject({ id: B, title: 'Turbo Satellite', presetId: `preset-${B}`, level: 9, seconds: 99, blinds: '1,000 / 2,000', ante: 'Ante 250', next: '1,500 / 3,000 · Big Blind Ante 3,000' });
    expect(left.theme.background).toBe('#000000');
    expect(right.theme.background).toBe('#2A0A0A');
    expect(left.stats.find(s => s.id === 'players_remaining').value).toBe('87 / 120');
    expect(right.stats.find(s => s.id === 'players_remaining').value).toBe('12 / 30');
    expect(left.nextChangeMs).toBe(1765501200000);
    expect(right.nextChangeMs).toBeNull();
    // Reading B again does not alter A.
    const before = JSON.stringify(left);
    compactClockFromFeed(feed(B, { tournament: { id: B, name: 'Changed', players_remaining: 1 } }), 5);
    expect(JSON.stringify(left)).toBe(before);
  });

  it('renders each half in its own colours, with its own frame and values', () => {
    const html = [A, B].map(id => {
      const c = compactClockFromFeed(feed(id), 0);
      return renderToStaticMarkup(createElement(CompactClock, { variant: 'split', theme: c.theme, title: c.title, level: c.level,
        countdown: formatCompactCountdown(c.seconds), blinds: c.blinds, ante: c.ante, next: c.next, stats: c.stats, testId: `split-clock-${id}` }));
    });
    expect(html[0]).toContain('Friday Main Event');
    expect(html[0]).not.toContain('Turbo Satellite');
    expect(html[0]).toContain('--clock-bg:#000000');
    expect(html[1]).toContain('--clock-bg:#2A0A0A');
    expect(html[1]).not.toContain('300 / 600');
    expect(html[0]).toContain('data-compact-clock="split"');
  });

  it('the dealer view shows level, time, blinds, next and ante only', () => {
    const html = renderToStaticMarkup(createElement(CompactClock, { variant: 'dealer', title: 'Friday Main Event', level: 4, countdown: '12:34',
      blinds: '300 / 600', ante: 'Big Blind Ante 600', next: 'Break · 15 Min', stats: [{ id: 'prize_pool', label: 'Prize Pool', value: '$24,000' }] }));
    for (const text of ['Level 4', '12:34', '300 / 600', 'Big Blind Ante 600', 'Break · 15 Min', 'Current Blinds', 'Next Level']) expect(html).toContain(text);
    expect(html).not.toContain('Prize Pool');
    expect(html).not.toContain('data-compact-stat');
  });

  it('picks the two tournaments it was given, else the room’s two most recent live events', () => {
    expect(pickSplitTournaments(`${A},${B}`, [])).toEqual([A, B]);
    expect(pickSplitTournaments(`${A},${A}`, [{ id: B, status: 'running', actual_start: '2026-12-12T01:00:00Z' }])).toEqual([A, B]);
    const list = [
      { id: 'old', status: 'running', actual_start: '2026-12-11T01:00:00Z' },
      { id: 'new', status: 'paused', actual_start: '2026-12-12T01:00:00Z' },
      { id: 'mid', status: 'final_table', actual_start: '2026-12-11T20:00:00Z' },
      { id: 'done', status: 'completed', actual_start: '2026-12-12T02:00:00Z' },
      { id: 'later', status: 'scheduled' },
    ];
    expect(pickSplitTournaments('', list)).toEqual(['new', 'mid']);
    expect(pickSplitTournaments('', [])).toEqual([]);
    expect(pickSplitTournaments('id;drop,../x', [])).toEqual([]);
  });

  it('each half is fetched and kept by its own id, and a failing half never clears the other', () => {
    const src = readFileSync('src/components/commander/displays/SplitClockDisplay.jsx', 'utf8');
    expect(src).toContain("setClocks(prev => ({ ...prev, [id]: clock }))");
    expect(src).toContain("if (!clock || clock.id !== id) throw new Error('Clock Feed Unusable');");
    expect(src).toContain("setFailed(prev => ({ ...prev, [id]: true }))");
    expect(src).toContain('/clock?include=preset,payouts');
    expect(readFileSync('pages/commander/displays/combined.js', 'utf8')).toContain("if (router.query.layout === 'split') return <SplitClockDisplay />;");
    expect(readFileSync('src/components/commander/tablets/DealerTools.jsx', 'utf8')).toContain("/clock-display?view=dealer'");
  });
});
