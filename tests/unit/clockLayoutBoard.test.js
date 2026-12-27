// @vitest-environment jsdom
/**
 * Clock Builder Phase 1: the board draws a saved layout, and a missing,
 * malformed or failing layout always leaves the approved default board up.
 */
import { createClockPulse, clockBoundary } from '../../src/lib/commander/clockPulse';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLOCK_TILES, DEFAULT_CLOCK_LAYOUT, applyClockLayout, clockTile } from '../../src/lib/commander/clockLayout';
import TournamentClockBoard, { ClockThemePreview } from '../../src/components/commander/displays/TournamentClockBoard';

const zones = (over = {}) => ({ left: [], center: [], right: [], bottom: [], ...over });

describe('the board never blanks a TV', () => {
  let root, host;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  const props = { countdown: '15:00', level: 1, totalEntries: 128, playersRemaining: 64, averageStack: 30000, totalChips: 1920000,
    blinds: '100 / 200', prizePool: 5000, payouts: [{ place: 1, amount: 2500 }], nextBreak: '60:00', leaders: [] };
  const render = extra => act(() => root.render(React.createElement(TournamentClockBoard, { ...props, ...extra })));
  const tiles = () => [...host.querySelectorAll('[data-clock-tile]')].map(el => el.getAttribute('data-clock-tile'));
  const custom = { version: 1, zones: zones({ left: ['starting_stack', 'total_entries'], right: ['buy_in'], bottom: ['chip_leaders'] }) };

  it('ticks both clocks without touching the prize rows, leaders or QR', () => {
    const source = createClockPulse();
    const prize = vi.fn(() => 2500), leader = vi.fn(() => 'Leader');
    const qr = vi.fn(() => null);
    source.publish(900);
    render({ pulse: { source, format: seconds => String(seconds), duration: 900, breakOffset: 2700 },
      payouts: [{place: 1, get amount() { return prize(); }}],
      leaders: [{get name() { return leader(); }, chips: 33000}], qr: React.createElement(qr) });
    for (const spy of [prize, leader, qr]) { expect(spy).toHaveBeenCalled(); spy.mockClear(); }
    for (const tick of [899, 898, 892]) {
      act(() => source.publish(tick));
      expect(host.querySelector('[role="timer"]').textContent).toBe(String(tick));
      expect(host.textContent).toContain(String(tick + 2700));
      for (const spy of [prize, leader, qr]) expect(spy).not.toHaveBeenCalled();
    }
    render({ countdown: 'Paused' });
    act(() => source.publish(891));
    expect(host.querySelector('[role="timer"]').textContent).toBe('Paused');
    expect(clockBoundary(892,891)).toBe(false);
    for (const [a,b] of [[301,299],[121,120],[1,0],[0,900]]) expect(clockBoundary(a,b)).toBe(true);
  });

  it('draws a custom layout in order and hides a tile whose value is absent', () => {
    render({ layout: custom, facts: { startingStack: 15000 } });
    expect(host.querySelector('[data-clock-layout="custom"]')).toBeTruthy();
    expect(tiles()).toEqual(['starting_stack', 'total_entries', 'chip_leaders']);
    expect(host.querySelector('[data-clock-tile="starting_stack"]').textContent).toBe('Starting Stack15,000');
    expect(host.textContent).not.toContain('Buy-In');
    expect(host.textContent).not.toContain('Prize Pool');
  });

  it('draws the default board for a missing, malformed or default layout', () => {
    render({});
    const standard = host.innerHTML;
    expect(standard).toContain('Total Entries');
    expect(host.querySelector('[data-clock-layout]')).toBeNull();
    expect(tiles()).toEqual([]);
    for (const layout of ['broken', { zones: { left: 'x' } }, DEFAULT_CLOCK_LAYOUT, null]) {
      render({ layout, facts: { startingStack: 15000 } });
      expect(host.innerHTML, JSON.stringify(layout)).toBe(standard);
    }
  });

  it('falls back to the default board when a tile throws, and recovers when the layout changes', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render({});
    const standard = host.innerHTML;
    const broken = new Proxy({}, { ownKeys() { throw new Error('Tile Data Exploded'); } });
    render({ layout: custom, facts: broken });
    expect(host.innerHTML).toBe(standard);
    expect(host.querySelector('[role="timer"]').textContent).toBe('15:00');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Showing Default Board'), 'Tile Data Exploded');
    render({ layout: { ...custom, zones: { ...custom.zones, left: ['total_entries'] } }, facts: { buyIn: 100 } });
    expect(tiles()).toEqual(['total_entries', 'buy_in', 'chip_leaders']);
  });

  it('previews every registry tile with sample data', () => {
    const rails = CLOCK_TILES.filter(tile => tile.zones.includes('left')).map(tile => tile.id);
    for (let i = 0; i < rails.length; i += 12) {
      const layout = { version: 1, zones: { left: rails.slice(i, i + 6), center: ['next_level', 'chip_denominations'], right: rails.slice(i + 6, i + 12), bottom: ['chip_leaders'] } };
      act(() => root.render(React.createElement(ClockThemePreview, { theme: {}, displayOptions: applyClockLayout({ chip_denominations: [{ value: 25, color: '#FFFFFF', label: '25' }] }, layout) })));
      const expected = [...layout.zones.left, ...layout.zones.right];
      expect(tiles().filter(id => id !== 'chip_leaders' && id !== 'next_level')).toEqual(expected);
      // An image tile with no picture chosen previews as its own labelled frame; every other tile shows more than its label.
      for (const id of expected) {
        const text = host.querySelector(`[data-clock-tile="${id}"]`).textContent;
        if (clockTile(id).form === 'image') expect(text, id).toBe(clockTile(id).label);
        else if (!['text', 'sponsors'].includes(clockTile(id).form)) expect(text.length, id).toBeGreaterThan(clockTile(id).label.length);
        else expect(text.length, id).toBeGreaterThan(0);
      }
    }
  });
});
