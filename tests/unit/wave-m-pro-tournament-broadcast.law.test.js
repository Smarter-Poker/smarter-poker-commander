/**
 * Wave M — Pro Tournament Math, Synchronized H4H, Broadcast Overlay, Tax Packet & Hybrid Flights Law Suite (2026-12-02)
 *
 * Verifies every Wave M deliverable and pins permanent zero-regression laws:
 *  1. Wave M.1 (`src/lib/commander/tournamentMath.js`):
 *     - `calculateOverlayRadar` across covered, on_track, at_risk, overlay_alert,
 *       no_guarantee, and zero-buyin / zero-minutes / NaN edge cases (zero NaN/Infinity)
 *     - `calculateChipInventory` deterministic chip & rack counts for 50 / 200 / 500 entries,
 *       buffer %, color-up reserve, and zero/invalid input safety
 *     - `pickNextAlternateToSeat` strict FIFO ordering, seated/eliminated exclusion, null when empty
 *     - Lazy `next/dynamic(..., { ssr: false })` wiring of `TournamentProMathDrawer` in
 *       `color-up.js` and `tournaments/[id]/settings.js`, `pickNextAlternateToSeat` / auto-seat
 *       alternate in `players.js`, and overlay radar in `tables.js` and `td/[tournamentId]/index.js`
 *  2. Wave M.2 (Synchronized Hand-For-Hand & Automated Slips):
 *     - `computeHandForHandProgress` in `pages/api/tournaments/[id]/hand-for-hand.js`
 *     - Staff auth, venue scope, `applyRateLimit`, `Cache-Control: private, no-store`, and
 *       `commander_audit_logs` contract on `hand-for-hand.js`
 *     - `Hand Complete` / `Hand In Progress` dealer & tablet tap controls and `Deal Next Hand` /
 *       tracker panel in `td/[tournamentId]/index.js` and `td/[tournamentId]/clock.js`
 *     - Non-blocking `slips_dispatched` in `break-table.js` and `payout_slips_dispatched` in `payout.js`
 *  3. Wave M.3 (OBS Stream Overlay, IRS W-2G Tax Packet & Hybrid Online-to-Live Flight Import):
 *     - `pages/commander/displays/stream-overlay.js` existence, `HEADERLESS` registration in
 *       `tests/unit/smarterdesign.law.test.js`, transparent/chroma broadcast modes, OBS URL
 *       generator in `pages/commander/streaming.js`, and zero sensitive PII leakage
 *     - `buildTaxPacketSummary` & `escapeCsvCell` in `pages/api/reports/tax-packet.js`
 *       (IRS $5,000 net-win W-2G threshold, annual win/loss totals, CSV formula injection
 *       neutralization for `=`, `+`, `-`, `@`), plus API security contract and UI wiring in
 *       `reports/tax-compliance.js` & `td/[tournamentId]/payouts.js`
 *     - `normalizeOnlineFlightQualifiers` in `pages/api/tournaments/[id]/merge-flights.js`
 *       (`best_stack_forward`, `cumulative`, invalid row rejection) and UI wiring in
 *       `src/components/commander/td/FlightMergeModal.jsx`
 *  4. Wave M.4 (Global Hygiene):
 *     - Zero prohibited #SMARTERDESIGN hex colors, zero emojis, zero raw `json.data` accesses,
 *       and zero native `alert()`/`confirm()`/`prompt()` across all 20 Wave M source files
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_CHIP_DENOMINATIONS,
  calculateOverlayRadar,
  calculateChipInventory,
  pickNextAlternateToSeat,
} from '../../src/lib/commander/tournamentMath.js';
import { computeHandForHandProgress } from '../../pages/api/tournaments/[id]/hand-for-hand.js';
import {
  W2G_NET_WIN_THRESHOLD,
  buildTaxPacketSummary,
  escapeCsvCell,
} from '../../pages/api/reports/tax-packet.js';
import { normalizeOnlineFlightQualifiers } from '../../pages/api/tournaments/[id]/merge-flights.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const read = (relPath) => readFileSync(join(ROOT, relPath), 'utf8');

const WAVE_M_FILES = [
  // Wave M.1
  'src/lib/commander/tournamentMath.js',
  'src/components/commander/tournaments/TournamentProMathDrawer.jsx',
  'pages/commander/td/[tournamentId]/color-up.js',
  'pages/commander/td/[tournamentId]/players.js',
  'pages/commander/td/[tournamentId]/tables.js',
  'pages/commander/tournaments/[id]/settings.js',
  // Wave M.2
  'pages/api/tournaments/[id]/hand-for-hand.js',
  'pages/commander/td/[tournamentId]/index.js',
  'pages/commander/td/[tournamentId]/clock.js',
  'pages/commander/dealer/[tableNumber].js',
  'pages/commander/tablet/[tableNumber].js',
  'pages/api/tournaments/[id]/break-table.js',
  'pages/api/tournaments/[id]/payout.js',
  // Wave M.3
  'pages/commander/displays/stream-overlay.js',
  'pages/commander/streaming.js',
  'pages/api/reports/tax-packet.js',
  'pages/commander/reports/tax-compliance.js',
  'pages/commander/td/[tournamentId]/payouts.js',
  'pages/api/tournaments/[id]/merge-flights.js',
  'src/components/commander/td/FlightMergeModal.jsx',
];

function assertAllNumbersFinite(obj, label) {
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === 'number') {
      expect(Number.isFinite(val), `${label}.${key} must be finite (got ${val})`).toBe(true);
      expect(Number.isNaN(val), `${label}.${key} must not be NaN`).toBe(false);
    } else if (Array.isArray(val)) {
      val.forEach((item, idx) => {
        if (item && typeof item === 'object') assertAllNumbersFinite(item, `${label}.${key}[${idx}]`);
      });
    } else if (val && typeof val === 'object') {
      assertAllNumbersFinite(val, `${label}.${key}`);
    }
  }
}

describe('Wave M.1 — Tournament Pro Math (Overlay Radar, Chip Vault Inventory & FIFO Alternate Selector)', () => {
  it('calculateOverlayRadar classifies covered, on_track, at_risk, overlay_alert, no_guarantee, and edge cases with zero NaN/Infinity', () => {
    // 1. Covered guarantee
    const covered = calculateOverlayRadar({
      guaranteedPool: 10000,
      buyinAmount: 200,
      entriesCount: 45,
      reentriesCount: 10,
      addonAmount: 100,
      addonsCount: 5,
      elapsedMinutes: 60,
      lateRegRemainingMinutes: 30,
    });
    expect(covered.totalBuyinEntries).toBe(55);
    expect(covered.currentPrizePool).toBe(11500);
    expect(covered.overlayAmount).toBe(0);
    expect(covered.entriesNeededToCover).toBe(0);
    expect(covered.coveragePercent).toBe(115);
    expect(covered.status).toBe('covered');
    assertAllNumbersFinite(covered, 'covered');

    // 2. On track velocity (currently short, projected final pool clears guarantee)
    const onTrack = calculateOverlayRadar({
      guaranteedPool: 20000,
      buyinAmount: 200,
      entriesCount: 60,
      reentriesCount: 0,
      elapsedMinutes: 60,
      lateRegRemainingMinutes: 60,
    });
    expect(onTrack.currentPrizePool).toBe(12000);
    expect(onTrack.overlayAmount).toBe(8000);
    expect(onTrack.entriesNeededToCover).toBe(40);
    expect(onTrack.currentRunRatePerHour).toBe(60);
    expect(onTrack.projectedAdditionalEntries).toBe(60);
    expect(onTrack.projectedFinalPrizePool).toBe(24000);
    expect(onTrack.projectedOverlayAmount).toBe(0);
    expect(onTrack.coveragePercent).toBe(60);
    expect(onTrack.status).toBe('on_track');
    assertAllNumbersFinite(onTrack, 'onTrack');

    // 3. At risk (projected overlay > 0 and < 25% of guarantee)
    const atRisk = calculateOverlayRadar({
      guaranteedPool: 20000,
      buyinAmount: 200,
      entriesCount: 60,
      reentriesCount: 0,
      elapsedMinutes: 60,
      lateRegRemainingMinutes: 30,
    });
    expect(atRisk.projectedFinalPrizePool).toBe(18000);
    expect(atRisk.projectedOverlayAmount).toBe(2000);
    expect(atRisk.status).toBe('at_risk');
    assertAllNumbersFinite(atRisk, 'atRisk');

    // 4. Overlay alert (projected overlay >= 25% of guarantee)
    const alert = calculateOverlayRadar({
      guaranteedPool: 20000,
      buyinAmount: 200,
      entriesCount: 25,
      reentriesCount: 0,
      elapsedMinutes: 60,
      lateRegRemainingMinutes: 30,
    });
    expect(alert.currentPrizePool).toBe(5000);
    expect(alert.projectedOverlayAmount).toBe(12600);
    expect(alert.status).toBe('overlay_alert');
    assertAllNumbersFinite(alert, 'alert');

    // 5. Zero guarantee -> no_guarantee
    const noGuarantee = calculateOverlayRadar({
      guaranteedPool: 0,
      buyinAmount: 200,
      entriesCount: 15,
      elapsedMinutes: 30,
      lateRegRemainingMinutes: 30,
    });
    expect(noGuarantee.status).toBe('no_guarantee');
    expect(noGuarantee.overlayAmount).toBe(0);
    expect(noGuarantee.coveragePercent).toBe(100);
    assertAllNumbersFinite(noGuarantee, 'noGuarantee');

    // 6. Zero buy-in / zero minutes / malformed inputs -> zero NaN/Infinity
    const zeroEdge = calculateOverlayRadar({
      guaranteedPool: 10000,
      buyinAmount: 0,
      entriesCount: 10,
      elapsedMinutes: 0,
      lateRegRemainingMinutes: 0,
    });
    expect(zeroEdge.entriesNeededToCover).toBe(0);
    expect(zeroEdge.currentRunRatePerHour).toBe(0);
    expect(zeroEdge.projectedAdditionalEntries).toBe(0);
    expect(zeroEdge.status).toBe('overlay_alert');
    assertAllNumbersFinite(zeroEdge, 'zeroEdge');

    const malformed = calculateOverlayRadar({
      guaranteedPool: Number.NaN,
      buyinAmount: -100,
      entriesCount: 'invalid',
      reentriesCount: Number.POSITIVE_INFINITY,
      elapsedMinutes: -5,
      lateRegRemainingMinutes: Number.NaN,
    });
    expect(malformed.status).toBe('no_guarantee');
    assertAllNumbersFinite(malformed, 'malformed');
  });

  it('calculateChipInventory computes deterministic chip & rack counts for 50/200/500 entries, buffer %, color-up reserve, and zero/invalid safety', () => {
    expect(DEFAULT_CHIP_DENOMINATIONS.map((d) => d.denom)).toEqual([25, 100, 500, 1000, 5000, 25000]);

    const inv50 = calculateChipInventory({
      expectedEntries: 50,
      expectedReentries: 0,
      startingChips: 20000,
      bufferPercent: 15,
    });
    const inv50Repeat = calculateChipInventory({
      expectedEntries: 50,
      expectedReentries: 0,
      startingChips: 20000,
      bufferPercent: 15,
    });
    expect(inv50).toEqual(inv50Repeat);

    const inv200 = calculateChipInventory({
      expectedEntries: 200,
      expectedReentries: 0,
      startingChips: 20000,
      bufferPercent: 15,
    });
    const inv500 = calculateChipInventory({
      expectedEntries: 500,
      expectedReentries: 0,
      startingChips: 20000,
      bufferPercent: 15,
    });

    for (const [entries, inv] of [
      [50, inv50],
      [200, inv200],
      [500, inv500],
    ]) {
      expect(inv.totalEntries).toBe(entries);
      expect(inv.perPlayerStackValue).toBe(20000);
      expect(inv.totalChipsInPlay).toBe(entries * 20000);
      expect(inv.totalChipsRequired).toBeGreaterThan(0);
      expect(inv.totalRacks).toBeGreaterThan(0);

      let sumChips = 0;
      let sumRacks = 0;
      for (const row of inv.breakdown) {
        expect(row.baseChipsNeeded).toBe(row.chipsPerPlayer * entries);
        expect(row.bufferChips).toBe(Math.ceil(row.baseChipsNeeded * 0.15));
        expect(row.totalChipsNeeded).toBe(row.baseChipsNeeded + row.bufferChips);
        expect(row.racksNeeded).toBe(row.totalChipsNeeded > 0 ? Math.ceil(row.totalChipsNeeded / 100) : 0);
        sumChips += row.totalChipsNeeded;
        sumRacks += row.racksNeeded;
      }
      expect(inv.totalChipsRequired).toBe(sumChips);
      expect(inv.totalRacks).toBe(sumRacks);

      // Color-up reserve covers ~25% of total chips in play using high denominations
      expect(inv.colorUpReserve.targetValue).toBe(Math.round(inv.totalChipsInPlay * 0.25));
      expect(inv.colorUpReserve.totalValue).toBeGreaterThanOrEqual(inv.colorUpReserve.targetValue);
      expect(inv.colorUpReserve.totalChips).toBeGreaterThan(0);
      expect(inv.colorUpReserve.totalRacks).toBeGreaterThan(0);
      expect(inv.colorUpReserve.denominations.map((d) => d.denom)).toEqual([5000, 25000]);
      assertAllNumbersFinite(inv, `inv_${entries}`);
    }

    // Monotonic scaling across 50 -> 200 -> 500 entries
    expect(inv200.totalChipsRequired).toBeGreaterThan(inv50.totalChipsRequired);
    expect(inv500.totalChipsRequired).toBeGreaterThan(inv200.totalChipsRequired);
    expect(inv200.totalRacks).toBeGreaterThan(inv50.totalRacks);
    expect(inv500.totalRacks).toBeGreaterThan(inv200.totalRacks);

    // Buffer % impact: 0% produces zero buffer chips; 25% strictly exceeds 0%
    const invZeroBuf = calculateChipInventory({
      expectedEntries: 100,
      expectedReentries: 20,
      startingChips: 20000,
      bufferPercent: 0,
    });
    const invHighBuf = calculateChipInventory({
      expectedEntries: 100,
      expectedReentries: 20,
      startingChips: 20000,
      bufferPercent: 25,
    });
    expect(invZeroBuf.breakdown.every((r) => r.bufferChips === 0)).toBe(true);
    expect(invHighBuf.totalChipsRequired).toBeGreaterThan(invZeroBuf.totalChipsRequired);

    // Zero & invalid inputs degrade cleanly with zero NaN/Infinity
    const zeroInv = calculateChipInventory({
      expectedEntries: 0,
      expectedReentries: 0,
      startingChips: 0,
      bufferPercent: -10,
    });
    expect(zeroInv.totalEntries).toBe(0);
    expect(zeroInv.totalChipsInPlay).toBe(0);
    expect(zeroInv.totalChipsRequired).toBe(0);
    expect(zeroInv.totalRacks).toBe(0);
    expect(zeroInv.colorUpReserve.totalChips).toBe(0);
    assertAllNumbersFinite(zeroInv, 'zeroInv');

    const badInv = calculateChipInventory({
      expectedEntries: Number.NaN,
      expectedReentries: 'bad',
      startingChips: -5000,
      bufferPercent: Number.POSITIVE_INFINITY,
    });
    expect(badInv.totalEntries).toBe(0);
    expect(badInv.totalRacks).toBe(0);
    assertAllNumbersFinite(badInv, 'badInv');
  });

  it('pickNextAlternateToSeat enforces strict FIFO order, ignores seated/eliminated entries, and returns null when empty', () => {
    expect(pickNextAlternateToSeat([])).toBeNull();
    expect(pickNextAlternateToSeat(null)).toBeNull();
    expect(pickNextAlternateToSeat(undefined)).toBeNull();

    const pool = [
      // Excluded: already seated / active / eliminated / has table+seat
      { id: 'e-seated', player_name: 'Seated Player', status: 'seated', alternate_number: 1, table_number: 2, seat_number: 4 },
      { id: 'e-active', player_name: 'Active Player', status: 'active', alternate_number: 1 },
      { id: 'e-elim', player_name: 'Eliminated Player', status: 'eliminated', alternate_number: 1 },
      { id: 'e-busted', player_name: 'Busted Player', status: 'busted', is_alternate: true, alternate_number: 1 },
      { id: 'e-assigned', player_name: 'Assigned Alt', status: 'alternate', alternate_number: 1, table_number: 5, seat_number: 2 },
      // Eligible waiting alternates out of order
      { id: 'alt-3', player_name: 'Third Alternate', status: 'alternate', alternate_number: 3, registered_at: '2026-12-02T10:00:00Z' },
      { id: 'alt-2-late', player_name: 'Second Alt Late', status: 'alternate', alternate_number: 2, registered_at: '2026-12-02T10:15:00Z' },
      { id: 'alt-2-early', player_name: 'Second Alt Early', status: 'waitlist', waitlist_position: 2, registered_at: '2026-12-02T10:05:00Z' },
    ];

    const firstPick = pickNextAlternateToSeat(pool);
    expect(firstPick).toEqual({
      id: 'alt-2-early',
      entry_id: 'alt-2-early',
      player_name: 'Second Alt Early',
      position: 2,
      status: 'waitlist',
      registered_at: '2026-12-02T10:05:00Z',
    });

    // When no position numbers exist, falls back to earliest registered_at / created_at
    const timestampPool = [
      { id: 'ts-late', player_name: 'Late Waiter', status: 'alternate', registered_at: '2026-12-02T12:00:00Z' },
      { id: 'ts-early', player_name: 'Early Waiter', status: 'alternate', created_at: '2026-12-02T11:30:00Z' },
    ];
    expect(pickNextAlternateToSeat(timestampPool)?.id).toBe('ts-early');

    // Only seated/eliminated players -> returns null
    expect(
      pickNextAlternateToSeat([
        { id: 's1', player_name: 'Seated Only', status: 'seated' },
        { id: 's2', player_name: 'Busted Only', status: 'eliminated' },
      ])
    ).toBeNull();
  });

  it('wires TournamentProMathDrawer lazily via next/dynamic({ ssr: false }) in color-up.js and settings.js, plus alternate seating & overlay radar across TD pages', () => {
    for (const pagePath of [
      'pages/commander/td/[tournamentId]/color-up.js',
      'pages/commander/tournaments/[id]/settings.js',
    ]) {
      const src = read(pagePath);
      expect(src, `${pagePath} must lazy-load TournamentProMathDrawer with ssr: false`).toMatch(
        /const\s+TournamentProMathDrawer\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\([^)]*TournamentProMathDrawer['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/s
      );
      expect(src, `${pagePath} must not eagerly import TournamentProMathDrawer`).not.toMatch(
        /^\s*import\s+[^;\n]*TournamentProMathDrawer[^;\n]*from\s+['"]/m
      );
      expect(src, `${pagePath} must render <TournamentProMathDrawer`).toContain('<TournamentProMathDrawer');
    }

    const playersSrc = read('pages/commander/td/[tournamentId]/players.js');
    expect(playersSrc).toContain('pickNextAlternateToSeat');
    expect(playersSrc).toContain('Auto-Seat Next Alternate');
    expect(playersSrc).toContain('Seat Next Alternate');

    const tablesSrc = read('pages/commander/td/[tournamentId]/tables.js');
    expect(tablesSrc).toContain('calculateOverlayRadar');
    expect(tablesSrc).toContain('pickNextAlternateToSeat');
    expect(tablesSrc).toContain('Seat Next Alternate');

    const tdIndexSrc = read('pages/commander/td/[tournamentId]/index.js');
    expect(tdIndexSrc).toContain('calculateOverlayRadar');
  });
});

describe('Wave M.2 — Synchronized Hand-For-Hand & Automated Seat/Payout Slips', () => {
  it('computeHandForHandProgress handles partial completion, all complete, deduplication, non-active filtering, and empty tables', () => {
    // Partial completion
    expect(computeHandForHandProgress([1, 2, 3, 4], [4, 2])).toEqual({
      active_tables: [1, 2, 3, 4],
      completed_tables: [2, 4],
      pending_tables: [1, 3],
      completed_count: 2,
      total_tables: 4,
      all_tables_complete: false,
    });

    // All tables complete
    expect(computeHandForHandProgress([3, 1, 2], [2, 3, 1])).toEqual({
      active_tables: [1, 2, 3],
      completed_tables: [1, 2, 3],
      pending_tables: [],
      completed_count: 3,
      total_tables: 3,
      all_tables_complete: true,
    });

    // Deduplication, invalid entries ignored, and non-active tables filtered out
    expect(
      computeHandForHandProgress([5, 2, 5, 0, -1, Number.NaN, '2'], [2, 2, 99, '5', null, -4])
    ).toEqual({
      active_tables: [2, 5],
      completed_tables: [2, 5],
      pending_tables: [],
      completed_count: 2,
      total_tables: 2,
      all_tables_complete: true,
    });

    // Empty and nullish inputs
    expect(computeHandForHandProgress([], [])).toEqual({
      active_tables: [],
      completed_tables: [],
      pending_tables: [],
      completed_count: 0,
      total_tables: 0,
      all_tables_complete: false,
    });
    expect(computeHandForHandProgress(null, undefined)).toEqual({
      active_tables: [],
      completed_tables: [],
      pending_tables: [],
      completed_count: 0,
      total_tables: 0,
      all_tables_complete: false,
    });
  });

  it('hand-for-hand.js enforces staff auth, venue scope, rate limiting, no-store caching, and commander_audit_logs', () => {
    const src = read('pages/api/tournaments/[id]/hand-for-hand.js');
    expect(src).toContain('guardStaff');
    expect(src).toContain('denyCrossVenue');
    expect(src).toContain('applyRateLimit');
    expect(src).toContain('reportApiError');
    expect(src).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
    expect(src).toContain('commander_audit_logs');
    expect(src).toContain('hand_for_hand_state');
  });

  it('wires Hand Complete / Hand In Progress tap controls in dealer & tablet views and Deal Next Hand tracker in TD views', () => {
    for (const filePath of [
      'pages/commander/dealer/[tableNumber].js',
      'pages/commander/tablet/[tableNumber].js',
    ]) {
      const src = read(filePath);
      expect(src, `${filePath} missing hand-for-hand API route`).toContain('/hand-for-hand');
      expect(src, `${filePath} missing Hand Complete label`).toContain('Hand Complete');
      expect(src, `${filePath} missing Hand In Progress label`).toContain('Hand In Progress');
      expect(src, `${filePath} missing table_complete action`).toContain('table_complete');
      expect(src, `${filePath} missing table_in_progress action`).toContain('table_in_progress');
    }

    for (const filePath of [
      'pages/commander/td/[tournamentId]/index.js',
      'pages/commander/td/[tournamentId]/clock.js',
    ]) {
      const src = read(filePath);
      expect(src, `${filePath} missing hand-for-hand API route`).toContain('/hand-for-hand');
      expect(src, `${filePath} missing Deal Next Hand button`).toContain('Deal Next Hand');
      expect(src, `${filePath} missing Tables Complete tracker readout`).toContain('Tables Complete');
      expect(src, `${filePath} missing All Tables Complete readiness banner`).toContain('All Tables Complete');
    }
  });

  it('break-table.js and payout.js dispatch non-blocking slips_dispatched and payout_slips_dispatched', () => {
    const breakSrc = read('pages/api/tournaments/[id]/break-table.js');
    expect(breakSrc).toContain('export async function dispatchSeatMoveSlips');
    expect(breakSrc).toContain('slips_dispatched');
    expect(breakSrc).toContain('commander_notifications');
    expect(breakSrc).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);

    const payoutSrc = read('pages/api/tournaments/[id]/payout.js');
    expect(payoutSrc).toContain('export async function dispatchPayoutSlips');
    expect(payoutSrc).toContain('payout_slips_dispatched');
    expect(payoutSrc).toContain('commander_notifications');
    expect(payoutSrc).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
  });
});

describe('Wave M.3 — OBS Stream Overlay, IRS W-2G Tax Packet & Hybrid Online-to-Live Flight Import', () => {
  it('stream-overlay.js exists, is registered in HEADERLESS, supports transparent/chroma modes, is wired in streaming.js, and leaks zero sensitive PII', () => {
    const overlayPath = 'pages/commander/displays/stream-overlay.js';
    expect(existsSync(join(ROOT, overlayPath)), `${overlayPath} must exist`).toBe(true);

    const sdLawSrc = read('tests/unit/smarterdesign.law.test.js');
    expect(sdLawSrc).toContain("'/commander/displays/stream-overlay'");

    const overlaySrc = read(overlayPath);
    expect(overlaySrc).toContain("bgMode === 'chroma'");
    expect(overlaySrc).toContain("'transparent'");
    expect(overlaySrc).toContain("isChroma ? '#0000FF' : 'transparent'");
    expect(overlaySrc).toContain('formatPublicPlayerAlias');
    // Must not render sensitive PII fields on public broadcast overlay
    for (const forbiddenPii of ['player_phone', 'member_number', 'date_of_birth', 'ssn', 'tax_id', 'street_address']) {
      expect(overlaySrc.includes(forbiddenPii), `stream-overlay.js must not reference PII field ${forbiddenPii}`).toBe(false);
    }

    const streamingSrc = read('pages/commander/streaming.js');
    expect(streamingSrc).toContain('/commander/displays/stream-overlay');
    expect(streamingSrc).toContain('OBS / vMix Broadcast Overlay URL Generator');
    expect(streamingSrc).toContain('Transparent Alpha');
    expect(streamingSrc).toContain('Blue Chroma Key (#0000FF)');
  });

  it('buildTaxPacketSummary & escapeCsvCell enforce the IRS $5,000 net-win W-2G threshold, accurate win/loss totals, and CSV formula injection neutralization', () => {
    expect(W2G_NET_WIN_THRESHOLD).toBe(5000);

    // CSV formula injection neutralization (=, +, -, @, tab, quotes, commas)
    expect(escapeCsvCell('=CMD|"/C calc"!A0')).toBe(`"'=CMD|""/C calc""!A0"`);
    expect(escapeCsvCell('+12345')).toBe(`"'+12345"`);
    expect(escapeCsvCell('-5000')).toBe(`"'-5000"`);
    expect(escapeCsvCell('@SUM(A1:A5)')).toBe(`"'@SUM(A1:A5)"`);
    expect(escapeCsvCell('\t123')).toBe(`"'\t123"`);
    expect(escapeCsvCell('Jane, "Ace" Doe')).toBe(`"Jane, ""Ace"" Doe"`);
    expect(escapeCsvCell('Clean Value')).toBe('Clean Value');
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell(undefined)).toBe('');

    const summary = buildTaxPacketSummary({
      year: 2026,
      entries: [
        // Exactly at $5,000 net win (5500 - 500) -> W-2G reportable
        {
          id: 'entry-exact',
          tournament_id: 't-1',
          tournament_name: 'Main Event',
          player_id: 'p-1',
          player_name: 'Alice Winner',
          status: 'eliminated',
          total_invested: 500,
          payout_amount: 5500,
          paid_at: '2026-06-15T22:00:00Z',
        },
        // Just below threshold ($4,999 net win) -> NOT W-2G reportable, still in annual totals
        {
          id: 'entry-below',
          tournament_id: 't-1',
          tournament_name: 'Main Event',
          player_id: 'p-2',
          player_name: 'Bob Runnerup',
          status: 'eliminated',
          total_invested: 500,
          payout_amount: 5499,
          paid_at: '2026-06-15T21:00:00Z',
        },
        // Entry already recorded in taxEvents below -> must NOT double-count
        {
          id: 'entry-linked',
          tournament_id: 't-2',
          tournament_name: 'High Roller',
          player_id: 'p-1',
          player_name: 'Alice Winner',
          status: 'eliminated',
          total_invested: 1000,
          payout_amount: 11000,
          paid_at: '2026-07-10T23:00:00Z',
        },
        // Cancelled entry -> excluded completely
        {
          id: 'entry-cancel',
          tournament_id: 't-1',
          player_id: 'p-3',
          player_name: 'Cancelled Player',
          status: 'cancelled',
          total_invested: 500,
          payout_amount: 0,
        },
      ],
      taxEvents: [
        // Linked to entry-linked (net $10,000, filed with $2,400 withholding)
        {
          id: 'tax-1',
          entry_id: 'entry-linked',
          tournament_id: 't-2',
          tournament_name: 'High Roller',
          player_id: 'p-1',
          player_name: 'Alice Winner',
          event_type: 'tournament_win',
          event_date: '2026-07-10',
          gross_amount: 11000,
          buy_in: 1000,
          net_amount: 10000,
          w2g_generated: true,
          withholding_required: true,
          withholding_amount: 2400,
          player_acknowledged: true,
        },
        // Standalone bad beat jackpot ($6,000 net) -> included without double counting
        {
          id: 'tax-2',
          tournament_id: null,
          player_id: 'p-2',
          player_name: 'Bob Runnerup',
          event_type: 'bad_beat_jackpot',
          event_date: '2026-08-01',
          gross_amount: 6000,
          buy_in: 0,
          net_amount: 6000,
          w2g_generated: false,
          withholding_required: false,
          withholding_amount: 0,
        },
      ],
    });

    expect(summary.year).toBe(2026);
    expect(summary.total_entries_evaluated).toBe(3); // excludes cancelled
    expect(summary.total_buyins).toBe(2000); // 500 + 500 + 1000 + 0
    expect(summary.total_payouts).toBe(27999); // 5500 + 5499 + 11000 + 6000
    expect(summary.net_win_loss).toBe(25999);
    expect(summary.w2g_count).toBe(3); // entry-exact ($5k) + tax-1 ($10k) + tax-2 ($6k)
    expect(summary.w2g_filed_count).toBe(1);
    expect(summary.w2g_pending_count).toBe(2);
    expect(summary.w2g_total_amount).toBe(21000); // 5000 + 10000 + 6000
    expect(summary.withholding_total).toBe(2400);

    const alice = summary.player_statements.find((p) => p.player_id === 'p-1');
    expect(alice).toEqual({
      player_id: 'p-1',
      player_name: 'Alice Winner',
      entries_count: 2,
      total_buyins: 1500,
      total_payouts: 16500,
      net_win_loss: 15000,
      w2g_count: 2,
      w2g_total_amount: 15000,
      withholding_total: 2400,
    });
  });

  it('tax-packet.js enforces staff security contract and wires into tax-compliance.js and td/[tournamentId]/payouts.js', () => {
    const apiSrc = read('pages/api/reports/tax-packet.js');
    expect(apiSrc).toContain('guardStaff');
    expect(apiSrc).toContain('denyCrossVenue');
    expect(apiSrc).toContain('applyRateLimit');
    expect(apiSrc).toContain('reportApiError');
    expect(apiSrc).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
    expect(apiSrc).toContain('Content-Disposition');

    const complianceSrc = read('pages/commander/reports/tax-compliance.js');
    expect(complianceSrc).toContain('/api/commander/reports/tax-packet');
    expect(complianceSrc).toContain('Download Tax Packet CSV');
    expect(complianceSrc).toContain('Download Tax Packet JSON');

    const payoutsSrc = read('pages/commander/td/[tournamentId]/payouts.js');
    expect(payoutsSrc).toContain('/api/commander/reports/tax-packet');
    expect(payoutsSrc).toContain('Download Tournament W-2G Tax Packet');
  });

  it('normalizeOnlineFlightQualifiers deduplicates best_stack_forward, sums cumulative, rejects invalid rows, and wires into FlightMergeModal.jsx', () => {
    const rawRows = [
      { player_name: 'Alex Pro', chip_count: '125,000', club_arena_player_id: 'CA-101', flight_label: 'Online Day 1A' },
      { player_name: 'Alex Pro', chip_count: 195000, club_arena_player_id: 'ca-101', flight_label: 'Online Day 1B' },
      { player_name: 'Maya Grinder', chip_count: 88000, club_arena_player_id: 'CA-202', flight_label: 'Online Day 1A' },
      // Invalid rows
      { player_name: '   ', chip_count: 50000, club_arena_player_id: 'CA-303' },
      { player_name: 'Zero Stack', chip_count: 0, club_arena_player_id: 'CA-304' },
      { player_name: 'Negative Stack', chip_count: -1000, club_arena_player_id: 'CA-305' },
      null,
    ];

    // Best Stack Forward: keeps 195,000 for Alex Pro and forfeits 125,000 bag
    const best = normalizeOnlineFlightQualifiers(rawRows, { mode: 'best_stack_forward' });
    expect(best.mode).toBe('best_stack_forward');
    expect(best.raw_count).toBe(7);
    expect(best.valid_count).toBe(3);
    expect(best.errors).toHaveLength(4);
    expect(best.deduplicated_count).toBe(1);
    expect(best.forfeited_bags).toBe(1);
    expect(best.forfeited_chips).toBe(125000);
    expect(best.total_chips).toBe(283000); // 195,000 + 88,000
    expect(best.qualifiers).toHaveLength(2);
    expect(best.qualifiers[0].player_name).toBe('Alex Pro');
    expect(best.qualifiers[0].chip_count).toBe(195000);
    expect(best.qualifiers[0].bags_count).toBe(2);
    expect(best.qualifiers[0].forfeited_bags).toBe(1);

    // Cumulative: sums 125,000 + 195,000 = 320,000 for Alex Pro with zero forfeited bags
    const cumulative = normalizeOnlineFlightQualifiers(rawRows, { mode: 'cumulative' });
    expect(cumulative.mode).toBe('cumulative');
    expect(cumulative.errors).toHaveLength(4);
    expect(cumulative.deduplicated_count).toBe(1);
    expect(cumulative.forfeited_bags).toBe(0);
    expect(cumulative.forfeited_chips).toBe(0);
    expect(cumulative.total_chips).toBe(408000); // 320,000 + 88,000
    expect(cumulative.qualifiers[0].chip_count).toBe(320000);
    expect(cumulative.qualifiers[0].forfeited_bags).toBe(0);

    // API & UI wiring checks
    const mergeApiSrc = read('pages/api/tournaments/[id]/merge-flights.js');
    expect(mergeApiSrc).toContain('guardManager');
    expect(mergeApiSrc).toContain('denyCrossVenue');
    expect(mergeApiSrc).toContain('applyRateLimit');
    expect(mergeApiSrc).toContain('reportApiError');
    expect(mergeApiSrc).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
    expect(mergeApiSrc).toContain('import_online_flight');
    expect(mergeApiSrc).toContain('commander_audit_logs');

    const modalSrc = read('src/components/commander/td/FlightMergeModal.jsx');
    expect(modalSrc).toContain('Import Club Arena Online Flight');
    expect(modalSrc).toContain('import_online_flight');
    expect(modalSrc).toContain('online_qualifiers');
    expect(modalSrc).toContain('best_stack_forward');
    expect(modalSrc).toContain('cumulative');
  });
});

describe('Wave M.4 — Global #SMARTERDESIGN Palette, Zero-Emoji & Zero-Native-Dialog Hygiene', () => {
  const PROHIBITED_HEX = new RegExp(
    '#(?:' +
      [
        'F59E0B',
        'F97316',
        'A855F7',
        'D97706',
        'EAB308',
        '1877F2',
        'B0B3B8',
        '3A3B3C',
        '242526',
        '18191A',
        '8B5CF6',
        'EC4899',
        '6366F1',
        'FBBF24',
        'FFD700',
        'D4AF37',
        '00FF00',
      ].join('|') +
      ')\\b',
    'gi'
  );
  const RAW_JSON_DATA = /\bjson\.data(?:\?\.|\.)[A-Za-z_]/g;
  const EMOJI_RE = /\p{Extended_Pictographic}|[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;
  const NATIVE_DIALOG_RE = /(?<![.\w])(?:alert|confirm|prompt)\(|\bwindow\.(?:alert|confirm|prompt)\(/g;

  it('all 20 Wave M files exist and contain ZERO prohibited #SMARTERDESIGN hex colors', () => {
    const hits = [];
    for (const file of WAVE_M_FILES) {
      expect(existsSync(join(ROOT, file)), `${file} missing`).toBe(true);
      const m = read(file).match(PROHIBITED_HEX);
      if (m) hits.push(`${file}: ${[...new Set(m)].join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('all 20 Wave M files contain ZERO raw json.data field accesses', () => {
    const hits = [];
    for (const file of WAVE_M_FILES) {
      const m = read(file).match(RAW_JSON_DATA);
      if (m) hits.push(`${file}: ${m.join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('all 20 Wave M files contain ZERO emoji characters and ZERO native alert/confirm/prompt calls', () => {
    const emojiHits = [];
    const dialogHits = [];
    for (const file of WAVE_M_FILES) {
      const src = read(file);
      const em = src.match(EMOJI_RE);
      if (em) emojiHits.push(`${file}: ${[...new Set(em)].join(' ')}`);
      const dg = src.match(NATIVE_DIALOG_RE);
      if (dg) dialogHits.push(`${file}: ${dg.join(', ')}`);
    }
    expect(emojiHits).toEqual([]);
    expect(dialogHits).toEqual([]);
  });
});
