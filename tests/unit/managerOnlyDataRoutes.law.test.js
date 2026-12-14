/**
 * LAW: data behind owner/manager-only screens is owner/manager-only at the
 * route, not just on the screen.
 *
 * Found 2026-12-06: Reports, Analytics and the Activity Log were limited to
 * owner and manager in the menu, but their routes answered any staff session,
 * so a dealer tablet's session could read revenue by asking directly.
 */
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import { denyUnlessRole, hasRole, MANAGER_ROLES, SUPERVISOR_ROLES, CASHIER_ROLES, CASHIER_VIEW_ROLES } from '../../src/lib/commander/roleGuard';

const MANAGER_ONLY = [
  'analytics/multi-venue-rollup', 'analytics/players', 'analytics/room-intelligence', 'analytics/daily',
  'reports/table-utilization', 'reports/revenue', 'reports/waitlist-metrics', 'reports/staff-sla',
  'reports/summary', 'reports/daily', 'reports/close-day-toke-summary',
  'reports/audit-logs', 'reports/title31', 'reports/scheduled-email',
  'reports/memberships-rewards',
];

// Unified Export RBAC (R5): export & compliance packet routes authenticate with
// guardStaff and enforce the single authoritative policy via denyExportPermission
// so legitimate roles (e.g. gm, floor/dualrate on operational exports) are not
// prematurely blocked by guardManager before policy evaluation.
const EXPORT_POLICY_ROUTES = [
  'exports/index',
  'exports/[id]/download',
  'exports/[id]/step',
  'exports/hendon-mob',
  'exports/regulatory-packet',
  'reports/export',
  'reports/tax-packet',
  'reports/regulatory-audit-pack',
  'reports/audit-witness',
  'reports/ctr-filings',
  'reports/system-health-ops',
];

function fakeRes() {
  return { code: 0, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
}

describe('manager-only data routes law', () => {
  it.each(MANAGER_ONLY)('%s requires a manager session', (route) => {
    const src = fs.readFileSync(`pages/api/${route}.js`, 'utf8');
    expect(src).toMatch(/guardManager\(req, res|verifyManagerSession\(/);
    expect(src).not.toMatch(/await guardStaff\(/);
  });

  it.each(EXPORT_POLICY_ROUTES)('%s enforces guardStaff + denyExportPermission policy', (route) => {
    const src = fs.readFileSync(`pages/api/${route}.js`, 'utf8');
    expect(src).toMatch(/await guardStaff\(/);
    expect(src).toMatch(/denyExportPermission\(/);
    expect(src).not.toMatch(/await guardManager\(/);
  });

  it('the activity log is written by any staff and read by managers', () => {
    const src = fs.readFileSync('pages/api/activity.js', 'utf8');
    expect(src).toMatch(/if \(req\.method === 'GET'\) \{[\s\S]{0,200}denyUnlessRole\(res, staff, MANAGER_ROLES/);
  });

  it('anomaly radar is for supervisors and up', () => {
    const src = fs.readFileSync('pages/api/reports/anomaly-radar.js', 'utf8');
    expect(src).toMatch(/denyUnlessRole\(res, staff, SUPERVISOR_ROLES/);
  });

  it('cage money: cage roles write, dealer/brush/security cannot read', () => {
    const src = fs.readFileSync('pages/api/cashier.js', 'utf8');
    expect((src.match(/denyUnlessRole\(res, actorStaff, CASHIER_ROLES/g) || []).length).toBe(2);
    expect(src).toMatch(/denyUnlessRole\(res, staff, CASHIER_VIEW_ROLES/);
    expect(hasRole({ role: 'dealer' }, CASHIER_ROLES)).toBe(false);
    expect(hasRole({ role: 'floor' }, CASHIER_ROLES)).toBe(false);
    expect(hasRole({ role: 'cashier' }, CASHIER_ROLES)).toBe(true);
    expect(hasRole({ role: 'floor' }, CASHIER_VIEW_ROLES)).toBe(true);
    expect(hasRole({ role: 'security' }, CASHIER_VIEW_ROLES)).toBe(false);
  });

  it.each([
    ['fills', 'CASHIER_VIEW_ROLES'], ['receipt', 'CASHIER_VIEW_ROLES'], ['session-totals', 'CASHIER_VIEW_ROLES'],
    ['player-boxes', 'CASHIER_ROLES'], ['title31', 'CASHIER_ROLES'], ['vault-markers', 'CASHIER_ROLES'],
  ])('cage route %s is limited to %s', (route, roles) => {
    const src = fs.readFileSync(`pages/api/cashier/${route}.js`, 'utf8');
    expect(src).toContain(`if (denyUnlessRole(res, staff, ${roles},`);
  });

  it('table assignments answers the floor roles that are shown the screen', () => {
    const src = fs.readFileSync('pages/api/table-assignments.js', 'utf8');
    expect(src).toMatch(/denyUnlessRole\(res, _g, SUPERVISOR_ROLES/);
    expect(src).not.toMatch(/guardManager\(/);
  });

  it('role helper refuses the right roles', () => {
    for (const role of ['dealer', 'cashier', 'brush', 'security', 'floor', 'dualrate', '', undefined]) {
      const res = fakeRes();
      expect(denyUnlessRole(res, { role }, MANAGER_ROLES)).toBe(true);
      expect(res.code).toBe(403);
    }
    for (const role of ['owner', 'manager', 'admin', 'Manager']) {
      expect(denyUnlessRole(fakeRes(), { role }, MANAGER_ROLES)).toBe(false);
    }
    expect(hasRole({ role: 'floor' }, SUPERVISOR_ROLES)).toBe(true);
    expect(hasRole({ role: 'dealer' }, SUPERVISOR_ROLES)).toBe(false);
  });
});
