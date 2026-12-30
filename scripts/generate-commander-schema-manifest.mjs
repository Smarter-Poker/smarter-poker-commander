#!/usr/bin/env node
/**
 * Generate `scripts/ci/commander-schema-manifest.json` from a Supabase CLI
 * `supabase gen types typescript --project-id kuklfnapbkmacvwxktbh --schema public`
 * file.
 *
 * Usage:
 *   node scripts/generate-commander-schema-manifest.mjs /path/to/public-schema.ts
 *
 * Emits schemaVersion 2 with BOTH:
 *   - `tables`: every table referenced via `.from('<table>')` across `pages/` and `src/`
 *     (plus core Commander/Venue tables).
 *   - `rpcs`: every PostgreSQL RPC referenced via `.rpc('<fn>')` parsed from the
 *     `Functions:` block of `public-schema.ts`, preserving existing verified RPC
 *     signatures from the prior manifest when regenerating from a tables-only dump.
 *
 * 2026-12-23: the parser only understood `Args:` blocks spread over several
 * lines. For the one-line form (`Args: { p_key: string }`) it read the RETURN
 * columns as parameters, so nobody could run this script and the manifest was
 * edited by hand, which is how it came to list columns production never had.
 * It now reads every form, keeps reviewed RPC entries and tables reached
 * through a constant, and marks computed fields (functions PostgREST shows as
 * columns: they can be read, never written) with `(computed)`. Do not edit the
 * manifest by hand: a column that is not in the live dump is a write that fails.
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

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

export const COMPUTED = ' (computed)';

export function parsePublicTables(schemaTs) {
  const lines = schemaTs.split('\n');
  let inTables = false;
  let inViews = false;
  let currentTable = null;
  let inRow = false;
  let inInsert = false;
  let insertable = null;
  const tables = {};

  for (const line of lines) {
    if (/^\s{4}(Tables|Views):\s*\{/.test(line)) {
      inTables = true;
      inViews = line.includes('Views:');
      currentTable = null;
      continue;
    }
    if (inTables && /^\s{4}\}/.test(line)) {
      inTables = false;
      if (inViews) break;
      continue;
    }
    if (!inTables) continue;

    const tblMatch = line.match(/^\s{6}([a-zA-Z0-9_]+):\s*\{/);
    if (tblMatch) {
      currentTable = tblMatch[1];
      tables[currentTable] = {};
      inRow = false;
      continue;
    }
    if (currentTable && /^\s{8}Row:\s*\{/.test(line)) {
      inRow = true;
      continue;
    }
    if (inRow && /^\s{8}\}/.test(line)) {
      inRow = false;
      continue;
    }
    if (!inViews && currentTable && /^\s{8}Insert:\s*\{/.test(line)) {
      inInsert = true;
      insertable = new Set();
      continue;
    }
    if (inInsert && /^\s{8}\}/.test(line)) {
      inInsert = false;
      for (const col of Object.keys(tables[currentTable])) {
        if (!insertable.has(col)) tables[currentTable][col] += COMPUTED;
      }
      continue;
    }
    if (inInsert) {
      const insertMatch = line.match(/^\s{10}([a-zA-Z0-9_]+)\??:/);
      if (insertMatch) insertable.add(insertMatch[1]);
      continue;
    }
    if (inRow && currentTable) {
      const colMatch = line.match(/^\s{10}([a-zA-Z0-9_]+):\s*(.+)$/);
      if (colMatch) {
        // A view may expose an Insert type but Commander only reads views.
        tables[currentTable][colMatch[1]] = colMatch[2].trim().replace(/^NonNullable<Json>/, 'Json') + (inViews ? COMPUTED : '');
      }
    }
  }
  return tables;
}

/**
 * Parse `Functions:` block from Supabase `gen types typescript` output.
 * Supports single-overload `{ Args: { ... }; Returns: ... }` and multi-overload
 * arrays `[ { Args: ... }, { Args: ... } ]`, unioning all allowed arg names.
 */
