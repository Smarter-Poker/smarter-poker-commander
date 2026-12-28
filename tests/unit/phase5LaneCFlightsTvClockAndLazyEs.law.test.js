// @vitest-environment jsdom
/**
 * Phase 5 Lane C Permanent Regression Law Suite:
 *  - P5-05: Multi-Flight Day 1 -> Day 2 Bag Combine & Best-Stack-Forward TD Wizard
 *           (`CombineFlightsModal.jsx`, `combine-flights.js`, lazy mounting on TD Dashboard & Players)
 *  - P5-12: 24/7 Wall-TV OLED/QLED Pixel-Orbit Burn-In Shield
 *           (`computeTvPixelOrbitOffset`, `shouldEnableTvBurnInShield`, `useTvBurnInShield`,
 *           wired onto `pages/tv.js`, `clock-display.js`, and `seating-display.js`)
 *  - P5-14: On-Demand Spanish Dictionary Cache Pre-Warm & Async Supabase Strip on Wall-TV / Clock Display
 *           (`getCachedStaffSpanishDict`, `preloadStaffSpanishDict`, dynamic `loadSupabaseClient` in
 *           `tvRealtime.js` & `pages/tv.js`, `sdPaletteRuntime` in `clock-display.js`)
 *  - P5-17: Decompose 5,320-Line `pages/api/tournaments/[id]/clock.js` into `tournamentClockSubHandlers.js`
 *           and 3,583-Line `pages/commander/td/[tournamentId]/clock.js` into lazy `TdClockSecondaryModals.jsx`
 */
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, fireEvent, waitFor, act, cleanup } from '@testing-library/react';

import {
  TV_PIXEL_ORBIT_PERIOD_MS,
  TV_PIXEL_ORBIT_PATH,
  computeTvPixelOrbitOffset,
  shouldEnableTvBurnInShield,
  useTvBurnInShield,
} from '../../src/lib/commander/tvBurnInShield';

import StaffLanguageBridge, {
  getCachedStaffSpanishDict,
  preloadStaffSpanishDict,
  __resetStaffSpanishDictCacheForTests,
} from '../../src/components/commander/shared/StaffLanguageBridge';

import {
  STAFF_LANG_KEY,
  STAFF_LANG_EVENT,
} from '../../src/lib/commander/staffTranslate';

import {
  __setTvRealtimeSupabaseForTests,
  useTvRealtime,
} from '../../src/lib/commander/tvRealtime';

import {
  resolveFlightEntryIdentityKey,
  mergeFlightBags,
} from '../../pages/api/tournaments/[id]/combine-flights';

import CombineFlightsModal from '../../src/components/commander/tournaments/CombineFlightsModal';

import * as clockApiExports from '../../pages/api/tournaments/[id]/clock';
import * as clockSubHandlerExports from '../../src/lib/commander/tournamentClockSubHandlers';

