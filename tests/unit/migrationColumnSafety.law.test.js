/**
 * Expand-and-Contract Migration Column-Safety Law (2026-12-02)
 *
 * Ensures no SQL migration in `supabase/migrations/` drops or renames a column
 * still actively referenced by Commander routes (preventing zero-downtime
 * deploy breaks and rollback 42703 crashes).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  extractDestructiveColumnOps,
  checkMigrationSqlSafety,
} from '../../scripts/ci/check-migration-column-safety.mjs';
import { checkFreshness } from '../../scripts/ci/check-schema-manifest-freshness.mjs';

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

describe('Expand-and-contract migration column-safety law', () => {
  it('blocks DROP COLUMN / RENAME COLUMN when active source still references the column', () => {
    const sourceFiles = [
      {
        rel: 'pages/api/settings.js',
        content: `await supabase.from('poker_venues').select('id, hours, hours_weekday').eq('id', venueId);`,
      },
    ];
    const unsafe = checkMigrationSqlSafety({
      migrations: [
        { name: '20261203_drop_hours.sql', sql: 'ALTER TABLE public.poker_venues DROP COLUMN hours;' },
        { name: '20261203_rename_hours.sql', sql: 'ALTER TABLE poker_venues RENAME COLUMN hours_weekday TO weekday_hrs;' },
      ],
      sourceFiles,
    });
    expect(unsafe).toHaveLength(2);
    expect(unsafe[0].table).toBe('poker_venues');
    expect(unsafe[0].column).toBe('hours');
    expect(unsafe[1].kind).toBe('RENAME COLUMN');
  });

  it('allows additive migrations and drops of unreferenced columns', () => {
    const sourceFiles = [
      {
        rel: 'pages/api/settings.js',
        content: `await supabase.from('poker_venues').select('id, hours').eq('id', venueId);`,
      },
    ];
    const safe = checkMigrationSqlSafety({
      migrations: [
        { name: '20261203_add_col.sql', sql: 'ALTER TABLE public.poker_venues ADD COLUMN IF NOT EXISTS new_flag boolean;' },
        { name: '20261203_drop_unused.sql', sql: 'ALTER TABLE public.poker_venues DROP COLUMN IF EXISTS legacy_unused_col;' },
      ],
      sourceFiles,
    });
    expect(safe).toEqual([]);
  });

  it('all committed Commander migrations pass expand-and-contract safety and manifest freshness checks', () => {
    const migrationsDir = join(ROOT, 'supabase', 'migrations');
    const migrations = existsSync(migrationsDir)
      ? readdirSync(migrationsDir)
          .filter((f) => f.endsWith('.sql'))
          .sort()
          .map((name) => ({ name, sql: readFileSync(join(migrationsDir, name), 'utf8') }))
      : [];

    const sourceFiles = [...walkSource(join(ROOT, 'pages')), ...walkSource(join(ROOT, 'src'))].map((f) => ({
      rel: relative(ROOT, f),
      content: readFileSync(f, 'utf8'),
    }));

    const violations = checkMigrationSqlSafety({ migrations, sourceFiles });
    expect(violations).toEqual([]);

    const manifest = JSON.parse(
      readFileSync(join(ROOT, 'scripts', 'ci', 'commander-schema-manifest.json'), 'utf8')
    );
    expect(checkFreshness({ manifest, migrationsDir })).toEqual([]);
  });

  it('honors explicit -- column-drop-verified-unused annotations', () => {
    const ops = extractDestructiveColumnOps(
      '-- column-drop-verified-unused: poker_venues.legacy_col\nALTER TABLE poker_venues DROP COLUMN legacy_col;'
    );
    expect(ops).toEqual([]);
  });
});
