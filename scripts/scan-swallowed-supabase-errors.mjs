#!/usr/bin/env node
/**
 * Scan `pages/api/**` for swallowed Supabase query errors:
 *   1. Single-await destructurings like `const { data } = await supabase.from(...)`
 *      that do NOT extract `error` (or `err`).
 *   2. `Promise.all([...])` destructurings like `const [{ data: a }, { data: b }] = await Promise.all([...])`
 *      where a destructured element for a Supabase query omits `error`.
 *
 * Used by `tests/unit/noSwallowedSupabaseError.law.test.js` to enforce a strict
 * ratchet (`scripts/ci/swallowed-supabase-error-ratchet.json`): historical debt
 * may only shrink, NEVER grow, and zero swallowed errors are permitted in the
 * critical auth/settings/probe paths.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

function walkApiFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkApiFiles(full, out);
    else if (/\.(js|jsx|ts|tsx|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

export function scanSwallowedSupabaseErrors(rootDir = ROOT) {
  const apiDir = join(rootDir, 'pages', 'api');
  const files = walkApiFiles(apiDir).sort();
  const byFile = {};
  let total = 0;

  for (const file of files) {
    const rel = relative(rootDir, file);
    const lines = readFileSync(file, 'utf8').split('\n');
    const hits = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];

      // Pattern 1: single-await `const { data ... } = await ...from/rpc(...)` without `error`
      if (/(?:const|let)\s*\{\s*(?:data|count)(?:\s*:\s*\w+)?(?:\s*,\s*(?:data|count)(?:\s*:\s*\w+)?)?\s*\}\s*=\s*await\b/.test(line)) {
        const ctx = lines.slice(i, i + 6).join(' ');
        if ((/\.from\(|\.rpc\(/.test(ctx)) && !/\berror\b/.test(line)) {
          hits.push({ line: i + 1, kind: 'single', snippet: line.trim().slice(0, 90) });
        }
      }

      // Pattern 2: `Promise.all` tuple destructuring `const [{ data: x }, ...]` without `error`
      if (/(?:const|let)\s*\[[^\]]*\{\s*data\b/.test(line) && /Promise\.all\b/.test(lines.slice(i, i + 3).join(' '))) {
        const ctx = lines.slice(i, i + 20).join(' ');
        if (/\.from\(|\.rpc\(/.test(ctx)) {
          for (const elem of line.matchAll(/\{([^}]+)\}/g)) {
            if (/\bdata\b/.test(elem[1]) && !/\berror\b/.test(elem[1])) {
              hits.push({ line: i + 1, kind: 'promise_all', snippet: elem[0].trim() });
            }
          }
        }
      }
    }

    if (hits.length > 0) {
      byFile[rel] = hits;
      total += hits.length;
    }
  }

  return { total, byFile };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const result = scanSwallowedSupabaseErrors(ROOT);
  if (process.argv.includes('--write-ratchet')) {
    const counts = {};
    for (const [f, hits] of Object.entries(result.byFile).sort()) {
      counts[f] = hits.length;
    }
    const ratchet = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString().slice(0, 10),
      totalMax: result.total,
      zeroTolerancePaths: [
        'pages/api/settings.js',
        'pages/api/system-info.js',
        'pages/api/staff-session/verify.js',
        'pages/api/staff-session/renew.js',
        'pages/api/internal/login-bridge-probe.js',
        'pages/api/check-subscription.js',
        'pages/api/admin/pin-verify.js',
        'pages/api/admin/pin-setup.js',
      ],
      baselineByFile: counts,
    };
    const outPath = join(ROOT, 'scripts/ci/swallowed-supabase-error-ratchet.json');
    writeFileSync(outPath, JSON.stringify(ratchet, null, 2) + '\n', 'utf8');
    console.log(`Wrote ratchet (${result.total} findings across ${Object.keys(counts).length} files) to ${outPath}`);
  } else {
    console.log(JSON.stringify({ total: result.total, files: Object.keys(result.byFile).length }, null, 2));
  }
}