const ROOT = path.resolve(__dirname, '../..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

afterEach(() => {
  cleanup();
});

// ============================================================================
// 1. P5-05 — Multi-Flight Day 1 -> Day 2 Bag Combine & Best-Stack-Forward TD Wizard
// ============================================================================
describe('P5-05: Multi-Flight Day 1 -> Day 2 Bag Combine & Best-Stack-Forward TD Wizard', () => {
  it('enforces strict walk-in identity isolation by default so distinct walk-ins sharing a name never merge', () => {
    const bags = [
      { id: 'bag-a1', tournament_id: 'f-1a', player_name: 'Chris Smith', current_chips: 120000 },
      { id: 'bag-b1', tournament_id: 'f-1b', player_name: 'Chris Smith', current_chips: 85000 },
      { id: 'bag-p1a', tournament_id: 'f-1a', player_id: 'user-77', player_name: 'Pat Lee', current_chips: 95000 },
      { id: 'bag-p1b', tournament_id: 'f-1b', player_id: 'user-77', player_name: 'Pat Lee', current_chips: 210000 },
    ];

    // Strict walk-in identity = true (wizard default): two unlinked "Chris Smith" bags stay separate,
    // while verified player_id "user-77" advances best stack (210,000) and forfeits 95,000.
    const strictMerged = mergeFlightBags(bags, {
      bestStackForward: true,
      strictWalkInIdentity: true,
    });
    expect(strictMerged.advancing).toHaveLength(3);
    expect(strictMerged.surrendered).toHaveLength(1);
    expect(strictMerged.surrendered[0].id).toBe('bag-p1a');
    expect(strictMerged.advancing.find((e) => e.player_id === 'user-77')?.chips).toBe(210000);

    // Identity keys differ for unlinked same-name walk-ins when strictWalkInIdentity is true
    const k1 = resolveFlightEntryIdentityKey(bags[0], { strictWalkInIdentity: true });
    const k2 = resolveFlightEntryIdentityKey(bags[1], { strictWalkInIdentity: true });
    expect(k1).not.toBe(k2);
  });

  it('mounts CombineFlightsModal via next/dynamic({ ssr: false }) behind a "Combine Day 1 Flights" SatinButton on TD index & players pages', () => {
    const tdIndexSrc = readSrc('pages/commander/td/[tournamentId]/index.js');
    const tdPlayersSrc = readSrc('pages/commander/td/[tournamentId]/players.js');
    const modalSrc = readSrc('src/components/commander/tournaments/CombineFlightsModal.jsx');

    for (const src of [tdIndexSrc, tdPlayersSrc]) {
      expect(src).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\([^)]*CombineFlightsModal[^)]*\)\s*,\s*\{\s*ssr:\s*false\s*\}/);
      expect(src).toContain('Combine Day 1 Flights');
      expect(src).toContain('<CombineFlightsModal');
    }

    // Cobalt/Satin primitives, 44px touch targets, commanderFetch, zero U+2014/U+2013 dashes
    expect(modalSrc).toContain('SatinDialog');
    expect(modalSrc).toContain('SatinPanel');
    expect(modalSrc).toContain('SatinButton');
    expect(modalSrc).toContain('min-h-[44px]');
    expect(modalSrc).toContain('commanderFetch');
    expect(modalSrc).not.toMatch(/[\u2013\u2014]/);
  });

  it('submits exact combine-flights contract (flight_ids, best_stack_forward, duplicate_bag_min_cash, strict_walkin_identity, reseed_day2_seats) and renders summary + refreshes parent', async () => {
    const calls = [];
    const makeJsonResp = (payload) => ({
      ok: true,
      status: 200,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    });
    const mockWrite = vi.fn(async (url, init = {}) => {
      calls.push({ url, init });
      if (!init.method || init.method === 'GET') {
        return makeJsonResp({
          success: true,
          data: {
            tournaments: [
              {
                id: 'flight-1a',
                name: 'Main Event Flight 1A',
                flight_label: '1A',
                parent_tournament_id: 'day2-tourney',
                status: 'completed',
                current_entries: 84,
              },
              {
                id: 'flight-1b',
                name: 'Main Event Flight 1B',
                flight_label: '1B',
                parent_tournament_id: 'day2-tourney',
                status: 'completed',
                current_entries: 96,
              },
            ],
          },
        });
      }
      return makeJsonResp({
        success: true,
        data: {
          flights_combined: 2,
          bags_processed: 31,
          players_advanced: 28,
          duplicate_bags_forfeited: 3,
          min_cash_awards: 3,
          min_cash_total: 2400,
          rolled_up_entries: 180,
          rolled_up_prize_pool: 90000,
          reseeded_seats: 28,
        },
      });
    });

    const onCombined = vi.fn();

    const { getByTestId, getByText, getByLabelText } = render(
      React.createElement(CombineFlightsModal, {
        open: true,
        onClose: vi.fn(),
        tournamentId: 'day2-tourney',
        tournament: { id: 'day2-tourney', name: 'Main Event Day 2', venue_id: 'venue-1' },
        venueId: 'venue-1',
        onCombined,
        write: mockWrite,
      })
    );

    await waitFor(() => {
      expect(getByText(/1A · Main Event Flight 1A/)).toBeTruthy();
    });

    // Switch to Explicit Selection mode, fill min-cash, enable reseed_day2_seats
    fireEvent.click(getByText(/Select Explicit Flights/));
    fireEvent.change(getByLabelText('Duplicate Bag Min-Cash Bonus'), { target: { value: '800' } });
    fireEvent.click(getByTestId('combine-flights-reseed-toggle'));

    // Strict walk-in identity defaults to true (aria-pressed="true")
    expect(getByTestId('combine-flights-strict-walkin-toggle').getAttribute('aria-pressed')).toBe('true');
    expect(getByTestId('combine-flights-bsf-toggle').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(getByTestId('combine-flights-submit-btn'));

    await waitFor(() => {
      expect(getByTestId('combine-flights-summary')).toBeTruthy();
    });

    const postCall = calls.find((c) => c.init?.method === 'POST');
    expect(postCall).toBeTruthy();
    expect(postCall.url).toBe('/api/commander/tournaments/day2-tourney/combine-flights');
    const sentBody = JSON.parse(postCall.init.body);
    expect(sentBody).toMatchObject({
      flight_ids: ['flight-1a', 'flight-1b'],
      best_stack_forward: true,
      strict_walkin_identity: true,
      reseed_day2_seats: true,
      duplicate_bag_min_cash: 800,
    });

    // Summary metrics rendered
    expect(getByTestId('combine-flights-summary').textContent).toContain('31');
    expect(getByTestId('combine-flights-summary').textContent).toContain('28');
    expect(getByTestId('combine-flights-summary').textContent).toContain('180');
    expect(getByTestId('combine-flights-summary').textContent).toContain('$90,000');
    expect(onCombined).toHaveBeenCalledTimes(1);
  });
});

