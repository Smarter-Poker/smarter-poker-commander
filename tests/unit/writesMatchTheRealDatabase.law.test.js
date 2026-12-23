/**
 * LAW: what Commander writes is what production accepts (2026-12-23).
 *
 * Eleven features failed on every use while their tests passed. The mocks take
 * any row, the schema law read a manifest that had been edited by hand to list
 * columns production never had, and nothing knew which columns are required.
 * Both manifests are now generated from the live database, and the scanner
 * (scripts/ci/commander-write-contract.mjs) reads the syntax tree.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadContract, scanRepository, scanSource } from '../../scripts/ci/commander-write-contract.mjs';
import { buildConstraintManifest, parseValueList } from '../../scripts/generate-commander-constraint-manifest.mjs';
import { buildSchemaManifest } from '../../scripts/generate-commander-schema-manifest.mjs';

const ROOT = join(__dirname, '..', '..');
const { entries } = JSON.parse(readFileSync(join(ROOT, 'scripts/ci/commander-write-contract-allowlist.json'), 'utf8'));
const contract = loadContract();
const scan = (source) => scanSource(source, 'fixture.js', contract).problems.map((p) => p.id.replace('fixture.js ', ''));

describe('every write in the source', () => {
  const { problems, tables } = scanRepository(contract);

  it('uses tables, columns and values production has, and sends every required column', () => {
    const known = new Set(entries.map((e) => e.id));
    expect(problems.filter((p) => !known.has(p.id)).map((p) => `${p.id} (line ${p.line}; ${p.detail})`)).toEqual([]);
  }, 60_000);

  it('the list of known differences only shrinks', () => {
    const found = new Set(problems.map((p) => p.id));
    expect(entries.filter((e) => !e.fixedOnAnotherBranch && !found.has(e.id)).map((e) => e.id)).toEqual([]);
    expect(entries.length).toBeLessThanOrEqual(11);
    for (const e of entries) {
      expect(['real', 'false_positive']).toContain(e.verdict);
      expect(e.reason.length).toBeGreaterThan(20);
    }
  });

  it('the scanner is really reading the source', () => {
    expect(tables.length).toBeGreaterThan(100);
  });
});

describe('the scanner catches each shape that got past the old laws', () => {
  it('a value behind a fallback', () => {
    expect(scan("sb.from('commander_tournaments').update({ tournament_type: cfg.game_variant || 'NLH' })"))
      .toEqual(["commander_tournaments.tournament_type 'NLH'"]);
  });

  it('rows built with map, held in a constant, passed through a helper', () => {
    const wanted = ["commander_print_jobs.job_type 'voucher'"];
    const row = "{ venue_id: v, job_type: 'voucher', status: 'queued' }";
    expect(scan(`const rows = list.map((q) => (${row})); sb.from('commander_print_jobs').insert(rows);`)).toEqual(wanted);
    expect(scan(`function add(sb, row) { return sb.from('commander_print_jobs').insert(row); } add(sb, ${row});`)).toEqual(wanted);
    expect(scan(`const T = 'commander_print_jobs'; const t = sb.from(T); t.insert(${row});`)).toEqual(wanted);
    expect(scan(`const rows = []; rows.push(${row}); sb.from('commander_print_jobs').insert(rows);`)).toEqual(wanted);
  });

  it('a required column left out or sent as null, and not one a spread may add', () => {
    const row = "venue_id: 1, game_type: 'nlh', status: 'waiting'";
    expect(scan(`sb.from('commander_waitlist').insert({ ${row} })`)).toEqual(['commander_waitlist.position missing']);
    expect(scan(`sb.from('commander_waitlist').insert({ ${row}, position: null })`)).toEqual(['commander_waitlist.position missing']);
    expect(scan(`sb.from('commander_waitlist').insert({ ${row}, position })`)).toEqual([]);
    expect(scan(`sb.from('commander_waitlist').insert({ ${row}, ...rest })`)).toEqual([]);
    expect(scan(`sb.from('commander_waitlist').update({ status: 'called' })`)).toEqual([]);
  });

  it('a column in a payload variable, a computed field, and a table that is not there', () => {
    expect(scan("const p = { email: e, is_active: true, updated_at: now }; sb.from('newsletter_subscribers').upsert(p);"))
      .toEqual(['newsletter_subscribers.updated_at unknown column']);
    expect(scan("sb.from('poker_venues').update({ pnm_venue_missing_fields: [] })"))
      .toEqual(['poker_venues.pnm_venue_missing_fields unknown column']);
    expect(scan("sb.from('commander_not_a_table').select('id')")).toEqual(['commander_not_a_table.* unknown table']);
  });
});

describe('the manifests are generated, not typed', () => {
  it('reads the forms Postgres prints a value list in, and nothing looser', () => {
    expect(parseValueList("CHECK ((status = ANY (ARRAY['a'::text, 'b'::text])))")).toEqual({ column: 'status', values: ['a', 'b'] });
    expect(parseValueList("CHECK (((kind IS NULL) OR (kind = ANY (ARRAY['a'::text]))))")).toEqual({ column: 'kind', values: ['a'] });
    expect(parseValueList("CHECK (((kind)::text = ANY ((ARRAY['a'::character varying, 'it''s'::character varying])::text[])))")).toEqual({ column: 'kind', values: ['a', "it's"] });
    expect(parseValueList("CHECK (((source = ANY (ARRAY['a'::text])) OR (source ~ '^auto:'::text)))")).toBeNull();
    expect(parseValueList('CHECK ((amount >= 0))')).toBeNull();
  });

  it('keeps only known tables and lists their required columns', () => {
    const built = buildConstraintManifest({
      live: { checks: [{ t: 'a', d: "CHECK ((s = ANY (ARRAY['x'::text])))" }, { t: 'z', d: "CHECK ((s = ANY (ARRAY['x'::text])))" }], required: [{ t: 'a', c: 'id' }, { t: 'z', c: 'id' }] },
      tableNames: ['a'],
    });
    expect(built.tables).toEqual({ a: { s: ['x'] } });
    expect(built.required).toEqual({ a: ['id'] });
  });

  it('reads one-line function arguments, not the return columns', () => {
    const schemaTs = [
      '    Tables: {', '      a: {', '        Row: {', '          id: string', '          label: string | null', '        }',
      '        Insert: {', '          id?: string', '        }', '      }', '    }',
      '    Functions: {',
      '      f: {', '        Args: { p_key: string; p_n?: number }', '        Returns: {', '          total: number', '        }[]', '      }',
      '      g: { Args: { p_id: string }; Returns: Json }',
      '    }',
    ].join('\n');
    const built = buildSchemaManifest({ schemaTs, referencedTables: ['a'], referencedRpcs: ['f', 'g'] });
    expect(built.rpcs).toEqual({ f: { params: ['p_key', 'p_n'] }, g: { params: ['p_id'] } });
    expect(built.tables.a).toEqual({ id: 'string', label: 'string | null (computed)' });
  });

  it('no longer lists the columns that were added by hand', () => {
    const { columns, required } = contract;
    expect(columns.commander_league_roster_requests).not.toHaveProperty('reviewed_by_staff');
    expect(Object.keys(columns.commander_league_board_snapshots).sort())
      .toEqual(['board_version', 'computed_at', 'league_id', 'snapshot', 'updated_at', 'venue_id']);
    expect(required.commander_push_subscriptions).toContain('device_token');
    expect(required.commander_waitlist).toContain('position');
  });
});

describe('LAW: no route file under pages/api/commander/', () => {
  // smarter.poker rewrites /api/commander/:path* to this app's /api/:path*. A
  // file at pages/api/commander/x answers on commander.smarter.poker and is a
  // 404 on smarter.poker, which is how new clubs lost their phone code.
  it('has none', () => {
    const dir = join(ROOT, 'pages/api/commander');
    expect(existsSync(dir) ? readdirSync(dir, { recursive: true }) : []).toEqual([]);
  });

  it('the phone code route answers at the address both origins reach', async () => {
    const { default: config } = await import('../../next.config.js');
    const own = (await config.rewrites()).find((r) => r.source === '/api/commander/:path*');
    expect(own.destination).toBe('/api/:path*');
    const register = readFileSync(join(ROOT, 'pages/commander/register.js'), 'utf8');
    const called = [...new Set([...register.matchAll(/['"`]\/api\/commander\/([a-z-]+)['"`]/g)].map((m) => m[1]))];
    expect(called).toContain('verify-sms');
    for (const route of called) {
      expect(['.js', '/index.js'].some((end) => existsSync(join(ROOT, 'pages/api', route + end))), route).toBe(true);
    }
  });
});
