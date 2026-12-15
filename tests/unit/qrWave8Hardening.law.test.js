/**
 * Wave 8 QR Ecosystem — Performance, Title 31 Pre-Alert, BLE Battery,
 * Sister-Club Federation, SMS Seat-Ready Express Pass & Smoke Script Laws
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  signSeatReadyPassToken,
  verifySeatReadyPassToken,
} from '../../src/lib/commander/receiptVerification';
import {
  classifyHardwareScan,
  extractSeatReadyPassToken,
  isSeatReadyPassScan,
} from '../../src/lib/commander/hardwareWedge';
import { evaluateMemberScanAlerts } from '../../src/lib/commander/scanFeedback';
import {
  computeExclusionIdentityHash,
  evaluateSisterClubExclusion,
} from '../../src/lib/commander/sisterClubFederation';
import {
  BLE_BATTERY_SERVICE_UUID,
  BLE_BATTERY_LEVEL_CHAR_UUID,
  LOW_BATTERY_THRESHOLD_PCT,
  isBleBatterySupported,
} from '../../src/lib/commander/bleScannerBattery';

const ROOT = path.resolve(__dirname, '../..');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Wave 8 QR Ecosystem — Title 31 Pre-Alert, Seat-Ready Pass, BLE & Federation Laws', () => {
  const prevSecret = process.env.COMMANDER_STAFF_SESSION_SECRET;

  beforeEach(() => {
    process.env.COMMANDER_STAFF_SESSION_SECRET = 'wave8-test-secret-0123456789abcdef';
  });

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.COMMANDER_STAFF_SESSION_SECRET;
    else process.env.COMMANDER_STAFF_SESSION_SECRET = prevSecret;
  });

  it('signs, verifies, classifies, and expires SEATREADY1 SMS express QR passes', () => {
    const now = Date.now();
    const token = signSeatReadyPassToken({
      waitlistId: 'wl-7788',
      venueId: 1996,
      tableNumber: 8,
      ttlSeconds: 300,
      nowMs: now,
    });
    expect(token.startsWith('SEATREADY1.')).toBe(true);

    const ok = verifySeatReadyPassToken(token, { nowMs: now + 60_000 });
    expect(ok.valid).toBe(true);
    expect(ok.payload).toMatchObject({ wid: 'wl-7788', v: 1996, t: 8 });

    // Expired pass fails closed
    const expired = verifySeatReadyPassToken(token, { nowMs: now + 400_000 });
    expect(expired.valid).toBe(false);
    expect(expired.reason).toBe('EXPIRED_TOKEN');

    // Hardware wedge classifies both raw token and SMS URL
    const rawScan = classifyHardwareScan(token);
    expect(isSeatReadyPassScan(rawScan)).toBe(true);
    const urlScan = classifyHardwareScan(`https://commander.smarter.poker/commander/waitlist/status/wl-7788?seat_ready=${encodeURIComponent(token)}`);
    expect(isSeatReadyPassScan(urlScan)).toBe(true);
    expect(extractSeatReadyPassToken(urlScan.raw)).toBe(token);
  });

  it('surfaces Pre-Transaction Title 31 MTL and CTR early-warning badges on Cage scan', () => {
    const mtlAlerts = evaluateMemberScanAlerts({
      membership_status: 'active',
      title31_rolling_24h: { total_in: 2400, total_out: 500, max_side: 2400, approaching_mtl: true, approaching_ctr: false },
    });
    expect(mtlAlerts.some((a) => a.code === 'TITLE31_APPROACHING_MTL')).toBe(true);

    const ctrAlerts = evaluateMemberScanAlerts({
      membership_status: 'active',
      title31_rolling_24h: { total_in: 9100, total_out: 0, max_side: 9100, approaching_mtl: true, approaching_ctr: true },
    });
    expect(ctrAlerts.some((a) => a.code === 'TITLE31_APPROACHING_CTR' && a.severity === 'danger')).toBe(true);
  });

  it('computes deterministic zero-PII exclusion identity hashes and enforces sister-club / network federation', () => {
    const h1 = computeExclusionIdentityHash({ firstName: 'Jane', lastName: 'Doe', dateOfBirth: '1990-05-14' });
    const h2 = computeExclusionIdentityHash({ firstName: ' jane ', lastName: 'DOE!', dateOfBirth: '1990-05-14T00:00:00Z' });
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).toBe(h2);
    expect(computeExclusionIdentityHash({ firstName: 'Jane', lastName: 'Doe', dateOfBirth: '' })).toBeNull();

    const netVerdict = evaluateSisterClubExclusion({
      venueId: 1996,
      exclusions: [{ id: 'ex-1', venue_id: 2001, scope: 'network', exclusion_status: 'active', lifted_at: null }],
    });
    expect(netVerdict.excluded).toBe(true);
    expect(netVerdict.federated).toBe(true);

    const sisterVerdict = evaluateSisterClubExclusion({
      venueId: 1996,
      sisterVenueIds: [2005],
      exclusions: [{ id: 'ex-2', venue_id: 2005, scope: 'venue', exclusion_status: 'active', lifted_at: null }],
    });
    expect(sisterVerdict.excluded).toBe(true);
    expect(sisterVerdict.federated).toBe(true);

    const unrelated = evaluateSisterClubExclusion({
      venueId: 1996,
      sisterVenueIds: [2005],
      exclusions: [{ id: 'ex-3', venue_id: 9999, scope: 'venue', exclusion_status: 'active', lifted_at: null }],
    });
    expect(unrelated.excluded).toBe(false);
  });

  it('exposes standard BLE GATT battery constants and wires smoke:qr + Title 31 + Seat-Ready APIs', () => {
    expect(BLE_BATTERY_SERVICE_UUID).toBe(0x180f);
    expect(BLE_BATTERY_LEVEL_CHAR_UUID).toBe(0x2a19);
    expect(LOW_BATTERY_THRESHOLD_PCT).toBe(20);
    expect(typeof isBleBatterySupported()).toBe('boolean');

    expect(readRepo('pages/api/members/scan.js')).toContain('title31_rolling_24h');
    expect(readRepo('pages/api/waitlist/call.js')).toContain('signSeatReadyPassToken');
    expect(readRepo('src/components/commander/settings/VenueScannerHealthDashboard.jsx')).toContain('connectBleScannerBattery');
    expect(fs.existsSync(path.join(ROOT, 'scripts/smoke-qr-ecosystem.mjs'))).toBe(true);
    const pkg = JSON.parse(readRepo('package.json'));
    expect(pkg.scripts['smoke:qr']).toContain('smoke-qr-ecosystem.mjs');
  });
});
