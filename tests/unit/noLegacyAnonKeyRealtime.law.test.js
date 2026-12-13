/**
 * LAW TEST — No Raw Disabled Legacy `NEXT_PUBLIC_SUPABASE_ANON_KEY` or Direct
 * `@supabase/supabase-js` `createClient(` Bypassing `resolveAnonKey()`
 *
 * Root cause (Round 7 P0-2): Legacy JWT API keys (`anon`, `service_role`) were
 * disabled on project `kuklfnapbkmacvwxktbh` on 2026-08-16. Any browser page or
 * API route passing raw `process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY` directly to
 * `createClient(...)` instead of using `src/lib/supabase` or `resolveAnonKey()`
 * fails with `{"message":"Legacy API keys are disabled"}` — killing Supabase
 * Realtime subscriptions and player Bearer-token verification in production.
 *
 * Ratchet:
 *  - `pages/commander/**` & `src/components/commander/**`: ZERO direct
 *    `NEXT_PUBLIC_SUPABASE_ANON_KEY` or `@supabase/supabase-js` `createClient(`
 *    except the 2 files currently owned by peer PR #554.
 *  - `pages/api/**`: ZERO raw (unwrapped) `NEXT_PUBLIC_SUPABASE_ANON_KEY`
 *    anywhere — every occurrence MUST pass through `resolveAnonKey(...)`.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..', '..');

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

// Strictly shrinking ratchet: ONLY the 2 files currently held by peer PR #554.
const PEER_PR_554_RATCHET = new Set([
  'pages/commander/player/[tableNumber].js',
  'pages/commander/tablet/[tableNumber].js',
]);

function scanClientFile(source) {
  const cleaned = stripComments(source);
  const findings = [];
  if (/\bNEXT_PUBLIC_SUPABASE_ANON_KEY\b/.test(cleaned)) {
    findings.push('direct NEXT_PUBLIC_SUPABASE_ANON_KEY');
  }
  if (/from\s+['"]@supabase\/supabase-js['"]/.test(cleaned) || /require\(\s*['"]@supabase\/supabase-js['"]\s*\)/.test(cleaned)) {
    findings.push('direct @supabase/supabase-js import');
  }
  if (/\bcreateClient\s*\(/.test(cleaned)) {
    findings.push('direct createClient(...) call');
  }
  return findings;
}

function scanApiFileForRawAnonKey(source) {
  const cleaned = stripComments(source);
  const findings = [];
  // Strip properly wrapped resolveAnonKey(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) calls,
  // then fail if any remaining NEXT_PUBLIC_SUPABASE_ANON_KEY reference exists.
  const withoutWrapped = cleaned.replace(
    /\bresolveAnonKey\s*\(\s*process\.env\.NEXT_PUBLIC_SUPABASE_ANON_KEY\s*\)/g,
    '__RESOLVED_ANON_KEY__'
  );
  if (/\bNEXT_PUBLIC_SUPABASE_ANON_KEY\b/.test(withoutWrapped)) {
    findings.push('raw unwrapped NEXT_PUBLIC_SUPABASE_ANON_KEY');
  }
  if (withoutWrapped.includes('__RESOLVED_ANON_KEY__') && !/\bimport\s*\{[^}]*\bresolveAnonKey\b[^}]*\}\s*from\s*['"][^'"]*supabaseKeys(?:\.js)?['"]/.test(cleaned)) {
    findings.push('resolveAnonKey used without importing from supabaseKeys');
  }
  // If an API route imports @supabase/supabase-js directly, it must never pass an anon key.
  if (
    /from\s+['"]@supabase\/supabase-js['"]/.test(cleaned)
    && !/\brequireServiceRoleKey\s*\(/.test(cleaned)
  ) {
    findings.push('@supabase/supabase-js import without requireServiceRoleKey');
  }
  return findings;
}

describe('Law: no raw legacy NEXT_PUBLIC_SUPABASE_ANON_KEY or direct @supabase/supabase-js createClient', () => {
  it('self-test: detects raw anon key and direct client creation while allowing resolveAnonKey()', () => {
    expect(scanClientFile("import { createClient } from '@supabase/supabase-js'; createClient(u, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);"))
      .toEqual([
        'direct NEXT_PUBLIC_SUPABASE_ANON_KEY',
        'direct @supabase/supabase-js import',
        'direct createClient(...) call',
      ]);
    expect(scanClientFile("import('../../src/lib/supabase').then(m => m.supabase.channel('x'));")).toEqual([]);

    expect(scanApiFileForRawAnonKey('const sb = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);'))
      .toEqual(['raw unwrapped NEXT_PUBLIC_SUPABASE_ANON_KEY']);
    expect(
      scanApiFileForRawAnonKey(
        "import { resolveAnonKey } from '../../../src/lib/supabaseKeys';\n"
        + 'const sb = createClient(url, resolveAnonKey(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY).key);'
      )
    ).toEqual([]);
  });

  it('zero pages/commander/** or src/components/commander/** files outside the 2 peer PR #554 ratchet files use NEXT_PUBLIC_SUPABASE_ANON_KEY or createClient(', () => {
    const clientFiles = [
      ...walkFiles(join(ROOT, 'pages', 'commander')),
      ...walkFiles(join(ROOT, 'src', 'components', 'commander')),
    ];
    expect(clientFiles.length).toBeGreaterThan(100);

    const violations = [];
    for (const fullPath of clientFiles) {
      const rel = relative(ROOT, fullPath).replace(/\\/g, '/');
      if (PEER_PR_554_RATCHET.has(rel)) continue;
      const findings = scanClientFile(readFileSync(fullPath, 'utf8'));
      if (findings.length > 0) {
        violations.push(`${rel}: ${findings.join(', ')}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('zero pages/api/** files pass raw unwrapped NEXT_PUBLIC_SUPABASE_ANON_KEY to createClient(', () => {
    const apiFiles = walkFiles(join(ROOT, 'pages', 'api'));
    expect(apiFiles.length).toBeGreaterThan(250);

    const violations = [];
    for (const fullPath of apiFiles) {
      const rel = relative(ROOT, fullPath).replace(/\\/g, '/');
      const findings = scanApiFileForRawAnonKey(readFileSync(fullPath, 'utf8'));
      if (findings.length > 0) {
        violations.push(`${rel}: ${findings.join(', ')}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('print-station.js and displays/pair.js lazy-load src/lib/supabase instead of static imports', () => {
    const printStation = readFileSync(join(ROOT, 'pages/commander/print-station.js'), 'utf8');
    expect(printStation).not.toContain("@supabase/supabase-js");
    expect(printStation).not.toContain('NEXT_PUBLIC_SUPABASE_ANON_KEY');
    expect(printStation).toMatch(/import\(['"]\.\.\/\.\.\/src\/lib\/supabase['"]\)/);

    const pairPage = readFileSync(join(ROOT, 'pages/commander/displays/pair.js'), 'utf8');
    expect(pairPage).not.toMatch(/^import\s+\{?\s*supabase\b.*from\s+['"].*lib\/supabase['"]/m);
    expect(pairPage).not.toMatch(/^import\s+.*from\s+['"].*useDisplayHeartbeat['"]/m);
    expect(pairPage).toMatch(/import\(['"]\.\.\/\.\.\/\.\.\/src\/lib\/supabase['"]\)/);
  });
});
