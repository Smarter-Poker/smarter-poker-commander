#!/usr/bin/env node
/**
 * Scan `pages/api/**` and `src/lib/**` for swallowed Supabase query errors:
 *   1. Single-await destructurings like `const { data } = await supabase.from(...)`
 *      or pre-built query variable awaits like `const q = supabase.from(...); const { data } = await q.overlaps(...).limit(1)`
 *      that do NOT extract `error` (or `err`).
 *   2. `Promise.all([...])` destructurings like `const [{ data: a }, { data: b }] = await Promise.all([...])`
 *      where a destructured element for a Supabase query omits `error`.
 *   3. Unassigned fire-and-forget `await <supabase>.rpc(...)` (or `void <supabase>.rpc(...)`)
 *      calls where `{ error }` is neither captured nor returned.
 *
 * Used by `tests/unit/noSwallowedSupabaseError.law.test.js` to enforce a strict
 * ratchet (`scripts/ci/swallowed-supabase-error-ratchet.json`): historical debt
 * may only shrink, NEVER grow, and zero swallowed errors are permitted in the
 * critical auth/settings/probe paths and `src/lib/**`.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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

/**
 * Strip JS comments while preserving exact line count so reported line numbers
 * always match the original source file.
 */
function stripCommentsPreserveLines(src) {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += '\n';
      } else {
        out += ' ';
      }
      i += 1;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        out += '  ';
        i += 2;
      } else {
        out += ch === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i += 1;
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i += 1;
      continue;
    }
    if (inTemplate) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '`') inTemplate = false;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      out += '  ';
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      out += '  ';
      i += 2;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === '`') inTemplate = true;

    out += ch;
    i += 1;
  }
  return out;
}

export function scanSwallowedSupabaseErrorsInSource(src) {
  const rawLines = String(src || '').split('\n');
  const codeLines = stripCommentsPreserveLines(String(src || '')).split('\n');
  const hits = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    const codeLine = codeLines[i] || '';

    // Pattern 1: single-await `const { data ... } = await ...from/rpc(...)` without `error`,
    // including pre-built query variables declared up to 6 lines earlier (`const q = sb.from(...); const { data } = await q.limit(1)`).
    if (/(?:const|let)\s*\{\s*(?:data|count)(?:\s*:\s*\w+)?(?:\s*,\s*(?:data|count)(?:\s*:\s*\w+)?)?\s*\}\s*=\s*await\b/.test(codeLine)) {
      const ctx = codeLines.slice(i, i + 6).join(' ');
      const backCtx = codeLines.slice(Math.max(0, i - 6), i + 1).join(' ');
      const awaitTail = codeLines.slice(i, i + 3).join(' ');
      const isDirectQuery = /\.from\(|\.rpc\(/.test(ctx);
      const isPrebuiltQuery =
        /\.from\(|\.rpc\(/.test(backCtx) &&
        /\.(?:overlaps|limit|maybeSingle|single)\(/.test(awaitTail);
      if ((isDirectQuery || isPrebuiltQuery) && !/\berror\b/.test(codeLine)) {
        hits.push({ line: i + 1, kind: 'single', snippet: line.trim().slice(0, 90) });
      }
    }

    // Pattern 2: `Promise.all` tuple destructuring `const [{ data: x }, ...]` without `error`
    if (/(?:const|let)\s*\[[^\]]*\{\s*data\b/.test(codeLine) && /Promise\.all\b/.test(codeLines.slice(i, i + 3).join(' '))) {
      const ctx = codeLines.slice(i, i + 20).join(' ');
      if (/\.from\(|\.rpc\(/.test(ctx)) {
        for (const elem of codeLine.matchAll(/\{([^}]+)\}/g)) {
          if (/\bdata\b/.test(elem[1]) && !/\berror\b/.test(elem[1])) {
            hits.push({ line: i + 1, kind: 'promise_all', snippet: elem[0].trim() });
          }
        }
      }
    }

    // Pattern 3: unassigned fire-and-forget `await <supabase>.rpc(...)` or `void <supabase>.rpc(...)`
    // where the returned `{ error }` is completely discarded.
    const bareRpcStart = codeLine.match(/(?:^|[;{}:]|\bif\s*\([^)]*\)|\belse)\s*((?:void\s+)?await|void)\b(.*)$/);
    if (bareRpcStart) {
      const tail = [bareRpcStart[2] || '', ...codeLines.slice(i + 1, i + 4)].join(' ');
      const stmt = tail.split(';')[0];
      if (/^\s*[A-Za-z_$][\w$.()]*(?:\s*\.\s*rpc\s*\()/.test(stmt)) {
        hits.push({ line: i + 1, kind: 'unassigned_rpc', snippet: line.trim().slice(0, 90) });
      }
    }
  }

  return hits;
}

export function scanSwallowedSupabaseErrors(rootDir = ROOT) {
  const scanDirs = [join(rootDir, 'pages', 'api'), join(rootDir, 'src', 'lib')];
  const files = scanDirs
    .filter((d) => existsSync(d))
    .flatMap((d) => walkApiFiles(d))
    .sort();
  const byFile = {};
  let total = 0;

  for (const file of files) {
    const rel = relative(rootDir, file);
    const hits = scanSwallowedSupabaseErrorsInSource(readFileSync(file, 'utf8'));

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
