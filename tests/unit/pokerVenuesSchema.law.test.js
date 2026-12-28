/**
 * POKER_VENUES SCHEMA CONTRACT LAW (2026-12-02)
 *
 * Uses the canonical shared contract from
 * `@smarter-poker/commander-shared/lib/commander/pokerVenuesSchema` so World Hub
 * and Club Commander never diverge on `public.poker_venues` columns again.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  POKER_VENUES_COLUMN_SET,
  KNOWN_PHANTOM_POKER_VENUES_COLUMNS,
} from '@smarter-poker/commander-shared/lib/commander/pokerVenuesSchema';
import {
  VENUE_PROFILE_SELECT,
  ALLOWED_VENUE_PROFILE_FIELDS,
} from '../../pages/api/settings.js';

const ROOT = join(__dirname, '..', '..');

// Live columns the shared contract does not name yet. commander-shared is
// changed upstream first (CLAUDE.md 3.5); drop an entry once it lands there.
export const POKER_VENUES_COLUMNS = new Set([...POKER_VENUES_COLUMN_SET, 'is_sandbox']);

function stripComments(src) {
  return src
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

function walkSourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.next') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (/\.(js|jsx|ts|tsx|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function parseTopLevelSelectColumns(selectStr) {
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

describe('poker_venues schema contract law', () => {
  it('known phantom columns are excluded from the shared installed column allowlist', () => {
    for (const phantom of KNOWN_PHANTOM_POKER_VENUES_COLUMNS) {
      expect(POKER_VENUES_COLUMNS.has(phantom), `${phantom} does not exist on poker_venues`).toBe(false);
    }
  });

  it('pages/api/settings.js exports only installed poker_venues columns from the shared contract', () => {
    const selectCols = parseTopLevelSelectColumns(VENUE_PROFILE_SELECT);
    expect(selectCols.length).toBeGreaterThan(0);
    for (const col of selectCols) {
      expect(POKER_VENUES_COLUMNS.has(col), `VENUE_PROFILE_SELECT contains unknown column "${col}"`).toBe(true);
    }
    for (const field of ALLOWED_VENUE_PROFILE_FIELDS) {
      expect(POKER_VENUES_COLUMNS.has(field), `ALLOWED_VENUE_PROFILE_FIELDS contains unknown column "${field}"`).toBe(true);
    }
  });

  it('every .from("poker_venues").select(...) and embedded poker_venues(...) across pages/ and src/ uses only installed columns', () => {
    const files = [
      ...walkSourceFiles(join(ROOT, 'pages')),
      ...walkSourceFiles(join(ROOT, 'src')),
    ];
    const violations = [];

    for (const file of files) {
      const src = stripComments(readFileSync(file, 'utf8'));
      const rel = relative(ROOT, file);

      const directRe = /\.from\(\s*['"]poker_venues['"]\s*\)[\s\S]{0,240}?\.select\(\s*['"`]([^'"`]+)['"`]/g;
      let m;
      while ((m = directRe.exec(src))) {
        for (const col of parseTopLevelSelectColumns(m[1])) {
          if (!POKER_VENUES_COLUMNS.has(col)) {
            violations.push(`${rel}: direct select references unknown poker_venues column "${col}" in "${m[1].trim()}"`);
          }
        }
      }

      const embedRe = /\bpoker_venues(?::[a-zA-Z0-9_!]+)?\s*\(([^()]+)\)/g;
      while ((m = embedRe.exec(src))) {
        for (const col of parseTopLevelSelectColumns(m[1])) {
          if (!POKER_VENUES_COLUMNS.has(col)) {
            violations.push(`${rel}: embedded select references unknown poker_venues column "${col}" in "${m[0].trim()}"`);
          }
        }
      }
    }

    expect(violations, `Unknown poker_venues columns found:\n${violations.join('\n')}`).toEqual([]);
  });
});
