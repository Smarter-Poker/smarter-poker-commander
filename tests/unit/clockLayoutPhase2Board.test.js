// @vitest-environment jsdom
/**
 * Clock Builder Phase 2: the board draws tile settings, Show When rules, the
 * room tiles and every sample moment, and the default board is unchanged.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLOCK_SAMPLE_MOMENTS } from '../../src/lib/commander/clockLayout';
import TournamentClockBoard, { ClockThemePreview } from '../../src/components/commander/displays/TournamentClockBoard';

const zones = (over = {}) => ({ left: [], center: [], right: [], bottom: [], ...over });

describe('the board', () => {
  let root, host;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  const props = { countdown: '15:00', level: 3, totalEntries: 128, playersRemaining: 64, averageStack: 30000, totalChips: 1920000,
    blinds: '100 / 200', prizePool: 5000, payouts: [{ place: 1, amount: 2500 }], nextBreak: '60:00', leaders: [{ name: 'A', chips: 5 }] };
  const render = extra => act(() => root.render(React.createElement(TournamentClockBoard, { ...props, ...extra })));
  const tiles = () => [...host.querySelectorAll('[data-clock-tile]')].map(el => el.getAttribute('data-clock-tile'));

  it('shows a ruled tile only while its moment is real, and gives an emptied rail back', () => {
    const layout = { version: 2, zones: zones({ left: ['total_entries', 'rebuys'], right: ['buy_in'], bottom: ['chip_leaders'] }),
      options: { rebuys: { when: 'on_break' }, buy_in: { when: 'final_table' }, chip_leaders: { when: 'on_break' } } };
    render({ layout, facts: { rebuys: 4, buyIn: 100 } });
    expect(tiles()).toEqual(['total_entries']);
    expect(host.querySelector('[aria-label="Tournament Payouts And Break"]')).toBeNull();
    render({ layout, facts: { rebuys: 4, buyIn: 100, onBreak: true } });
    expect(tiles()).toEqual(['total_entries', 'rebuys', 'chip_leaders']);
    render({ layout, facts: { rebuys: 4, buyIn: 100, finalTable: true } });
    expect(tiles()).toEqual(['total_entries', 'buy_in']);
  });

  it('draws custom text with live values, the chosen image, sponsors and the announcements strip', () => {
    const layout = { version: 2, zones: zones({ left: ['custom_text', 'custom_image'], right: ['sponsor_logos', 'next_tournament'], bottom: ['announcements_ticker'] }),
      options: { custom_text: { text: 'Level {level}: {players_remaining} Left' }, custom_image: { image: 'img-1' } } };
    render({ layout, facts: { slideImages: { 'img-1': 'https://example.test/poster.png' }, sponsors: [{ name: 'Felt Co', image: null }],
      announcements: ['Dinner At Six'], nextTournament: { name: 'Deepstack', detail: 'Sat 7:00 PM' } } });
    expect(host.querySelector('[data-clock-tile="custom_text"]').textContent).toBe('Level 3: 64 Left');
    expect(host.querySelector('[data-clock-tile="custom_image"] img').getAttribute('src')).toBe('https://example.test/poster.png');
    expect(host.querySelector('[data-clock-tile="sponsor_logos"]').textContent).toBe('Sponsored ByFelt Co');
    expect(host.querySelector('[data-clock-tile="next_tournament"]').textContent).toBe('Next TournamentDeepstackSat 7:00 PM');
    expect(host.querySelector('[data-clock-tile="announcements_ticker"]').textContent).toContain('Dinner At Six');
    expect(host.innerHTML).not.toContain('<script');
    // With the room feeds gone, the same layout shows only what is still real.
    render({ layout, facts: {} });
    expect(tiles()).toEqual(['custom_text']);
  });

  it('previews every sample moment without an empty frame, and the default board is untouched by settings support', () => {
    act(() => root.render(React.createElement(ClockThemePreview, { theme: {}, displayOptions: {} })));
    const standard = host.innerHTML;
    for (const moment of CLOCK_SAMPLE_MOMENTS) {
      act(() => root.render(React.createElement(ClockThemePreview, { theme: {}, scene: moment.id,
        displayOptions: { layout: { version: 1, zones: zones({ left: ['re_entries', 'last_eliminated', 'seating'], right: ['league_standings', 'mystery_bounties', 'next_tournament'], bottom: ['custom_text'] }) } } })));
      expect(tiles(), moment.id).toHaveLength(7);
    }
    act(() => root.render(React.createElement(ClockThemePreview, { theme: {}, displayOptions: {}, scene: 'level' })));
    expect(host.innerHTML).toBe(standard);
  });
});