// ============================================================================
// 2. P5-12 — 24/7 Wall-TV OLED/QLED Pixel-Orbit Burn-In Shield
// ============================================================================
describe('P5-12: 24/7 Wall-TV OLED/QLED Pixel-Orbit Burn-In Shield', () => {
  it('steps through the exact 8-point integer perimeter orbit every 30s over 240,000ms with zero sub-pixel coordinates', () => {
    expect(TV_PIXEL_ORBIT_PERIOD_MS).toBe(240000);
    const expected = [
      { dx: -2, dy: -1 },
      { dx: -1, dy: -2 },
      { dx: 1, dy: -2 },
      { dx: 2, dy: -1 },
      { dx: 2, dy: 1 },
      { dx: 1, dy: 2 },
      { dx: -1, dy: 2 },
      { dx: -2, dy: 1 },
    ];
    expect(TV_PIXEL_ORBIT_PATH).toEqual(expected);

    for (let step = 0; step < 8; step++) {
      const pt = computeTvPixelOrbitOffset(step * 30000, 240000);
      expect(pt).toEqual(expected[step]);
      expect(Number.isInteger(pt.dx)).toBe(true);
      expect(Number.isInteger(pt.dy)).toBe(true);
      expect(pt.dx).toBeGreaterThanOrEqual(-2);
      expect(pt.dx).toBeLessThanOrEqual(2);
      expect(pt.dy).toBeGreaterThanOrEqual(-2);
      expect(pt.dy).toBeLessThanOrEqual(2);
    }

    // Wrap-around at full period & deterministic handling of negative timestamps
    expect(computeTvPixelOrbitOffset(240000, 240000)).toEqual(expected[0]);
    expect(computeTvPixelOrbitOffset(-15000, 240000)).toEqual(expected[7]);
  });

  it('respects prefersReducedMotion and explicit burnInShieldConfig opt-outs while defaulting to true on 24/7 wall TVs', () => {
    expect(shouldEnableTvBurnInShield()).toBe(true);
    expect(shouldEnableTvBurnInShield({ burnInShieldConfig: undefined, prefersReducedMotion: false })).toBe(true);
    expect(shouldEnableTvBurnInShield({ burnInShieldConfig: true, prefersReducedMotion: false })).toBe(true);
    expect(shouldEnableTvBurnInShield({ burnInShieldConfig: true, prefersReducedMotion: true })).toBe(false);
    expect(shouldEnableTvBurnInShield({ burnInShieldConfig: false, prefersReducedMotion: false })).toBe(false);
    expect(shouldEnableTvBurnInShield({ burnInShieldConfig: 'off', prefersReducedMotion: false })).toBe(false);
    expect(shouldEnableTvBurnInShield({ burnInShieldConfig: { enabled: false }, prefersReducedMotion: false })).toBe(false);
  });

  it('useTvBurnInShield reacts to matchMedia("(prefers-reduced-motion: reduce)") and tears down its interval on unmount', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(60000)); // step 2 => (1, -2)

    let motionListener = null;
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn(() => ({
      matches: false,
      addEventListener: (_evt, cb) => { motionListener = cb; },
      removeEventListener: vi.fn(),
    }));
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');

    try {
      const { result, unmount } = renderHook(() => useTvBurnInShield({ enabled: true }));
      expect(result.current.active).toBe(true);
      expect(result.current.dx).toBe(1);
      expect(result.current.dy).toBe(-2);
      expect(result.current.orbitStyle).toEqual({
        transform: 'translate3d(1px, -2px, 0)',
        willChange: 'transform',
      });

      // Advance 30s -> steps to (2, -1)
      act(() => {
        vi.advanceTimersByTime(30000);
      });
      expect(result.current.dx).toBe(2);
      expect(result.current.dy).toBe(-1);

      // Simulate prefers-reduced-motion flipping to true
      act(() => {
        motionListener?.({ matches: true });
      });
      expect(result.current.active).toBe(false);
      expect(result.current.orbitStyle).toEqual({});

      unmount();
      expect(clearIntervalSpy).toHaveBeenCalled();
    } finally {
      clearIntervalSpy.mockRestore();
      window.matchMedia = origMatchMedia;
      vi.useRealTimers();
    }
  });

  it('wires useTvBurnInShield + data-tv-burn-in-shield onto pages/tv.js, clock-display.js, and seating-display.js without CommanderLayout/GlobalHeader', () => {
    const tvRoutes = [
      'pages/tv.js',
      'pages/commander/tournaments/[id]/clock-display.js',
      'pages/commander/tournaments/[id]/seating-display.js',
    ];
    for (const rel of tvRoutes) {
      const src = readSrc(rel);
      expect(src).toContain('useTvBurnInShield');
      expect(src).toContain("data-tv-burn-in-shield={burnInShield.active ? 'active' : 'off'}");
      expect(src).not.toContain('CommanderLayout');
      expect(src).not.toContain('GlobalHeader');
    }
  });
});

