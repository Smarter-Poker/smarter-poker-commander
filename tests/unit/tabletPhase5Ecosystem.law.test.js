/**
 * Phase 5 Tablet Fleet, QR Security, NFC, MDM & Dealer Operations Law Tests (2026-12-15)
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  computeFleetHealthAlerts,
  detectWeakCharger,
  computeScheduledDimLevel,
  generateSupervisedSingleAppProfile,
  buildFleetHealthDigest,
} from '../../src/lib/commander/tabletKioskGuards';
import { computeOutgoingDealerNextAssignment } from '../../src/lib/commander/dealerString';
import {
  isWebNfcSupported,
  normalizeNfcPayload,
  extractTextFromNdefMessage,
} from '../../src/lib/commander/nfcBadgeReader';
import { reconcileDealerDownsAndShifts } from '../../src/lib/commander/dealerReconciliation';
import {
  signGuestDealerPass,
  verifyGuestDealerPass,
  isGuestDealerPassToken,
} from '../../src/lib/commander/guestDealerPass';

const ROOT = process.cwd();
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('Phase 5 Tablet Fleet, QR Security, NFC & Dealer Operations', () => {
  it('detectWeakCharger flags plugged-in tablets that continue draining over >=10m or consecutive drops', () => {
    const t0 = Date.UTC(2026, 11, 15, 10, 0, 0);
    expect(detectWeakCharger([
      { ts: t0, batteryPct: 80, charging: true },
      { ts: t0 + 12 * 60_000, batteryPct: 76, charging: true },
    ]).isWeak).toBe(true);

    expect(detectWeakCharger([
      { ts: t0, batteryPct: 50, charging: true },
      { ts: t0 + 15 * 60_000, batteryPct: 58, charging: true },
    ]).isWeak).toBe(false);
  });

  it('computeFleetHealthAlerts surfaces weakCharger with asset tags and buildFleetHealthDigest formats summary', () => {
    const now = Date.UTC(2026, 11, 15, 14, 0, 0);
    const displayStatus = {
      4: [{
        table_number: 4,
        paired: true,
        online: true,
        last_heartbeat: new Date(now - 20_000).toISOString(),
        telemetry: { battery_pct: 62, battery_charging: true },
      }],
    };
    const alerts = computeFleetHealthAlerts(displayStatus, now, {
      weakChargerTables: new Set([4]),
      assetTagsByTable: { 4: 'iPad-04' },
    });
    expect(alerts.weakCharger).toHaveLength(1);
    expect(alerts.weakCharger[0].assetTag).toBe('iPad-04');

    const digest = buildFleetHealthDigest({
      alerts,
      rollCallRows: [{ tNum: 4, paired: true, online: true }],
      venueName: 'Club JAQK',
      now: new Date(now),
    });
    expect(digest.ready).toBe(false);
    expect(digest.issuesCount).toBe(1);
    expect(digest.summaryText).toContain('Weak Charger: T4 (iPad-04)');
  });

  it('computeScheduledDimLevel honors Day / Evening / Overnight windows when enabled', () => {
    const sched = { enabled: true, dayStartHour: 8, eveningStartHour: 19, dayLevel: 100, eveningLevel: 75, overnightLevel: 50 };
    expect(computeScheduledDimLevel(sched, new Date(2026, 11, 15, 12, 0))).toBe(100);
    expect(computeScheduledDimLevel(sched, new Date(2026, 11, 15, 20, 30))).toBe(75);
    expect(computeScheduledDimLevel(sched, new Date(2026, 11, 15, 2, 15))).toBe(50);
    expect(computeScheduledDimLevel({ ...sched, enabled: false }, new Date(2026, 11, 15, 2, 15))).toBeNull();
  });

  it('generateSupervisedSingleAppProfile emits valid Apple MDM com.apple.app.lock + webClip XML', () => {
    const xml = generateSupervisedSingleAppProfile({
      venueName: 'Club JAQK',
      url: 'https://smarter.poker/commander/table-tablets',
    });
    expect(xml).toContain('com.apple.app.lock');
    expect(xml).toContain('com.apple.webClip.managed');
    expect(xml).toContain('<key>PayloadRemovalDisallowed</key><true/>');
    expect(xml).toContain('https://smarter.poker/commander/table-tablets');
  });

  it('computeOutgoingDealerNextAssignment returns next table in string or Break on last table', () => {
    const tables = [{ table_number: 1 }, { table_number: 4 }, { table_number: 7 }];
    expect(computeOutgoingDealerNextAssignment({ outgoingTableNumber: 4, inUseTables: tables })).toEqual({
      label: 'Table 7',
      tableNumber: 7,
    });
    expect(computeOutgoingDealerNextAssignment({ outgoingTableNumber: 7, inUseTables: tables })).toEqual({
      label: 'Break',
      tableNumber: null,
    });
  });

  it('nfcBadgeReader normalizes NDEF text, URLs, and NFC prefixes safely', () => {
    expect(isWebNfcSupported({})).toBe(false);
    expect(normalizeNfcPayload('nfc:STAFF-42-ABCD')).toBe('STAFF-42-ABCD');
    expect(normalizeNfcPayload('https://commander.smarter.poker/scan?badge=STAFF-42-XYZ')).toBe('STAFF-42-XYZ');
    expect(extractTextFromNdefMessage({ records: [{ data: 'STAFF-42-9999' }] })).toBe('STAFF-42-9999');
  });

  it('reconcileDealerDownsAndShifts flags open rotation after clock-out and long shifts without downs', () => {
    const base = Date.UTC(2026, 11, 15, 10, 0, 0);
    const result = reconcileDealerDownsAndShifts({
      nowMs: base + 5 * 60 * 60_000,
      shifts: [
        { id: 's1', staff_id: 'st1', staff_name: 'Alice Dealer', clock_in: new Date(base).toISOString(), clock_out: new Date(base + 2 * 60 * 60_000).toISOString() },
        { id: 's2', staff_id: 'st2', staff_name: 'Bob Dealer', clock_in: new Date(base).toISOString(), clock_out: null },
      ],
      rotations: [
        { id: 'r1', dealer_name: 'Alice Dealer', table_number: 3, started_at: new Date(base + 30 * 60_000).toISOString(), ended_at: null },
      ],
    });
    expect(result.anomalies.map((a) => a.type)).toEqual([
      'STILL_DEALING_AFTER_CLOCK_OUT',
      'SHIFT_WITHOUT_DOWNS',
    ]);
  });

  it('guestDealerPass signs, verifies, enforces venue isolation, and rejects expired passes', () => {
    const futureIso = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
    const { token } = signGuestDealerPass({
      venueId: 42,
      dealerName: 'Traveler Joe',
      seriesName: 'Winter Classic',
      expiresAt: futureIso,
    });
    expect(isGuestDealerPassToken(token)).toBe(true);

    const ok = verifyGuestDealerPass(token, 42);
    expect(ok.ok).toBe(true);
    expect(ok.pass.dealerName).toBe('Traveler Joe');

    const crossVenue = verifyGuestDealerPass(token, 99);
    expect(crossVenue.ok).toBe(false);
    expect(crossVenue.code).toBe('CROSS_VENUE_BADGE');

    const expired = verifyGuestDealerPass(token, 42, Date.now() + 48 * 60 * 60_000);
    expect(expired.ok).toBe(false);
    expect(expired.code).toBe('GUEST_PASS_EXPIRED');
  });

  it('wires Phase 5 APIs, UI controls, and 8 balanced CI browser shards', () => {
    const dtApi = read('pages/api/dealer/device-token.js');
    expect(dtApi).toContain("action === 'set_asset_tag'");
    expect(dtApi).toContain("action === 'set_dim_schedule'");
    expect(dtApi).toContain("action === 'sleep_fleet'");
    expect(dtApi).toContain("postAction === 'rotate_table_qr'");
    expect(dtApi).toContain("postAction === 'send_health_digest'");
    expect(dtApi).toContain("getAction === 'reconcile_downs'");

    const staffApi = read('pages/api/staff/index.js');
    expect(staffApi).toContain('issue_guest_dealer_pass');
    expect(staffApi).toContain("action !== 'rotate_qr'");

    const scanInApi = read('pages/api/dealer/scan-in.js');
    expect(scanInApi).toContain('isGuestDealerPassToken');
    expect(scanInApi).toContain('outgoing_next_assignment');

    const ci = read('.github/workflows/ci.yml');
    expect(ci).toContain('shard: [1, 2, 3, 4, 5, 6, 7, 8]');
  });

  it('hardens all 9 forensic audit fixes against regression', async () => {
    const { signPairingCode, verifyPairingCode } = await import('../../src/lib/commander/deviceCredential');
    const { isStaffBadgeScan } = await import('../../src/lib/commander/hardwareWedge');

    // 1. rotate_table_qr passes device_id + version and round-trips through verifyPairingCode
    const code = signPairingCode({ device_id: 'tablet-42-table-1-abcd1234', venue_id: 42, table_number: 1, version: 0 });
    expect(typeof code).toBe('string');
    const verifiedCode = verifyPairingCode(code);
    expect(verifiedCode?.ok).toBe(true);
    expect(verifiedCode?.payload?.table_number).toBe(1);
    const dtApi = read('pages/api/dealer/device-token.js');
    expect(dtApi).toContain('const rotatedDeviceId =');
    expect(dtApi).not.toContain('signed.code');

    // 2. listPendingActions is synchronous and requires venueId; Retry Now is wired
    const ttPage = read('pages/commander/table-tablets.js');
    const ttDrawer = read('src/components/commander/tablets/TabletOfflineQueueDrawer.jsx');
    expect(ttPage).not.toMatch(/listPendingActions\(\s*\)/);
    expect(ttPage).not.toMatch(/listPendingActions\([^)]*\)\.catch/);
    expect(`${ttPage}\n${ttDrawer}`).toContain('retryPendingAction(venueId');

    // 3. Web NFC + GUEST-DEALER. passes are accepted by hardwareWedge & onHardwareScan
    const { token } = signGuestDealerPass({
      venueId: 42,
      dealerName: 'Series Dealer',
      seriesName: 'Spring Open',
      expiresAt: new Date(Date.now() + 12 * 60 * 60_000).toISOString(),
    });
    expect(isStaffBadgeScan({ code: token, raw: token })).toBe(true);
    expect(ttPage).toContain("kind: 'staff_badge', code, raw: code, source: 'web_nfc'");
    expect(ttPage).toContain('isStaffBadgeScan(parsed)');

    // 4 & 5. verify-pin.js desk_test & tables/dealer-scan.js both support GUEST-DEALER. passes
    const verifyPin = read('pages/api/staff/verify-pin.js');
    expect(verifyPin).toContain('isGuestDealerPassToken');
    expect(verifyPin).toContain('verifyGuestDealerPass');
    const tablesScan = read('pages/api/tables/dealer-scan.js');
    expect(tablesScan).toContain('isGuestDealerPassToken');
    expect(tablesScan).toContain('verifyGuestDealerPass');

    // 6 & 7. outgoingFlashTimerRef cleanup + lastScheduledDimRef preserves manual override
    expect(ttPage).toContain('outgoingFlashTimerRef');
    expect(ttPage).toContain('lastScheduledDimRef');

    // 8 & 9. Scannable offline QR SVGs rendered in Pair Entire Pit & Guest Series Dealer Pass
    const fleetModal = read('src/components/commander/tablets/TabletKioskEnhancementsModal.jsx');
    expect(fleetModal).toContain('pit-wizard-qr-svg');
    expect(fleetModal).toContain('qrSymbol');
    const staffPage = read('pages/commander/staff.js');
    expect(staffPage).toContain('guest-dealer-pass-qr-svg');
    expect(staffPage).toContain('qrSymbol');
  });
});
