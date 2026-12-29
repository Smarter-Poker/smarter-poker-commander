// @vitest-environment jsdom
/**
 * Phase 11 Lane B Permanent Regression Laws (P11-06 .. P11-08)
 *
 * 1. P11-06: LEGACY_POPUPS -> [] (0 remaining) complete WCAG SatinDialog burn-down
 *    across all 24 remaining Commander pages and shared components, with all 25 new
 *    dialog IDs registered in SATIN_DIALOG_IDS, plus register.js useVisibilityPolling.
 * 2. P11-07: Zero native browser window.alert / window.confirm / window.prompt or bare
 *    alert() / confirm() / prompt() calls across all 8 hardened files, and non-blocking
 *    useConfirmAction fallback in LeagueSeasonConsole.jsx.
 * 3. P11-08: Event-driven OFFLINE_QUEUE_CHANGED_EVENT + synchronous getOfflineOutboxSummary()
 *    in offlineQueue.js, global Cobalt "Offline Outbox (N)" bar in HostAlertsBar.jsx
 *    (zero DOM clutter when totalCount === 0), and unflushed-outbox pre-flight warning
 *    in CloseDayPreflightCard.jsx.
 */
import { createElement as h } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import {
  LEGACY_POPUPS,
  SATIN_DIALOG_IDS,
} from '../../src/components/commander/shared/staffRouteRegistry.js';
import {
  OFFLINE_QUEUE_CHANGED_EVENT,
  clearOfflineQueue,
  dismissOfflineReceipt,
  enqueueOfflineAction,
  enqueueOfflineWrite,
  flushOfflineQueue,
  getOfflineOutboxSummary,
} from '../../src/lib/commander/offlineQueue.js';
import HostAlertsBar from '../../src/components/commander/shared/HostAlertsBar.jsx';
import CloseDayPreflightCard from '../../src/components/commander/ops/CloseDayPreflightCard.jsx';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

const MIGRATED_LEGACY_POPUP_FILES = [
  'pages/commander/index.js',
  'pages/commander/kiosk.js',
  'pages/commander/poker-room.js',
  'pages/commander/register.js',
  'pages/commander/tablet/[tableNumber].js',
  'pages/commander/waitlist/desk.js',
  'src/components/commander/SandboxPreviewModal.jsx',
  'src/components/commander/auth/LoginAuthModals.jsx',
  'src/components/commander/dashboard/DashboardToolsDialog.jsx',
  'src/components/commander/dashboard/DashboardUpgradeModal.jsx',
  'src/components/commander/security/SecondFactorDialog.jsx',
  'src/components/commander/shared/CommanderPowerHost.jsx',
  'src/components/commander/shared/PageHelp.jsx',
  'src/components/commander/tables/SeatActionDrawer.jsx',
  'src/components/commander/tables/TableRuleTagsDrawer.jsx',
  'src/components/commander/tablet/TabletFloorToolsBar.jsx',
  'src/components/commander/tournaments/DirectorActionSheet.jsx',
  'src/components/commander/tournaments/TournamentProMathDrawer.jsx',
  'src/components/commander/tournaments/TournamentReadiness.jsx',
  'src/components/commander/tournaments/TournamentScheduleDialog.jsx',
  'src/components/commander/waitlist/TableChangeDrawer.jsx',
  'src/components/commander/waitlist/WaitlistFairnessDrawer.jsx',
  'src/components/commander/waitlist/WaitlistHistoryDrawer.jsx',
  'src/components/commander/waitlist/WaitlistSeatPicker.jsx',
];

