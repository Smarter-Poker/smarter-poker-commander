import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// 2026-12-11: 74 Commander pages used the Tailwind class font-['Inter'], which
// compiles to `font-family: 'Inter'` with no fallback. The app never loads an
// Inter web font, so every device without Inter installed (iPads, Android
// tablets, most computers) drew those pages in the browser's default serif.
// Use font-sans (Inter, then the system UI font) or the shared --sd-type stack.
function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(jsx?|tsx?)$/.test(name) ? [path] : [];
  });
}

describe('no page names a single font without a fallback', () => {
  it('uses no Tailwind font-[...] class that lists one family only', () => {
    const offenders = ['pages', 'src'].flatMap(sourceFiles)
      // A quoted family with no comma, e.g. font-['Inter']. Keywords such as
      // font-[inherit] and stacks such as font-['Inter',sans-serif] are fine.
      .filter((file) => /font-\[['"][^'",\]]+['"]\]/.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
