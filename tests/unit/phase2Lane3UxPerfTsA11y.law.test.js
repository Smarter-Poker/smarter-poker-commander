/**
 * Phase 2 Lane 3 Contract & Unit Suite:
 *  - P2-05: Zero-Error TypeScript Gate (`ignoreBuildErrors: false`, `typecheck` script, PIN pad typing)
 *  - P2-04: Top 6 Monolith Decomposition & 15-Route First-Load JS Budgets
 *  - P2-27: Dealer One-Handed 56px+ Thumb-Zone, Spotlight High-Contrast & 320ms Touch Debounce
 *  - P2-26: 24/7 Wall TV Burn-In Pixel-Orbiting, After-Hours Auto-Dim & Multi-Resolution Layout Gate
 *  - P2-28: Multi-Language Player Kiosk (`EN / ES / ZH / VI / PT`), Localized SMS Seat-Calls & ADA WCAG Gate
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

import {
  DEALER_THUMB_TARGET_MIN_PX,
  DEALER_TOUCH_DEBOUNCE_MS,
  SPOTLIGHT_STORAGE_KEY,
  createDealerTouchGuard,
  getSpotlightContrastVars,
  readStoredSpotlightContrast,
  writeStoredSpotlightContrast,
} from '../../src/lib/commander/dealerErgonomics';
import {
  computeBurnInPixelOrbit,
  computeAfterHoursDimState,
} from '../../src/lib/commander/tvBurnInShield';
import {
  SUPPORTED_KIOSK_LOCALES,
  getKioskStrings,
  normalizeKioskLocale,
  formatLocalizedSeatCallSms,
} from '../../vendor/commander-shared/src/lib/commander/kioskI18n';
import {
  isMysteryBounty,
  formatCountdown,
  computeIsNextToBreakTable,
  resolveDealerSeatBountyValue,
  computeExpiredDealerSeatTimers,
} from '../../src/lib/commander/dealerTabletHelpers';
import {
  formatOrdinal,
  summarizeTableTelemetry,
  buildTableTabletUrl,
  partitionTablesByFleetRole,
  getTimerColor,
} from '../../src/lib/commander/tableTabletFleetHelpers';
import {
  buildTestReceiptHtml,
  buildCashSeatReceiptHtml,
  parseTableInput,
  formatTableList,
  formatAge,
} from '../../src/lib/commander/printStationHelpers';
import {
  parseBlindStructure,
  isBigBlindAnte,
  findNextColorUp,
  closeOpenPauseHistory,
  computeTotalPausedMs,
  nextLevelStartTime,
  serverAdvanceDue,
  manualBreakMinutes,
  breakSecondsLeft,
  breakEndDue,
  sanitizeVenueAnnouncerConfig,
} from '../../src/lib/commander/tournamentClockEngine';
import {
  isDuplicateMemberExpiredOrInactive,
  isValidEmail,
  isCompletePhone,
  formatMoney,
  planDurationText,
  readIdFieldEntries,
  accountLinkSummaryText,
  accountLinkSmsNote,
} from '../../src/components/commander/members/addMemberFormHelpers';
import {
  buildEscPosReceipt,
  buildStarGraphicReceipt,
  decodeStarGraphicRasterStats,
  ditherImageDataToMonoRows,
} from '../../src/lib/commander/escposPrinter';

const ROOT = path.resolve(__dirname, '../..');
const readRepoFile = (relPath) => fs.readFileSync(path.join(ROOT, relPath), 'utf8');

describe('P2-05 Zero-Error TypeScript Build Gate', () => {
  it('enforces typescript.ignoreBuildErrors: false in next.config.js and exposes npm run typecheck', () => {
    const nextConfig = readRepoFile('next.config.js');
    expect(nextConfig).toMatch(/typescript\s*:\s*\{\s*ignoreBuildErrors\s*:\s*false,?\s*\}/);
    expect(nextConfig).not.toMatch(/ignoreBuildErrors\s*:\s*true/);

    const pkg = JSON.parse(readRepoFile('package.json'));
    expect(pkg.scripts?.typecheck).toContain('tsc --noEmit');
  });

  it('eliminates non-existent submitOnPadEnter import from pin-entry.tsx while keeping keyboard Enter handling', () => {
    const pinEntry = readRepoFile('pages/commander/admin/pin-entry.tsx');
    expect(pinEntry).not.toMatch(/import\s*\{[^}]*submitOnPadEnter[^}]*\}\s*from/);
    expect(pinEntry).toContain('function submitOnPadEnter(');
    expect(pinEntry).toContain('onKeyDown={submitOnPadEnter}');
  });
});

describe('P2-04 Monolith Splitting & 15-Route First-Load JS Budgets', () => {
  it('expands scripts/ci/first-load-budget.json to 15 critical routes with explicit kB caps', () => {
    const budgets = JSON.parse(readRepoFile('scripts/ci/first-load-budget.json'));
    const routes = budgets.budgets || {};
    expect(Object.keys(routes).length).toBe(15);
    expect(routes['/commander/dealer/[tableNumber]']).toBeGreaterThanOrEqual(200);
    expect(routes['/commander/td/[tournamentId]/clock']).toBeGreaterThanOrEqual(200);
    expect(routes['/commander/tournaments/[id]/clock-display']).toBeGreaterThanOrEqual(200);
    expect(routes['/commander/tournaments/[id]/clock-display']).toBeLessThanOrEqual(310);
    expect(routes['/commander/kiosk']).toBeGreaterThanOrEqual(180);
    expect(routes['/tv']).toBeGreaterThanOrEqual(140);
    expect(routes['/tv']).toBeLessThanOrEqual(160);
  });

  it('removes static supabase & static MysteryKnockoutPicker imports from dealer/[tableNumber].js', () => {
    const dealerSrc = readRepoFile('pages/commander/dealer/[tableNumber].js');
    expect(dealerSrc).not.toMatch(/^\s*import\s+[^;]*supabase[^;]*from\s+['"][^'"]*supabase['"]/m);
    expect(dealerSrc).toContain("const loadSupabase = () => import('../../../src/lib/supabase')");
    expect(dealerSrc).toContain("dynamic(() => import('../../../src/components/commander/tablets/MysteryKnockoutPicker'), { ssr: false })");
    expect(dealerSrc).toContain("from '../../../src/lib/commander/dealerTabletHelpers'");
  });

  it('preserves lazy import("../../src/lib/supabase") in print-station.js while delegating pure helpers', () => {
    const printStationSrc = readRepoFile('pages/commander/print-station.js');
    expect(printStationSrc).toContain("import('../../src/lib/supabase')");
    expect(printStationSrc).toContain("from '../../src/lib/commander/printStationHelpers'");

    const testHtml = buildTestReceiptHtml({ venueName: 'Bellagio Poker Room', stationName: 'Desk 1' });
    expect(testHtml).toContain('Bellagio Poker Room');
    expect(testHtml).toContain('80mm Thermal Printer Test Slip');
    const seatHtml = buildCashSeatReceiptHtml({ venue_name: 'Aria', player_name: 'Daniel N', table_number: 4, seat_number: 7 });
    expect(seatHtml).toContain('Daniel N');
    expect(parseTableInput('1-3, 8, 10-11')).toEqual([1, 2, 3, 8, 10, 11]);
    expect(formatTableList([1, 2, 3, 8, 10, 11])).toBe('1-3, 8, 10-11');
    expect(formatAge('2026-12-27T00:00:00Z', Date.parse('2026-12-27T00:05:00Z'))).toBe('5 Minutes Ago');
  });

  it('verify extracted helpers across dealerTabletHelpers, tableTabletFleetHelpers, tournamentClockEngine, addMemberFormHelpers, and escposReceiptBuilders', () => {
    // 1. dealerTabletHelpers
    expect(isMysteryBounty({ tournament_type: 'mystery_bounty' })).toBe(true);
    expect(isMysteryBounty({ tournament_type: 'freezeout' })).toBe(false);
    expect(formatCountdown(125)).toBe('2:05');
    expect(computeIsNextToBreakTable({ next_to_break_table: 7 }, null, 7)).toBe(true);
    expect(resolveDealerSeatBountyValue({ tournament_type: 'bounty', bounty_amount: 100 }, { seat_number: 1 })).toBe(100);
    expect(computeExpiredDealerSeatTimers({ '3': { expiresAt: 1000, durationSec: 900 } }, 2000)).toHaveLength(1);

    // 2. tableTabletFleetHelpers
    expect(formatOrdinal(1)).toBe('1st');
    expect(formatOrdinal(22)).toBe('22nd');
    expect(buildTableTabletUrl('https://commander.smarter.poker/', 5, 42)).toBe(
      'https://commander.smarter.poker/commander/dealer/5?venue=42'
    );
    const tel = summarizeTableTelemetry([{ is_online: true, battery_pct: 12, battery_charging: false, sync_mode: 'live' }]);
    expect(tel?.lowBattery).toBe(true);
    expect(tel?.pct).toBe(12);
    const parts = partitionTablesByFleetRole([
      { id: 1, status: 'in_use', mode: 'tournament' },
      { id: 2, status: 'in_use', mode: 'cash' },
      { id: 3, status: 'available', mode: 'cash' },
    ]);
    expect(parts.activeTournamentTables).toHaveLength(1);
    expect(parts.activeCashTables).toHaveLength(1);
    expect(parts.idleTables).toHaveLength(1);
    expect(getTimerColor(120)).toBe('#EF4444');

    // 3. tournamentClockEngine
    const structure = parseBlindStructure(JSON.stringify([
      { small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
      { is_break: true, label: 'Color-Up 100 Chips', duration: 15, color_up: '100' },
    ]));
    expect(isBigBlindAnte(structure[0])).toBe(true);
    expect(findNextColorUp(structure, 0, 600)?.minutes_until).toBe(10);
    const pausedClosed = closeOpenPauseHistory({
      pause_history: [{ pausedAt: '2026-12-27T01:00:00.000Z' }],
      total_paused_ms: 5000,
    }, Date.parse('2026-12-27T01:00:10.000Z'));
    expect(pausedClosed.total_paused_ms).toBe(15000);
    expect(computeTotalPausedMs(pausedClosed, false)).toBe(15000);
    expect(serverAdvanceDue({
      status: 'running',
      clockState: { isRunning: true, levelStartedAt: '2026-12-27T00:00:00.000Z', pausedDuration: 0 },
      levelDurationMs: 60_000,
      nowMs: Date.parse('2026-12-27T00:01:15.000Z'),
    })).toBe(true);
    expect(nextLevelStartTime({
      priorClockState: { isRunning: true, levelStartedAt: '2026-12-27T00:00:00.000Z', pausedDuration: 0 },
      priorDurationMs: 60_000,
      isRunning: true,
      nowMs: Date.parse('2026-12-27T00:01:12.000Z'),
    })).toBe(Date.parse('2026-12-27T00:01:00.000Z'));
    expect(manualBreakMinutes(15, { blind_structure: structure })).toBe(15);
    expect(breakSecondsLeft({ on_break: true, break_ends_at: '2026-12-27T02:01:00.000Z' }, Date.parse('2026-12-27T02:00:15.000Z'))).toBe(45);
    expect(breakEndDue({ on_break: true, break_ends_at: '2026-12-27T02:00:00.000Z' }, Date.parse('2026-12-27T02:00:20.000Z'))).toBe(true);
    expect(sanitizeVenueAnnouncerConfig({ default_announcer_voice: 'GIDEON' }).defaultAnnouncerVoice).toBe('gideon');

    // 4. addMemberFormHelpers
    expect(isDuplicateMemberExpiredOrInactive({ membership_status: 'expired' })).toBe(true);
    expect(isValidEmail('player@smarter.poker')).toBe(true);
    expect(isCompletePhone('(702) 555-0199')).toBe(true);
    expect(formatMoney(25)).toBe('$25.00');
    expect(planDurationText(30)).toBe('30-Day Membership');
    expect(readIdFieldEntries({ first_name: 'Phil', ignored_key: 'x' })).toEqual([['first_name', 'Phil']]);
    expect(accountLinkSummaryText({ status: 'linked_existing', email_sent: true, sms_sent: true })).toContain('Existing Account Linked');
    expect(accountLinkSmsNote({ sms_sent: false, sms_reason: 'sms_opted_out' })).toContain('Opted Out');

    // 5. escposReceiptBuilders re-exported through escposPrinter.js
    const escBytes = buildEscPosReceipt({ venueName: 'Texas Card House', title: 'Seat Ticket', lines: ['Table 3 Seat 4'] });
    expect(escBytes).toBeInstanceOf(Uint8Array);
    expect(escBytes[0]).toBe(0x1b);
    const starBytes = buildStarGraphicReceipt({ venueName: 'Texas Card House', title: 'Seat Ticket' });
    const stats = decodeStarGraphicRasterStats(starBytes);
    expect(stats.totalDotRows).toBeGreaterThan(20);
    expect(stats.skippedBlankRows).toBeGreaterThan(0);
    const monoRows = ditherImageDataToMonoRows(new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255]), 2, 2, 72);
    expect(monoRows.length).toBeGreaterThan(0);

    // Changelog exists
    expect(fs.existsSync(path.join(ROOT, 'docs/changelog/2026-12-27-phase2-monolith-split-and-budgets.md'))).toBe(true);
  });
});

describe('P2-27 Dealer 56px+ Thumb-Zone, Spotlight High-Contrast & 320ms Touch Debounce', () => {
  it('exports 56px thumb minimum, 320ms touch guard, and glare-proof high-contrast tokens', () => {
    expect(DEALER_THUMB_TARGET_MIN_PX).toBe(56);
    expect(DEALER_TOUCH_DEBOUNCE_MS).toBe(320);
    expect(SPOTLIGHT_STORAGE_KEY).toBe('commander_dealer_spotlight_contrast');

    const guard = createDealerTouchGuard(320);
    expect(guard('seat:1', 1000)).toBe(true);
    // Accidental wet-felt double-tap within 320ms is blocked
    expect(guard('seat:1', 1180)).toBe(false);
    // Distinct action key is allowed concurrently
    expect(guard('floor-call:floor_assistance', 1180)).toBe(true);
    // Same key at >= 320ms is allowed again
    expect(guard('seat:1', 1320)).toBe(true);

    let count = 0;
    const wrapped = guard.wrap('hand-count:increment', () => { count += 1; });
    wrapped();
    wrapped();
    expect(count).toBe(1);
    guard.reset('hand-count:increment');
    wrapped();
    expect(count).toBe(2);

    expect(getSpotlightContrastVars(false)).toEqual({});
    const vars = getSpotlightContrastVars(true);
    expect(vars['--dealer-spotlight-bg']).toBe('#000000');
    expect(vars['--dealer-spotlight-fg']).toBe('#FFFFFF');
    expect(vars['--dealer-spotlight-accent']).toBe('#1054AE');
    expect(vars['--dealer-spotlight-focus']).toBe('#FFFFFF');

    const memStore = new Map();
    const fakeStorage = {
      getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
      setItem: (k, v) => memStore.set(k, String(v)),
      removeItem: (k) => memStore.delete(k),
    };
    expect(readStoredSpotlightContrast(fakeStorage)).toBe(false);
    writeStoredSpotlightContrast(true, fakeStorage);
    expect(readStoredSpotlightContrast(fakeStorage)).toBe(true);
    writeStoredSpotlightContrast(false, fakeStorage);
    expect(readStoredSpotlightContrast(fakeStorage)).toBe(false);
  });

  it('wires Spotlight Contrast toggle, 56px thumb targets, and 320ms debounce into dealer/[tableNumber].js', () => {
    const dealerSrc = readRepoFile('pages/commander/dealer/[tableNumber].js');
    expect(dealerSrc).toContain('data-testid="dealer-spotlight-contrast-toggle"');
    expect(dealerSrc).toContain('aria-pressed={spotlightContrast}');
    expect(dealerSrc).toContain("data-dealer-spotlight={spotlightContrast ? 'true' : 'false'}");
    expect(dealerSrc).toContain('minHeight: DEALER_THUMB_TARGET_MIN_PX');
    expect(dealerSrc).toContain('dealerTouchGuardRef.current.allow(');
  });
});

describe('P2-26 24/7 Wall TV Burn-In Pixel-Orbiting & After-Hours Auto-Dim', () => {
  it('orbits smoothly around a +-2px perimeter over 180s without exceeding bounds', () => {
    const samples = [0, 22_500, 45_000, 67_500, 90_000, 112_500, 135_000, 157_500];
    const seenTransforms = new Set();
    for (const ts of samples) {
      const res = computeBurnInPixelOrbit(ts, { maxPx: 2, cycleMs: 180_000 });
      expect(Math.abs(res.dx)).toBeLessThanOrEqual(2);
      expect(Math.abs(res.dy)).toBeLessThanOrEqual(2);
      expect(res.transform).toBe(`translate3d(${res.dx}px, ${res.dy}px, 0)`);
      seenTransforms.add(res.transform);
    }
    expect(seenTransforms.size).toBe(samples.length);
    expect(computeBurnInPixelOrbit(12345, { maxPx: 0 })).toEqual({
      dx: 0,
      dy: 0,
      transform: 'translate3d(0px, 0px, 0)',
    });
  });

  it('computes after-hours auto-dim accurately across overnight and same-day venue schedules', () => {
    // 11:00 UTC on Dec 27 = 05:00 America/Chicago (CST, UTC-6) -> closed for openHour=10, closeHour=4
    const closedMorning = computeAfterHoursDimState({
      now: new Date('2026-12-27T11:00:00Z'),
      openHour: 10,
      closeHour: 4,
      timeZone: 'America/Chicago',
      closedOpacity: 0.38,
    });
    expect(closedMorning.isAfterHours).toBe(true);
    expect(closedMorning.opacity).toBe(0.38);
    expect(closedMorning.brightnessFilter).toBe('brightness(0.38)');

    // 20:00 UTC on Dec 27 = 14:00 America/Chicago -> open
    const openAfternoon = computeAfterHoursDimState({
      now: new Date('2026-12-27T20:00:00Z'),
      openHour: 10,
      closeHour: 4,
      timeZone: 'America/Chicago',
      closedOpacity: 0.38,
    });
    expect(openAfternoon.isAfterHours).toBe(false);
    expect(openAfternoon.opacity).toBe(1);
    expect(openAfternoon.brightnessFilter).toBe('none');
  });

  it('wires burn-in shield into pages/tv.js without adding setInterval to TvViewportFitController.jsx', () => {
    const tvSrc = readRepoFile('pages/tv.js');
    expect(tvSrc).toContain('data-tv-burnin-orbit={burnInOrbit.transform}');
    expect(tvSrc).toContain("data-tv-after-hours-dim={afterHoursDim.isAfterHours ? 'true' : 'false'}");

    const fitControllerSrc = readRepoFile('src/components/commander/displays/TvViewportFitController.jsx');
    expect(fitControllerSrc).not.toMatch(/\bsetInterval\s*\(/);

    const e2eSpec = readRepoFile('tests/e2e/tv-phase2-burnin-4k-portrait.spec.ts');
    expect(e2eSpec).toContain('1920');
    expect(e2eSpec).toContain('3840');
    expect(e2eSpec).toContain('1080');
  });
});

describe('P2-28 Multi-Language Kiosk (EN/ES/ZH/VI/PT), Localized SMS Seat-Calls & ADA WCAG Gate', () => {
  it('translates all 5 kiosk locales and formats localized seat-call SMS with STOP opt-out', () => {
    expect(SUPPORTED_KIOSK_LOCALES.map((l) => l.code)).toEqual(['en', 'es', 'zh', 'vi', 'pt']);
    expect(normalizeKioskLocale('ZH-CN')).toBe('zh');
    expect(normalizeKioskLocale('unknown')).toBe('en');

    for (const code of ['en', 'es', 'zh', 'vi', 'pt']) {
      const strings = getKioskStrings(code);
      expect(strings.welcomeTitle.length).toBeGreaterThan(3);
      expect(strings.checkInButton.length).toBeGreaterThan(2);
      const sms = formatLocalizedSeatCallSms({
        locale: code,
        playerName: 'Maria',
        venueName: 'Lodge Card Club',
        gameType: 'NLH',
        stakes: '$1/$3',
        tableNumber: 12,
        holdMinutes: 5,
      });
      expect(sms).toContain('Lodge Card Club');
      expect(sms).toContain('Maria');
      expect(sms).toContain('12');
      expect(sms).toContain('STOP');
    }
  });

  it('enforces WCAG 2.1 AA landmarks, 48px+ locale buttons, strict EN default/reset, and localized waitlist SMS wiring', () => {
    const kioskSrc = readRepoFile('pages/commander/kiosk.js');
    expect(kioskSrc).toContain("from '@smarter-poker/commander-shared/lib/commander/kioskI18n'");
    expect(kioskSrc).toContain('role="group"');
    expect(kioskSrc).toContain('aria-label="Kiosk Language"');
    expect(kioskSrc).toContain('data-testid="kiosk-language-switcher"');
    expect(kioskSrc).toContain('data-testid={`kiosk-lang-${loc.code}`}');
    expect(kioskSrc).toContain('minHeight: 48');
    expect(kioskSrc).toContain("const [kioskLocale, setKioskLocale] = useState('en');");
    expect(kioskSrc).toContain("setKioskLocale('en');");
    expect(kioskSrc).toContain('preferred_locale: kioskLocale');
    expect(kioskSrc).toContain('<main className="kiosk-stage">');
    expect(kioskSrc).toContain('aria-live="polite"');
    expect(kioskSrc).toContain(':focus-visible');

    const callSrc = readRepoFile('pages/api/waitlist/call.js');
    expect(callSrc).toContain("from '@smarter-poker/commander-shared/lib/commander/kioskI18n'");
    expect(callSrc).toContain('formatLocalizedSeatCallSms({');
    expect(callSrc).toContain('`${plan.smsBody} (${gameLabel}${tableInfo})${smsPassSuffix}`');
  });
});
