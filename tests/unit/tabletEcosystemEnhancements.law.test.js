/**
 * Tablet Ecosystem Complete Suite — Unit & Structural Law Tests (2026-12-15)
 *
 * Verifies every Phase 3 hardening & polish requirement:
 *   1. Forgiving member_number hyphen/space normalization in memberQrLookup.js
 *   2. Offline tablet 1-tap takeover (takeover_offline) & fleet resync (resync_fleet)
 *   3. Staff API linked_member_number + /commander/staff Card badge & Sync To Dealer Roster
 *   4. tabletKioskGuards.js pure helpers (iPadOS PWA hint, fleet health alerts, pre-mount check)
 *   5. Manager Badge Unlock, iPadOS touch lockdown, idle screen saver, duplicate-tab guard
 *   6. Wall Sheet vs Rail Labels (Compact) print layout toggle
 *   7. /commander/tablet/[tableNumber] explicit Dealer Scan-In + /commander/dealer/[tableNumber] Full Screen
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  shouldShowIpadPwaInstallHint,
  computeFleetHealthAlerts,
  runTabletPreMountCheck,
} from '../../src/lib/commander/tabletKioskGuards';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Tablet Ecosystem Complete Suite (Phase 3)', () => {
  it('memberQrLookup.js normalizes missing hyphens/spaces on venue-scoped member_number', () => {
    const src = read('src/lib/commander/memberQrLookup.js');
    expect(src).toMatch(/byNorm/);
    expect(src).toMatch(/AMBIGUOUS_CARD/);
    expect(src).toMatch(/venue_id/);
  });

  it('tabletKioskGuards.js pure helpers: iPadOS PWA hint, fleet health alerts, and pre-mount check', async () => {
    expect(
      shouldShowIpadPwaInstallHint(
        { navigator: { standalone: false }, matchMedia: () => ({ matches: false }), sessionStorage: { getItem: () => null } },
        { userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X)', platform: 'iPad', maxTouchPoints: 5 }
      )
    ).toBe(true);

    expect(
      shouldShowIpadPwaInstallHint(
        { navigator: { standalone: true }, matchMedia: () => ({ matches: true }) },
        { userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X)', platform: 'iPad', maxTouchPoints: 5 }
      )
    ).toBe(false);

    expect(
      shouldShowIpadPwaInstallHint(
        { navigator: { standalone: false }, matchMedia: () => ({ matches: false }) },
        { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/125', platform: 'MacIntel', maxTouchPoints: 0 }
      )
    ).toBe(false);

    const now = Date.now();
    const alerts = computeFleetHealthAlerts({
      1: { table_number: 1, paired: true, online: true, last_heartbeat: new Date(now - 30_000).toISOString(), telemetry: { battery_pct: 14, battery_charging: false } },
      2: { table_number: 2, paired: true, online: true, last_heartbeat: new Date(now - 30_000).toISOString(), telemetry: { battery_pct: 12, battery_charging: true } },
      3: { table_number: 3, paired: true, online: false, last_heartbeat: new Date(now - 10 * 60_000).toISOString(), telemetry: { battery_pct: 85, battery_charging: false } },
      4: { table_number: 4, paired: false, online: false },
    }, now);

    expect(alerts.lowBattery).toEqual([{ tableNumber: 1, batteryPct: 14 }]);
    expect(alerts.offline.length).toBe(1);
    expect(alerts.offline[0].tableNumber).toBe(3);
    expect(alerts.offline[0].canTakeoverOffline).toBe(true);

    const check = await runTabletPreMountCheck(
      { navigator: { standalone: true }, matchMedia: () => ({ matches: true }) },
      { fullscreenElement: null, documentElement: { requestFullscreen: () => {} } },
      { onLine: true, wakeLock: {}, mediaDevices: { getUserMedia: () => {} } }
    );
    expect(check.standalone).toBe(true);
    expect(check.kioskReady).toBe(true);
    expect(check.online).toBe(true);
    expect(check.wakeLock).toBe(true);
    expect(check.camera).toBe('available');
  });

  it('device-token.js implements manager-gated takeover_offline and resync_fleet with audits', () => {
    const src = read('pages/api/dealer/device-token.js');
    expect(src).toMatch(/postAction === 'takeover_offline'/);
    expect(src).toMatch(/handleTakeoverOfflineTable/);
    expect(src).toMatch(/TABLE_ONLINE_ACTIVE/);
    expect(src).toMatch(/tablet_offline_takeover/);
    expect(src).toMatch(/action === 'resync_fleet'/);
    expect(src).toMatch(/fleet_resync/);
    expect(src).toMatch(/tablet_fleet_resynced/);
  });

  it('GET /api/commander/staff enriches linked_member_number and /commander/staff displays Card badge + Sync To Dealer Roster', () => {
    // Both rosters, because the page reads the venue one (2026-12-23: this test
    // looked only at the other, so a card number that never showed stayed green).
    // staffApiHardening.test.js runs the endpoint itself.
    for (const api of ['pages/api/staff/index.js', 'pages/api/staff/venue/[venueId].js']) {
      expect(read(api), api).toMatch(/await attachLinkedMemberNumbers\(getSupabase\(\), /);
    }
    const linkSrc = read('src/lib/commander/staffMemberLinks.js');
    expect(linkSrc).toMatch(/linked_member_number/);
    expect(linkSrc).toMatch(/commander_members/);

    const pageSrc = read('pages/commander/staff.js');
    expect(pageSrc).toMatch(/staff\.linked_member_number/);
    expect(pageSrc).toMatch(/staff-sync-dealers-btn/);
    expect(pageSrc).toMatch(/\/api\/commander\/dealers\/sync-from-staff/);
  });

  it('table-tablets.js wires Manager Badge Unlock, touch lockdown, idle screen saver, duplicate-tab guard, and fleet alerts', () => {
    const src = read('pages/commander/table-tablets.js');
    expect(src).toMatch(/handleBadgeUnlock/);
    expect(src).toMatch(/purpose: 'unlock_tablet'/);
    expect(src).toMatch(/WebkitTouchCallout: 'none'/);
    expect(src).toMatch(/overscrollBehavior: 'none'/);
    expect(src).toMatch(/tablet-idle-screensaver/);
    expect(src).toMatch(/duplicate-tab-banner/);
    expect(src).toMatch(/ipad-pwa-install-hint/);
    expect(src).toMatch(/fleet-health-alert-strip/);
    expect(src).toMatch(/fleet-resync-nav-btn/);
    expect(src).toMatch(/takeoverOfflineTable/);
    expect(src).toMatch(/payload\?\.reason === 'fleet_resync'/);
  });

  it('TabletQuickPairModal and FleetPairingQrSheetModal include Pre-Mount Check, Offline Takeover, and Rail Labels layout', () => {
    const quickSrc = read('src/components/commander/tablets/TabletQuickPairModal.jsx');
    expect(quickSrc).toMatch(/pre-mount-device-check/);
    expect(quickSrc).toMatch(/quick-takeover-offline-btn-/);
    expect(quickSrc).toMatch(/runTabletPreMountCheck/);
    expect(quickSrc).toMatch(/triggerTabletScanFeedback/);

    const sheetSrc = read('src/components/commander/tablets/FleetPairingQrSheetModal.jsx');
    expect(sheetSrc).toMatch(/qr-layout-wall-btn/);
    expect(sheetSrc).toMatch(/qr-layout-rail-btn/);
    expect(sheetSrc).toMatch(/rail-layout/);
  });

  it('/commander/tablet/[tableNumber] has explicit Dealer Scan-In button and /commander/dealer/[tableNumber] has Full Screen button', () => {
    const tabletSrc = read('pages/commander/tablet/[tableNumber].js');
    expect(tabletSrc).toMatch(/tablet-dealer-scan-in-btn/);
    expect(tabletSrc).toMatch(/setSeatScanIntent\('dealer'\)/);

    const dealerSrc = read('pages/commander/dealer/[tableNumber].js');
    expect(dealerSrc).toMatch(/dealer-enter-fullscreen-btn/);
    expect(dealerSrc).toMatch(/requestFullscreen/);
  });
});