const PHASE_11_SATIN_DIALOG_MAPPINGS = {
  'marketing-interactive-walkthrough': 'pages/commander/index.js',
  'kiosk-unlock-exit-pin': 'pages/commander/kiosk.js',
  'poker-room-closeout-modal': 'pages/commander/poker-room.js',
  'register-verify-phone': 'pages/commander/register.js',
  'tablet-qr-concierge': 'pages/commander/tablet/[tableNumber].js',
  'waitlist-desk-launch-interest': 'pages/commander/waitlist/desk.js',
  'sandbox-preview-modal': 'src/components/commander/SandboxPreviewModal.jsx',
  'auth-login-auth-modals': 'src/components/commander/auth/LoginAuthModals.jsx',
  'dashboard-tools-dialog': 'src/components/commander/dashboard/DashboardToolsDialog.jsx',
  'dashboard-upgrade-modal': 'src/components/commander/dashboard/DashboardUpgradeModal.jsx',
  'security-second-factor-dialog': 'src/components/commander/security/SecondFactorDialog.jsx',
  'power-host-command-palette': 'src/components/commander/shared/CommanderPowerHost.jsx',
  'power-host-keyboard-shortcuts': 'src/components/commander/shared/CommanderPowerHost.jsx',
  'page-help-tutorial': 'src/components/commander/shared/PageHelp.jsx',
  'tables-seat-action-drawer': 'src/components/commander/tables/SeatActionDrawer.jsx',
  'tables-table-rule-tags-drawer': 'src/components/commander/tables/TableRuleTagsDrawer.jsx',
  'tablet-floor-seat-change': 'src/components/commander/tablet/TabletFloorToolsBar.jsx',
  'tournaments-director-action-sheet': 'src/components/commander/tournaments/DirectorActionSheet.jsx',
  'tournaments-pro-math-drawer': 'src/components/commander/tournaments/TournamentProMathDrawer.jsx',
  'tournaments-event-readiness': 'src/components/commander/tournaments/TournamentReadiness.jsx',
  'tournaments-schedule-dialog': 'src/components/commander/tournaments/TournamentScheduleDialog.jsx',
  'waitlist-table-change-drawer': 'src/components/commander/waitlist/TableChangeDrawer.jsx',
  'waitlist-fairness-drawer': 'src/components/commander/waitlist/WaitlistFairnessDrawer.jsx',
  'waitlist-history-drawer': 'src/components/commander/waitlist/WaitlistHistoryDrawer.jsx',
  'waitlist-seat-picker': 'src/components/commander/waitlist/WaitlistSeatPicker.jsx',
};

const ZERO_NATIVE_ALERT_FILES = [
  'pages/commander/close-day.js',
  'pages/commander/install.js',
  'pages/commander/shift-handoff.js',
  'src/components/commander/cashier/cashierMoneyRequest.js',
  'src/components/commander/cashier/useCashierMoneyAttempts.js',
  'src/components/commander/close-day/useDayAdjustment.js',
  'src/components/commander/leagues/LeagueSeasonConsole.jsx',
  'src/components/commander/shared/CommanderLayout.jsx',
];