export function parsePublicFunctions(schemaTs) {
  const lines = schemaTs.split('\n');
  let inFunctions = false;
  let currentFn = null;
  let inArgs = false;
  const rpcs = {};

  for (const line of lines) {
    if (/^\s{4}Functions:\s*\{/.test(line)) {
      inFunctions = true;
      continue;
    }
    if (inFunctions && /^\s{4}\}/.test(line)) break;
    if (!inFunctions) continue;

    // `name: { Args: { p_key: string }; Returns: Json }` on one line
    const wholeFn = line.match(/^\s{6}([a-zA-Z0-9_]+):\s*\{\s*Args:\s*(.+?);\s*Returns:.*\}\s*$/);
    if (wholeFn) {
      rpcs[wholeFn[1]] = new Set([...wholeFn[2].matchAll(/([a-zA-Z0-9_]+)\??:/g)].map((arg) => arg[1]));
      currentFn = null;
      continue;
    }

    const fnMatch = line.match(/^\s{6}([a-zA-Z0-9_]+):\s*[\[{]/);
    if (fnMatch) {
      currentFn = fnMatch[1];
      if (!rpcs[currentFn]) rpcs[currentFn] = new Set();
      inArgs = false;
      continue;
    }
    if (!currentFn) continue;

    if (/^\s{6}[\]}],?$/.test(line)) {
      currentFn = null;
      inArgs = false;
      continue;
    }

    if (/^\s+Args:\s*Record<PropertyKey,\s*never>/.test(line) || /^\s+Args:\s*\{\s*\}/.test(line)) {
      inArgs = false;
      continue;
    }

    const inlineArgs = line.match(/^\s+Args:\s*\{(.*)\}\s*$/);
    if (inlineArgs) {
      for (const arg of inlineArgs[1].split(';')) {
        const name = arg.match(/^\s*([a-zA-Z0-9_]+)\??:/);
        if (name) rpcs[currentFn].add(name[1]);
      }
      inArgs = false;
      continue;
    }

    if (/^\s+Args:\s*\{/.test(line)) {
      inArgs = true;
      continue;
    }

    if (inArgs) {
      if (/^\s+\}/.test(line)) {
        inArgs = false;
        continue;
      }
      const argMatch = line.match(/^\s+([a-zA-Z0-9_]+)\??:\s*(.+)$/);
      if (argMatch) {
        rpcs[currentFn].add(argMatch[1]);
      }
    }
  }

  const normalized = {};
  for (const fnName of Object.keys(rpcs).sort()) {
    normalized[fnName] = { params: [...rpcs[fnName]].sort() };
  }
  return normalized;
}

export function collectReferencedTables(rootDir = ROOT) {
  const referenced = new Set([
    'poker_venues',
    'commander_venue_settings',
    'commander_staff',
    'commander_tables',
    'commander_waitlist',
    'commander_games',
    'commander_members',
    'commander_tournaments',
    'commander_subscriptions',
    'commander_table_sessions',
    'commander_tournament_entries',
    'commander_dealers',
    'commander_dealer_rotations',
    'commander_notifications',
    'commander_cash_transactions',
    'commander_player_sessions',
    'commander_seats',
    'commander_table_seats',
    'commander_promotions',
    'commander_print_jobs',
    'commander_table_displays',
    'commander_system_log',
  ]);

  const files = ['pages', 'src', 'vendor/commander-shared/src'].flatMap((dir) => walkSource(join(rootDir, dir)));
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\.from\(\s*['"]([a-zA-Z0-9_]+)['"]\s*\)/g)) {
      const before = src.slice(Math.max(0, m.index - 20), m.index);
      if (!/storage\s*$/.test(before)) {
        referenced.add(m[1]);
      }
    }
  }
  return referenced;
}

export function collectReferencedRpcs(rootDir = ROOT) {
  const referenced = new Set();
  const files = [...walkSource(join(rootDir, 'pages')), ...walkSource(join(rootDir, 'src'))];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\.rpc\(\s*['"]([a-zA-Z0-9_]+)['"]/g)) {
      referenced.add(m[1]);
    }
  }
  return referenced;
}

