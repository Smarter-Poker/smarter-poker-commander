/**
 * Tablet Ecosystem Phase 4 — Unit & Structural Law Tests (2026-12-15)
 *
 * Covers every Phase 4 hardware, fleet, scanning, and resilience capability:
 *   1. Unplugged cord detection & stale app version alerts in computeFleetHealthAlerts
 *   2. iPadOS .mobileconfig Web Clip generator, local glare dimmer, dealer down timer, camera torch helper
 *   3. device-token.js: replace_active, GET ?action=audit_log, PATCH resync_fleet reload_idle
 *   4. verify-pin.js: unlock_tablet badge override & desk_test read-only badge verifier
 *   5. dealer/scan-in.js: CROSS_VENUE_BADGE clarity & clocked_in shift check
 *   6. TabletKioskErrorBoundary, TabletKioskEnhancementsModal, hands-free dealer push-in,
 *      orientation guard, glare dimmer, Test Chime, Replace Active, and /commander/staff desk verifier
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeFleetHealthAlerts,
  formatDealerDownMinutes,
  generateIpadKioskMobileConfig,
  readTabletDimLevel,
  toggleCameraTorch,
  writeTabletDimLevel,
} from '../../src/lib/commander/tabletKioskGuards';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Tablet Ecosystem Phase 4 Suite', () => {
  it('computeFleetHealthAlerts detects unplugged power cords and stale app versions', () => {
    const now = Date.now();
    const alerts = computeFleetHealthAlerts(
      {
        1: [{
          table_number: 1,
          paired: true,
          online: true,
          last_heartbeat: new Date(now - 20_000).toISOString(),
          telemetry: { battery_pct: 68, battery_charging: false, app_version: 'old12345' },
        }],
        2: [{
          table_number: 2,
          paired: true,
          online: true,
          last_heartbeat: new Date(now - 20_000).toISOString(),
          telemetry: { battery_pct: 95, battery_charging: true, app_version: 'd7a6b482' },
        }],
      },
      now,
      { prevChargingByTable: { 1: true, 2: true }, liveAppVersion: 'd7a6b482' }
    );

    expect(alerts.unplugged).toEqual([{ tableNumber: 1, batteryPct: 68 }]);
    expect(alerts.staleVersion).toEqual([{ tableNumber: 1, version: 'old12345' }]);
  });

  it('pure helpers: .mobileconfig XML, glare dimmer persistence, dealer down timer, and camera torch', async () => {
    const xml = generateIpadKioskMobileConfig({
      venueName: 'Club JAQK',
      url: 'https://smarter.poker/commander/table-tablets',
    });
    expect(xml).toContain('com.apple.webClip.managed');
    expect(xml).toContain('<key>FullScreen</key><true/>');
    expect(xml).toContain('https://smarter.poker/commander/table-tablets');
    expect(xml).toContain('Club JAQK Tablets');

    const store = new Map();
    const fakeWin = {
      localStorage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => store.set(k, v),
      },
    };
    expect(readTabletDimLevel(fakeWin)).toBe(100);
    expect(writeTabletDimLevel(75, fakeWin)).toBe(75);
    expect(readTabletDimLevel(fakeWin)).toBe(75);
    expect(writeTabletDimLevel(50, fakeWin)).toBe(50);
    expect(readTabletDimLevel(fakeWin)).toBe(50);

    const now = Date.now();
    const freshDown = formatDealerDownMinutes(new Date(now - 12 * 60_000).toISOString(), now);
    expect(freshDown).toEqual({ minutes: 12, label: '12m', overdue: false });
    const overdueDown = formatDealerDownMinutes(new Date(now - 34 * 60_000).toISOString(), now);
    expect(overdueDown).toEqual({ minutes: 34, label: '34m', overdue: true });

    let applied = null;
    const fakeStream = {
      getVideoTracks: () => [{
        getCapabilities: () => ({ torch: true }),
        applyConstraints: async (c) => { applied = c; },
      }],
    };
    const torchRes = await toggleCameraTorch(fakeStream, true);
    expect(torchRes).toEqual({ supported: true, enabled: true });
    expect(applied).toEqual({ advanced: [{ torch: true }] });
  });

  it('device-token.js supports replace_active, GET audit_log, and resync_fleet reload_idle', () => {
    const src = read('pages/api/dealer/device-token.js');
    expect(src).toMatch(/postAction === 'replace_active'/);
    expect(src).toMatch(/tablet_active_replaced/);
    expect(src).toMatch(/=== 'audit_log'/);
    expect(src).toMatch(/commander_audit_logs/);
    expect(src).toMatch(/reload_idle/);
  });

  it('verify-pin.js allows unlock_tablet badge override and desk_test read-only badge verifier', () => {
    const src = read('pages/api/staff/verify-pin.js');
    expect(src).toMatch(/body\.purpose === 'unlock_tablet'/);
    expect(src).toMatch(/body\.purpose === 'desk_test'/);
    expect(src).toMatch(/ready_for_tablets/);
    expect(src).toMatch(/CROSS_VENUE_BADGE/);
  });

  it('dealer/scan-in.js surfaces CROSS_VENUE_BADGE and clocked_in status', () => {
    const src = read('pages/api/dealer/scan-in.js');
    expect(src).toMatch(/CROSS_VENUE_BADGE/);
    // 2026-12-22: the open-shift read moved to the shared follow-up, which also
    // clocks the dealer in through the time clock's own write.
    expect(src).toMatch(/finishDealerScan\(/);
    expect(read('src/lib/commander/staffShift.js')).toMatch(/commander_time_clock/);
    expect(src).toMatch(/clocked_in: clockedIn/);
  });

  it('UI components wire ErrorBoundary, Fleet Tools modal, hands-free push-in, dimmer, orientation guard, and desk verifier', () => {
    const ttSrc = read('pages/commander/table-tablets.js');
    expect(ttSrc).toMatch(/TabletKioskErrorBoundary/);
    expect(ttSrc).toMatch(/TabletKioskEnhancementsModal/);
    expect(ttSrc).toMatch(/fleet-tools-nav-btn/);
    expect(ttSrc).toMatch(/tablet-glare-dimmer-btn/);
    expect(ttSrc).toMatch(/tablet-portrait-orientation-guard/);
    expect(ttSrc).toMatch(/unclocked-dealer-banner/);
    expect(ttSrc).toMatch(/locked-offline-queue-pill/);
    expect(ttSrc).toMatch(/formatDealerDownMinutes/);
    expect(ttSrc).toMatch(/replaceActiveTable/);

    const quickSrc = read('src/components/commander/tablets/TabletQuickPairModal.jsx');
    expect(quickSrc).toMatch(/pre-mount-test-chime-btn/);
    expect(quickSrc).toMatch(/quick-pair-torch-btn/);
    expect(quickSrc).toMatch(/quick-replace-active-btn-/);

    const staffSrc = read('pages/commander/staff.js');
    expect(staffSrc).toMatch(/staff-desk-badge-verifier/);
    expect(staffSrc).toMatch(/purpose: 'desk_test'/);
  });
});
