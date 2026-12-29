/**
 * Commander Phase 7 - Lane B Regression & Wiring Laws (LAW-RC76 through LAW-RC78)
 *
 * Covers:
 *   - LAW-RC76: Tournament Late-Reg Auto-Lock & Color-Up Break Checklist (P7-08)
 *   - LAW-RC77: Kiosk & Tablet Idle Privacy Auto-Clear 45-60s Hook & Wiring (P7-09)
 *   - LAW-RC78: Official Results Pack, Dead-Stacks Tracker, ICM Deduction & Legacy Popup Burn-Down (P7-06, P7-07, P7-10)
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  evaluateLateRegWindow,
  buildColorUpChecklist,
  LATE_REG_WARNING_SECONDS,
} from '../../src/lib/commander/tournamentLateRegGuard';
import {
  attachIdlePrivacyTimer,
  useIdlePrivacyClear,
  DEFAULT_IDLE_PRIVACY_MS,
} from '../../src/lib/commander/useIdlePrivacyClear';
import {
  LEGACY_POPUPS,
  SATIN_DIALOG_IDS,
} from '../../src/components/commander/shared/staffRouteRegistry';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

afterEach(() => {
  vi.useRealTimers();
});

describe('LAW-RC76: Tournament Late-Reg Auto-Lock & Color-Up Break Checklist (P7-08)', () => {
  it('evaluateLateRegWindow locks after late-reg end level, warns under 10m, and handles closed/prestart states', () => {
    expect(LATE_REG_WARNING_SECONDS).toBe(600);

    expect(evaluateLateRegWindow({
      currentLevel: 4,
      lateRegEndLevel: 6,
      status: 'running',
      secondsRemainingInLevel: 900,
    })).toEqual({
      is_locked: false,
      reason: 'LATE_REG_OPEN',
      warning_under_10m: false,
      levels_remaining: 2,
    });

    expect(evaluateLateRegWindow({
      currentLevel: 6,
      lateRegEndLevel: 6,
      status: 'running',
      secondsRemainingInLevel: 420,
    })).toEqual({
      is_locked: false,
      reason: 'LATE_REG_CLOSING_SOON',
      warning_under_10m: true,
      levels_remaining: 0,
    });

    expect(evaluateLateRegWindow({
      currentLevel: 6,
      lateRegEndLevel: 6,
      status: 'running',
      secondsRemainingInLevel: 0,
    })).toEqual({
      is_locked: true,
      reason: 'LATE_REG_CLOSED',
      warning_under_10m: false,
      levels_remaining: 0,
    });

    expect(evaluateLateRegWindow({
      currentLevel: 7,
      lateRegEndLevel: 6,
      status: 'running',
      secondsRemainingInLevel: 1200,
    })).toEqual({
      is_locked: true,
      reason: 'LATE_REG_CLOSED',
      warning_under_10m: false,
      levels_remaining: 0,
    });

    expect(evaluateLateRegWindow({
      currentLevel: 2,
      lateRegEndLevel: 6,
      status: 'completed',
      secondsRemainingInLevel: 300,
    })).toEqual({
      is_locked: true,
      reason: 'TOURNAMENT_CLOSED',
      warning_under_10m: false,
      levels_remaining: 0,
    });

    expect(evaluateLateRegWindow({
      currentLevel: 0,
      lateRegEndLevel: 8,
      status: 'registration',
      secondsRemainingInLevel: null,
    })).toEqual({
      is_locked: false,
      reason: 'REGISTRATION_OPEN',
      warning_under_10m: false,
      levels_remaining: 8,
    });
  });

  it('buildColorUpChecklist locates next color-up break and deducts dead-stack chips from effective chips in play', () => {
    const structure = [
      { level: 1, small_blind: 100, big_blind: 200, duration: 20 },
      { level: 2, small_blind: 200, big_blind: 400, duration: 20 },
      { is_break: true, label: 'Color-Up 100s Break', color_up: '100', duration: 15 },
      { level: 3, small_blind: 500, big_blind: 1000, duration: 20 },
    ];

    const plan = buildColorUpChecklist({
      blindStructure: structure,
      currentLevel: 1,
      totalChipsInPlay: 500000,
      deadStackChips: 25000,
    });

    expect(plan.has_upcoming_color_up).toBe(true);
    expect(plan.is_color_up_now).toBe(false);
    expect(plan.next_color_up_index).toBe(2);
    expect(plan.levels_until_color_up).toBe(1);
    expect(plan.retired_denomination).toBe('100');
    expect(plan.effective_chips_in_play).toBe(475000);
    expect(plan.items.length).toBe(4);
    expect(plan.items[3].label).toContain('475,000');

    const emptyPlan = buildColorUpChecklist({
      blindStructure: structure,
      currentLevel: 3,
      totalChipsInPlay: 500000,
      deadStackChips: 0,
    });
    expect(emptyPlan.has_upcoming_color_up).toBe(false);
    expect(emptyPlan.items).toEqual([]);
  });

  it('enforces evaluateLateRegWindow fail-closed (409 LATE_REG_CLOSED) in entries.js and renders strip in clock.js', () => {
    const entriesApi = read('pages/api/tournaments/[id]/entries.js');
    expect(entriesApi).toContain('evaluateLateRegWindow');
    expect(entriesApi).toContain('res.status(409)');
    expect(entriesApi).toContain("code: 'LATE_REG_CLOSED'");
    expect(entriesApi).toContain('manager_override');

    const clockPage = read('pages/commander/td/[tournamentId]/clock.js');
    expect(clockPage).toContain('evaluateLateRegWindow');
    expect(clockPage).toContain('buildColorUpChecklist');
    expect(clockPage).toContain('data-testid="td-clock-late-reg-colorup-strip"');
  });
});

describe('LAW-RC77: Kiosk & Tablet Idle Privacy Auto-Clear (P7-09)', () => {
  it('fires onIdleClear after timeoutMs, resets on pointerdown/keydown/touchstart, and cleans up on teardown', () => {
    vi.useFakeTimers();
    expect(DEFAULT_IDLE_PRIVACY_MS).toBe(45000);
    expect(typeof useIdlePrivacyClear).toBe('function');

    const target = new EventTarget();
    const onIdleClear = vi.fn();
    const cleanup = attachIdlePrivacyTimer({
      target,
      timeoutMs: DEFAULT_IDLE_PRIVACY_MS,
      onIdleClear,
    });

    vi.advanceTimersByTime(30000);
    expect(onIdleClear).not.toHaveBeenCalled();

    // pointerdown resets the 45s countdown
    target.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(30000);
    expect(onIdleClear).not.toHaveBeenCalled();

    // keydown resets the 45s countdown
    target.dispatchEvent(new Event('keydown'));
    vi.advanceTimersByTime(30000);
    expect(onIdleClear).not.toHaveBeenCalled();

    // touchstart resets the 45s countdown
    target.dispatchEvent(new Event('touchstart'));
    vi.advanceTimersByTime(44999);
    expect(onIdleClear).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onIdleClear).toHaveBeenCalledTimes(1);

    // Cleanup removes all listeners and cancels any pending timer
    onIdleClear.mockClear();
    cleanup();
    target.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(60000);
    expect(onIdleClear).not.toHaveBeenCalled();
  });

  it('is SSR-safe when target is null or timeoutMs is invalid', () => {
    vi.useFakeTimers();
    const onIdleClear = vi.fn();
    const noop1 = attachIdlePrivacyTimer({ target: null, timeoutMs: 1000, onIdleClear });
    const noop2 = attachIdlePrivacyTimer({ target: new EventTarget(), timeoutMs: 0, onIdleClear });
    vi.advanceTimersByTime(10000);
    expect(onIdleClear).not.toHaveBeenCalled();
    noop1();
    noop2();
  });

  it('wires useIdlePrivacyClear into kiosk.js (45s) and player/[tableNumber].js (60s)', () => {
    const kiosk = read('pages/commander/kiosk.js');
    expect(kiosk).toContain('useIdlePrivacyClear');
    expect(kiosk).toContain('DEFAULT_IDLE_PRIVACY_MS');

    const playerPage = read('pages/commander/player/[tableNumber].js');
    expect(playerPage).toContain('useIdlePrivacyClear');
    expect(playerPage).toContain('timeoutMs: 60000');
  });
});

describe('LAW-RC78: Official Results Pack, Dead-Stacks Tracker & Legacy Popup Burn-Down (P7-06, P7-07, P7-10)', () => {
  it('payouts.js wires publish-results-pack, dead-stacks GET/POST, and passes deadStackChips into IcmChopButton', () => {
    const payouts = read('pages/commander/td/[tournamentId]/payouts.js');
    expect(payouts).toContain('data-testid="td-publish-results-pack-btn"');
    expect(payouts).toContain('/api/commander/tournaments/${tournamentId}/publish-results-pack');
    expect(payouts).toContain('resultsPack.pack_hash');
    expect(payouts).toContain('Download Hendon Mob CSV');
    expect(payouts).toContain('Download GPI JSON');
    expect(payouts).toContain('Copy Zero-PII Club Recap');

    expect(payouts).toContain('/api/tournaments/${encodeURIComponent(tournamentId)}/dead-stacks');
    expect(payouts).toContain('Log Dead Stack / Color-Up Burn');
    expect(payouts).toContain('deadStackChips={deadStackTotal}');
    expect(payouts).not.toMatch(/\bjson\.data\./);
  });

  it('IcmChopModal deducts deadStackChips from expectedTotalChips and displays deduction note', () => {
    const icm = read('src/components/commander/tournaments/IcmChopModal.jsx');
    expect(icm).toContain('deadStackChips = 0');
    expect(icm).toContain('Math.max(0, expectedTotalChips - safeDeadStackChips)');
    expect(icm).toContain('data-testid="icm-dead-stack-note"');
    expect(icm).toContain('deadStackChips={deadStackChips}');
  });

  it('LEGACY_POPUPS has 0 entries for dealer/[tableNumber].js and player/[tableNumber].js and all 7 SatinDialog IDs are registered', () => {
    const dealerLegacy = LEGACY_POPUPS.filter((p) => p.file === 'pages/commander/dealer/[tableNumber].js');
    const playerLegacy = LEGACY_POPUPS.filter((p) => p.file === 'pages/commander/player/[tableNumber].js');
    expect(dealerLegacy).toHaveLength(0);
    expect(playerLegacy).toHaveLength(0);

    for (const id of [
      'dealer-pin-modal',
      'dealer-qr-scanner',
      'dealer-cash-seat-actions',
      'dealer-tournament-seat-actions',
    ]) {
      expect(SATIN_DIALOG_IDS[id]).toBe('pages/commander/dealer/[tableNumber].js');
    }
    for (const id of [
      'player-seat-info',
      'player-table-service-order',
      'player-pin-modal',
    ]) {
      expect(SATIN_DIALOG_IDS[id]).toBe('pages/commander/player/[tableNumber].js');
    }
  });
});
