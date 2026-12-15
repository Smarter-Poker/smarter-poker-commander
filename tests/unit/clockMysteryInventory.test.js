// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clockMysteryInventory, mysteryClockExtras } from '../../src/lib/commander/clockMysteryInventory';
import { applyClockLayout, buildClockFacts, convertClockLayoutToGrid, effectiveClockLayout, factoryClockLayout } from '../../src/lib/commander/clockLayout';
import TournamentClockBoard from '../../src/components/commander/displays/TournamentClockBoard';

const vault = { tiers: [500, 250, 500, 200, 150, 100, 10000, 50].map(amount => ({ amount, remaining: amount === 10000 ? 0 : 1 })) };
const facts = buildClockFacts({ mysteryVault: vault });

describe('mystery prize list', () => {
  it('shares counts alone, gives the current pool precedence and honors a director unlock', () => {
    const safe = clockMysteryInventory({ mystery_bounty_unlocked: true,
      mystery_bounty_envelopes: [{ amount: 3000, count: 9 }],
      mystery_bounty: { activation_mode: 'day2', draws: [{ winner_name: 'Private' }],
        tiers: [{ id: 'private', amount: 500, count: 9, total_count: 3, drawn_count: 2, drawn: 0, winner_name: 'Private' }] } });
    expect(safe).toEqual({ activationMode: 'day2', activationLevel: 1, unlocked: true, tiers: [{ amount: 500, count: 3, drawn: 2 }] });
    expect(clockMysteryInventory({ mystery_bounty_envelopes: [{ amount: 50, count: 8, drawn: 3 }, null] }).tiers)
      .toEqual([{ amount: 50, count: 8, drawn: 3 }]);
  });
  it('retains all denominations on both feeds, merges duplicates, and never resurrects an exhausted tier', () => {
    expect(facts.mysteryRows.map(row => row.label)).toEqual(['$500', '$250', '$200', '$150', '$100', '$50']);
    expect(facts.mysteryRows[0].value).toBe('2 Left');
    const extras = { mystery_bounty: mysteryClockExtras(vault) };
    expect(buildClockFacts({ extras }).mysteryRows).toEqual(facts.mysteryRows);
    for (const mysteryVault of [null, { tiers: [] }, { tiers: [{ amount: 50, remaining: 0 }] }]) {
      expect(buildClockFacts({ extras, mysteryVault }).mysteryRows).toBeUndefined();
    }
  });
});

describe('right rail and custom clock', () => {
  let host, root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const render = (layout, current = facts) => act(() => root.render(React.createElement(TournamentClockBoard, {
    countdown: '02:00', prizePool: 5000, payouts: [{ place: 1, amount: 4000 }, { place: 2, amount: 1000 }],
    layout, facts: current, mysteryRows: current.mysteryRows,
  })));
  const payoutTicker = () => host.querySelector('aside[aria-label="Tournament Payouts And Break"] [aria-label="Payout List"]');
  const prizeRows = () => host.querySelectorAll('[data-clock-mystery-prize]');
  it('puts remaining bounties after the last place in the same ticker on the default TV, then removes them when exhausted', () => {
    render(null);
    expect(payoutTicker().textContent).toContain('2nd$1,000Mystery Bounties$5002 Left');
    expect(payoutTicker().textContent).toMatch(/\$501 Left$/);
    expect(prizeRows().length).toBe(6);
    expect(host.querySelectorAll('[data-clock-ticker="y"]').length).toBe(1);
    render(null, buildClockFacts({ mysteryVault: null }));
    expect(prizeRows().length).toBe(0);
    expect(payoutTicker().textContent).toBe('1st$4,0002nd$1,000');
  });
  it('hides an independent prize list until its Show When rule allows it, with no duplicate in payouts', () => {
    const custom = factoryClockLayout();
    custom.zones.left.push('mystery_bounties');
    custom.options = { mystery_bounties: { when: 'on_break' } };
    render(custom);
    expect(prizeRows().length).toBe(0);
    render(custom, { ...facts, onBreak: true });
    expect(prizeRows().length).toBe(6);
    expect(payoutTicker().textContent).not.toContain('Left');
  });
  it('keeps an independent scrolling list without duplicates through a save and reload of both layout modes', () => {
    const custom = factoryClockLayout();
    custom.zones.right.push('mystery_bounties');
    for (const layout of [custom, convertClockLayoutToGrid(custom)]) {
      const saved = JSON.parse(JSON.stringify(applyClockLayout({}, layout)));
      render(effectiveClockLayout(saved));
      expect(host.querySelector('[aria-label="Payout List"]').textContent).not.toContain('Left');
      expect(host.querySelector('[data-clock-tile="mystery_bounties"] [data-clock-ticker="y"]').textContent).toContain('$5002 Left');
      expect(prizeRows().length).toBe(6);
      expect(host.querySelectorAll('[data-clock-ticker="y"]').length).toBe(2);
    }
  });
});
