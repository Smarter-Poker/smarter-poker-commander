/**
 * Round 6 Slice 3 — Systemic Async Race Elimination, Double-Submit Guards & Bundle Performance Laws
 *
 * Pins:
 *  1. `readJson(res)` re-throws `AbortError` while still returning `null` for malformed/empty JSON.
 *  2. `pages/commander/admin/pin-entry.tsx` blocks double-submit via loading + ref guard and safely
 *     formats structured `{ error: { code, message } }` payloads without rendering `[object Object]`.
 *  3. Global headers, `dashboard.js`, `login.js`, and `waitlist/status/[id].js` never eagerly import
 *     `supabase` at top level (and `waitlist/status/[id].js` dynamically loads `webPushClient.js`).
 *  4. Click-only `reportExport.js` imports are dynamic in `reports/index.js`, `leagues.js`,
 *     `time-clock.js`, `promotions.js`, and `high-hands.js`.
 *  5. Lowercase React DOM prop `fetchpriority` is eliminated across headers and dashboard.
 *  6. Cancel/sequence guards, aborted `finally` guards, `cache: 'no-store'` on `DistributionHealthCard`,
 *     and dead `Promise.resolve(null)` stub removal in `activity.js` remain locked.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, extractErrorMessage } from '../../src/lib/commander/apiShape.js';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('R6-3: readJson(res) AbortError propagation contract', () => {
  it('re-throws AbortError when response body reading is aborted mid-flight', async () => {
    const abortErr = new Error('The operation was aborted.');
    abortErr.name = 'AbortError';
    const fakeRes = { json: () => Promise.reject(abortErr) };
    await expect(readJson(fakeRes)).rejects.toThrow(abortErr);
    await expect(readJson(fakeRes)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('returns null for non-abort malformed JSON, SyntaxError, or empty bodies', async () => {
    const syntaxRes = { json: () => Promise.reject(new SyntaxError('Unexpected end of JSON input')) };
    const genericRes = { json: () => Promise.reject(new Error('Body stream empty')) };
    const okRes = { json: () => Promise.resolve({ success: true, data: { ok: 1 } }) };
    await expect(readJson(syntaxRes)).resolves.toBeNull();
    await expect(readJson(genericRes)).resolves.toBeNull();
    await expect(readJson(okRes)).resolves.toEqual({ success: true, data: { ok: 1 } });
  });

  it('guards AbortError in the 4 AbortController components calling readJson', () => {
    for (const rel of [
      'src/components/commander/dashboard/DashboardPulseBar.jsx',
      'src/components/commander/reports/CurrencyReportsPanel.jsx',
      'src/components/commander/reports/ReportPresetsBar.jsx',
      'src/components/commander/tournaments/TournamentReadiness.jsx',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must guard AbortError`).toMatch(/err\?\.name === 'AbortError'/);
    }
  });
});

describe('R6-3: admin/pin-entry.tsx double-submit guard & safe object error formatting', () => {
  it('extractErrorMessage unwraps structured object errors, plain strings, and fallbacks cleanly', () => {
    expect(extractErrorMessage({ error: { code: 'LOCKED', message: 'Too Many Attempts' } }, 'Fallback'))
      .toBe('Too Many Attempts');
    expect(extractErrorMessage({ error: 'Invalid PIN' }, 'Fallback')).toBe('Invalid PIN');
    expect(extractErrorMessage({ message: 'Session Required' }, 'Fallback')).toBe('Session Required');
    expect(extractErrorMessage({ error: { code: 'UNKNOWN' } }, 'Verification Failed (500)'))
      .toBe('Verification Failed (500)');
    expect(extractErrorMessage(null, 'Fallback')).toBe('Fallback');
  });

  it('blocks double-submit at top of handleSubmit with synchronous ref + state lock and uses extractErrorMessage', () => {
    const src = read('pages/commander/admin/pin-entry.tsx');
    expect(src).toMatch(/async function handleSubmit\([^)]*\)\s*\{\s*e\.preventDefault\(\);\s*if \(loading \|\| loadingRef\.current\) return;/);
    expect(src).toContain('loadingRef.current = true;');
    expect(src).toContain('loadingRef.current = false;');
    expect(src).toContain('extractErrorMessage(j,');
    expect(src).not.toMatch(/setError\(j\.error \|\|/);
  });
});

describe('R6-3: Bundle performance — dynamic supabase, webPushClient & reportExport', () => {
  it('global headers, dashboard.js, login.js, and waitlist/status/[id].js never eagerly import supabase at top level', () => {
    const files = [
      'src/components/commander/shared/ApprovedWorldHubHeader.jsx',
      'src/components/commander/shared/StandaloneGlobalHeader.jsx',
      'pages/commander/dashboard.js',
      'pages/commander/login.js',
      'pages/commander/waitlist/status/[id].js',
    ];
    for (const rel of files) {
      const src = read(rel);
      expect(src, `${rel} must not statically import supabase`).not.toMatch(/^import\s+[^;\n]*from\s+['"][^'"]*lib\/supabase['"]/m);
      expect(src, `${rel} must dynamically import supabase`).toMatch(/import\(['"][^'"]*lib\/supabase['"]\)/);
    }
  });

  it('waitlist/status/[id].js dynamically imports webPushClient on user tap', () => {
    const src = read('pages/commander/waitlist/status/[id].js');
    expect(src).not.toMatch(/^import\s+[^;\n]*webPushClient/m);
    expect(src).toMatch(/import\(['"][^'"]*webPushClient['"]\)/);
  });

  it('click-only reportExport.js consumers load it dynamically on click', () => {
    for (const rel of [
      'pages/commander/reports/index.js',
      'pages/commander/leagues.js',
      'pages/commander/time-clock.js',
      'pages/commander/promotions.js',
      'pages/commander/high-hands.js',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must not statically import reportExport`).not.toMatch(/^import\s+[^;\n]*reportExport/m);
      expect(src, `${rel} must dynamically import reportExport`).toMatch(/import\(['"][^'"]*reportExport['"]\)/);
    }
  });
});

describe('R6-3: React DOM fetchPriority prop casing & async hygiene locks', () => {
  it('uses camelCase fetchPriority="high" and zero lowercase fetchpriority attributes', () => {
    for (const rel of [
      'src/components/commander/shared/ApprovedWorldHubHeader.jsx',
      'src/components/commander/shared/CommanderImageHeader.jsx',
      'pages/commander/dashboard.js',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must not contain lowercase fetchpriority`).not.toMatch(/\bfetchpriority=/);
      expect(src, `${rel} must use camelCase fetchPriority="high"`).toContain('fetchPriority="high"');
    }
  });

  it('DistributionHealthCard uses cache: no-store and AbortController signal on /api/commander/health', () => {
    const src = read('src/components/commander/DistributionHealthCard.jsx');
    expect(src).toMatch(/fetch\('\/api\/commander\/health',\s*\{\s*signal,\s*cache:\s*'no-store'\s*\}\)/);
  });

  it('activity.js removes the dead Promise.resolve(null) stub and cancels in-flight fetches', () => {
    const src = read('pages/commander/activity.js');
    expect(src).not.toContain('Promise.resolve(null)');
    expect(src).toContain('new AbortController()');
  });

  it('aborted loads guard setLoading(false) in finally across hardened staff pages and panels', () => {
    for (const rel of [
      'pages/commander/churn-prediction.js',
      'pages/commander/system-info.js',
      'pages/commander/arena-ledger.js',
      'pages/commander/time-clock.js',
      'pages/commander/tournaments/[id]/settings.js',
      'pages/commander/tournament-controls.js',
      'pages/commander/tournament-leaderboards.js',
      'pages/commander/promotions.js',
      'pages/commander/high-hands.js',
      'src/components/commander/system/SystemHealthOpsPanel.jsx',
      'src/components/commander/tournaments/SeriesPoyPanel.jsx',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must guard setLoading(false) on aborted signal`).toMatch(/finally\s*\{\s*if\s*\([^)]*aborted\)\s*(?:\{\s*)?setLoading\(false\)/);
    }
  });
});
