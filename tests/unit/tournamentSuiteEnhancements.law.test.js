/**
 * Regression Law Tests — Tournament Suite End-to-End Enhancements
 * Covers:
 * - Shared tournamentAnalytics re-export shim (simulator, chipset, economics, reverse builder, TTD importer, payouts, currency, mixed rotation, PA cues)
 * - Best-Stack-Forward Day 1 -> Day 2 flight merge (combine-flights.js)
 * - Mystery Bounty envelope pool accounting (mystery-bounty.js)
 * - Official printable structure sheet HTML generation + XSS safety
 * - Runtime wiring contracts across multi-flight, balance-suggest, clock, notify, templates governance, settings, public, and Hendon Mob export
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import {
  formatTournamentCurrency,
  computePayoutPreset,
  simulateTournamentRun,
  calculateChipsetBreakdown,
  calculateTournamentEconomics,
  generateReverseStructure,
  parseImportedStructure,
  getActiveMixedGame,
  getMilestoneAnnouncement,
  generateMysteryEnvelopePool,
} from '../../src/lib/commander/tournamentAnalytics';
import { validateBlindStructure } from '../../src/lib/commander/structureValidation';
import { TOURNAMENT_TEMPLATES } from '../../src/components/commander/tournaments/tournamentTemplates';
import { buildPrintableStructureSheetHtml } from '../../src/lib/commander/printStructureSheet';
import { mergeFlightBags } from '../../pages/api/tournaments/[id]/combine-flights';
import { summarizeMysteryBountyPool } from '../../src/lib/commander/mysteryBounty';
import { buildHendonMobCSV, buildHendonMobJSON } from '../../pages/api/exports/hendon-mob';

const ROOT = process.cwd();
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Tournament Suite Enhancements — Core Engines & Contracts', () => {
  it('merges multi-flight Day 1 bags with Best Stack Forward and preserves exact chip totals', () => {
    const bags = [
      { id: '1', tournament_id: 'f1a', player_id: 'p1', player_name: 'Alice', current_chips: 145000 },
      { id: '2', tournament_id: 'f1b', player_id: 'p1', player_name: 'Alice', current_chips: 220000 },
      { id: '3', tournament_id: 'f1a', player_id: 'p2', player_name: 'Bob', current_chips: 95000 },
      { id: '4', tournament_id: 'f1c', player_id: null, player_name: 'Walk In', current_chips: 180000 },
      { id: '5', tournament_id: 'f1b', player_id: null, player_name: 'walk in', current_chips: 60000 },
    ];
    const merged = mergeFlightBags(bags, { bestStackForward: true });
    expect(merged.advancing.length).toBe(3);
    expect(merged.surrendered.length).toBe(2);
    expect(merged.advancing[0].player_name).toBe('Alice');
    expect(merged.advancing[0].chips).toBe(220000);
    expect(merged.totalChips).toBe(220000 + 180000 + 95000);
  });

  it('summarizes Mystery Bounty envelope tiers and remaining top bounty accurately', () => {
    const pool = generateMysteryEnvelopePool(20000, 15);
    expect(pool.reduce((s, t) => s + t.amount * t.count, 0)).toBe(20000);
    const before = summarizeMysteryBountyPool({ tiers: pool });
    expect(before.total_envelopes).toBe(15);
    expect(before.remaining_envelopes).toBe(15);
    expect(before.top_remaining_usd).toBe(pool[0].amount);

    const afterTopDrawn = pool.map((t, i) => (i === 0 ? { ...t, drawn_count: t.count } : t));
    const after = summarizeMysteryBountyPool({ tiers: afterTopDrawn });
    expect(after.drawn_envelopes).toBe(1);
    expect(after.remaining_envelopes).toBe(14);
    expect(after.top_remaining_usd).toBe(pool[1].amount);
  });

  it('generates XSS-safe official printable structure sheets with chipset, max-late-reg BB, limits, and payouts', () => {
    const horse = TOURNAMENT_TEMPLATES.find((t) => t.id === 'wsop-horse-championship');
    const html = buildPrintableStructureSheetHtml(
      { ...horse, name: '<script>alert(1)</script> WSOP H.O.R.S.E.' },
      { venueName: 'Smarter Room', expectedEntries: 80 }
    );
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('Starting Chip Barrels');
    expect(html).toContain('TDA 2024 Rules');
    expect(html).toContain('7-Max');
    expect(html).toContain('DINNER BREAK');
    expect(html).toContain('BAG &amp; TAG');
    expect(html).toContain('Limits');
  });

  it('exposes shared analytics, reverse generator, TTD importer, economics, and Hendon Mob variant/currency', () => {
    const rev = generateReverseStructure({ targetMinutes: 300, expectedEntries: 60, startingChips: 25000, pace: 'regular', gameVariant: 'nlh', includeDinnerBreak: true });
    expect(validateBlindStructure(rev.structure).valid).toBe(true);

    const parsed = parseImportedStructure('Level 1: 100/200 (200) 20m\nBreak 15m - Color Up 100s\nLevel 2: 200/400 (400) 20m');
    expect(parsed.parsedCount).toBe(3);

    const econ = calculateTournamentEconomics({ buyinAmount: 500, buyinFee: 60, staffPoolPct: 3, guarantee: 50000, expectedEntries: 100 });
    expect(econ.breakEvenEntries).toBeGreaterThan(0);

    const chips = calculateChipsetBreakdown({ startingChips: 40000, expectedEntries: 100, blindStructure: rev.structure });
    expect(chips.perPlayer.reduce((s, r) => s + r.subtotal, 0)).toBe(40000);

    expect(formatTournamentCurrency(1100, 'EUR')).toBe('€1,100');
    expect(getActiveMixedGame('horse', 3).current.code).toBe('STUD');
    expect(computePayoutPreset('mspt_11', 100, 100000).payouts.reduce((s, p) => s + p.amount, 0)).toBe(100000);
    expect(simulateTournamentRun({ startingChips: 30000, expectedEntries: 50, blindStructure: rev.structure }).startingBB).toBe(150);
    expect(getMilestoneAnnouncement({ currentRow: { is_break: true, is_day_break: true, label: 'End Of Day' }, flightLabel: 'Day 1A' }).type).toBe('bag_and_tag');

    const mockTournament = {
      name: 'WSOP Big O Championship',
      tournament_type: 'plo',
      variant: 'big_o',
      buyin_amount: 1500,
      buyin_fee: 150,
      flight_label: 'Day 1A',
      settings: { game_variant: 'big_o', currency: 'EUR', table_max: 8 },
      poker_venues: { name: 'Room A', city: 'Las Vegas', state: 'NV', country: 'USA' },
    };
    const csv = buildHendonMobCSV(mockTournament, []);
    const json = buildHendonMobJSON(mockTournament, []);
    expect(csv).toContain('Game Variant,BIG_O');
    expect(csv).toContain('Currency,EUR');
    expect(csv).toContain('Flight,Day 1A');
    expect(json.tournament.game_variant).toBe('BIG_O');
    expect(json.tournament.currency).toBe('EUR');
    expect(json.tournament.table_max).toBe(8);
  });

  it('enforces security & runtime wiring contracts across new and upgraded endpoints', () => {
    for (const rel of [
      'pages/api/tournaments/multi-flight.js',
      'pages/api/tournaments/[id]/combine-flights.js',
    ]) {
      const src = readSrc(rel);
      expect(src, `${rel} must guardStaff`).toContain('guardStaff');
      expect(src, `${rel} must denyNonDirector`).toContain('denyNonDirector');
      expect(src, `${rel} must denyCrossVenue`).toContain('denyCrossVenue');
      expect(src, `${rel} must applyRateLimit`).toContain('applyRateLimit');
      expect(src, `${rel} must set private no-store`).toContain('private, no-store');
    }

    const balSrc = readSrc('pages/api/tournaments/[id]/balance-suggest.js');
    expect(balSrc).toContain('tournament.settings?.table_max');
    expect(balSrc).toContain('redraw_alert');

    const clockSrc = readSrc('pages/api/tournaments/[id]/clock.js');
    expect(clockSrc).toContain('mixed_game');
    expect(clockSrc).toContain('mystery_bounty_summary');
    expect(clockSrc).toContain('milestone_cue');
    expect(clockSrc).toContain('isDinnerBreak');
    expect(clockSrc).toContain('isDayBreak');

    const notifySrc = readSrc('pages/api/tournaments/[id]/notify.js');
    for (const type of ['late_reg_closing', 'dinner_break', 'dinner_break_ending', 'bag_and_tag', 'day2_seat_draw']) {
      expect(notifySrc).toContain(`'${type}'`);
    }

    const settingsSrc = readSrc('pages/commander/tournaments/[id]/settings.js');
    expect(settingsSrc).not.toMatch(/\['bounty',\s*'pko'\]\.includes/);
    const publicSrc = readSrc('pages/commander/tournaments/[id]/public.js');
    expect(publicSrc).toContain("'mystery_bounty'");
    expect(publicSrc).toContain('structure-display?print=1');
  });
});
