#!/usr/bin/env node
/**
 * Schema Manifest Freshness Check (2026-12-02)
 *
 * Two modes:
 *   1. Against a live `supabase gen types typescript` dump:
 *        node scripts/ci/check-schema-manifest-freshness.mjs /path/to/public-schema.ts
 *      Fails if any table/column in `commander-schema-manifest.json` was dropped
 *      or renamed in live PostgreSQL, or if any referenced table is missing.
 *
 *   2. Offline/CI mode (no arguments):
 *      Verifies `commander-schema-manifest.json` is well-formed, every core table
 *      and RPC is present, and any column explicitly dropped by a Commander SQL
 *      migration under `supabase/migrations/` is no longer stale in the manifest.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const MANIFEST_PATH = join(ROOT, 'scripts', 'ci', 'commander-schema-manifest.json');

function parsePublicTables(schemaTs) {
  const lines = schemaTs.split('\n');
  let inTables = false;
  let currentTable = null;
  let inRow = false;
  const tables = {};
  for (const line of lines) {
    if (/^\s{4}Tables:\s*\{/.test(line)) { inTables = true; continue; }
    if (inTables && /^\s{4}\}/.test(line)) break;
    if (!inTables) continue;
    const tblMatch = line.match(/^\s{6}([a-zA-Z0-9_]+):\s*\{/);
    if (tblMatch) { currentTable = tblMatch[1]; tables[currentTable] = {}; inRow = false; continue; }
    if (currentTable && /^\s{8}Row:\s*\{/.test(line)) { inRow = true; continue; }
    if (inRow && /^\s{8}\}/.test(line)) { inRow = false; continue; }
    if (inRow && currentTable) {
      const colMatch = line.match(/^\s{10}([a-zA-Z0-9_]+):\s*(.+)$/);
      if (colMatch) tables[currentTable][colMatch[1]] = colMatch[2].trim();
    }
  }
  return tables;
}

export function checkFreshness({ manifest, liveSchemaTs = null, migrationsDir = null }) {
  const issues = [];
  if (!manifest || !manifest.tables || Object.keys(manifest.tables).length < 50) {
    issues.push('Manifest is empty or missing tables');
    return issues;
  }
  if (manifest.tableCount !== Object.keys(manifest.tables).length) {
    issues.push('STALE MANIFEST: tableCount does not match the number of tables');
  }
  if (!manifest.rpcs || Object.keys(manifest.rpcs).length < 30) {
    issues.push('Manifest is missing verified RPC definitions');
  } else if (manifest.rpcCount !== Object.keys(manifest.rpcs).length) {
    issues.push('STALE MANIFEST: rpcCount does not match the number of RPCs');
  }

  if (liveSchemaTs) {
    const liveTables = parsePublicTables(liveSchemaTs);
    for (const [tbl, cols] of Object.entries(manifest.tables)) {
      if (!liveTables[tbl]) {
        issues.push(`DRIFT: table ${tbl} in manifest no longer exists in live PostgreSQL`);
        continue;
      }
      for (const col of Object.keys(cols)) {
        if (!liveTables[tbl][col]) {
          issues.push(`DRIFT: column ${tbl}.${col} in manifest no longer exists in live PostgreSQL`);
        }
      }
    }
  }

  if (migrationsDir && existsSync(migrationsDir)) {
    // A function the server role may not call. Listed as an RPC it fails the
    // production build (check-production-rpcs.mjs), after the merge (2026-12-18).
    const locked = new Map();
    for (const file of readdirSync(migrationsDir).sort()) {
      if (!file.endsWith('.sql')) continue;
      const sql = readFileSync(join(migrationsDir, file), 'utf8').replace(/--[^\n]*/g, '');
      for (const m of sql.matchAll(/\b(REVOKE\s+ALL|GRANT\s+EXECUTE)\s+ON\s+FUNCTION\s+([^;]+?)\s+(?:FROM|TO)\s+([^;]+);/gi)) {
        if (!/\bservice_role\b/i.test(m[3])) continue;
        for (const fn of m[2].matchAll(/(?:public\.)?"?([a-z_][a-z0-9_]*)"?\s*\(/gi)) {
          if (/^GRANT/i.test(m[1])) locked.delete(fn[1]); else locked.set(fn[1], file);
        }
      }
      const dropRe = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.)?"?([a-zA-Z0-9_]+)"?\s+DROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?"?([a-zA-Z0-9_]+)"?/gi;
      for (const m of sql.matchAll(dropRe)) {
        const tbl = m[1].toLowerCase();
        const col = m[2].toLowerCase();
        if (manifest.tables[tbl] && manifest.tables[tbl][col]) {
          issues.push(`STALE MANIFEST: ${file} dropped ${tbl}.${col} but it still appears in commander-schema-manifest.json`);
        }
      }
    }
    for (const [fn, file] of locked) {
      if (manifest.rpcs?.[fn]) issues.push(`NOT CALLABLE: ${file} keeps ${fn} from service_role, so it cannot be listed as an RPC`);
    }
  }

  return issues;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  const livePath = process.argv[2];
  const liveSchemaTs = livePath ? readFileSync(livePath, 'utf8') : null;
  const issues = checkFreshness({
    manifest,
    liveSchemaTs,
    migrationsDir: join(ROOT, 'supabase', 'migrations'),
  });
  if (issues.length > 0) {
    console.error('[schema-freshness] FAILED:\n' + issues.map((i) => '  - ' + i).join('\n'));
    process.exit(1);
  }
  console.log(`[schema-freshness] PASSED (${Object.keys(manifest.tables).length} tables, ${Object.keys(manifest.rpcs || {}).length} RPCs).`);
}
