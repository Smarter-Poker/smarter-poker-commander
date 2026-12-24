/**
 * COMMANDER FULL DATABASE SCHEMA CONTRACT LAW (2026-12-02)
 *
 * Uses `scripts/ci/commander-schema-manifest.json` (generated directly from live
 * PostgreSQL metadata via `supabase gen types`) to validate EVERY `.from('<table>')`
 * query across `pages/` and `src/`:
 *
 *   1. `.select('...')` top-level columns
 *   2. Embedded relation projections (`table(...)` / `table:fk(...)`)
 *   3. Chained filters (`.eq`, `.neq`, `.gt`, `.gte`, `.lt`, `.lte`, `.in`, `.is`, `.ilike`, `.like`)
 *   4. Chained `.order('col')` columns
 *   5. Chained `.or('col.op.val,...')` column predicates
 *   6. Literal `.update({ ... })`, `.insert({ ... })`, `.upsert({ ... })` top-level keys
 *   7. Parity between `commander-schema-manifest.json` `poker_venues` and
 *      `@smarter-poker/commander-shared/lib/commander/pokerVenuesSchema`.
 *
 * When a migration adds or renames a column, regenerate the manifest via:
 *   node scripts/generate-commander-schema-manifest.mjs <public-schema.ts>
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { POKER_VENUES_COLUMNS } from '@smarter-poker/commander-shared/lib/commander/pokerVenuesSchema';

const ROOT = join(__dirname, '..', '..');
const MANIFEST = JSON.parse(
  readFileSync(join(ROOT, 'scripts/ci/commander-schema-manifest.json'), 'utf8')
);
const TABLES = MANIFEST.tables;
const RPCS = MANIFEST.rpcs || {};

function stripComments(src) {
  return src
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

function walkSourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.next') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkSourceFiles(full, out);
    else if (/\.(js|jsx|ts|tsx|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function parseTopLevelColumns(selectStr) {
  const normalized = selectStr.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized === '*') return [];
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of normalized) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());

  const cols = [];
  for (const part of parts) {
    if (!part || part === '*' || part.includes('(')) continue;
    const col = part.includes(':') ? part.split(':').pop().trim() : part.trim();
    const bare = col.replace(/::.*$/, '').trim();
    if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(bare)) cols.push(bare);
  }
  return cols;
}

/**
 * Extract top-level literal object keys from an immediate `.insert({ ... })` /
 * `.update({ ... })` / `.upsert({ ... })` call (skipping spread objects or dynamic vars).
 */
function extractWriteLiteralKeys(chainSlice) {
  const m = chainSlice.match(/^\s*\.(?:update|insert|upsert)\(\s*\{/);
  if (!m) return [];
  const start = m[0].length;
  let depth = 1;
  let i = start;
  let topBody = '';
  let inStr = null;
  while (i < chainSlice.length && depth > 0) {
    const ch = chainSlice[i];
    const prev = i > 0 ? chainSlice[i - 1] : '';
    if (inStr) {
      if (ch === inStr && prev !== '\\') inStr = null;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      inStr = ch;
    } else if (ch === '{' || ch === '[' || ch === '(') {
      depth += 1;
    } else if (ch === '}' || ch === ']' || ch === ')') {
      depth -= 1;
      if (depth === 0) break;
    } else if (depth === 1) {
      topBody += ch;
    }
    i += 1;
  }
  if (depth !== 0) return [];
  const keys = [];
  for (const seg of topBody.split(',')) {
    const trimmed = seg.trim();
    if (!trimmed || trimmed.startsWith('...')) continue;
    const km = trimmed.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*:/);
    if (km) keys.push(km[1]);
  }
  return keys;
}

function sliceChain(src, fromEnd, nextFromIdx) {
  let slice = src.slice(fromEnd, Math.min(nextFromIdx, fromEnd + 1200));
  const stopIdx = slice.search(/;|\n\s*\]\s*\)/);
  if (stopIdx !== -1) slice = slice.slice(0, stopIdx);
  const sbStop = slice.search(/\b(?:getSupabase\(\)|supabase|sb)\s*\./);
  if (sbStop !== -1) slice = slice.slice(0, sbStop);
  return slice;
}

