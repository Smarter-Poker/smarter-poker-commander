/**
 * LAW (2026-12-18): no cashier file grows back into one nobody can read.
 *
 * pages/commander/cashier.js reached 2,498 lines and the registration window
 * 1,928. In files that long a handler holding an old value of the state, and
 * the same message raised twice, were invisible in review: both were real
 * cashier defects. The files are split by job now.
 *
 * CEILING sits just above the largest file and ONLY GOES DOWN. When it fails,
 * move a job out into its own file; never raise it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CASHIER_WINDOWS } from './helpers/cashierSource.js';

const ROOT = join(__dirname, '..', '..');
const DIR = 'src/components/commander/cashier';
const CEILING = 1350;
const PAGE_CEILING = 1150;

const listed = (dir) => readdirSync(join(ROOT, dir), { recursive: true }).map((name) => `${dir}/${name}`);
const files = [
  ...listed(DIR),
  ...listed('pages/commander').filter((file) => file.startsWith('pages/commander/cashier')),
].filter((file) => /\.(jsx?|tsx?|css)$/.test(file));
const read = (file) => readFileSync(join(ROOT, file), 'utf8');
const lines = (src) => src.trimEnd().split('\n').length;

/** Cashier files a file imports with a plain import (a dynamic import is its own window). */
const cashierImports = (file) => [...read(file).matchAll(/^import [^;]*? from '(\.[^']+)';/gm)]
  .map((m) => posix.normalize(posix.join(posix.dirname(file), m[1])))
  .filter((path) => path.startsWith(`${DIR}/`) && !path.endsWith('.css'));

// Shared by several windows, and read by their own laws.
const SHARED = ['cashierUtils', 'cageMemberIdentity', 'CobaltCashierActions', 'CashierOperationalAlerts'].map((name) => `${DIR}/${name}`);

describe('cashier files stay readable', () => {
  it('reads the cashier pages and components', () => {
    expect(files).toContain('pages/commander/cashier.js');
    expect(files).toContain('pages/commander/cashier/practice.js');
    expect(files.length).toBeGreaterThan(40);
  });

  it(`no file is longer than ${CEILING} lines`, () => {
    expect(files.map((file) => [file, lines(read(file))]).filter(([, count]) => count > CEILING)).toEqual([]);
    expect(lines(read('pages/commander/cashier.js'))).toBeLessThanOrEqual(PAGE_CEILING);
  });

  it('every file a window was split into is in the list the source laws read', () => {
    for (const [name, members] of Object.entries(CASHIER_WINDOWS)) {
      const known = new Set([...members.map((file) => file.replace(/\.jsx?$/, '')), ...SHARED]);
      const imported = members.flatMap(cashierImports).map((path) => path.replace(/\.jsx?$/, ''));
      expect(imported.length, name).toBeGreaterThan(0);
      expect(imported.filter((path) => !known.has(path)), name).toEqual([]);
    }
  });
});
