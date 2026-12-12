/**
 * Repo-wide Anti-Regression Law Test: useCommanderSync({ tables: [...] })
 *
 * Every table passed in `useCommanderSync(..., { tables: [...] })` is attached
 * to the shared per-venue Supabase Realtime channel with `filter: venue_id=eq.<id>`.
 * Passing a table that lacks a `venue_id` column (such as
 * `commander_leaderboard_entries` or `commander_seats`) breaks the entire
 * shared venue channel for every tab in that room.
 *
 * This law test scans every JS/JSX/TS/TSX file across `pages/` and `src/` and
 * verifies every table passed to `useCommanderSync`'s `tables` option exists in
 * `scripts/ci/commander-schema-manifest.json` AND defines a `venue_id` column.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const MANIFEST = JSON.parse(
  readFileSync(resolve(ROOT, 'scripts/ci/commander-schema-manifest.json'), 'utf8')
);
const MANIFEST_TABLES = MANIFEST.tables || {};

const CODE_EXT = /\.(js|jsx|ts|tsx)$/i;
const SKIP_DIRS = new Set(['node_modules', '.next', 'coverage', '.git', 'dist', 'build']);

function walkSourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (st.isFile() && CODE_EXT.test(name)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Extract all string literals inside `tables: [ ... ]` within every
 * `useCommanderSync(...)` call in `source`.
 */
export function extractUseCommanderSyncTables(source) {
  const results = [];
  const callRe = /\buseCommanderSync\s*\(/g;
  let match;
  while ((match = callRe.exec(source)) !== null) {
    // Walk balanced parentheses to isolate this single call expression
    let depth = 0;
    let i = match.index + match[0].length - 1;
    let inStr = null;
    let escaped = false;
    const start = i;
    for (; i < source.length; i += 1) {
      const ch = source[i];
      if (inStr) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === inStr) {
          inStr = null;
        }
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        inStr = ch;
        continue;
      }
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          const callText = source.slice(start, i + 1);
          const tablesRe = /\btables\s*:\s*\[([^\]]*)\]/g;
          let tm;
          while ((tm = tablesRe.exec(callText)) !== null) {
            const inner = tm[1];
            const litRe = /['"`]([a-zA-Z0-9_]+)['"`]/g;
            let lm;
            while ((lm = litRe.exec(inner)) !== null) {
              results.push(lm[1]);
            }
          }
          break;
        }
      }
    }
  }
  return results;
}

describe('Law: every table passed to useCommanderSync({ tables }) has venue_id', () => {
  it('parser self-test catches a table missing venue_id such as commander_leaderboard_entries', () => {
    const sample = `
      useCommanderSync(
        venueId,
        () => { fetchBoards(); },
        { tables: ['commander_leaderboards', 'commander_leaderboard_entries'], poll: { fastMs: 20000 } }
      );
    `;
    const tables = extractUseCommanderSyncTables(sample);
    expect(tables).toEqual(['commander_leaderboards', 'commander_leaderboard_entries']);
    expect(Object.prototype.hasOwnProperty.call(MANIFEST_TABLES.commander_leaderboards || {}, 'venue_id')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(MANIFEST_TABLES.commander_leaderboard_entries || {}, 'venue_id')).toBe(false);
  });

  it('every useCommanderSync({ tables: [...] }) call across pages/ and src/ only names schema tables with venue_id', () => {
    const files = [
      ...walkSourceFiles(resolve(ROOT, 'pages')),
      ...walkSourceFiles(resolve(ROOT, 'src')),
    ];
    const violations = [];
    let checkedCalls = 0;

    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      if (!src.includes('useCommanderSync')) continue;
      const tables = extractUseCommanderSyncTables(src);
      for (const table of tables) {
        checkedCalls += 1;
        const cols = MANIFEST_TABLES[table];
        if (!cols) {
          violations.push(`${relative(ROOT, file)}: table "${table}" is not in commander-schema-manifest.json`);
        } else if (!Object.prototype.hasOwnProperty.call(cols, 'venue_id')) {
          violations.push(`${relative(ROOT, file)}: table "${table}" has no venue_id column (corrupts shared realtime channel)`);
        }
      }
    }

    expect(checkedCalls).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });
});
