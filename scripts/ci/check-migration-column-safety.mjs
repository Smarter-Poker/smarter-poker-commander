#!/usr/bin/env node
/**
 * Expand-and-Contract Migration Column-Safety Gate (2026-12-02)
 *
 * Scans SQL migrations for destructive column DDL:
 *   - ALTER TABLE <tbl> DROP COLUMN <col>
 *   - ALTER TABLE <tbl> RENAME COLUMN <old> TO <new>
 *   - ALTER TABLE <tbl> ALTER COLUMN <col> TYPE varchar(N) / character varying(N)
 *
 * Fails if any active code file under `pages/` or `src/` still references
 * `<tbl>.<col>` (via `.from('<tbl>')` chains or schema exports), unless the
 * migration explicitly documents `-- column-drop-verified-unused: <tbl>.<col>`.
 *
 * Usage:
 *   node scripts/ci/check-migration-column-safety.mjs [--file path/to.sql]
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');

function walkSource(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.next') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkSource(full, out);
    else if (/\.(js|jsx|ts|tsx|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const WIDENING_TYPES = new Set([
  'text',
  'bigint',
  'int8',
  'double precision',
  'float8',
  'timestamptz',
  'timestamp with time zone',
  'jsonb',
  'numeric',
  'decimal',
]);

function normalizeTypeSpec(raw) {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\bUSING\b[\s\S]*$/i, '')
    .replace(/\bCOLLATE\b[\s\S]*$/i, '')
    .trim()
    .toLowerCase();
}

export function isNarrowingType(typeSpec) {
  const norm = normalizeTypeSpec(typeSpec);
  if (!norm) return false;
  return !WIDENING_TYPES.has(norm);
}

export function extractDestructiveColumnOps(sql) {
  const ops = [];
  const verifiedUnused = new Set();
  for (const m of sql.matchAll(/--\s*column-drop-verified-unused:\s*([a-zA-Z0-9_]+)\.([a-zA-Z0-9_]+)/gi)) {
    verifiedUnused.add(`${m[1].toLowerCase()}.${m[2].toLowerCase()}`);
  }
  const cleanSql = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

  // Parse per-ALTER TABLE statement so multi-clause statements
  // (e.g. `ALTER TABLE t DROP COLUMN a, DROP COLUMN b;`) and narrowing
  // `ALTER COLUMN col [SET DATA] TYPE numeric(10, 2)` are all caught.
  const alterRe = /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(?:public\.)?"?([a-zA-Z0-9_]+)"?\s+([^;]+);/gi;
  for (const m of cleanSql.matchAll(alterRe)) {
    const table = m[1].toLowerCase();
    const clause = m[2];

    for (const dm of clause.matchAll(/\bDROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?"?([a-zA-Z0-9_]+)"?/gi)) {
      const col = dm[1].toLowerCase();
      if (!verifiedUnused.has(`${table}.${col}`)) {
        ops.push({ kind: 'DROP COLUMN', table, column: col });
      }
    }

    for (const rm of clause.matchAll(/\bRENAME\s+COLUMN\s+"?([a-zA-Z0-9_]+)"?\s+TO\s+"?([a-zA-Z0-9_]+)"?/gi)) {
      const col = rm[1].toLowerCase();
      if (!verifiedUnused.has(`${table}.${col}`)) {
        ops.push({ kind: 'RENAME COLUMN', table, column: col, to: rm[2].toLowerCase() });
      }
    }

    for (const tm of clause.matchAll(/\bALTER\s+(?:COLUMN\s+)?"?([a-zA-Z0-9_]+)"?\s+(?:SET\s+DATA\s+)?TYPE\s+((?:[^,(]|\([^)]*\))+?)(?=(?:,|\s*$))/gi)) {
      const col = tm[1].toLowerCase();
      const targetType = normalizeTypeSpec(tm[2]);
      if (isNarrowingType(targetType) && !verifiedUnused.has(`${table}.${col}`)) {
        ops.push({ kind: 'NARROW COLUMN TYPE', table, column: col, toType: targetType });
      }
    }
  }

  return ops;
}

export function collectActiveTableColumnRefs(sourceFiles) {
  const refs = new Map(); // table -> Map(col -> Set(relFile))
  for (const { rel, content } of sourceFiles) {
    const src = content.replace(/(^|[^:'"`])\/\/.*$/gm, '$1').replace(/\/\*[\s\S]*?\*\//g, '');
    const hits = [...src.matchAll(/\.from\(\s*['"]([a-zA-Z0-9_]+)['"]\s*\)/g)];
    for (let i = 0; i < hits.length; i += 1) {
      const tbl = hits[i][1].toLowerCase();
      const fromEnd = hits[i].index + hits[i][0].length;
      const nextIdx = i + 1 < hits.length ? hits[i + 1].index : src.length;
      const chain = src.slice(fromEnd, Math.min(nextIdx, fromEnd + 1000));
      if (!refs.has(tbl)) refs.set(tbl, new Map());
      const colMap = refs.get(tbl);
      const record = (c) => {
        const k = c.toLowerCase();
        if (!colMap.has(k)) colMap.set(k, new Set());
        colMap.get(k).add(rel);
      };
      for (const sm of chain.matchAll(/\.select\(\s*['"`]([^'"`]+)['"`]/g)) {
        for (const token of sm[1].split(/[,\s()]+/)) {
          const clean = token.includes(':') ? token.split(':').pop() : token;
          if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clean)) record(clean);
        }
      }
      for (const fm of chain.matchAll(/\.(?:eq|neq|gt|gte|lt|lte|in|is|ilike|like|order)\(\s*['"]([a-zA-Z0-9_]+)['"]/g)) {
        record(fm[1]);
      }
      for (const km of chain.matchAll(/\.(?:insert|update|upsert)\(\s*\{([\s\S]{0,600}?)\}/g)) {
        for (const k of km[1].matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*:/g)) record(k[1]);
      }
    }
  }
  return refs;
}

// Historical already-committed Tier-3 migrations reviewed prior to the
// narrowing-type gate (never edit historical SQL files). Every NEW migration
// is strictly blocked on DROP COLUMN, RENAME COLUMN, and narrowing TYPE.
const HISTORICAL_REVIEWED_OPS = new Set([
  '20260729_shift_handoffs_venue_id_type.sql:commander_shift_handoffs.venue_id',
]);

export function checkMigrationSqlSafety({ migrations, sourceFiles }) {
  const refs = collectActiveTableColumnRefs(sourceFiles);
  const violations = [];
  for (const { name, sql } of migrations) {
    for (const op of extractDestructiveColumnOps(sql)) {
      if (HISTORICAL_REVIEWED_OPS.has(`${name}:${op.table}.${op.column}`)) continue;
      const colFiles = refs.get(op.table)?.get(op.column);
      if (colFiles && colFiles.size > 0) {
        violations.push({
          migration: name,
          ...op,
          referencedBy: [...colFiles].sort(),
        });
      }
    }
  }
  return violations;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const fileFlagIdx = process.argv.indexOf('--file');
  const migrationsDir = join(ROOT, 'supabase', 'migrations');
  const migrations = [];
  if (fileFlagIdx !== -1 && process.argv[fileFlagIdx + 1]) {
    const p = process.argv[fileFlagIdx + 1];
    migrations.push({ name: p, sql: readFileSync(p, 'utf8') });
  } else if (existsSync(migrationsDir)) {
    for (const f of readdirSync(migrationsDir).sort()) {
      if (f.endsWith('.sql')) {
        migrations.push({ name: f, sql: readFileSync(join(migrationsDir, f), 'utf8') });
      }
    }
  }

  const sourceFiles = [...walkSource(join(ROOT, 'pages')), ...walkSource(join(ROOT, 'src'))].map((f) => ({
    rel: relative(ROOT, f),
    content: readFileSync(f, 'utf8'),
  }));

  const violations = checkMigrationSqlSafety({ migrations, sourceFiles });
  if (violations.length > 0) {
    console.error('[migration-column-safety] FAILED — destructive column DDL breaks active routes:');
    for (const v of violations) {
      console.error(`  - ${v.migration}: ${v.kind} ${v.table}.${v.column} still referenced by: ${v.referencedBy.join(', ')}`);
    }
    process.exit(1);
  }
  console.log(`[migration-column-safety] PASSED (${migrations.length} migration(s) scanned against ${sourceFiles.length} source files).`);
}
