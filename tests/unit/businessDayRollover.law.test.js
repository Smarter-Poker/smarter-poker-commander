/**
 * LAW (r4 sweep 2026-12-12): every operational and financial route resolves
 * venue business days with `fetchVenueBusinessContext` + `rolloverHour`, never
 * raw `fetchVenueTimeZone` or UTC `toISOString().slice(0, 10)` / `split('T')[0]`.
 *
 * A poker room with a 4 AM rollover hour (`America/Chicago`) still runs its
 * Friday business day at 1:30 AM Saturday. Any route that fetches only
 * `fetchVenueTimeZone` (dropping `rolloverHour`) or slices UTC ISO strings
 * silently splits Friday night across two dates — making Toke Pool, Promotions
 * Ledger, Cage Vault/Markers, Dealer Rotations, Drawings, and Reports disagree.
 *
 * Scoped directories / files:
 *   - pages/api/reports/
 *   - pages/api/analytics/
 *   - pages/api/exports/
 *   - pages/api/cashier/
 *   - pages/api/dealers/
 *   - pages/api/promotions/
 *   - pages/api/close-day.js
 *   - src/lib/commander/ (excluding venueTimeZone.js which defines fetchVenueTimeZone)
 *
 * scripts/ci/rollover-hour-ratchet.json lists the files still permitted to call
 * fetchVenueTimeZone (currently only IRS calendar-date and wall-clock-hour
 * modules). A file not on the list, or a count above its entry, fails. The list
 * may only shrink.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..');
const ratchetDoc = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'scripts/ci/rollover-hour-ratchet.json'), 'utf8')
);
const ratchet = ratchetDoc.files;

const SCOPED_PATHS = [
  'pages/api/reports',
  'pages/api/analytics',
  'pages/api/exports',
  'pages/api/cashier',
  'pages/api/comps',
  'pages/api/tax',
  'pages/api/leaderboards',
  'pages/api/dealers',
  'pages/api/promotions',
  'pages/api/close-day.js',
  'pages/api/time-clock.js',
  'pages/api/venues/[id]/analytics.js',
  'pages/api/room-presets.js',
  'pages/api/dealer/scan-in.js',
  'pages/api/admin/audit-logs.js',
  'pages/api/displays/room-board.js',
  'pages/api/displays/[deviceId]/content.js',
  'pages/api/tournaments/index.js',
  'pages/api/tournaments/[id]/entries.js',
  'pages/api/tournaments/[id]/register.js',
  'pages/api/tournaments/[id]/payout.js',
  'src/lib/commander',
];

const EXEMPT_DEFINITION_FILES = new Set([
  'src/lib/commander/venueTimeZone.js',
]);

function walkTarget(relPath, out = []) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) return out;
  const st = fs.statSync(full);
  if (st.isFile()) {
    if (/\.(js|mjs|jsx)$/.test(relPath)) out.push(full);
    return out;
  }
  for (const e of fs.readdirSync(full, { withFileTypes: true })) {
    const childRel = path.join(relPath, e.name);
    if (e.isDirectory()) walkTarget(childRel, out);
    else if (/\.(js|mjs|jsx)$/.test(e.name)) out.push(path.join(ROOT, childRel));
  }
  return out;
}

const UTC_DATE_SLICE_RE = /toISOString\(\)\s*\.\s*(?:split\(\s*['"]T['"]\s*\)\s*\[\s*0\s*\]|(?:slice|substring|substr)\(\s*0\s*,\s*10\s*\))/g;
const FETCH_TZ_CALL_RE = /\bfetchVenueTimeZone\s*\(/g;

export function countRolloverViolations(source) {
  const code = String(source)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
  const tzCalls = (code.match(FETCH_TZ_CALL_RE) || []).length;
  const utcSlices = (code.match(UTC_DATE_SLICE_RE) || []).length;
  return tzCalls + utcSlices;
}

describe('business-day rollover law across operational and financial routes', () => {
  const files = SCOPED_PATHS.flatMap((p) => walkTarget(p));
  const found = {};
  for (const f of files) {
    const rel = path.relative(ROOT, f);
    if (EXEMPT_DEFINITION_FILES.has(rel)) continue;
    const n = countRolloverViolations(fs.readFileSync(f, 'utf8'));
    if (n > 0) found[rel] = n;
  }

  it('no scoped file introduces raw fetchVenueTimeZone() or UTC toISOString() date slicing', () => {
    const over = Object.entries(found)
      .filter(([f, n]) => n > (ratchet[f] || 0))
      .map(([f, n]) => `${f}: ${n} (allowed ${ratchet[f] || 0})`);
    expect(over).toEqual([]);
  });

  it('the ratchet lists no file that has been fixed (shrink-only)', () => {
    const stale = Object.entries(ratchet)
      .filter(([f, n]) => (found[f] || 0) < n)
      .map(([f, n]) => `${f}: ${found[f] || 0} now, ratchet says ${n}; lower or remove it`);
    expect(stale).toEqual([]);
  });

  it('every ratchet entry has a clear non-rollover justification', () => {
    for (const f of Object.keys(ratchet)) {
      const reason = ratchetDoc.reasons?.[f];
      expect(typeof reason === 'string' && reason.length >= 20, `${f} needs a documented reason`).toBe(true);
    }
  });

  it('hardened operational and financial routes use fetchVenueBusinessContext with zero violations', () => {
    const hardened = [
      'pages/api/close-day.js',
      'pages/api/reports/daily.js',
      'pages/api/reports/revenue.js',
      'pages/api/reports/summary.js',
      'pages/api/reports/export.js',
      'pages/api/reports/title31.js',
      'pages/api/reports/anomaly-radar.js',
      'pages/api/reports/table-utilization.js',
      'pages/api/reports/staff-sla.js',
      'pages/api/reports/floor-shift.js',
      'pages/api/reports/regulatory-audit-pack.js',
      'pages/api/reports/waitlist-metrics.js',
      'pages/api/reports/tax-packet.js',
      'pages/api/reports/close-day-toke-summary.js',
      'pages/api/tax/w2g.js',
      'pages/api/comps/balances.js',
      'pages/api/time-clock.js',
      'pages/api/venues/[id]/analytics.js',
      'pages/api/room-presets.js',
      'pages/api/dealer/scan-in.js',
      'pages/api/admin/audit-logs.js',
      'pages/api/displays/room-board.js',
      'pages/api/displays/[deviceId]/content.js',
      'pages/api/leaderboards/[id]/entries.js',
      'pages/api/tournaments/index.js',
      'pages/api/tournaments/[id]/entries.js',
      'pages/api/tournaments/[id]/register.js',
      'pages/api/tournaments/[id]/payout.js',
      'pages/api/analytics/daily.js',
      'pages/api/analytics/room-economics.js',
      'pages/api/analytics/room-intelligence.js',
      'pages/api/exports/index.js',
      'pages/api/exports/regulatory-packet.js',
      'pages/api/exports/[id]/download.js',
      'pages/api/cashier/vault-markers.js',
      'pages/api/dealers/toke-pool.js',
      'pages/api/dealers/fairness.js',
      'pages/api/dealers/rotation.js',
      'pages/api/dealers/schedule.js',
      'pages/api/promotions/ledger.js',
      'pages/api/promotions/now.js',
      'pages/api/promotions/[id]/drawing.js',
      'src/lib/commander/leagueStandings.js',
      'src/lib/commander/accountingServer.js',
    ];
    for (const f of hardened) {
      expect(found[f] || 0, `${f} must have 0 rollover violations`).toBe(0);
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      expect(src, `${f} must read rolloverHour via fetchVenueBusinessContext`).toMatch(/fetchVenueBusinessContext/);
    }
  });

  it('counts what it means to count', () => {
    expect(countRolloverViolations('const tz = await fetchVenueTimeZone(sb, id);')).toBe(1);
    expect(countRolloverViolations('const d = new Date().toISOString().slice(0, 10);')).toBe(1);
    expect(countRolloverViolations("const d = new Date().toISOString().split('T')[0];")).toBe(1);
    expect(countRolloverViolations('// fetchVenueTimeZone(sb, id)\n/* new Date().toISOString().slice(0, 10) */\nconst { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, id);')).toBe(0);
  });
});