export function parseServiceRoleMigrationRpcs(migrationsDir = join(ROOT, 'supabase', 'migrations')) {
  if (!migrationsDir || !existsSync(migrationsDir)) return {};
  const found = {};
  for (const file of readdirSync(migrationsDir).sort()) {
    if (!file.endsWith('.sql')) continue;
    const sql = readFileSync(join(migrationsDir, file), 'utf8').replace(/--[^\n]*/g, '');
    if (!/\bGRANT\s+EXECUTE\s+ON\s+FUNCTION\b[\s\S]*?\bservice_role\b/i.test(sql)) continue;
    const granted = new Set();
    for (const gm of sql.matchAll(/\bGRANT\s+EXECUTE\s+ON\s+FUNCTION\s+([^;]+?)\s+TO\s+([^;]+);/gi)) {
      if (!/\bservice_role\b/i.test(gm[2])) continue;
      for (const fn of gm[1].matchAll(/(?:public\.)?"?([a-z_][a-z0-9_]*)"?\s*\(/gi)) {
        granted.add(fn[1].toLowerCase());
      }
    }
    if (granted.size === 0) continue;
    for (const fm of sql.matchAll(/\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\."?([a-z_][a-z0-9_]*)"?\s*\(([\s\S]*?)\)\s*RETURNS\b/gi)) {
      const fnName = fm[1].toLowerCase();
      if (!granted.has(fnName)) continue;
      const rawArgs = fm[2].trim();
      const params = new Set(found[fnName]?.params || []);
      if (rawArgs) {
        for (const chunk of rawArgs.split(',')) {
          const cleaned = chunk.trim().replace(/^(?:IN|OUT|INOUT|VARIADIC)\s+/i, '');
          const pm = cleaned.match(/^"?([a-z_][a-z0-9_]*)"?\s+[a-z_]/i);
          if (pm) params.add(pm[1]);
        }
      }
      found[fnName] = { params: [...params].sort() };
    }
  }
  return found;
}

export function buildSchemaManifest({
  schemaTs,
  referencedTables,
  referencedRpcs,
  existingManifest = null,
  migrationsDir = join(ROOT, 'supabase', 'migrations'),
  generatedAt = new Date().toISOString().slice(0, 10),
}) {
  const allTables = parsePublicTables(schemaTs);
  const serviceRoleRpcs = parseServiceRoleMigrationRpcs(migrationsDir);
  const allFunctions = { ...serviceRoleRpcs, ...parsePublicFunctions(schemaTs) };

  // Names already listed keep their place so a regeneration shows only what
  // really changed; new names follow in alphabetical order.
  const inOrder = (names, existing) => {
    const wanted = new Set(names);
    const kept = Object.keys(existing || {}).filter((name) => wanted.has(name));
    return [...kept, ...[...wanted].filter((name) => !kept.includes(name)).sort()];
  };
  const existingTables = existingManifest?.tables || {};
  const manifestTables = {};
  for (const table of inOrder([...referencedTables, ...Object.keys(existingTables)], existingTables)) {
    if (!allTables[table]) continue;
    const cols = {};
    for (const col of inOrder(Object.keys(allTables[table]), existingTables[table])) {
      cols[col] = allTables[table][col];
    }
    manifestTables[table] = cols;
  }

  const manifestRpcs = {};
  const existingRpcs = existingManifest?.rpcs || {};
  const rpcNames = new Set([...referencedRpcs, ...Object.keys(existingRpcs)]);
  for (const fnName of inOrder(rpcNames, existingRpcs)) {
    const existing = existingRpcs[fnName];
    if (allFunctions[fnName] && existing?.params) {
      // The production build gate (check-production-rpcs.mjs) looks for this
      // exact list, and the dump merges overloads into one, so a reviewed list
      // stands while every name in it is still live.
      const live = allFunctions[fnName].params;
      const stands = existing.params.every((name) => live.includes(name)) && (existing.params.length > 0 || live.length === 0);
      manifestRpcs[fnName] = stands ? existing : { ...existing, params: live };
    } else if (allFunctions[fnName] && !existing) {
      manifestRpcs[fnName] = allFunctions[fnName];
    } else if (existingRpcs[fnName]) {
      // Preserve previously verified RPC metadata if regenerating from a dump
      // that omitted or filtered `Functions:`.
      manifestRpcs[fnName] = existingRpcs[fnName];
    }
  }

  return {
    schemaVersion: 2,
    projectRef: 'kuklfnapbkmacvwxktbh',
    source: 'supabase gen types typescript --project-id kuklfnapbkmacvwxktbh --schema public',
    generatedAt,
    tableCount: Object.keys(manifestTables).length,
    rpcCount: Object.keys(manifestRpcs).length,
    tables: manifestTables,
    rpcs: manifestRpcs,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.error('Usage: node scripts/generate-commander-schema-manifest.mjs <path-to-public-schema.ts>');
    process.exit(1);
  }

  const outPath = join(ROOT, 'scripts/ci/commander-schema-manifest.json');
  const existingManifest = existsSync(outPath)
    ? JSON.parse(readFileSync(outPath, 'utf8'))
    : null;

  const manifest = buildSchemaManifest({
    schemaTs: readFileSync(inputPath, 'utf8'),
    referencedTables: collectReferencedTables(ROOT),
    referencedRpcs: collectReferencedRpcs(ROOT),
    existingManifest,
  });

  writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${manifest.tableCount} tables and ${manifest.rpcCount} RPCs to ${outPath}`);
}
