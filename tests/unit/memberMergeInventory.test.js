/**
 * LAW (2026-12-18): every column that points at a venue member is in
 * MEMBER_REFERENCE_INVENTORY (src/lib/commander/memberMergeInventory.js), so a
 * merge plan counts it and a merge function cannot forget it.
 *
 * Fails when:
 *  - a migration declares a column REFERENCES commander_members(id) (inline or
 *    FOREIGN KEY), or adds a *member_id / *member_ids column, on any table,
 *    and that table.column is not in the inventory or NOT_MEMBER_REFERENCES;
 *  - the schema manifest lists such a column that is not covered;
 *  - an entry's in_merge_function flag disagrees with the newest
 *    commander_merge_duplicate_members definition in supabase/migrations.
 *
 * To fix a failure: add the new column to the inventory (with its kind, venue
 * column and collision rule), then extend the merge function design.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  MEMBER_REFERENCE_INVENTORY,
  NOT_MEMBER_REFERENCES,
  inventoryKeys,
  referenceValue,
  applyReferenceFilter,
} from '../../src/lib/commander/memberMergeInventory.js';

const ROOT = path.resolve(__dirname, '../..');
const MIG_DIR = path.join(ROOT, 'supabase/migrations');
const migrations = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();

/** table.column pairs a migration says point at a member. */
function memberColumnsInSql(sqlText) {
  const low = sqlText.toLowerCase().replace(/--[^\n]*/g, '');
  const found = new Set();
  const consider = (table, column, line) => {
    if (/references\s+(?:public\.)?commander_members\s*\(\s*id\s*\)/.test(line) || /(^|_)member_ids?$/.test(column)) {
      found.add(`${table}.${column}`);
    }
  };
  for (const m of low.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?([a-z_0-9]+)"?\s*\(/g)) {
    let depth = 1;
    let j = m.index + m[0].length;
    const start = j;
    while (j < low.length && depth > 0) {
      if (low[j] === '(') depth += 1;
      else if (low[j] === ')') depth -= 1;
      j += 1;
    }
    for (const line of low.slice(start, j).split(/,\s*\n|\n/)) {
      const col = /^\s*"?([a-z_0-9]+)"?\s+(uuid|text|jsonb|bigint|integer)/.exec(line);
      if (col) consider(m[1], col[1], line);
    }
  }
  for (const m of low.matchAll(/alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:public\.)?"?([a-z_0-9]+)"?([^;]*);/g)) {
    for (const c of m[2].matchAll(/add\s+column\s+(?:if\s+not\s+exists\s+)?"?([a-z_0-9]+)"?\s+([^,;]*)/g)) {
      if (/^(uuid|text|jsonb|bigint|integer)/.test(c[2].trim())) consider(m[1], c[1], c[2]);
    }
    for (const fk of m[2].matchAll(/foreign\s+key\s*\(\s*"?([a-z_0-9]+)"?\s*\)\s*references\s+(?:public\.)?commander_members\s*\(\s*id\s*\)/g)) {
      found.add(`${m[1]}.${fk[1]}`);
    }
  }
  return found;
}

function covered(key) {
  return inventoryKeys().includes(key) || Object.prototype.hasOwnProperty.call(NOT_MEMBER_REFERENCES, key);
}

describe('member reference inventory', () => {
  it('has one entry per table.column and well-formed fields', () => {
    const keys = inventoryKeys();
    expect(new Set(keys).size).toBe(keys.length);
    for (const e of MEMBER_REFERENCE_INVENTORY) {
      expect(['column', 'player_id', 'player_key', 'uuid_array', 'jsonb_key', 'note_tag', 'self']).toContain(e.kind);
      expect(['move', 'drop_merged', 'sum_into_kept', 'refuse']).toContain(e.on_collision);
      expect(typeof e.label).toBe('string');
      expect(typeof e.in_merge_function).toBe('boolean');
      expect(e.table).toMatch(/^commander_[a-z_]+$/);
    }
  });

  it('covers every member reference any migration declares', () => {
    const missing = [];
    for (const f of migrations) {
      for (const key of memberColumnsInSql(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'))) {
        if (key.startsWith('commander_members.') && !key.endsWith('member_id')) continue;
        if (!covered(key)) missing.push(`${f}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('covers every member column the schema manifest lists', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/ci/commander-schema-manifest.json'), 'utf8'));
    const missing = [];
    for (const [table, cols] of Object.entries(manifest.tables)) {
      for (const col of Object.keys(cols || {})) {
        if (/(^|_)member_ids?$/.test(col) && !covered(`${table}.${col}`)) missing.push(`${table}.${col}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('the scanner catches a new column (the law is not vacuous)', () => {
    const sql = `
      create table if not exists public.commander_new_things (
        id uuid primary key,
        owner uuid not null references public.commander_members(id) on delete cascade,
        buddy_member_id uuid
      );
      alter table public.commander_other add column if not exists guest_member_ids uuid[];
      alter table public.commander_third add constraint x foreign key (holder) references public.commander_members(id);`;
    expect([...memberColumnsInSql(sql)].sort()).toEqual([
      'commander_new_things.buddy_member_id',
      'commander_new_things.owner',
      'commander_other.guest_member_ids',
      'commander_third.holder',
    ]);
    expect(covered('commander_new_things.owner')).toBe(false);
  });

  it('in_merge_function matches the newest commander_merge_duplicate_members definition', () => {
    const marker = 'create or replace function public.commander_merge_duplicate_members(';
    const latest = migrations.filter((f) => fs.readFileSync(path.join(MIG_DIR, f), 'utf8').toLowerCase().includes(marker)).pop();
    expect(latest, 'a migration defines the merge function').toBeTruthy();
    const sql = fs.readFileSync(path.join(MIG_DIR, latest), 'utf8').toLowerCase();
    const start = sql.lastIndexOf(marker);
    const end = sql.indexOf('$function$;', start);
    const body = sql.slice(start, end > start ? end : undefined);
    const wrong = [];
    for (const e of MEMBER_REFERENCE_INVENTORY) {
      const tableRef = e.table === 'commander_members' ? 'public.commander_members' : `public.${e.table}`;
      const handled = body.includes(tableRef) && new RegExp(`\\b${e.column}\\b`).test(
        body.split(tableRef).slice(1).map((chunk) => chunk.slice(0, 600)).join('\n'),
      );
      if (handled !== e.in_merge_function) wrong.push(`${e.table}.${e.column}: flag ${e.in_merge_function}, function ${handled}`);
    }
    expect(wrong).toEqual([]);
  });

  it('builds the right filter for each kind', () => {
    const calls = [];
    const q = new Proxy({}, { get: (_t, op) => (...args) => { calls.push([op, ...args]); return q; } });
    const id = '11111111-1111-4111-8111-111111111111';
    for (const kind of ['column', 'player_key', 'uuid_array', 'jsonb_key', 'note_tag']) {
      const e = MEMBER_REFERENCE_INVENTORY.find((x) => x.kind === kind);
      applyReferenceFilter(q, e, id);
    }
    expect(calls).toEqual([
      ['eq', 'member_id', id],
      ['eq', 'player_key', `m:${id}`],
      ['contains', 'target_member_ids', [id]],
      ['eq', 'metadata->>member_id', id],
      ['like', 'notes', `%[MEMBER:${id}]%`],
    ]);
    expect(referenceValue({ kind: 'note_tag' }, id)).toBe(`[MEMBER:${id}]`);
  });
});

