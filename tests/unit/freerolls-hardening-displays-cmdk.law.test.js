/**
 * Club Commander Free Rolls Hardening Law Suite:
 *  1. CommanderPowerHost.jsx (formatFreerollQuickLookupStatus) live_open_hours, hours_remaining & tournament_points
 *  2. pages/commander/displays/waitlist.js (resolveWaitlistFreerollBadge) off-peak window gating via isWithinOffPeakWindow
 *  3. pages/commander/displays/freerolls.js complete tx(...) bilingual ES coverage, zero AudioContext, #SMARTERDESIGN
 *  4. pages/commander/freerolls/public/[id].js Official Final Results spotlight card for completed freerolls with winner_recap_payload
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, it, expect } from 'vitest';
import { migrate } from '../../scripts/smarterdesign-palette.mjs';
import { isWithinOffPeakWindow } from '../../src/lib/commander/freerollOperations';
import { displayPlayerName } from '../../src/lib/commander/displayPrivacy';
import { asArray } from '../../src/lib/commander/apiShape';
import { FREEROLL_I18N, tFreeroll } from '../../src/lib/commander/freerollBilingual';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function extractFunctionWithDeps(relPath, startMarker, endMarker, fnName, deps = {}) {
  const src = read(relPath);
  const start = src.indexOf(startMarker);
  const end = src.indexOf(endMarker, start);
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`Could not locate ${fnName} in ${relPath}`);
  }
  const slice = src.slice(start, end).replace(/^export\s+/, '');
  const transpiled = ts.transpileModule(`${slice}\nreturn ${fnName};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const depKeys = Object.keys(deps);
  const depVals = depKeys.map((k) => deps[k]);
  return new Function(...depKeys, transpiled)(...depVals);
}

const formatFreerollQuickLookupStatus = extractFunctionWithDeps(
  'src/components/commander/shared/CommanderPowerHost.jsx',
  'export function formatFreerollQuickLookupStatus',
  'function formatAgeShort',
  'formatFreerollQuickLookupStatus'
);

const resolveWaitlistFreerollBadge = extractFunctionWithDeps(
  'pages/commander/displays/waitlist.js',
  'export function resolveWaitlistFreerollBadge',
  'function queuePages',
  'resolveWaitlistFreerollBadge',
  { isWithinOffPeakWindow }
);

const normalizeWinnerRecap = extractFunctionWithDeps(
  'pages/commander/freerolls/public/[id].js',
  'export function normalizeWinnerRecap',
  'function normalizePublicStandings',
  'normalizeWinnerRecap',
  { asArray, displayPlayerName }
);

describe('1. CommanderPowerHost.jsx - formatFreerollQuickLookupStatus Hardening', () => {
  it('reads live_open_hours and hours_remaining with fallback to live_session_hours / live_hours / remaining', () => {
    expect(
      formatFreerollQuickLookupStatus({
        is_qualified: false,
        hours_logged: 16.5,
        live_open_hours: 2.0,
        threshold: 20,
        hours_remaining: 1.5,
      })
    ).toBe('16.5/20 hrs (+2h live) · 1.5h To Qualify');

    expect(
      formatFreerollQuickLookupStatus({
        is_qualified: false,
        hours_logged: 18.5,
        live_session_hours: 1.2,
        threshold: 20,
        remaining: 0.3,
      })
    ).toBe('18.5/20 hrs (+1.2h live) · 0.3h To Qualify');

    // When hours_remaining / remaining are null or omitted, computes from threshold - (hours_logged + live_open_hours)
    expect(
      formatFreerollQuickLookupStatus({
        is_qualified: false,
        hours_logged: 12.0,
        live_open_hours: 2.5,
        threshold: 20,
        hours_remaining: null,
        remaining: null,
      })
    ).toBe('12/20 hrs (+2.5h live) · 5.5h To Qualify');

    expect(
      formatFreerollQuickLookupStatus({
        is_qualified: false,
        hours_logged: 10,
        live_hours: 1.5,
        threshold: 0,
      })
    ).toBe('10 hrs (+1.5h live)');
  });

  it('formats tournament_points rows with pts instead of hrs using points_earned and threshold', () => {
    expect(
      formatFreerollQuickLookupStatus({
        is_qualified: false,
        qualification_type: 'tournament_points',
        points_earned: 350,
        threshold: 500,
      })
    ).toBe('350/500 pts · 150 Pts To Qualify');

    expect(
      formatFreerollQuickLookupStatus({
        is_qualified: false,
        qualification_type: 'tournament_points',
        points_earned: 420,
        threshold: 500,
        points_remaining: 80,
      })
    ).toBe('420/500 pts · 80 Pts To Qualify');

    expect(
      formatFreerollQuickLookupStatus({
        is_qualified: false,
        qualification_type: 'tournament_points',
        points_earned: 275,
        threshold: 0,
      })
    ).toBe('275 Pts Logged');
  });

  it('handles qualified rows with seat assignment, tier label, or status_summary', () => {
    expect(
      formatFreerollQuickLookupStatus({
        is_qualified: true,
        seat_draw_table: 3,
        seat_draw_seat: 7,
      })
    ).toBe('Qualified · T3-S7');

    expect(
      formatFreerollQuickLookupStatus({
        is_qualified: true,
        tier_label: 'Gold Tier',
      })
    ).toBe('Qualified · Gold Tier');
  });
});

describe('2. Waitlist TV Display - resolveWaitlistFreerollBadge Off-Peak Window Gating', () => {
  const offPeakFreerolls = [
    {
      status: 'qualifying',
      qualification_type: 'cash_hours',
      qualification_game_types: ['nlh', 'plo'],
      venue_time_zone: 'America/New_York',
      settings: {
        off_peak_multiplier: 2,
        off_peak_schedule: 'Mon-Thu 10AM-4PM',
      },
    },
  ];

  it('shows 2x Freeroll Hours Active badge ONLY during the active off-peak window', () => {
    // The room's own clock: Monday 11:30 AM in New York -> INSIDE Mon-Thu 10AM-4PM
    expect(resolveWaitlistFreerollBadge('NLH $1/$2', offPeakFreerolls, '2026-12-14T16:30:00Z')).toBe(
      '2x Freeroll Hours Active'
    );
    // Monday 6:30 PM -> OUTSIDE Mon-Thu 10AM-4PM
    expect(resolveWaitlistFreerollBadge('NLH $1/$2', offPeakFreerolls, '2026-12-14T23:30:00Z')).toBe('');
    // Monday 11:30 UTC is 6:30 AM there -> OUTSIDE
    expect(resolveWaitlistFreerollBadge('NLH $1/$2', offPeakFreerolls, '2026-12-14T11:30:00Z')).toBe('');
    // Saturday noon -> OUTSIDE Mon-Thu 10AM-4PM
    expect(resolveWaitlistFreerollBadge('NLH $1/$2', offPeakFreerolls, '2026-12-19T17:00:00Z')).toBe('');
    // Non-matching game type even during off-peak window
    expect(resolveWaitlistFreerollBadge('LHE $4/$8', offPeakFreerolls, '2026-12-14T16:30:00Z')).toBe('');
  });

  it('supports Late Night off-peak schedules and still renders always-on stake_multipliers', () => {
    const lateNightFreerolls = [
      {
        status: 'qualifying',
        qualification_type: 'cash_hours',
        venue_time_zone: 'America/New_York',
        off_peak_multiplier: 2,
        off_peak_schedule: 'Late Night 1AM-6AM',
        settings: { stake_multipliers: { '$2/$5': 1.5 } },
      },
    ];
    // 2:30 AM in New York -> inside Late Night 1AM-6AM -> 2x beats 1.5x
    expect(resolveWaitlistFreerollBadge('NLH $2/$5', lateNightFreerolls, '2026-12-14T07:30:00Z')).toBe(
      '2x Freeroll Hours Active'
    );
    // 1:30 PM -> outside Late Night 1AM-6AM -> falls back to 1.5x stake multiplier on $2/$5, empty on $1/$2
    expect(resolveWaitlistFreerollBadge('NLH $2/$5', lateNightFreerolls, '2026-12-14T18:30:00Z')).toBe(
      '1.5x Freeroll Hours Active'
    );
    expect(resolveWaitlistFreerollBadge('NLH $1/$2', lateNightFreerolls, '2026-12-14T18:30:00Z')).toBe('');
  });

  it('wires isWithinOffPeakWindow directly in pages/commander/displays/waitlist.js', () => {
    const src = read('pages/commander/displays/waitlist.js');
    expect(src).toContain('isWithinOffPeakWindow');
    expect(src).toContain("from '../../../src/lib/commander/freerollOperations'");
  });
});

describe('3. Freerolls TV Display - Complete tx(...) Bilingual ES Coverage & #SMARTERDESIGN', () => {
  it('routes every freeroll UI label through tx(...) instead of tr(...) and has valid FREEROLL_I18N.es translations', () => {
    const src = read('pages/commander/displays/freerolls.js');

    const requiredTxKeys = [
      'Loading Free Rolls...',
      'No Active Free Rolls Right Now',
      'Players Chasing A Seat',
      'Official Rules & Self-Service',
      'Qualification Race Is Open!',
      'Player',
      'Tier',
      'Stack',
      'Event Live',
      'Check-In Open',
      'Checked-In',
      'Unclaimed Seats',
      'Standby Alternates On Deck',
      'At Podium',
      'Closest To Seat',
      'Player Progress & RSVP',
      'Scan To Track Hours & Confirm Seat',
      'Check Live Tier Progress Or Self Check-In On Event Day',
      'Powered By Smarter.Poker Club Commander',
    ];

    for (const key of requiredTxKeys) {
      expect(src, `freerolls.js must call tx('${key}')`).toContain(`tx('${key}')`);
      expect(src, `freerolls.js must NOT call tr('${key}')`).not.toContain(`tr('${key}')`);
      expect(FREEROLL_I18N.es[key], `FREEROLL_I18N.es['${key}'] must exist`).toBeTruthy();
      expect(tFreeroll('es', key)).toBe(FREEROLL_I18N.es[key]);
      expect(FREEROLL_I18N.es[key]).not.toBe(FREEROLL_I18N.en[key]);
    }

    // Only the tx() English fallback (line inside tx) and TvDisplayShell staleLabel may reference tr(...)
    const trMatches = src.match(/\btr\(/g) || [];
    expect(trMatches.length).toBeLessThanOrEqual(2);
  });

  it('contains zero raw AudioContext / webkitAudioContext and obeys #SMARTERDESIGN palette', () => {
    const src = read('pages/commander/displays/freerolls.js');
    expect(src).not.toMatch(/\bAudioContext\b/);
    expect(src).not.toMatch(/\bwebkitAudioContext\b/);
    expect(src).toBe(migrate(src));
    expect(src.toLowerCase()).not.toContain('#0ea5e9');
    expect(src).not.toMatch(/\b(emerald|green|amber|yellow|purple|violet|teal|cyan)-(50|100|200|300|400|500|600|700|800|900|950)\b/);
    expect(src).not.toContain('—');
  });
});

describe('4. Public Standings - Official Final Results Spotlight Card for Completed Freerolls', () => {
  it('normalizes winner_recap_payload with privacy-masked champion_name, champion_payout, total_field, and sorted winners_summary', () => {
    const normalized = normalizeWinnerRecap({
      champion_name: 'Elena Vance',
      champion_payout: 4000,
      total_field: 64,
      total_prize_pool: 10000,
      chop_method: 'ICM',
      winners_summary: [
        { finish_position: 2, player_name: 'Marcus Sterling', payout_amount: 2500 },
        { finish_position: 1, display_name: 'Elena Vance', payout_amount: 4000 },
        { finish_position: 3, player_name: 'Sophia Reyes', payout_amount: 1500 },
      ],
    });

    expect(normalized).not.toBeNull();
    expect(normalized.champion_name).toBe('Elena V.');
    expect(normalized.champion_name).not.toContain('Vance');
    expect(normalized.champion_payout).toBe(4000);
    expect(normalized.total_field).toBe(64);
    expect(normalized.chop_method).toBe('ICM');
    expect(normalized.winners_summary).toEqual([
      { finish_position: 1, display_name: 'Elena V.', payout_amount: 4000 },
      { finish_position: 2, display_name: 'Marcus S.', payout_amount: 2500 },
      { finish_position: 3, display_name: 'Sophia R.', payout_amount: 1500 },
    ]);
  });

  it('gates Official Final Results card on completed status + winnerRecapPayload and obeys #SMARTERDESIGN', () => {
    const src = read('pages/commander/freerolls/public/[id].js');
    expect(src).toContain("event.status === 'completed' && event.winnerRecapPayload");
    expect(src).toContain('Official Final Results');
    expect(src).toContain('public-winner-recap-banner');
    expect(src).toContain('public-final-results-champion');
    expect(src).toContain('public-final-results-field');
    expect(src).toContain('public-final-results-payout');
    expect(src).toContain('public-final-results-winners');
    expect(src).toContain('winnerRecapPayload.champion_name');
    expect(src).toContain('winnerRecapPayload.champion_payout');
    expect(src).toContain('winnerRecapPayload.total_field');
    expect(src).toContain('winnerRecapPayload.winners_summary');
    expect(src).toBe(migrate(src));
    expect(src.toLowerCase()).not.toContain('#0ea5e9');
    expect(src).not.toMatch(/\b(emerald|green|amber|yellow|purple|violet|teal|cyan)-(50|100|200|300|400|500|600|700|800|900|950)\b/);
    expect(src).not.toContain('—');
  });
});
