/**
 * NO NEW SWALLOWED SUPABASE ERRORS LAW (2026-12-02)
 *
 * Incident 62d6926b-59c3-4dda-abe1-45414a53a7a5 was hidden for ~90 minutes
 * because PR #192 wrote:
 *   const [{ data: settings, error: settingsErr }, { data: venueRow }] = await Promise.all([...])
 * omitting `error` on the second query.
 *
 * This law enforces:
 *   1. Zero swallowed Supabase errors in critical auth, settings, system-info,
 *      and login-bridge probe routes (zeroTolerancePaths).
 *   2. A strict per-file and total ratchet across all of `pages/api/**`:
 *      historical debt in `scripts/ci/swallowed-supabase-error-ratchet.json`
 *      may ONLY shrink, never grow, and no new file may introduce a swallowed
 *      Supabase error.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  scanSwallowedSupabaseErrors,
  scanSwallowedSupabaseErrorsInSource,
} from '../../scripts/scan-swallowed-supabase-errors.mjs';

const ROOT = join(__dirname, '..', '..');
const RATCHET = JSON.parse(
  readFileSync(join(ROOT, 'scripts/ci/swallowed-supabase-error-ratchet.json'), 'utf8')
);

describe('no new swallowed Supabase errors in pages/api/** and src/lib/**', () => {
  const { total, byFile } = scanSwallowedSupabaseErrors(ROOT);

  it('zero-tolerance auth, settings, system-info, and probe routes never swallow Supabase errors', () => {
    const violations = [];
    for (const file of RATCHET.zeroTolerancePaths) {
      const hits = byFile[file] || [];
      if (hits.length > 0) {
        violations.push(`${file}: ${hits.map((h) => `L${h.line} (${h.kind})`).join(', ')}`);
      }
    }
    expect(violations, `Swallowed Supabase errors in zero-tolerance routes:\n${violations.join('\n')}`).toEqual([]);
  });

  it('no API route or src/lib module increases swallowed Supabase errors above the baseline ratchet', () => {
    const regressions = [];
    for (const [file, hits] of Object.entries(byFile)) {
      const allowed = RATCHET.baselineByFile[file] || 0;
      if (hits.length > allowed) {
        regressions.push(
          `${file}: found ${hits.length} (baseline ${allowed}) -> ${hits.map((h) => `L${h.line} ${h.snippet}`).join(' | ')}`
        );
      }
    }
    expect(
      regressions,
      `New swallowed Supabase error(s) introduced (destructure \`error\` and handle or log it):\n${regressions.join('\n')}`
    ).toEqual([]);
    expect(total, `Total swallowed Supabase errors (${total}) exceeded ratchet (${RATCHET.totalMax})`).toBeLessThanOrEqual(
      RATCHET.totalMax
    );
  });

  it('detects pre-built query variable awaits (up to 6 lines after .from()) without destructuring error', () => {
    const badSnippet = `
      const q = supabase
        .from('commander_members')
        .select('id, previous_qr_codes')
        .eq('venue_id', venueId);
      const { data: retired } = await q.overlaps('previous_qr_codes', variants).limit(1);
    `;
    const hits = scanSwallowedSupabaseErrorsInSource(badSnippet);
    expect(hits).toHaveLength(1);
    expect(hits[0].kind).toBe('single');

    const goodSnippet = `
      const q = supabase
        .from('commander_members')
        .select('id, previous_qr_codes')
        .eq('venue_id', venueId);
      const { data: retired, error: retiredErr } = await q.overlaps('previous_qr_codes', variants).limit(1);
    `;
    expect(scanSwallowedSupabaseErrorsInSource(goodSnippet)).toEqual([]);
  });
});
