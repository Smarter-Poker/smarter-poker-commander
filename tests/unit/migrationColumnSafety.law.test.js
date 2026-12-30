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
import {
  parsePublicTables,
  parsePublicFunctions,
  buildSchemaManifest,
} from '../../scripts/generate-commander-schema-manifest.mjs';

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

  it('catches multi-clause DROP COLUMN and narrowing ALTER COLUMN TYPE (including numeric(p,s) with commas) while allowing widening types', () => {
    const ops = extractDestructiveColumnOps(`
      ALTER TABLE public.poker_venues
        DROP COLUMN IF EXISTS hours,
        DROP COLUMN hours_weekday,
        ALTER COLUMN phone TYPE varchar(12),
        ALTER COLUMN latitude SET DATA TYPE numeric(10, 2),
        ALTER COLUMN about TYPE text,
        ALTER COLUMN id TYPE bigint;
    `);
    expect(ops.map((o) => `${o.kind}:${o.table}.${o.column}`)).toEqual([
      'DROP COLUMN:poker_venues.hours',
      'DROP COLUMN:poker_venues.hours_weekday',
      'NARROW COLUMN TYPE:poker_venues.phone',
      'NARROW COLUMN TYPE:poker_venues.latitude',
    ]);
    expect(ops[3].toType).toBe('numeric(10, 2)');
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

  it('rejects stale counts when merged branches add independent schema entries', () => {
    const manifest = JSON.parse(
      readFileSync(join(ROOT, 'scripts', 'ci', 'commander-schema-manifest.json'), 'utf8')
    );
    const merged = {
      ...manifest,
      tables: { ...manifest.tables, another_room_table: {} },
      rpcs: { ...manifest.rpcs, another_room_operation: {} },
    };
    expect(checkFreshness({ manifest: merged })).toEqual([
      'STALE MANIFEST: tableCount does not match the number of tables',
      'STALE MANIFEST: rpcCount does not match the number of RPCs',
    ]);
  });

  it('honors explicit -- column-drop-verified-unused annotations', () => {
    const ops = extractDestructiveColumnOps(
      '-- column-drop-verified-unused: poker_venues.legacy_col\nALTER TABLE poker_venues DROP COLUMN legacy_col;'
    );
    expect(ops).toEqual([]);
  });

  it('generate-commander-schema-manifest.mjs preserves schemaVersion 2 and extracts RPC signatures from Functions:', () => {
    const sampleTs = [
      'export type Database = {',
      '  public: {',
      '    Tables: {',
      '      poker_venues: {',
      '        Row: {',
      '          id: number',
      '          name: string',
      '        }',
      '      }',
      '    }',
      '    Views: {',
      '      hub_listed_profiles: {',
      '        Row: {',
      '          id: string',
      '        }',
      '        Insert: {',
      '          id?: string',
      '        }',
      '      }',
      '    }',
      '    Functions: {',
      '      add_player_to_waitlist: {',
      '        Args: {',
      '          p_venue_id: number',
      '          p_player_name: string',
      '        }',
      '        Returns: string',
      '      }',
      '      get_room_summary: {',
      '        Args: Record<PropertyKey, never>',
      '        Returns: Json',
      '      }',
      '    }',
      '  }',
      '}',
    ].join('\n');

    const tables = parsePublicTables(sampleTs);
    expect(tables.hub_listed_profiles).toEqual({ id: 'string (computed)' });
    expect(tables.poker_venues).toEqual({ id: 'number', name: 'string' });

    const funcs = parsePublicFunctions(sampleTs);
    expect(funcs.add_player_to_waitlist).toEqual({ params: ['p_player_name', 'p_venue_id'] });
    expect(funcs.get_room_summary).toEqual({ params: [] });

    const manifest = buildSchemaManifest({
      schemaTs: sampleTs,
      referencedTables: new Set(['poker_venues']),
      referencedRpcs: new Set(['add_player_to_waitlist', 'get_room_summary']),
      existingManifest: { rpcs: { legacy_verified_rpc: { params: ['p_id'] } } },
      generatedAt: '2026-12-02',
    });
    expect(manifest.schemaVersion).toBe(2);
    expect(manifest.tableCount).toBe(1);
    expect(manifest.rpcCount).toBe(3);
    expect(manifest.rpcs.add_player_to_waitlist).toEqual({ params: ['p_player_name', 'p_venue_id'] });
    expect(manifest.rpcs.legacy_verified_rpc).toEqual({ params: ['p_id'] });
  });

  it('CI workflow wires PR-changed routes into RESILIENCE_PRIORITY_ROUTES for check-api-resilience.mjs', () => {
    const ciYml = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(ciYml).toContain('RESILIENCE_PRIORITY_ROUTES=');
    expect(ciYml).toContain('node scripts/check-api-resilience.mjs');
  });
});
