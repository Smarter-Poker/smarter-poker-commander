/**
 * PERMANENT REGRESSION LAW (2026-12-13):
 * Never chain .catch() or .finally() directly on a Supabase Postgrest query builder.
 *
 * Incident: commit 53f9cc6dc chained `.maybeSingle().catch(() => ({ data: null, error: null }))`
 * in `pages/api/staff/verify-pin.js`. Real `@supabase/postgrest-js` builders
 * (`PostgrestFilterBuilder` / `PostgrestTransformBuilder`) are PromiseLike objects
 * that implement ONLY `.then()` (no `.catch()`, no `.finally()`). Every valid Staff
 * PIN verification across all 15 PIN-protected screens in Commander threw a runtime
 * `TypeError: ...maybeSingle().catch is not a function` -> HTTP 500 Internal Server Error.
 *
 * Always use `.then(onFulfilled, onRejected)`, `Promise.resolve(query).catch(...)`,
 * or `try { await query; } catch { ... }`.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createMemoryDb } from './helpers/memoryDb';

const ROOT = join(__dirname, '..', '..');
const SCAN_DIRS = ['pages', 'src', 'vendor/commander-shared/src', 'scripts'];

const POSTGREST_BUILDER_METHOD_RE = /^(from|rpc|select|insert|update|upsert|delete|single|maybeSingle|csv|geojson|explain|eq|neq|gt|gte|lt|lte|like|ilike|is|in|contains|containedBy|rangeGt|rangeGte|rangeLt|rangeLte|rangeAdjacent|overlaps|textSearch|match|not|or|filter|order|limit|range|abortSignal|returns|throwOnError)$/;

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.next' || ent.name === '.git') continue;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out);
    else if (/\.(js|jsx|mjs|cjs|ts|tsx)$/.test(ent.name)) out.push(full);
  }
  return out;
}

describe('no direct .catch() or .finally() on Supabase Postgrest query builders', () => {
  it('finds zero direct .catch() or .finally() chains after Postgrest query methods across pages, src, vendor, and scripts', () => {
    const violations = [];
    for (const dir of SCAN_DIRS) {
      for (const file of walk(join(ROOT, dir))) {
        const lines = readFileSync(file, 'utf8').split('\n');
        for (let i = 0; i < lines.length; i += 1) {
          const mCall = lines[i].match(/\.(catch|finally)\s*\(/);
          if (!mCall) continue;
          const trimmedLine = lines[i].trim();
          if (trimmedLine.startsWith('//') || trimmedLine.startsWith('*')) continue;

          const chunk = lines.slice(Math.max(0, i - 30), i + 1).join('\n');
          const idx = chunk.lastIndexOf(mCall[0]);
          const before = chunk.slice(0, idx).trimEnd();
          if (!before.endsWith(')')) continue;

          let depth = 0;
          let j = before.length - 1;
          for (; j >= 0; j -= 1) {
            if (before[j] === ')') depth += 1;
            else if (before[j] === '(') {
              depth -= 1;
              if (depth === 0) break;
            }
          }
          if (depth !== 0) continue;

          const head = before.slice(Math.max(0, j - 48), j);
          const mMethod = head.match(/\.([A-Za-z0-9_]+)\s*$/);
          if (mMethod && POSTGREST_BUILDER_METHOD_RE.test(mMethod[1])) {
            violations.push(`${relative(ROOT, file)}:${i + 1} (.${mMethod[1]}().${mCall[1]}())`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('memoryDb test harness returns strict PromiseLike objects (no .catch or .finally) from maybeSingle() and rpc()', async () => {
    const db = createMemoryDb({
      commander_venue_settings: [{ venue_id: 42, security_gate_enabled: false }],
    });
    const maybe = db.client
      .from('commander_venue_settings')
      .select('security_gate_enabled')
      .eq('venue_id', 42)
      .maybeSingle();
    expect(typeof maybe.then).toBe('function');
    expect(maybe.catch).toBeUndefined();
    expect(maybe.finally).toBeUndefined();
    expect((await maybe).data).toEqual({ venue_id: 42, security_gate_enabled: false });

    const rpcRes = db.client.rpc('fn_noop', {});
    expect(typeof rpcRes.then).toBe('function');
    expect(rpcRes.catch).toBeUndefined();
    expect(rpcRes.finally).toBeUndefined();
    expect(await rpcRes).toEqual({ data: null, error: null });
  });
});
