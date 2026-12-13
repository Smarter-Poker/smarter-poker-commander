/**
 * LAW TEST — No Dead Static API Routes Falling Into Dynamic `[param]` Handlers
 *
 * Root cause (Round 7 P0-1): `pages/commander/displays/l-bar.js` fetched the
 * non-existent static path `/api/commander/waitlist/board`. Because Next.js
 * rewrites `/api/commander/:path*` -> `/api/:path*`, that request silently
 * matched `pages/api/waitlist/[id].js` with `id = "board"`, failing 404 every
 * 15 seconds and leaving the L-Bar tables, waitlist, and seat calls permanently
 * empty.
 *
 * This law scans every JS/JSX/TS/TSX file under `pages/commander/**` and
 * `src/components/commander/**` for complete static `/api/...` string literals
 * and FAILS if any static path resolves only to a dynamic `[param]` handler
 * instead of an exact static API route file.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..', '..');

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function loadApiRoutes() {
  const apiRoot = join(ROOT, 'pages', 'api');
  return walkFiles(apiRoot).map((fullPath) => {
    let rel = relative(apiRoot, fullPath).replace(/\\/g, '/').replace(/\.(js|jsx|ts|tsx)$/, '');
    if (rel === 'index') rel = '';
    else if (rel.endsWith('/index')) rel = rel.slice(0, -'/index'.length);
    return {
      file: relative(ROOT, fullPath).replace(/\\/g, '/'),
      segs: rel ? rel.split('/') : [],
    };
  });
}

function classifyApiLiteral(apiPath, routes) {
  let rest = apiPath;
  if (rest.startsWith('/api/commander/')) rest = rest.slice('/api/commander/'.length);
  else if (rest === '/api/commander') rest = '';
  else if (rest.startsWith('/api/')) rest = rest.slice('/api/'.length);
  else return { kind: 'other' };

  rest = rest.replace(/\/+$/, '');
  const segs = rest ? rest.split('/') : [];

  for (const r of routes) {
    if (r.segs.length === segs.length && r.segs.every((s, i) => s === segs[i])) {
      return { kind: 'static', file: r.file };
    }
  }
  for (const r of routes) {
    if (
      r.segs.length === segs.length
      && r.segs.every((s, i) => s === segs[i] || (s.startsWith('[') && s.endsWith(']') && !s.startsWith('[...')))
    ) {
      return { kind: 'dynamic', file: r.file, dynamicSegs: r.segs.filter((s) => s.startsWith('[')) };
    }
  }
  for (const r of routes) {
    const catchIdx = r.segs.findIndex((s) => s.startsWith('[...'));
    if (catchIdx !== -1 && segs.length >= catchIdx && r.segs.slice(0, catchIdx).every((s, i) => s === segs[i])) {
      return { kind: 'catchall', file: r.file };
    }
  }
  return { kind: 'missing' };
}

function findDeadDynamicApiLiterals(source, routes) {
  const cleaned = stripComments(source);
  const hits = [];
  const literalRe = /(["'`])(\/api\/[a-zA-Z0-9_/-]+)/g;

  for (const match of cleaned.matchAll(literalRe)) {
    const quote = match[1];
    const apiPath = match[2];
    // Trailing slash indicates an intentional prefix concatenated with an ID variable
    // (e.g. '/api/commander/waitlist/' + id or `/api/commander/waitlist/${id}`).
    if (apiPath.endsWith('/')) continue;

    const afterIdx = match.index + 1 + apiPath.length;
    const nextChar = cleaned[afterIdx];
    // Only inspect complete static paths (ending at closing quote or query '?').
    // Template interpolations like `/api/commander/tournaments/${id}` have '$' here and are skipped.
    if (nextChar !== quote && nextChar !== '?') continue;

    // Skip string literals immediately concatenated with a dynamic path suffix (e.g. '/api/foo' + bar)
    // unless concatenated with a query string ('?...')
    if (nextChar === quote) {
      const trailing = cleaned.slice(afterIdx + 1, afterIdx + 16).trimStart();
      if (trailing.startsWith('+') && !/^\+\s*["'`]\?/.test(trailing)) continue;
    }

    const verdict = classifyApiLiteral(apiPath, routes);
    if (verdict.kind === 'dynamic') {
      hits.push({ apiPath, matchedDynamicRoute: verdict.file, dynamicSegs: verdict.dynamicSegs });
    }
  }
  return hits;
}

describe('Law: no static /api/... literal falls into a dynamic [param] API handler', () => {
  const routes = loadApiRoutes();

  it('self-test: flags /api/commander/waitlist/board -> pages/api/waitlist/[id].js while allowing static routes and dynamic ID concatenations', () => {
    expect(routes.length).toBeGreaterThan(200);

    const badSingle = findDeadDynamicApiLiterals(
      "commanderFetch('/api/commander/waitlist/board')",
      routes
    );
    expect(badSingle).toEqual([
      {
        apiPath: '/api/commander/waitlist/board',
        matchedDynamicRoute: 'pages/api/waitlist/[id].js',
        dynamicSegs: ['[id]'],
      },
    ]);

    const badTemplate = findDeadDynamicApiLiterals(
      'commanderFetch(`/api/commander/waitlist/board?venue_id=${venueId}`)',
      routes
    );
    expect(badTemplate).toHaveLength(1);
    expect(badTemplate[0].matchedDynamicRoute).toBe('pages/api/waitlist/[id].js');

    const goodStatic = findDeadDynamicApiLiterals(
      'commanderFetch(`/api/commander/displays/room-board?venue_id=${venueId}&section=waitlist`);'
      + "fetch('/api/commander/public/member-pass?t=abc');",
      routes
    );
    expect(goodStatic).toEqual([]);

    const goodDynamicConcat = findDeadDynamicApiLiterals(
      "commanderFetch('/api/commander/waitlist/' + id);"
      + 'commanderFetch(`/api/commander/waitlist/${id}`);',
      routes
    );
    expect(goodDynamicConcat).toEqual([]);
  });

  it('zero static /api/... literals in pages/commander/** or src/components/commander/** fall into dynamic [param] routes', () => {
    const scanFiles = [
      ...walkFiles(join(ROOT, 'pages', 'commander')),
      ...walkFiles(join(ROOT, 'src', 'components', 'commander')),
    ];
    expect(scanFiles.length).toBeGreaterThan(100);

    const violations = [];
    for (const fullPath of scanFiles) {
      const rel = relative(ROOT, fullPath).replace(/\\/g, '/');
      const src = readFileSync(fullPath, 'utf8');
      const hits = findDeadDynamicApiLiterals(src, routes);
      for (const hit of hits) {
        violations.push(`${rel}: ${hit.apiPath} -> ${hit.matchedDynamicRoute}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('public Commander pass page never calls bare /api/public/member-pass (which World Hub rewrites 404)', () => {
    const passSrc = readFileSync(join(ROOT, 'pages/commander/pass/[token].js'), 'utf8');
    expect(passSrc).toContain('/api/commander/public/member-pass');
    expect(passSrc).not.toMatch(/['"`]\/api\/public\/member-pass/);
  });
});
