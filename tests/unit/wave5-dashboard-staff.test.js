/**
 * Wave 5A Regression Tests: Dashboard, Staff, Time Clock & Schedule
 * Proves all P0 fixes and P1 Table Captain 1:1+ contracts.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  getMinimumTier,
  getTierConfig,
  NAV_ROUTE_FEATURES,
  COMMANDER_FREE_MODE,
  displayTierPrice,
  displayTierPeriod,
} from '../../src/lib/commander/tierConfig.js';
import { zonedParts } from '../../src/lib/commander/businessDate.js';
import { redactAuditUpdates } from '../../pages/api/staff/[id].js';
import {
  parseBreakMeta,
  encodeNotesWithBreak,
  computeNetHoursWorked,
} from '../../pages/api/time-clock.js';
import { shiftsOverlap } from '../../pages/api/schedule/shifts.js';
import { isSmsConfigured } from '../../src/lib/commander/sms';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('Wave 5A - Dashboard (D-P0-1, D-P0-2, D-P0-3, D-P1)', () => {
  it('D-P0-1: upgrade modal resolves minimum required tier (never current home_game) and shows the live price', () => {
    const floorReq = getMinimumTier(NAV_ROUTE_FEATURES['/commander/floor']);
    expect(floorReq).toBe('charity');
    expect(getTierConfig(floorReq).name).toBe('Charity');
    // Pricing went live 2026-12-07 (owner prices: $49 / $199 / $299 a month).
    expect(COMMANDER_FREE_MODE).toBe(false);
    expect(displayTierPrice(floorReq)).toBe('$199');
    expect(displayTierPeriod(floorReq)).toBe('/month');

    const billingReq = getMinimumTier(NAV_ROUTE_FEATURES['/commander/time-billing']);
    expect(billingReq).toBe('club');
    expect(getTierConfig(billingReq).name).toBe('Club');

    const src = read('pages/commander/dashboard.js');
    const modal = read('src/components/commander/dashboard/DashboardUpgradeModal.jsx');
    expect(src).toContain('setShowUpgradeModal({ href: baseHref, label: feat.label })');
    expect(src).not.toContain('displayTierPrice');
    expect(modal).toContain('getMinimumTier(NAV_ROUTE_FEATURES[feature.href])');
    expect(modal).toContain('displayTierPrice(tier)');
    expect(modal).toContain('displayTierPeriod(tier)');
    expect(modal).not.toContain('getUpgradeTier');
    expect(modal).toContain('COMMANDER_FREE_MODE');
  });

  it('D-P0-2: CARDS contains zero duplicate hrefs across all sections', () => {
    const src = read('pages/commander/dashboard.js');
    const cardsBlock = src.slice(src.indexOf('export const CARDS = ['), src.indexOf('export default function CommanderDashboard'));
    const hrefs = [...cardsBlock.matchAll(/href:\s*'([^']+)'/g)].map((m) => m[1]);
    expect(hrefs.length).toBeGreaterThanOrEqual(60);
    const unique = new Set(hrefs);
    expect(hrefs.length).toBe(unique.size);
    expect(hrefs).toContain('/commander/leagues');
    expect(hrefs).toContain('/commander/leagues?tab=freerolls');
    expect(hrefs).toContain('/commander/displays');
    expect(hrefs).toContain('/commander/displays?filter=clock');
  });

  it('D-P0-3: dashboard computes venue-timezone Hard Stop countdown and checks res.ok', () => {
    // 2026-12-02T02:00:00Z is 20:00 America/Chicago
    const zp = zonedParts(new Date('2026-12-02T02:00:00.000Z'), 'America/Chicago');
    expect(zp.hour).toBe(20);
    expect(zp.minute).toBe(0);

    const src = read('pages/commander/dashboard.js');
    expect(src).toContain('if (!res.ok) return;');
    expect(src).toContain('zonedParts(nowDate, tz)');
    expect(src).toContain('useVenueTimeZone');
    expect(src).not.toContain('handleLogout');
  });

  it('D-P1: dashboard lazy-loads DashboardPulseBar via next/dynamic and supports / Quick-Jump Search', () => {
    const src = read('pages/commander/dashboard.js');
    expect(src).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/src\/components\/commander\/dashboard\/DashboardLive['"]\)\.then\(module => module\.DashboardPulseBar\),\s*\{\s*ssr:\s*false\s*\}/);
    const deferred = read('src/components/commander/dashboard/DashboardLive.jsx');
    expect(deferred).toContain("export { default as DashboardPulseBar } from './DashboardPulseBar'");
    expect(deferred).toContain("export { default as VenueDeskArtwork } from './VenueDeskArtwork'");

    const pulseSrc = read('src/components/commander/dashboard/DashboardPulseBar.jsx');
    expect(pulseSrc).toContain('Live Room Pulse');
    expect(pulseSrc).toContain("e.key === '/'");
    expect(pulseSrc).toContain('Open Tables');
    expect(pulseSrc).toContain('Seated Players');
    expect(pulseSrc).toContain('Waitlist Depth');
    expect(pulseSrc).toContain('Active Floor Calls');
    expect(pulseSrc).toContain('Active Tournaments');
    expect(pulseSrc).toContain('Daily Cage Net');
  });
});

describe('Wave 5A - Staff Management & APIs (S-P0-1..6, S-P1)', () => {
  it('S-P0-1: staff.js and staff/[id].js allow saving profile/role edits without requiring a new PIN', () => {
    const staffPage = read('pages/commander/staff.js');
    expect(staffPage).toContain('Leave Blank To Keep Current PIN');
    expect(staffPage).toContain('Keep Existing PIN');
    expect(staffPage).toContain('if (form.pinCode && form.pinCode.trim().length > 0)');
    expect(staffPage).not.toContain('PIN available');

    const staffIdApi = read('pages/api/staff/[id].js');
    expect(staffIdApi).toContain("pin_code !== undefined && pin_code !== null && String(pin_code).trim() !== ''");
  });

  it('S-P0-2: redactAuditUpdates NEVER writes plaintext pin_code or pin_hash into commander_audit_logs', () => {
    const redacted = redactAuditUpdates({ role: 'manager', pin_code: '9876', pin_hash: '$2b$10$abc' });
    expect(redacted.role).toBe('manager');
    expect(redacted.pin_code).toBe('[REDACTED]');
    expect(redacted.pin_hash).toBe('[REDACTED]');
    expect(JSON.stringify(redacted)).not.toContain('9876');

    const staffIdApi = read('pages/api/staff/[id].js');
    expect(staffIdApi).toContain('changes: redactAuditUpdates(updates)');
    expect(staffIdApi).not.toMatch(/changes:\s*updates\b/);
    expect(staffIdApi).toContain("res.setHeader('Cache-Control', 'private, no-store')");
  });

  it('S-P0-4 & S-P0-5: generate-claim works for PIN-terminal managers and venue staff supports include_inactive + has_pin', () => {
    const claimApi = read('pages/api/staff/generate-claim.js');
    expect(claimApi).not.toContain('guardOwnerStaff');
    expect(claimApi).toContain('verifyManagerSession');
    expect(claimApi).toContain("res.setHeader('Cache-Control', 'private, no-store')");

    const venueApi = read('pages/api/staff/venue/[venueId].js');
    expect(venueApi).toContain('include_inactive');
    expect(venueApi).toContain('has_pin:');
    expect(venueApi).toContain("res.setHeader('Cache-Control', 'private, no-store')");
  });

  it('S-P0-3, S-P0-6, S-P1: staff.js renders error visibly, escapes printQRBadge HTML, and provides tabs/filters/permissions/Reset PIN', () => {
    const staffPage = read('pages/commander/staff.js');
    expect(staffPage).toContain('export function escapeHtml');
    expect(staffPage).toContain('autoPrintStaffBadge');
    expect(staffPage).toContain('<LoadError');
    expect(staffPage).toContain('role="alert"');
    expect(staffPage).toContain('Custom Permissions');
    expect(staffPage).toContain('Reset Staff PIN');
    expect(staffPage).toContain('Reprint QR Badge');
    expect(staffPage).toContain('On Shift');
    expect(staffPage).toContain('Reactivate');
    expect(staffPage).not.toContain('🔒');
  });
});

describe('Wave 5A - Time Clock & API (TC-P0-1..6, TC-P1)', () => {
  it('TC-P1-2: break metadata encoding/parsing and net hours worked deduction work accurately', () => {
    const encoded = encodeNotesWithBreak('Dinner Break', '2026-12-01T22:00:00.000Z', 30);
    expect(encoded).toContain('Dinner Break');
    expect(encoded).toContain('[BREAK_MINS:30]');
    expect(encoded).toContain('[BREAK_START:2026-12-01T22:00:00.000Z]');

    const parsed = parseBreakMeta({ notes: encoded, clock_out: null });
    expect(parsed.on_break).toBe(true);
    expect(parsed.break_start).toBe('2026-12-01T22:00:00.000Z');
    expect(parsed.break_minutes).toBe(30);
    expect(parsed.clean_notes).toBe('Dinner Break');

    // 8-hour shift minus 30-min unpaid break = 7.5 hours
    expect(computeNetHoursWorked('2026-12-01T14:00:00.000Z', '2026-12-01T22:00:00.000Z', 30)).toBe(7.5);
    // Clamps to 0 when break >= shift duration
    expect(computeNetHoursWorked('2026-12-01T14:00:00.000Z', '2026-12-01T14:15:00.000Z', 30)).toBe(0);
  });

  it('TC-P0-1..6: time-clock.js mounts video before attaching srcObject, avoids stale closure, cleans up on unmount, and API supports overnight + PIN + PATCH', () => {
    const pageSrc = read('pages/commander/time-clock.js');
    expect(pageSrc).toMatch(/useEffect\(\(\)\s*=>\s*\{\s*if\s*\(!scanning\)\s*return undefined;[\s\S]*?videoEl\.srcObject\s*=\s*stream/);
    expect(pageSrc).toMatch(/return\s*\(\)\s*=>\s*\{\s*stopCamera\(\);/);
    expect(pageSrc).toContain('venueIdRef.current');
    expect(pageSrc).toContain('submittingRef.current');
    expect(pageSrc).toContain("if (err?.name === 'AbortError') return;");
    expect(pageSrc).toContain('PIN Keypad');
    expect(pageSrc).toContain('Start Break');
    expect(pageSrc).toContain('Force Out');
    expect(pageSrc).toContain('Export Payroll CSV');

    const apiSrc = read('pages/api/time-clock.js');
    expect(apiSrc).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    expect(apiSrc).toContain("is('clock_out', null)");
    expect(apiSrc).toContain('fn_verify_staff_pin');
    expect(apiSrc).toContain("req.method === 'PATCH'");
    expect(apiSrc).toContain('denyCrossVenue');
    expect(apiSrc).toMatch(/\.eq\('member_id',\s*memberList\[0\]\.id\)[\s\S]{0,80}\.eq\('venue_id',\s*venue_id\)/);
  });
});

describe('Wave 5A - Staff Schedule & APIs (SC-P0-1..7, SC-P1)', () => {
  const prevSid = process.env.PRELUDE_API_KEY;
  const prevToken = process.env.PRELUDE_NOTIFY_TEMPLATE_ID;

  beforeEach(() => {
    delete process.env.PRELUDE_API_KEY;
    delete process.env.PRELUDE_NOTIFY_TEMPLATE_ID;
  });

  afterEach(() => {
    if (prevSid !== undefined) process.env.PRELUDE_API_KEY = prevSid;
    if (prevToken !== undefined) process.env.PRELUDE_NOTIFY_TEMPLATE_ID = prevToken;
  });

  it('SC-P0-1: schedule.js completely removes MOCK_STAFF and Club JAQK Demo Staff', () => {
    const src = read('pages/commander/schedule.js');
    expect(src).not.toContain('MOCK_STAFF');
    expect(src).not.toContain('Club JAQK Demo Staff');
    expect(src).not.toContain('generateMockShifts');
    expect(src).not.toContain('usingMockData');
    expect(src).toContain('<LoadError');
    expect(src).toContain('Copy Prev Week');
    expect(src).toContain('Daily Coverage');
    expect(src).toContain('Contact Readiness');
    expect(src).toContain('@media print');
  });

  it('SC-P0-3, SC-P0-4, SC-P0-5, SC-P1-2: shifts.js uses private no-store, enforces denyCrossVenue, supports PATCH/copy_week, and detects overlaps', () => {
    const src = read('pages/api/schedule/shifts.js');
    expect(src).not.toContain('public, s-maxage=60');
    expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    expect(src).toContain('denyCrossVenue');
    expect(src).toContain("req.method === 'PATCH'");
    expect(src).toContain("action === 'copy_week'");
    expect(src).toContain('.limit(1000)');

    expect(shiftsOverlap('14:00', '22:00', '18:00', '02:00')).toBe(true);
    expect(shiftsOverlap('08:00', '16:00', '16:00', '23:00')).toBe(false);
    expect(shiftsOverlap('18:00', '02:00', '22:00', '06:00')).toBe(true);
    expect(shiftsOverlap('10:00', '18:00', '12:00', '20:00')).toBe(true);
    expect(shiftsOverlap('10:00', '14:00', '14:00', '18:00')).toBe(false);
  });

  it('SC-P0-6: broadcast.js checks SMS configuration safely when env is unset and tracks unique notified_staff', () => {
    expect(isSmsConfigured()).toBe(false);
    const src = read('pages/api/schedule/broadcast.js');
    expect(src).not.toContain('from \'twilio\'');
    expect(src).toContain('await sendSMS(phone, message, { sb: getSupabase() })');
    expect(src).not.toContain('public, s-maxage=60');
    expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    expect(src).toContain('notified_staff');
    expect(src).toContain('sent_sms');
    expect(src).toContain('sent_email');
    expect(src).toContain('.limit(1000)');
  });
});
