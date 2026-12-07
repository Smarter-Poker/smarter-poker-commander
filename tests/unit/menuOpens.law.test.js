/**
 * LAW: the menu's rows only use things the layout file actually has.
 *
 * 2026-12-07: an "essentials" row was written as <ClubNavItem> in the vendored
 * layout, which builds its menu from plain buttons and never imported that
 * component. It passed lint, tests and the build, and white-screened every
 * staff page when the menu was opened (live for about fifty minutes).
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';

describe('menu opens law', () => {
  const layout = fs.readFileSync('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx', 'utf8');

  it('every capitalised JSX tag in the layout is imported or declared there', () => {
    const tags = new Set([...layout.matchAll(/<([A-Z][A-Za-z0-9]*)[\s/>]/g)].map((m) => m[1]));
    const missing = [...tags].filter((tag) => {
      const declared = new RegExp(`(import[^;]*\\b${tag}\\b[^;]*from|const ${tag}\\b|function ${tag}\\b|\\b${tag}\\s*=\\s*dynamic)`).test(layout);
      return !declared;
    });
    expect(missing).toEqual([]);
  });

  it('the blocking lint gate checks JSX tags too', () => {
    const config = fs.readFileSync('eslint.undef.config.mjs', 'utf8');
    expect(config).toMatch(/'react\/jsx-no-undef': 'error'/);
  });
});
