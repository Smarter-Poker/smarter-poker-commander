/**
 * LAW (r3 sweep 2026-12-11): no new single read asks PostgREST for more than
 * 1,000 rows.
 *
 * PostgREST on this project returns at most 1,000 rows a request (max_rows).
 * `.limit(5000)` therefore reads 1,000 and nothing says so: the W-2G tax year,
 * the tax packet, the regulatory packet, Table Utilization and Close Day's
 * comps all undercounted that way until this sweep. Large reads go through
 * readAllPages (src/lib/commander/pagedRead.js) or readSnapshotRows
 * (src/lib/commander/cageReport.js).
 *
 * scripts/ci/max-rows-single-read-ratchet.json lists the files that still
 * hold such reads, with a count each. A file not on the list, or a count above
 * its entry, fails. The list may only shrink.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..');
const ratchet = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/ci/max-rows-single-read-ratchet.json'), 'utf8')).files;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(js|mjs|jsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

export function countOverCapLimits(source) {
  let n = 0;
  const code = String(source).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  for (const m of code.matchAll(/\.limit\(\s*(\d[\d_]*)\s*\)/g)) {
    if (Number(m[1].replace(/_/g, '')) > 1000) n += 1;
  }
  // A constant of the same file: const READ_LIMIT = 5000; ... .limit(READ_LIMIT)
  const big = new Set();
  for (const m of code.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*(\d[\d_]*)\s*;/g)) {
    if (Number(m[2].replace(/_/g, '')) > 1000) big.add(m[1]);
  }
  for (const m of code.matchAll(/\.limit\(\s*([A-Z][A-Z0-9_]*)\s*\)/g)) {
    if (big.has(m[1])) n += 1;
  }
  return n;
}

describe('single reads stay within PostgREST max_rows', () => {
  const files = [...walk(path.join(ROOT, 'pages/api')), ...walk(path.join(ROOT, 'src/lib'))];
  const found = {};
  for (const f of files) {
    const n = countOverCapLimits(fs.readFileSync(f, 'utf8'));
    if (n) found[path.relative(ROOT, f)] = n;
  }

  it('no file gains a .limit() above 1,000', () => {
    const over = Object.entries(found)
      .filter(([f, n]) => n > (ratchet[f] || 0))
      .map(([f, n]) => `${f}: ${n} (allowed ${ratchet[f] || 0})`);
    expect(over).toEqual([]);
  });

  it('the ratchet lists no file that has been fixed', () => {
    const stale = Object.entries(ratchet)
      .filter(([f, n]) => (found[f] || 0) < n)
      .map(([f, n]) => `${f}: ${found[f] || 0} now, ratchet says ${n}; lower it`);
    expect(stale).toEqual([]);
  });

  it('the fixed tax and compliance routes hold none', () => {
    for (const f of [
      'pages/api/tax/w2g.js',
      'pages/api/reports/tax-packet.js',
      'pages/api/exports/regulatory-packet.js',
      'pages/api/reports/table-utilization.js',
      'pages/api/reports/daily.js',
      'pages/api/close-day.js',
      'pages/api/reports/revenue.js',
      'pages/api/reports/anomaly-radar.js',
      'pages/api/reports/audit-logs.js',
      'pages/api/reports/staff-sla.js',
      'pages/api/reports/floor-shift.js',
    ]) {
      expect(found[f] || 0, f).toBe(0);
    }
  });

  it('counts what it means to count', () => {
    expect(countOverCapLimits(".limit(5000) .limit(1000) .limit(1_001) .limit(n)")).toBe(2);
    expect(countOverCapLimits("// was .limit(5000)\n/* .limit(9000) */ q.limit(10)")).toBe(0);
    expect(countOverCapLimits("const READ_LIMIT = 5000;\nq.limit(READ_LIMIT); const SMALL = 50; q.limit(SMALL)")).toBe(1);
  });
});
