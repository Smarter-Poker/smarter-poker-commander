/**
 * THE BUDGET CHECK SHOWS ITS HEADROOM (2026-12-11)
 *
 * Root cause of the 2026-12-11 red main: /commander/tables sat at 208.1 kB
 * against a 208.1 kB limit and the check printed one decimal and "ok" until
 * the moment it printed "OVER". Nothing warned the pull requests that pushed
 * it to the edge. The check now prints the headroom to two decimals, labels
 * a route NEAR LIMIT under NEAR_LIMIT_KB, raises a CI warning there, and its
 * failure says how much is over and what to do.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NEAR_LIMIT_KB } from '../../scripts/check-first-load-budget.mjs';

const src = readFileSync(join(__dirname, '..', '..', 'scripts/check-first-load-budget.mjs'), 'utf8');

describe('first-load budget headroom', () => {
  it('warns before a route reaches its limit', () => {
    expect(NEAR_LIMIT_KB).toBeGreaterThanOrEqual(0.5);
    expect(src).toContain("'NEAR LIMIT'");
    expect(src).toMatch(/::warning title=First load budget::/);
  });
  it('prints headroom to two decimals and says how much is over', () => {
    expect(src).toMatch(/headroom \$\{headroom\.toFixed\(2\)\} kB/);
    expect(src).toMatch(/kB over its \$\{limit\.toFixed\(2\)\} kB limit/);
  });
});