describe('Commander full PostgreSQL schema contract law', () => {
  it('manifest covers all core Commander tables and matches shared poker_venues contract identically', () => {
    for (const core of [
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
      'commander_print_jobs',
      'commander_table_seats',
      'commander_cash_transactions',
      'commander_player_sessions',
    ]) {
      expect(TABLES[core], `manifest missing core table ${core}`).toBeTruthy();
    }

    const manifestVenueCols = Object.keys(TABLES.poker_venues).sort();
    // Live columns the shared contract does not name yet. commander-shared is
    // changed upstream first (CLAUDE.md 3.5); drop an entry once it lands there.
    const notInSharedContract = ['is_sandbox'];
    expect(manifestVenueCols).toEqual([...POKER_VENUES_COLUMNS, ...notInSharedContract].sort());
  });

  it('every .from(table) select, filter, order, .or(), embedded join, and literal write uses only installed columns', () => {
    const files = [
      ...walkSourceFiles(join(ROOT, 'pages')),
      ...walkSourceFiles(join(ROOT, 'src')),
    ];
    const violations = [];
    const embedTableNames = Object.keys(TABLES).filter((t) => t.startsWith('commander_') || t === 'poker_venues');
    const embedRe = new RegExp(`\\b(${embedTableNames.join('|')})(?::[a-zA-Z0-9_!]+)?\\s*\\(([^()]+)\\)`, 'g');

    for (const file of files) {
      const src = stripComments(readFileSync(file, 'utf8'));
      const rel = relative(ROOT, file);

      // 1. Direct .from('table') chains
      const hits = [...src.matchAll(/\.from\(\s*['"]([a-zA-Z0-9_]+)['"]\s*\)/g)];
      for (let i = 0; i < hits.length; i += 1) {
        const h = hits[i];
        const tbl = h[1];
        const cols = TABLES[tbl];
        if (!cols) continue;
        const before = src.slice(Math.max(0, h.index - 15), h.index);
        if (/storage\s*$/.test(before)) continue;

        const fromEnd = h.index + h[0].length;
        const nextFromIdx = i + 1 < hits.length ? hits[i + 1].index : src.length;
        const chain = sliceChain(src, fromEnd, nextFromIdx);

        // 1a. Immediate .select('...') or .update/.insert/.upsert(...).select('...')
        const selMatch = chain.match(/^\s*(?:\.(?:update|insert|upsert)\([\s\S]{0,600}?\))?\s*\.select\(\s*['"`]([^'"`]+)['"`]/);
        if (selMatch) {
          for (const col of parseTopLevelColumns(selMatch[1])) {
            if (!cols[col]) {
              violations.push(`${rel}: select unknown ${tbl}.${col}`);
            }
          }
        }

        // 1b. Filter columns
        for (const fm of chain.matchAll(/\.(?:eq|neq|gt|gte|lt|lte|in|is|ilike|like)\(\s*['"]([a-zA-Z0-9_]+)['"]/g)) {
          if (!cols[fm[1]]) {
            violations.push(`${rel}: filter unknown ${tbl}.${fm[1]}`);
          }
        }

        // 1c. Order columns (only single-arg or non-foreignTable order)
        for (const om of chain.matchAll(/\.order\(\s*['"]([a-zA-Z0-9_]+)['"]\s*(?:,\s*\{([^}]*)\})?/g)) {
          if (om[2] && /foreignTable|referencedTable/.test(om[2])) continue;
          if (!cols[om[1]]) {
            violations.push(`${rel}: order unknown ${tbl}.${om[1]}`);
          }
        }

        // 1d. .or('col.eq...,col2.ilike...') predicates
        for (const orm of chain.matchAll(/\.or\(\s*['"`]([^'"`]+)['"`]/g)) {
          for (const pred of orm[1].split(',')) {
            const pm = pred.trim().match(/^([a-zA-Z_][a-zA-Z0-9_]*)\.(?:eq|neq|gt|gte|lt|lte|like|ilike|is|in|cs|cd|ov)\./);
            if (pm && !cols[pm[1]]) {
              violations.push(`${rel}: .or() unknown ${tbl}.${pm[1]}`);
            }
          }
        }

        // 1e. Immediate literal write keys (.update({ ... }) / .insert({ ... }) / .upsert({ ... }))
        for (const key of extractWriteLiteralKeys(chain)) {
          if (!cols[key]) {
            violations.push(`${rel}: write unknown ${tbl}.${key}`);
          }
        }
      }

      // 2. Embedded relation projections inside string selects
      for (const em of src.matchAll(embedRe)) {
        const tbl = em[1];
        const body = em[2];
        if (/SELECT|FROM|WHERE|VALUES|=>|function|\breturn\b/.test(body)) continue;
        for (const col of parseTopLevelColumns(body)) {
          if (!TABLES[tbl][col]) {
            violations.push(`${rel}: embedded select unknown ${tbl}.${col}`);
          }
        }
      }

      // 3. Dynamic write objects: `const updates = { ... }; updates.foo = ...; .from(tbl).update(updates)`
      const dynRe = /\.from\(\s*['"]([a-zA-Z0-9_]+)['"]\s*\)\s*\.(?:update|insert|upsert)\(\s*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(?:,|\))/g;
      for (const dm of src.matchAll(dynRe)) {
        const tbl = dm[1];
        const varName = dm[2];
        const cols = TABLES[tbl];
        if (!cols) continue;
        const before = src.slice(Math.max(0, dm.index - 2500), dm.index);
        const declRe = new RegExp(`(?:const|let|var)\\s+${varName}\\s*=\\s*\\{([\\s\\S]{0,1200}?)\\};`, 'g');
        let lastDecl = null;
        let m2;
        while ((m2 = declRe.exec(before)) !== null) lastDecl = m2;
        if (!lastDecl) continue;

        let depth = 0;
        let cur = '';
        const segs = [];
        for (const ch of lastDecl[1]) {
          if (ch === '{' || ch === '[' || ch === '(') depth += 1;
          else if (ch === '}' || ch === ']' || ch === ')') depth -= 1;
          if (ch === ',' && depth === 0) {
            segs.push(cur.trim());
            cur = '';
          } else {
            cur += ch;
          }
        }
        if (cur.trim()) segs.push(cur.trim());
        for (const seg of segs) {
          const km = seg.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*:/);
          if (km && !cols[km[1]]) {
            violations.push(`${rel}: dynamic write init unknown ${tbl}.${km[1]} (${varName})`);
          }
        }
        const afterDecl = before.slice(lastDecl.index + lastDecl[0].length);
        const assignRe = new RegExp(`\\b${varName}\\.([a-zA-Z_][a-zA-Z0-9_]*)\\s*=`, 'g');
        for (const am of afterDecl.matchAll(assignRe)) {
          if (!cols[am[1]]) {
            violations.push(`${rel}: dynamic write assign unknown ${tbl}.${am[1]} (${varName})`);
          }
        }
      }
    }

    expect(
      [...new Set(violations)],
      `Schema contract violations against live PostgreSQL manifest:\n${[...new Set(violations)].join('\n')}`
    ).toEqual([]);
  });

  function findRpcContractViolations(rawSrc, rel) {
    const src = stripComments(rawSrc);
    const out = [];
    const rpcRe = /\.rpc\(\s*['"]([a-zA-Z0-9_]+)['"]/g;
    for (const rm of src.matchAll(rpcRe)) {
      const fnName = rm[1];
      const sig = RPCS[fnName];
      if (!sig) {
        out.push(`${rel}: unknown RPC "${fnName}" (add verified SQL signature to commander-schema-manifest.json)`);
        continue;
      }
      // Extract immediate literal argument object if present: .rpc('name', { ... })
      const after = src.slice(rm.index + rm[0].length);
      const objStart = after.match(/^\s*,\s*\{/);
      if (!objStart) continue;
      let depth = 1;
      let i = objStart[0].length;
      let topBody = '';
      let inStr = null;
      while (i < after.length && depth > 0) {
        const ch = after[i];
        const prev = i > 0 ? after[i - 1] : '';
        if (inStr) {
          if (ch === inStr && prev !== '\\') inStr = null;
        } else if (ch === "'" || ch === '"' || ch === '`') {
          inStr = ch;
        } else if (ch === '{' || ch === '[' || ch === '(') {
          depth += 1;
        } else if (ch === '}' || ch === ']' || ch === ')') {
          depth -= 1;
          if (depth === 0) break;
        } else if (depth === 1) {
          topBody += ch;
        }
        i += 1;
      }
      if (depth !== 0) continue;
      const allowedParams = new Set(sig.params || []);
      for (const seg of topBody.split(',')) {
        const trimmed = seg.trim();
        if (!trimmed || trimmed.startsWith('...')) continue;
        // Match both explicit `key: value` and ES6 shorthand `{ p_key, p_venue: venueId }` keys.
        const km = trimmed.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*(?::|$)/);
        if (km && !allowedParams.has(km[1])) {
          out.push(`${rel}: RPC ${fnName} called with unknown parameter "${km[1]}" (allowed: ${(sig.params || []).join(', ')})`);
        }
      }
    }
    return out;
  }

  it('validates ES6 shorthand RPC object keys without blind spots or false positives', () => {
    const valid = findRpcContractViolations(
      `supabase.rpc('commander_floor_push', { p_key, p_venue: venueId, p_plan: plan })`,
      'fixture-valid.js'
    );
    expect(valid).toEqual([]);

    const invalid = findRpcContractViolations(
      `supabase.rpc('commander_floor_push', { p_unknown_shorthand, p_venue: venueId, p_plan: plan })`,
      'fixture-invalid.js'
    );
    expect(invalid).toHaveLength(1);
    expect(invalid[0]).toContain('unknown parameter "p_unknown_shorthand"');
  });

  it('every .rpc(name, { ... }) call references an installed SQL RPC and only valid top-level parameters', () => {
    expect(Object.keys(RPCS).length).toBeGreaterThanOrEqual(30);
    const files = [
      ...walkSourceFiles(join(ROOT, 'pages')),
      ...walkSourceFiles(join(ROOT, 'src')),
    ];
    const violations = [];

    for (const file of files) {
      violations.push(...findRpcContractViolations(readFileSync(file, 'utf8'), relative(ROOT, file)));
    }

    expect(
      [...new Set(violations)],
      `RPC contract violations against SQL manifest:\n${[...new Set(violations)].join('\n')}`
    ).toEqual([]);
  });
});
