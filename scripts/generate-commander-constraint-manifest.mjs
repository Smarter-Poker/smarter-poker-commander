#!/usr/bin/env node
/**
 * Generate `scripts/ci/commander-check-constraints.json` from the live database.
 *
 *   1. Run scripts/ci/commander-constraints.sql (read-only) against production
 *      and save the JSON value it returns.
 *   2. node scripts/generate-commander-constraint-manifest.mjs <that file>
 *
 * Emits, for every table in commander-schema-manifest.json:
 *   - `tables`:   the values each CHECK-constrained column accepts
 *   - `required`: columns that are NOT NULL and have no default, so an insert
 *                 that leaves one out is refused
 *
 * Never edit the output by hand. A value the database does not accept makes
 * the law pass on a write that production refuses.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'scripts/ci/commander-check-constraints.json');
const SCHEMA = join(ROOT, 'scripts/ci/commander-schema-manifest.json');

const COLUMN = '\\(*"?([a-z_][a-z0-9_]*)"?\\)*';
const LIST_RE = new RegExp(`^\\(*(?:${COLUMN} IS NULL\\)* OR \\(*)?${COLUMN} = ANY \\(+ARRAY\\[(.*)\\]\\)*$`, 'i');
const LITERAL_RE = /'((?:[^']|'')*)'/g;

/** { column, values } for a CHECK that lists the values of one column, else null. */
export function parseValueList(definition) {
  const body = String(definition)
    .replace(/^CHECK /, '')
    .replace(/ NOT VALID$/, '')
    // Type casts say nothing about the values; quoted text is left alone.
    .replace(/'(?:[^']|'')*'|::[a-z]+(?: varying)?(?:\[\])?/gi, (part) => (part.startsWith("'") ? part : ''));
  const m = body.match(LIST_RE);
  if (!m || (m[1] && m[1] !== m[2])) return null;
  if (m[3].replace(LITERAL_RE, '').replace(/[\s,]/g, '') !== '') return null;
  const values = [...m[3].matchAll(LITERAL_RE)].map((v) => v[1].replace(/''/g, "'"));
  return values.length ? { column: m[2], values } : null;
}

export function buildConstraintManifest({ live, tableNames, existing = null, generatedAt = new Date().toISOString().slice(0, 10) }) {
  const wanted = new Set(tableNames);
  const tables = {};
  for (const { t, d } of live.checks || []) {
    if (!wanted.has(t)) continue;
    const parsed = parseValueList(d);
    if (!parsed) continue;
    const columns = (tables[t] ??= {});
    // Two CHECKs on one column both apply.
    columns[parsed.column] = columns[parsed.column]
      ? columns[parsed.column].filter((value) => parsed.values.includes(value))
      : parsed.values;
  }
  const required = {};
  for (const { t, c } of live.required || []) if (wanted.has(t)) (required[t] ??= []).push(c);

  // Names already listed keep their place, so a diff shows only real changes.
  const ordered = (object, before = {}) => Object.fromEntries(
    [...Object.keys(before || {}).filter((k) => k in object), ...Object.keys(object).filter((k) => !(k in (before || {}))).sort()]
      .map((k) => [k, object[k]]),
  );
  return {
    schemaVersion: 2,
    projectRef: 'kuklfnapbkmacvwxktbh',
    generatedAt,
    source: 'scripts/ci/commander-constraints.sql through scripts/generate-commander-constraint-manifest.mjs',
    note: 'Generated from the live database. tables: values each CHECK-constrained column accepts. required: NOT NULL columns with no default. Regenerate when a migration changes a constraint; never edit by hand.',
    tables: ordered(Object.fromEntries(Object.entries(tables).map(([t, cols]) => [t, ordered(cols, existing?.tables?.[t])])), existing?.tables),
    required: ordered(required, existing?.required),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) {
    console.error('Usage: node scripts/generate-commander-constraint-manifest.mjs <live-constraints.json>');
    process.exit(1);
  }
  const manifest = buildConstraintManifest({
    live: JSON.parse(readFileSync(process.argv[2], 'utf8')),
    tableNames: Object.keys(JSON.parse(readFileSync(SCHEMA, 'utf8')).tables),
    existing: JSON.parse(readFileSync(OUT, 'utf8')),
  });
  writeFileSync(OUT, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Wrote allowed values for ${Object.keys(manifest.tables).length} tables and required columns for ${Object.keys(manifest.required).length}`);
}