// ============================================================================
// 3. P5-14 — Spanish Dict Cache Pre-Warm & Async Supabase Strip on Wall-TV / Clock Display
// ============================================================================
describe('P5-14: On-Demand Spanish Dictionary Cache Pre-Warm & Async Supabase Strip', () => {
  beforeEach(() => {
    __resetStaffSpanishDictCacheForTests();
    localStorage.removeItem(STAFF_LANG_KEY);
  });

  it('keeps staff-es.json out of static imports while caching it in memory for frame-0 synchronous translation after preload', async () => {
    const bridgeSrc = readSrc('src/components/commander/shared/StaffLanguageBridge.jsx');
    // Must use dynamic import() only — zero static import of staff-es.json
    expect(bridgeSrc).not.toMatch(/^\s*import\s+.*staff-es\.json/m);
    expect(bridgeSrc).toMatch(/import\(['"]\.\.\/\.\.\/\.\.\/lib\/commander\/i18n\/(?:staff-es|chunks\/staff-es-common)\.json['"]\)/);

    expect(getCachedStaffSpanishDict()).toBeNull();

    const p1 = preloadStaffSpanishDict();
    const p2 = preloadStaffSpanishDict();
    expect(p1).toBe(p2); // idempotent in-flight promise

    const dict = await p1;
    expect(dict).toBeTruthy();
    expect(typeof dict).toBe('object');
    expect(getCachedStaffSpanishDict()).toBe(dict);

    // Once preloaded, mounting StaffLanguageBridge on a Spanish screen translates synchronously on frame 0!
    localStorage.setItem(STAFF_LANG_KEY, 'es');
    const host = document.createElement('div');
    const btn = document.createElement('button');
    const englishSample = Object.keys(dict).find((k) => k.length > 3 && !k.includes('{')) || 'Cancel';
    btn.textContent = englishSample;
    host.appendChild(btn);
    document.body.appendChild(host);

    try {
      render(React.createElement(StaffLanguageBridge));
      // Synchronous frame-0 check (no await needed!)
      expect(btn.textContent).toBe(dict[englishSample]);

      // Flip back to English -> restores synchronously via event
      localStorage.setItem(STAFF_LANG_KEY, 'en');
      act(() => {
        window.dispatchEvent(new Event(STAFF_LANG_EVENT));
      });
      expect(btn.textContent).toBe(englishSample);
    } finally {
      document.body.removeChild(host);
    }
  });

  it('strips synchronous @supabase/supabase-js imports from tvRealtime.js & pages/tv.js and uses sdPaletteRuntime in clock-display.js', () => {
    const tvRealtimeSrc = readSrc('src/lib/commander/tvRealtime.js');
    const tvPageSrc = readSrc('pages/tv.js');
    const clockDisplaySrc = readSrc('pages/commander/tournaments/[id]/clock-display.js');

    // Zero synchronous import from ../supabase or ../src/lib/supabase
    expect(tvRealtimeSrc).not.toMatch(/^\s*import\s+[^;]*from\s+['"]\.\.\/supabase['"]/m);
    expect(tvRealtimeSrc).toContain("import('../supabase')");

    expect(tvPageSrc).not.toMatch(/^\s*import\s+[^;]*from\s+['"]\.\.\/src\/lib\/supabase['"]/m);
    expect(tvPageSrc).toContain("import('../src/lib/supabase')");

    expect(clockDisplaySrc).toContain("from '../../../../src/lib/commander/sdPaletteRuntime'");
    expect(clockDisplaySrc).not.toContain("from '../../../../src/lib/commander/sdPalette'");
  });

  it('tears down cleanly if all subscribers unmount before async Supabase client finishes loading', async () => {
    const delayedImportClient = {
      channel: vi.fn(() => {
        const ch = {
          on: () => ch,
          subscribe: () => ch,
        };
        return ch;
      }),
      removeChannel: vi.fn(),
    };

    // Simulate an unresolved promise by temporarily overriding cached state
    __setTvRealtimeSupabaseForTests(undefined);

    const { unmount } = renderHook(() =>
      useTvRealtime('venue-race-test', vi.fn(), { enabled: true })
    );

    // Unmount immediately before microtask queue drains
    unmount();
    __setTvRealtimeSupabaseForTests(delayedImportClient);
    await Promise.resolve();
    expect(delayedImportClient.channel).not.toHaveBeenCalled();
  });
});

// ============================================================================
// 4. P5-17 — Decompose 5,320-Line API clock.js & 3,583-Line TD clock.js
// ============================================================================
describe('P5-17: Server & TD Client Tournament Clock Monolith Decomposition', () => {
  it('cuts pages/api/tournaments/[id]/clock.js substantially via tournamentClockSubHandlers.js while re-exporting named helpers', () => {
    const apiClockSrc = readSrc('pages/api/tournaments/[id]/clock.js');
    const subHandlersSrc = readSrc('src/lib/commander/tournamentClockSubHandlers.js');

    const apiLines = apiClockSrc.split('\n').length;
    const subLines = subHandlersSrc.split('\n').length;
    // Originally 5,320 lines -> cut by >2,500 lines
    expect(apiLines).toBeLessThan(2800);
    expect(subLines).toBeGreaterThan(2000);

    // Re-exported helpers remain identical references and behave identically
    const sharedExports = [
      'computeColorUpPrepAlert',
      'computeMysteryRevealSplash',
      'sanitizeClockPresetRow',
      'formatClockBlindRow',
      'buildPublicChipsPayload',
      'buildPublicPayoutsPayload',
      'buildWave3And4TelemetryBundle',
      'buildWave5OperationalTelemetry',
      'buildWave6BaseTelemetry',
      'buildWave8TelemetryBundle',
      'executeWave3SettingsSubAction',
      'executeWave5To8DirectorSubAction',
      'pushBlindsToTournamentTables',
      'persistClockUndoAndAuditLog',
      'fireTournamentStartNotification',
    ];
    for (const fnName of sharedExports) {
      expect(typeof clockApiExports[fnName]).toBe('function');
      expect(clockApiExports[fnName]).toBe(clockSubHandlerExports[fnName]);
    }

    // Pure calculation smoke check on extracted helpers
    const structure = [
      { small_blind: 100, big_blind: 200, ante: 200, duration_minutes: 30 },
      { small_blind: 200, big_blind: 400, ante: 400, duration_minutes: 30 },
      { is_break: true, duration_minutes: 15, label: 'Break' },
      { small_blind: 500, big_blind: 1000, ante: 1000, duration_minutes: 30 },
    ];
    const formatted = clockApiExports.formatClockBlindRow(structure[3], structure, 3, { currentIndex: 3 });
    expect(formatted).toMatchObject({
      level: 3,
      smallBlind: 500,
      bigBlind: 1000,
      ante: 1000,
      duration: 30,
      isBreak: false,
      isCurrent: true,
    });
  });

  it('moves MysteryChestThemePicker and secondary drawers out of pages/commander/td/[tournamentId]/clock.js into lazy TdClockSecondaryModals.jsx', () => {
    const tdClockSrc = readSrc('pages/commander/td/[tournamentId]/clock.js');
    const modalsSrc = readSrc('src/components/commander/tournaments/TdClockSecondaryModals.jsx');

    const tdClockLines = tdClockSrc.split('\n').length;
    // Originally 3,583 lines -> reduced below 3,050 lines
    expect(tdClockLines).toBeLessThan(3050);

    // Lazy dynamic load with { ssr: false } and zero synchronous MysteryChestThemePicker import in TD clock page
    expect(tdClockSrc).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\([^)]*TdClockSecondaryModals[^)]*\)\s*,\s*\{\s*ssr:\s*false\s*\}/);
    expect(tdClockSrc).not.toMatch(/^\s*import\s+MysteryChestThemePicker/m);

    expect(modalsSrc).toContain('MysteryChestThemePicker');
    expect(modalsSrc).toContain('SatinButton');
    expect(modalsSrc).not.toMatch(/[\u2013\u2014]/);
  });
});
