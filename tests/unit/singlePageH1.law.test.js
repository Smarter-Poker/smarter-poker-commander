/**
 * One h1 per Commander page (2026-12-11).
 *
 * Every route in PAGE_HEADERS gets the shared #SMARTERDESIGN masthead
 * (CommanderImageHeader), and the masthead's page name IS the page's h1. A
 * page that also renders its own <h1> (Settings did, with the panel title)
 * gives screen readers and the PageHelp tour two competing page titles.
 *
 * This law parses each masthead page with espree (JSX on), plus the local
 * components it imports one level deep, and fails on any JSX <h1>. Print
 * templates are HTML strings for window.print (template literals, not JSX),
 * so the parser never reports them. A sub-heading under the masthead is an
 * h2 (keep its visual class); a visually hidden duplicate of the page name
 * is removed, as PageBar already does under the masthead.
 *
 * Allowed exceptions are listed below with the exact count and the reason,
 * and each reason is re-checked structurally so a stale entry fails.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import * as espree from 'espree';
import { PAGE_HEADERS } from '../../src/components/commander/shared/pageHeaders.js';

const ROOT = process.cwd();
const EXTS = ['.js', '.jsx', '.tsx', '.ts'];

function resolveFile(base) {
  for (const candidate of [...EXTS.map((e) => base + e), ...EXTS.map((e) => path.join(base, 'index' + e))]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function parse(src) {
  return espree.parse(src, { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true }, loc: true });
}

function walk(node, visit, parents = []) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parents);
  const next = [...parents, node];
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'range' || key === 'parent') continue;
    const value = node[key];
    if (Array.isArray(value)) value.forEach((child) => walk(child, visit, next));
    else if (value && typeof value.type === 'string') walk(value, visit, next);
  }
}

const jsxName = (el) => (el && el.openingElement && el.openingElement.name && el.openingElement.name.name) || null;

/** JSX <h1> elements with their ancestor chain. */
export function jsxH1s(src) {
  const found = [];
  walk(parse(src), (node, parents) => {
    if (node.type === 'JSXElement' && jsxName(node) === 'h1') found.push({ line: node.loc.start.line, parents });
  });
  return found;
}

function localImports(file, src) {
  const out = [];
  for (const node of parse(src).body) {
    if (node.type !== 'ImportDeclaration') continue;
    const spec = node.source.value;
    if (!spec.startsWith('.')) continue;
    const resolved = resolveFile(path.resolve(path.dirname(file), spec).replace(/\.(jsx?|tsx?)$/, ''));
    if (resolved && resolved.startsWith(path.join(ROOT, 'src', 'components'))) out.push(resolved);
  }
  return out;
}

// Exact counts. Each reason is verified below; changing a page means changing this list.
const ALLOWED = {
  'pages/commander/qr-code.js': {
    count: 1,
    reason: 'The fullscreen check-in screen returns without CommanderLayout, so it has no masthead and its venue name is the only h1.',
  },
};

const pages = Object.keys(PAGE_HEADERS).map((route) => ({ route, file: resolveFile(path.join(ROOT, 'pages', route)) }));

describe('a Commander page with the masthead has exactly one h1', () => {
  it('finds a page file for every masthead route', () => {
    expect(pages.length).toBeGreaterThan(60);
    expect(pages.filter((p) => !p.file).map((p) => p.route)).toEqual([]);
  });

  it.each(pages.filter((p) => p.file).map((p) => [p.route, p.file]))('%s renders no h1 of its own', (route, file) => {
    const rel = path.relative(ROOT, file);
    const src = fs.readFileSync(file, 'utf8');
    const own = jsxH1s(src).map((h) => `${rel}:${h.line}`);
    const imported = [];
    for (const dep of localImports(file, src)) {
      if (dep.endsWith('CommanderImageHeader.jsx') || dep.endsWith('CashierStationShell.jsx')) continue;
      for (const h of jsxH1s(fs.readFileSync(dep, 'utf8'))) imported.push(`${path.relative(ROOT, dep)}:${h.line}`);
    }
    const allowed = ALLOWED[rel];
    expect(imported, `${route}: an imported component renders an h1 under the masthead`).toEqual([]);
    expect(own.length, `${route}: page h1 found at ${own.join(', ')} - the masthead is the h1, use an h2`).toBe(allowed ? allowed.count : 0);
  });

  it('the dashboard exception still suppresses the masthead', () => {
    const src = fs.readFileSync('pages/commander/dashboard.js', 'utf8');
    expect(src).toMatch(/<PageHeaderSlotContext\.Provider value=\{noImageHeader\}>/);
    const header = fs.readFileSync('src/components/commander/shared/ApprovedWorldHubHeader.jsx', 'utf8');
    expect(jsxH1s(header)).toHaveLength(1);
    expect(header).toMatch(/dashboard && dashboardVenueName && <div[^>]*data-cobalt-page-header=""><h1>/);
    expect(src).toMatch(/dashboardVenueName=\{venueName\}/);
  });

  it('the cashier station suppresses the masthead and owns its single h1', () => {
    const src = fs.readFileSync('pages/commander/cashier.js', 'utf8');
    expect(src).toMatch(/<PageHeaderSlotContext\.Provider value=\{noImageHeader\}>/);
    const shell = fs.readFileSync('src/components/commander/cashier/CashierStationShell.jsx', 'utf8');
    expect(jsxH1s(shell)).toHaveLength(1);
    expect(shell).toMatch(/<h1 id="cashier-station-title"/);
  });

  it('the qr-code exception h1 sits in a return without CommanderLayout', () => {
    const [h1] = jsxH1s(fs.readFileSync('pages/commander/qr-code.js', 'utf8'));
    const ret = [...h1.parents].reverse().find((n) => n.type === 'ReturnStatement');
    let layout = false;
    walk(ret, (n) => { if (n.type === 'JSXElement' && jsxName(n) === 'CommanderLayout') layout = true; });
    expect(layout).toBe(false);
  });

  it('the scanner sees JSX h1 and ignores print templates', () => {
    expect(jsxH1s('const A = () => <div><h1 className="x">T</h1></div>;')).toHaveLength(1);
    expect(jsxH1s('const html = `<html><body><h1>Report</h1></body></html>`;')).toHaveLength(0);
    expect(jsxH1s('const A = () => <h2>T</h2>;')).toHaveLength(0);
  });
});
