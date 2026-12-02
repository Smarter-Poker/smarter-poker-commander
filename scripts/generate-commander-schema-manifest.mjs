#!/usr/bin/env node
/**
 * Generate `scripts/ci/commander-schema-manifest.json` from a Supabase CLI
 * `supabase gen types typescript --project-id kuklfnapbkmacvwxktbh --schema public`
 * file.
 *
 * Usage:
 *   node scripts/generate-commander-schema-manifest.mjs /path/to/public-schema.ts
 *
 * Only tables actually referenced via `.from('<table>')` across `pages/` and `src/`
 * (plus core Commander/Venue tables) are emitted so the manifest stays compact,
 * deterministic, and easy to review in diffs.
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

function walkSource(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.next') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkSource(full, out);
    else if (/\.(js|jsx|ts|tsx|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function parsePublicTables(schemaTs) {
  const lines = schemaTs.split('\n');
  let inTables = false;
  let currentTable = null;
  let inRow = false;
  const tables = {};

  for (const line of lines) {
    if (/^\s{4}Tables:\s*\{/.test(line)) {
      inTables = true;
      continue;
    }
    if (inTables && /^\s{4}\}/.test(line)) break;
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
    if (inRow && currentTable) {
      const colMatch = line.match(/^\s{10}([a-zA-Z0-9_]+):\s*(.+)$/);
      if (colMatch) {
        tables[currentTable][colMatch[1]] = colMatch[2].trim();
      }
    }
  }
  return tables;
}

function collectReferencedTables() {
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

  const files = [...walkSource(join(ROOT, 'pages')), ...walkSource(join(ROOT, 'src'))];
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

const inputPath = process.argv[2];
if (!inputPath) {
  console.error('Usage: node scripts/generate-commander-schema-manifest.mjs <path-to-public-schema.ts>');
  process.exit(1);
}

const allTables = parsePublicTables(readFileSync(inputPath, 'utf8'));
const referenced = collectReferencedTables();
const manifestTables = {};

for (const table of [...referenced].sort()) {
  if (!allTables[table]) continue;
  const cols = {};
  for (const col of Object.keys(allTables[table]).sort()) {
    cols[col] = allTables[table][col];
  }
  manifestTables[table] = cols;
}

const manifest = {
  schemaVersion: 1,
  projectRef: 'kuklfnapbkmacvwxktbh',
  source: 'supabase gen types typescript --project-id kuklfnapbkmacvwxktbh --schema public',
  generatedAt: new Date().toISOString().slice(0, 10),
  tableCount: Object.keys(manifestTables).length,
  tables: manifestTables,
};

const outPath = join(ROOT, 'scripts/ci/commander-schema-manifest.json');
writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`Wrote ${manifest.tableCount} tables to ${outPath}`);
