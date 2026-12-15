/**
 * Club Commander Free Rolls Phase 4 — UI, Real-Time TV Auto-Paging, Kiosk Disputes & Chop Math Law Suite
 *
 * Verifies:
 *  1. Pure TV 40-foot slide pagination builder (`buildTvWallboardSlides`) across multi-page rosters,
 *     Bubble Watch Spotlight, and Prize Breakdown & Official Rules QR slides.
 *  2. Pure Final-Table ICM (Malmuth-Harville), Chip-Chop, and Even-Split deal calculator
 *     (`computeFinalTableChopSplit`) with exact dollar conservation and IRS $600 / $5,000 tax badges.
 *  3. Pure RFC 5545 `.ics` calendar generator (`buildFreerollCalendarIcsContent`).
 *  4. Source-level #SMARTERDESIGN, safety, and Phase 4 wiring contracts across all 7 UI modules.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, it, expect } from 'vitest';
import { asArray } from '../../src/lib/commander/apiShape';
import { migrate } from '../../scripts/smarterdesign-palette.mjs';
import { computeFinalTableChopSplit } from '../../src/components/commander/FreerollOpsPanel.jsx';
import { buildFreerollCalendarIcsContent } from '../../src/components/commander/player/PlayerFreerollProgressPanel.jsx';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function loadBuildTvWallboardSlides() {
  const tvSrc = read('pages/commander/displays/freerolls.js');
  const start = tvSrc.indexOf('export function buildTvWallboardSlides');
  const end = tvSrc.indexOf('function normalizePublicFreeroll');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Could not locate buildTvWallboardSlides in pages/commander/displays/freerolls.js');
  }
  const fnSlice = tvSrc.slice(start, end).replace(/^export\s+/, '');
  const transpiled = ts.transpileModule(`${fnSlice}\nreturn buildTvWallboardSlides;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new Function('asArray', transpiled)(asArray);
}

const buildTvWallboardSlides = loadBuildTvWallboardSlides();

const PHASE4_UI_FILES = [
  'pages/commander/displays/freerolls.js',
  'pages/commander/freerolls.js',
  'src/components/commander/FreerollEditorModal.jsx',
  'src/components/commander/FreerollOpsPanel.jsx',
  'src/components/commander/FreerollRoster.jsx',
  'src/components/commander/FreerollPodiumScanner.jsx',
  'src/components/commander/player/PlayerFreerollProgressPanel.jsx',
];

describe('Free Rolls Phase 4 — TV 40-Foot Auto-Pagination Deck', () => {
  it('splits large qualifier rosters into rows_per_page pages plus Bubble Watch and Prizes & Rules slides', () => {
    const qualifiers = Array.from({ length: 26 }, (_, i) => ({
      id: `q-${i + 1}`,
      rank: i + 1,
      displayName: `Player ${i + 1}`,
      totalChips: 20000,
    }));
    const event = {
      id: 'fr-tv-1',
      effectivePrizePool: 5000,
      payoutRows: [
        { place: 1, percent: 50, amount: 2500 },
        { place: 2, percent: 30, amount: 1500 },
        { place: 3, percent: 20, amount: 1000 },
      ],
      qualifiers,
      bubble: [{ id: 'b-1', displayName: 'Casey R.', remaining: 1.5, unitLabel: 'Hrs', progressPct: 92 }],
      settings: {
        tv_display: {
          auto_paginate: true,
          page_seconds: 15,
          rows_per_page: 12,
          pixel_shift_burn_in_guard: true,
        },
      },
    };

    const slides = buildTvWallboardSlides(event, false);
    expect(slides.map((s) => s.key)).toEqual([
      'qualifiers-1',
      'qualifiers-2',
      'qualifiers-3',
      'bubble-spotlight',
      'prizes-rules',
    ]);
    expect(slides[0].rows).toHaveLength(12);
    expect(slides[1].rows).toHaveLength(12);
    expect(slides[2].rows).toHaveLength(2);
    expect(slides[0].totalQualPages).toBe(3);

    // Seat-claim window suppresses bubble spotlight slide
    const seatClaimSlides = buildTvWallboardSlides(event, true);
    expect(seatClaimSlides.map((s) => s.key)).toEqual([
      'qualifiers-1',
      'qualifiers-2',
      'qualifiers-3',
      'prizes-rules',
    ]);
  });
});

describe('Free Rolls Phase 4 — Final-Table ICM, Chip-Chop & Even-Split Math', () => {
  const payouts = [{ amount: 5000 }, { amount: 3000 }, { amount: 2000 }];
  const players = [
    { key: 'p1', player_name: 'Alex M.', chips: 60000 },
    { key: 'p2', player_name: 'Jordan K.', chips: 30000 },
    { key: 'p3', player_name: 'Casey R.', chips: 10000 },
  ];

  it('computes exact Malmuth-Harville ICM splits conserving 100% of prize pool and flagging tax thresholds', () => {
    const icm = computeFinalTableChopSplit({
      method: 'icm',
      prizePool: 10000,
      payouts,
      players,
    });
    expect(icm).toHaveLength(3);
    const sum = icm.reduce((s, r) => s + r.amount, 0);
    expect(sum).toBe(10000);
    expect(icm[0].player_name).toBe('Alex M.');
    expect(icm[0].amount).toBeGreaterThan(icm[1].amount);
    expect(icm[1].amount).toBeGreaterThan(icm[2].amount);
    // Leader in ICM gets strictly less than solo 1st place ($5,000), short stack gets strictly more than 3rd ($2,000)
    expect(icm[0].amount).toBeLessThan(5000);
    expect(icm[2].amount).toBeGreaterThan(2000);
    expect(icm.every((r) => r.taxForm === '1099-MISC')).toBe(true);
  });

  it('computes Chip-Chop and Even-Split deals and flags $5,000+ W-2G payouts', () => {
    const chipChop = computeFinalTableChopSplit({
      method: 'chip_chop',
      prizePool: 10000,
      payouts,
      players,
    });
    expect(chipChop.reduce((s, r) => s + r.amount, 0)).toBe(10000);
    expect(chipChop[0].amount).toBeGreaterThan(chipChop[1].amount);

    const highStakesEven = computeFinalTableChopSplit({
      method: 'even',
      prizePool: 12000,
      payouts: [{ amount: 7000 }, { amount: 5000 }],
      players: [
        { key: 'a', player_name: 'High Roller A', chips: 50000 },
        { key: 'b', player_name: 'High Roller B', chips: 50000 },
      ],
    });
    expect(highStakesEven.map((r) => r.amount)).toEqual([6000, 6000]);
    expect(highStakesEven.every((r) => r.taxForm === 'W-2G')).toBe(true);
  });
});

describe('Free Rolls Phase 4 — Player Calendar (.ics) Export', () => {
  it('formats valid RFC 5545 VCALENDAR / VEVENT invites with escaped text', () => {
    const ics = buildFreerollCalendarIcsContent(
      {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Monthly $5,000; Loyalty Free Roll',
        scheduledDate: '2026-12-20T20:00:00Z',
        effectivePrizePool: 5000,
        tierLabel: 'Gold Tier',
        totalChips: 30000,
      },
      'Austin Card House, Downtown'
    );
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('VERSION:2.0');
    expect(ics).toContain('BEGIN:VEVENT');
    expect(ics).toContain('DTSTART:20261220T200000Z');
    expect(ics).toContain('DTEND:20261221T000000Z');
    expect(ics).toContain('SUMMARY:Monthly $5\\,000\\; Loyalty Free Roll (Austin Card House\\, Downtown)');
    expect(ics).toContain('END:VCALENDAR');
  });
});

describe('Free Rolls Phase 4 — #SMARTERDESIGN & Real-Time UI Wiring Laws', () => {
  it('enforces zero prohibited Tailwind hues, zero em-dashes, zero native alert/confirm, and zero UTC date slicing across all 7 UI files', () => {
    const forbiddenHues = /\b(emerald|green|amber|yellow|purple|violet|teal|cyan)-(50|100|200|300|400|500|600|700|800|900|950)\b/;
    for (const rel of PHASE4_UI_FILES) {
      const src = read(rel);
      expect(src, `${rel} must pass smarterdesign-palette.mjs with zero rewrites`).toBe(migrate(src));
      expect(src, `${rel} must not contain prohibited Tailwind color classes`).not.toMatch(forbiddenHues);
      expect(src, `${rel} must not contain em-dashes`).not.toContain('—');
      expect(src, `${rel} must not call window.alert or window.confirm`).not.toMatch(/\bwindow\.(alert|confirm)\s*\(/);
      expect(src, `${rel} must not slice UTC toISOString() for local dates`).not.toContain('.toISOString().slice(0, 10)');
    }
  });

  it('wires sub-second BroadcastChannel sync, burn-in guard, Club Presets, CloudPRNT, Disputes, ICM Chop, CPA CSVs, and Enterprise ROI', () => {
    const tvSrc = read('pages/commander/displays/freerolls.js');
    expect(tvSrc).toContain("'commander_sync'");
    expect(tvSrc).toContain("'commander-venue-push'");
    expect(tvSrc).toContain('(prefers-reduced-motion: reduce)');
    expect(tvSrc).toContain('BURN_IN_OFFSETS');
    expect(tvSrc).toContain('Just Qualified!');
    expect(tvSrc).toContain('tv-auto-page-toggle');

    const editorSrc = read('src/components/commander/FreerollEditorModal.jsx');
    expect(editorSrc).toContain('anti-stalling-controls');
    expect(editorSrc).toContain('podium-hardware-controls');
    expect(editorSrc).toContain('recurring-series-controls');
    expect(editorSrc).toContain('messaging-controls');
    expect(editorSrc).toContain('tv-wallboard-controls');
    expect(editorSrc).toContain('save-club-preset-btn');

    const pageSrc = read('pages/commander/freerolls.js');
    expect(pageSrc).toContain('/api/commander/freerolls/club-templates');
    expect(pageSrc).toContain('/api/commander/freerolls/templates');

    const podiumSrc = read('src/components/commander/FreerollPodiumScanner.jsx');
    expect(podiumSrc).toContain('podium-auto-seat-toggle');
    expect(podiumSrc).toContain('podium-silent-cloudprnt-toggle');
    expect(podiumSrc).toContain('/print-slip');
    expect(podiumSrc).toContain('podium-assigned-seat-callout');
    expect(podiumSrc).toContain("'commander_sync'");

    const opsSrc = read('src/components/commander/FreerollOpsPanel.jsx');
    expect(opsSrc).toContain('record_final_table_chop');
    expect(opsSrc).toContain('sync_day1_bags');
    expect(opsSrc).toContain('/api/commander/freerolls/disputes');
    expect(opsSrc).toContain('cpa-csv-export-pack');
    expect(opsSrc).toContain('social-story-section');
    expect(opsSrc).toContain('/api/commander/freerolls/enterprise-roi');

    const rosterSrc = read('src/components/commander/FreerollRoster.jsx');
    expect(rosterSrc).toContain('roster-integrity-badge-');
    expect(rosterSrc).toContain('roster-dispute-credit-badge-');
    expect(rosterSrc).toContain('roster-seat-badge-');

    const playerSrc = read('src/components/commander/player/PlayerFreerollProgressPanel.jsx');
    expect(playerSrc).toContain('Report Missing Hours');
    expect(playerSrc).toContain('Qualifier QR Pass');
    expect(playerSrc).toContain('Add To Calendar (.ics)');
  });
});
