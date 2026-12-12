/**
 * LAW (2026-12-11, security wave 2): no server code anywhere in this
 * repository falls back from the server key to the public anon key.
 *
 * w2c-no-anon-fallback.law.test.js scans pages/api and src/lib (where the
 * 336 routes lived). This law widens the source scan to every server
 * directory (pages, src, lib, app, components, hooks, the vendored
 * commander-shared package, middleware, instrumentation, next.config) and to
 * every spelling: either order, `getEnv('...')` or `env.X`, one line or
 * several. A missing key must fail closed through requireServiceRoleKey
 * (src/lib/commander/serviceRoleKey.js), never downgrade to the anon role.
 *
 * PENDING_UPSTREAM is the vendored copy of five commander-shared modules.
 * They are fixed upstream in Smarter-Poker/commander-shared#135 and come back
 * here through scripts/sync-vendor-from-upstream.sh once it merges (CLAUDE.md
 * 3.5); until then the shims in src/lib refuse before the vendored code can
 * build an anon client (w5c-vendor-anon-fallback-closed.test.js). The list may
 * only shrink: an entry that no longer has the fallback fails this law.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
export const FALLBACK = /SERVICE_ROLE_KEY['"]?\s*\)?\s*\|\|[^;,{}]{0,160}?ANON_KEY|ANON_KEY['"]?\s*\)?\s*\|\|[^;,{}]{0,160}?SERVICE_ROLE_KEY/;
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

const PENDING_UPSTREAM = {
  'vendor/commander-shared/src/lib/commander/audit.js': 'commander-shared#135',
  'vendor/commander-shared/src/lib/commander/auth.js': 'commander-shared#135',
  'vendor/commander-shared/src/lib/commander/tournamentAutoBreak.js': 'commander-shared#135',
  'vendor/commander-shared/src/lib/home-games/rpcBridge.js': 'commander-shared#135',
  'vendor/commander-shared/src/lib/supabaseServerClient.js': 'commander-shared#135',
};

function serverFiles() {
  const listed = execFileSync('git', ['ls-files', '--', 'pages', 'src', 'lib', 'app', 'components', 'hooks',
    'vendor/commander-shared/src', 'middleware.js', 'middleware.ts', 'instrumentation.js', 'next.config.js'],
  { cwd: ROOT, encoding: 'utf8', maxBuffer: 1e8 }).split('\n').filter(Boolean);
  return listed.filter((f) => /\.(m?js|cjs|jsx|ts|tsx)$/.test(f) && !/(^|\/)(__tests__|tests?)\//.test(f) && !/\.test\./.test(f));
}

describe('no server code falls back from the server key to the anon key', () => {
  const files = serverFiles();
  const offenders = files.filter((f) => FALLBACK.test(stripComments(readFileSync(join(ROOT, f), 'utf8'))));

  it('the scan really reads the tree', () => {
    expect(files.length).toBeGreaterThan(500);
  });

  it('no file outside the pending vendored list has the fallback', () => {
    expect(offenders.filter((f) => !(f in PENDING_UPSTREAM))).toEqual([]);
  });

  it('every pending vendored entry still has it (the list only shrinks)', () => {
    for (const f of Object.keys(PENDING_UPSTREAM)) expect(offenders, `${f} is fixed: remove it from PENDING_UPSTREAM`).toContain(f);
  });

  it('the scan recognises every spelling it guards against', () => {
    for (const shape of [
      'const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;',
      "createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY ||\n  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'placeholder-key')",
      "const k = getEnv('SUPABASE_SERVICE_ROLE_KEY') || getEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY');",
      'const k = env.NEXT_PUBLIC_SUPABASE_ANON_KEY || env.SUPABASE_SERVICE_ROLE_KEY;',
      'const k = key || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;',
    ]) expect(FALLBACK.test(shape), shape).toBe(true);
    expect(FALLBACK.test("const key = requireServiceRoleKey('x');")).toBe(false);
    expect(FALLBACK.test('const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;\nconst svc = process.env.SUPABASE_SERVICE_ROLE_KEY;')).toBe(false);
  });
});