const RAW_DIALOG_ROOT = /role=["']dialog["']|role=\{["']dialog["']\}|<dialog[\s>]/g;
const BANNED_HEX_RE = /#(?:1981EC|00D4FF|38BDF8|60A5FA|3B82F6|22D3EE|F59E0B|EAB308|FACC15)\b/i;

describe('P11-06: Complete LEGACY_POPUPS -> [] WCAG SatinDialog migration & register.js useVisibilityPolling', () => {
  it('seals LEGACY_POPUPS at length 0 ([]) in staffRouteRegistry.js', () => {
    expect(Array.isArray(LEGACY_POPUPS)).toBe(true);
    expect(LEGACY_POPUPS).toEqual([]);
    expect(LEGACY_POPUPS.length).toBe(0);
  });

  it('registers all 25 Phase 11 SatinDialog IDs in SATIN_DIALOG_IDS and renders them in their owning files', () => {
    for (const [dialogId, expectedFile] of Object.entries(PHASE_11_SATIN_DIALOG_MAPPINGS)) {
      expect(SATIN_DIALOG_IDS[dialogId], `${dialogId} must point to ${expectedFile}`).toBe(expectedFile);
      const src = read(expectedFile);
      expect(src, `${expectedFile} must import SatinDialog`).toMatch(
        /(?:import\s*\{[^}]*\bSatinDialog\b[^}]*\}\s*from\s*['"][^'"]*Satin['"]|const\s+SatinDialog\s*=\s*dynamic\s*\([\s\S]{0,200}?Satin['"]\s*\)\.then\s*\(\s*\(?[\w$]+\)?\s*=>\s*[\w$]+\.SatinDialog\s*\))/,
      );
      expect(
        src,
        `${expectedFile} must render <SatinDialog id="${dialogId}">`,
      ).toMatch(new RegExp(`<SatinDialog[\\s\\S]*?\\bid=["']${dialogId}["']`));
    }
  });

  it('eliminates all raw role="dialog", <dialog>, and legacy fixed inset-0 modal wrappers across all 24 migrated files', () => {
    for (const file of MIGRATED_LEGACY_POPUP_FILES) {
      const src = read(file);
      expect(src.match(RAW_DIALOG_ROOT) || [], `${file} must have 0 raw dialog roots`).toEqual([]);
      expect(
        src,
        `${file} must not retain Tailwind fixed inset-0 modal backdrop wrappers`,
      ).not.toMatch(/\bfixed\b[^\n"']*\binset-0\b|\binset-0\b[^\n"']*\bfixed\b/);
      expect(
        src,
        `${file} must not retain inline position: 'fixed', inset: 0 modal overlays`,
      ).not.toMatch(/position:\s*['"]fixed['"][^\n}]*\binset:\s*0\b/);
    }
  });

  it('preserves critical PageHelp, LoginAuthModals, Kiosk, and Register contracts', () => {
    const pageHelp = read('src/components/commander/shared/PageHelp.jsx');
    expect(pageHelp).toMatch(/className=\{embedded \? 'sd-header-help'[^}]*\}[\s\S]{0,400}data-page-help=""/);

    const loginModals = read('src/components/commander/auth/LoginAuthModals.jsx');
    expect(loginModals).toContain('aria-label="Close Modal"');
    expect(loginModals).toContain('Unlock Terminal');
    expect(loginModals).toContain('overflow-y-auto');

    const kiosk = read('pages/commander/kiosk.js');
    expect(kiosk).toContain('data-player-kiosk');

    const registerPage = read('pages/commander/register.js');
    expect(registerPage).toContain('useVisibilityPolling');
    expect(stripComments(registerPage)).not.toMatch(/\bsetInterval\s*\(/);
  });
});

describe('P11-07: Zero native browser alert/confirm/prompt across all 8 hardened files', () => {
  it('contains zero window/globalThis alert/confirm/prompt or bare alert()/confirm()/prompt() calls', () => {
    for (const file of ZERO_NATIVE_ALERT_FILES) {
      const code = stripComments(read(file));
      expect(
        code,
        `${file} must not invoke window/globalThis alert, confirm, or prompt`,
      ).not.toMatch(/\b(?:window|globalThis|self)\s*\.\s*(?:alert|confirm|prompt)\s*\(/);
      expect(
        code,
        `${file} must not invoke bare alert(), confirm(), or prompt()`,
      ).not.toMatch(/(?<![.\w$])(?:alert|confirm|prompt)\s*\(/);
    }
  });

  it('wires non-blocking useConfirmAction ConfirmDialog fallback in LeagueSeasonConsole.jsx and role="status" in install.js', () => {
    const leagueSrc = read('src/components/commander/leagues/LeagueSeasonConsole.jsx');
    expect(leagueSrc).toContain('useConfirmAction');
    expect(leagueSrc).toContain('<ConfirmDialog />');
    expect(leagueSrc).not.toMatch(/\bconfirm\s*\?\s*await\s+confirm\(/);

    const installSrc = read('pages/commander/install.js');
    expect(installSrc).toMatch(/role="status"[^>]*>\{installOutcome\}</);
  });
});

describe('P11-08: OFFLINE_QUEUE_CHANGED_EVENT, getOfflineOutboxSummary, HostAlertsBar & CloseDayPreflightCard', () => {
  beforeEach(() => {
    window.localStorage.clear();
    clearOfflineQueue();
  });

  afterEach(() => {
    cleanup();
    clearOfflineQueue();
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('dispatches OFFLINE_QUEUE_CHANGED_EVENT and tracks pendingCount, failedCount, and totalCount synchronously', async () => {
    expect(OFFLINE_QUEUE_CHANGED_EVENT).toBe('commander:offline-queue-changed');
    expect(getOfflineOutboxSummary()).toEqual({
      pendingCount: 0,
      failedCount: 0,
      totalCount: 0,
    });

    window.localStorage.setItem(
      'commander_staff',
      JSON.stringify({ id: 'staff-1', user_id: 'user-1', venue_id: 42, role: 'manager' }),
    );

    const events = [];
    const onChanged = (e) => events.push(e.type);
    window.addEventListener(OFFLINE_QUEUE_CHANGED_EVENT, onChanged);

    try {
      const first = await enqueueOfflineWrite({
        action_type: 'waitlist_join',
        body: { venue_id: 42, player_name: 'Sam Spade' },
      });
      expect(first).toBeTruthy();
      expect(events.length).toBeGreaterThanOrEqual(1);
      expect(getOfflineOutboxSummary()).toEqual({
        pendingCount: 1,
        failedCount: 0,
        totalCount: 1,
      });

      enqueueOfflineAction({
        url: '/api/commander/floor-calls',
        method: 'POST',
        body: { venue_id: 42, reason: 'chip_fill' },
      });
      expect(getOfflineOutboxSummary()).toEqual({
        pendingCount: 2,
        failedCount: 0,
        totalCount: 2,
      });

      // Permanent 409 on first item records an attention receipt (failedCount: 1);
      // 200 on second item flushes it cleanly.
      let callCount = 0;
      await flushOfflineQueue(async () => {
        callCount += 1;
        if (callCount === 1) {
          return {
            ok: false,
            status: 409,
            json: async () => ({ error: 'Seat Already Taken' }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true }),
        };
      });

      expect(getOfflineOutboxSummary()).toEqual({
        pendingCount: 0,
        failedCount: 1,
        totalCount: 1,
      });

      dismissOfflineReceipt(first.id);
      expect(getOfflineOutboxSummary()).toEqual({
        pendingCount: 0,
        failedCount: 0,
        totalCount: 0,
      });
    } finally {
      window.removeEventListener(OFFLINE_QUEUE_CHANGED_EVENT, onChanged);
    }
  });

  it('HostAlertsBar renders zero DOM clutter when totalCount === 0 and surfaces Cobalt outbox bar when totalCount > 0', async () => {
    const { container } = render(h(HostAlertsBar, { venueId: null }));
    expect(container.innerHTML).toBe('');

    await act(async () => {
      enqueueOfflineAction({
        url: '/api/commander/waitlist',
        method: 'POST',
        body: { player_name: 'Pat Lee' },
      });
    });

    const banner = screen.getByTestId('commander-offline-outbox-bar');
    expect(banner.getAttribute('role')).toBe('status');
    expect(banner.hasAttribute('data-offline-banner')).toBe(true);
    expect(banner.className).toContain('print:hidden');
    expect(banner.className).toContain('bg-[#0A1829]');
    expect(banner.className).toContain('border-[#6A94BD]');
    expect(banner.textContent).toContain('Offline Outbox (1)');
    expect(banner.textContent).toContain('1 Pending Sync');
    const inspectLink = banner.querySelector('a[href="/commander/print-station#outbox"]');
    expect(inspectLink).toBeTruthy();

    await act(async () => {
      clearOfflineQueue();
    });
    expect(container.innerHTML).toBe('');
  });

  it('CloseDayPreflightCard surfaces pre-flight unflushed outbox warning reactively when totalCount > 0', async () => {
    render(h(CloseDayPreflightCard, { venueId: null, staffRole: 'manager' }));
    expect(screen.queryByTestId('close-day-unflushed-outbox-warning')).toBeNull();

    await act(async () => {
      enqueueOfflineAction({
        url: '/api/commander/cashier',
        method: 'POST',
        body: { amount: 100 },
      });
    });

    const warning = screen.getByTestId('close-day-unflushed-outbox-warning');
    expect(warning.getAttribute('role')).toBe('alert');
    expect(warning.textContent).toContain('Entries Made Here While Offline');
    expect(warning.querySelector('a[href="/commander/print-station#outbox"]')).toBeTruthy();

    await act(async () => {
      clearOfflineQueue();
    });
    expect(screen.queryByTestId('close-day-unflushed-outbox-warning')).toBeNull();
  });
});

describe('Phase 11 Lane B Style & Palette Invariants', () => {
  const TOUCHED_FILES = [
    'src/components/commander/shared/staffRouteRegistry.js',
    ...MIGRATED_LEGACY_POPUP_FILES,
    'pages/commander/install.js',
    'src/components/commander/leagues/LeagueSeasonConsole.jsx',
    'src/lib/commander/offlineQueue.js',
    'src/components/commander/shared/HostAlertsBar.jsx',
    'src/components/commander/ops/CloseDayPreflightCard.jsx',
  ];

  it('enforces zero U+2014/U+2013 dashes and zero banned baby-blue/cyan/yellow hexes across touched files', () => {
    for (const file of TOUCHED_FILES) {
      const src = read(file);
      expect(src, `${file} contains U+2014 or U+2013 dash`).not.toMatch(/[\u2013\u2014]/);
      expect(src, `${file} contains banned non-SmarterDesign hex`).not.toMatch(BANNED_HEX_RE);
    }
  });
});
