/**
 * A screen warmed for offline use must be the same file the page asks for.
 * webpack may give two import() calls of one module two files, so every one of
 * them carries the same webpackChunkName (2026-12-24: Add To Waitlist asked for
 * a second copy of resilientWrite, offline, and lost the page).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { describe, it, expect } from 'vitest';

const IMPORT = /import\(\s*(?:\/\*([^*]*)\*\/\s*)?'(\.[^']+)'\s*\)/g;
const importsOf = (file) => [...readFileSync(file, 'utf8').matchAll(IMPORT)]
  .map(([, note, path]) => ({ file, module: basename(path).replace(/\.jsx?$/, ''), name: /webpackChunkName:\s*"([^"]+)"/.exec(note || '')?.[1] || null }));

describe('files warmed for the offline desk', () => {
  const warmed = importsOf('src/lib/commander/warmOfflineDesk.js');
  const files = execFileSync('git', ['ls-files', 'src', 'pages'], { encoding: 'utf8' }).split('\n').filter((f) => /\.jsx?$/.test(f) && !f.startsWith('pages/api/'));
  const everywhere = files.flatMap(importsOf);

  it('are all named, each with its own name', () => {
    expect(warmed.length).toBeGreaterThanOrEqual(5);
    expect(warmed.filter((w) => !w.name)).toEqual([]);
    expect(new Set(warmed.map((w) => w.name)).size).toBe(new Set(warmed.map((w) => w.module)).size);
  });

  it.each(warmed.map((w) => [w.module, w.name]))('%s is asked for by the same name everywhere', (module, name) => {
    const others = everywhere.filter((i) => i.module === module);
    expect(others.length).toBeGreaterThan(1);
    expect(others.filter((i) => i.name !== name)).toEqual([]);
  });
});
