/**
 * Commander API Hygiene Law (2026-12-02)
 *
 * Enforces `scripts/ci/api-hygiene-ratchet.json` via `scripts/scan-api-hygiene.mjs`:
 *   1. Zero-tolerance on critical auth/settings/system-info/probe/health routes for:
 *      - missing `Cache-Control: private, no-store` on guarded staff routes
 *      - raw `err.message` / `error.message` leaks inside `res.status(500).json(...)`
 *      - soft HTTP 200 failures (`res.status(200).json({ success: false, ... })`)
 *   2. Monotonic ratchet across all other `pages/api/` routes so no new
 *      hygiene regressions can ever merge.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  scanApiHygieneFile,
  scanAllApiHygiene,
} from '../../scripts/scan-api-hygiene.mjs';

const ROOT = join(__dirname, '..', '..');
const RATCHET = JSON.parse(
  readFileSync(join(ROOT, 'scripts', 'ci', 'api-hygiene-ratchet.json'), 'utf8')
);

describe('Commander API hygiene law', () => {
  it('scanner catches missing no-store, raw 500 error leaks, and soft 200 failures', () => {
    const bad = scanApiHygieneFile(`
      export default async function handler(req, res) {
        const staff = await guardStaff(req, res);
        if (!staff) return;
        if (bad) return res.status(200).json({ success: false, error: 'Nope' });
        return res.status(500).json({ error: err.message });
      }
    `);
    expect(bad.missing_no_store).toBe(1);
    expect(bad.raw_error_leak).toBe(1);
    expect(bad.soft_200_failure).toBe(1);

    for (const guardCall of [
      'guardStaff(req, res)',
      'guardManager(req, res)',
      'guardOwnerStaff(req, res)',
      'guardWriteStaff(req, res)',
      'verifyStaffSession(req)',
      'verifyManagerSession(req)',
      'guardUser(req, res)',
      'resolveAdminScope(req)',
    ]) {
      const missing = scanApiHygieneFile(`export default async function h(req, res) { await ${guardCall}; return res.status(200).json({ ok: true }); }`);
      expect(missing.missing_no_store, `${guardCall} must require Cache-Control: no-store`).toBe(1);
    }

    const good = scanApiHygieneFile(`
      export default async function handler(req, res) {
        res.setHeader('Cache-Control', 'private, no-store');
        const staff = await guardStaff(req, res);
        if (!staff) return;
        if (req.query.ok) return res.status(200).json({ success: true, data: {} });
        if (req.query.bad) return res.status(400).json({ success: false, error: 'Bad Request' });
        return res.status(500).json({ success: false, error: 'Database Error' });
      }
    `);
    expect(good).toEqual({ missing_no_store: 0, raw_error_leak: 0, soft_200_failure: 0 });
  });

  it('zero-tolerance critical routes have 0 API hygiene findings', () => {
    const { byFile } = scanAllApiHygiene(ROOT);
    const breaches = [];
    for (const rel of RATCHET.zeroTolerancePaths || []) {
      if (byFile[rel]) breaches.push(`${rel}: ${JSON.stringify(byFile[rel])}`);
    }
    expect(breaches, `Critical API hygiene breaches:\n${breaches.join('\n')}`).toEqual([]);
  });

  it('no API route introduces new missing_no_store, raw_error_leak, or soft_200_failure regressions', () => {
    const { byFile, totals } = scanAllApiHygiene(ROOT);
    const regressions = [];
    for (const [rel, cur] of Object.entries(byFile)) {
      const base = RATCHET.baselineByFile?.[rel] || {
        missing_no_store: 0,
        raw_error_leak: 0,
        soft_200_failure: 0,
      };
      for (const key of ['missing_no_store', 'raw_error_leak', 'soft_200_failure']) {
        if (cur[key] > (base[key] || 0)) {
          regressions.push(`${rel}: ${key} increased ${base[key] || 0} -> ${cur[key]}`);
        }
      }
    }
    expect(regressions, `New API hygiene regressions:\n${regressions.join('\n')}`).toEqual([]);
    for (const key of ['missing_no_store', 'raw_error_leak', 'soft_200_failure']) {
      expect(totals[key]).toBeLessThanOrEqual(RATCHET.totalsMax[key]);
    }
  });
});
