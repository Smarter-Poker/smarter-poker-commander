/**
 * EVERY COMMANDER PAGE AND POPUP IS REGISTERED AND CENSUS-COVERED (Lane B, 2026-12-11)
 *
 * src/components/commander/shared/staffRouteRegistry.js is the one list of
 * Commander routes and popups. The owner kept finding pages and popups that
 * the satin depth had missed because nothing enumerated them: the census
 * iterated PAGE_HEADERS, so a page without a header entry was silently never
 * visited (/commander/table/[id] was such a page). This law closes that gap.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { PAGE_HEADERS } from '../../src/components/commander/shared/pageHeaders.js';
import {
  CENSUS_ROUTES, EXCLUDED_ROUTES, HEADLESS_STAFF_ROUTES, LEGACY_POPUPS, SATIN_DIALOG_IDS,
  STAFF_ROUTE_REGISTRY, routeForPageFile,
} from '../../src/components/commander/shared/staffRouteRegistry.js';

const ROOT = join(__dirname, '..', '..');
const walk = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(jsx?|tsx?)$/.test(name)) out.push(relative(ROOT, p).split('\\').join('/'));
  }
  return out;
};
const PAGE_FILES = walk(join(ROOT, 'pages/commander')).sort();
const POPUP_SCOPE = [...PAGE_FILES, ...walk(join(ROOT, 'src/components/commander'))]
  .filter((f) => !/src\/components\/commander\/shared\/(Satin\.jsx|staffRouteRegistry\.js)$/.test(f));
const DIALOG_ROOT = /role=["']dialog["']|role=\{["']dialog["']\}|<dialog[\s>]/g;

describe('staff route registry', () => {
  const registered = new Map(STAFF_ROUTE_REGISTRY.map((r) => [r.route, r]));

  it('registers every route once', () => {
    expect(registered.size).toBe(STAFF_ROUTE_REGISTRY.length);
  });

  it('every page file under pages/commander/** is registered', () => {
    const missing = PAGE_FILES.map((f) => [f, routeForPageFile(f)]).filter(([, r]) => !registered.has(r));
    expect(missing.map(([f, r]) => `${f} -> ${r}`),
      'Add the route to PAGE_HEADERS (staff page with a masthead), HEADLESS_STAFF_ROUTES or EXCLUDED_ROUTES (with a reason)').toEqual([]);
  });

  it('every registered route has a page file', () => {
    const routes = new Set(PAGE_FILES.map(routeForPageFile));
    expect(STAFF_ROUTE_REGISTRY.filter((r) => !routes.has(r.route)).map((r) => r.route)).toEqual([]);
  });

  it('every route is census-covered or excluded with a reason, never both', () => {
    for (const r of STAFF_ROUTE_REGISTRY) {
      if (r.census === 'header') expect(PAGE_HEADERS[r.route], r.route).toBeTruthy();
      else expect(String(r.reason || '').length, `${r.route} needs a reason`).toBeGreaterThan(10);
    }
    const headers = Object.keys(PAGE_HEADERS);
    for (const route of [...Object.keys(EXCLUDED_ROUTES), ...Object.keys(HEADLESS_STAFF_ROUTES)]) {
      expect(headers, `${route} cannot be both registered and excluded`).not.toContain(route);
    }
    expect(Object.keys(EXCLUDED_ROUTES).filter((r) => HEADLESS_STAFF_ROUTES[r])).toEqual([]);
    expect(CENSUS_ROUTES).toEqual([...headers, ...Object.keys(HEADLESS_STAFF_ROUTES)]);
  });

  it('a CommanderLayout staff page is never excluded from the census', () => {
    const excludedLayoutPages = PAGE_FILES
      .filter((f) => EXCLUDED_ROUTES[routeForPageFile(f)] && !routeForPageFile(f).startsWith('/commander/displays/'))
      .filter((f) => /<CommanderLayout[\s>]/.test(readFileSync(join(ROOT, f), 'utf8')));
    // TV display pages wrap only their unavailable state in CommanderLayout;
    // every other CommanderLayout page is a staff page the census must visit.
    expect(excludedLayoutPages).toEqual([]);
  });

  it('the signed-in staff census iterates this registry, not a private list', () => {
    const spec = readFileSync(join(ROOT, 'tests/e2e/staff-headers.spec.ts'), 'utf8');
    expect(spec).toContain("from '../../src/components/commander/shared/staffRouteRegistry.js'");
    expect(spec).toMatch(/for \(const route of CENSUS_ROUTES\)/);
    expect(spec).toMatch(/const MIN_VISITED = CENSUS_ROUTES\.length/);
    expect(spec).not.toMatch(/Object\.keys\(PAGE_HEADERS\)/);
  });
});

describe('popup registry', () => {
  const counts = Object.fromEntries(POPUP_SCOPE
    .map((f) => [f, (readFileSync(join(ROOT, f), 'utf8').match(DIALOG_ROOT) || []).length])
    .filter(([, n]) => n > 0));
  const legacy = Object.fromEntries(LEGACY_POPUPS.map((p) => [p.file, p]));

  it('ids are unique', () => {
    const ids = [...LEGACY_POPUPS.map((p) => p.id), ...Object.keys(SATIN_DIALOG_IDS)];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every raw role="dialog" / <dialog> popup is registered with its exact count (may only shrink)', () => {
    const drift = [];
    for (const [file, n] of Object.entries(counts)) {
      const entry = legacy[file];
      if (!entry) drift.push(`${file}: ${n} unregistered raw dialog(s). Build it with SatinDialog and register its id in SATIN_DIALOG_IDS`);
      else if (n > entry.count) drift.push(`${file}: grew from ${entry.count} to ${n}. Use SatinDialog for the new popup`);
      else if (n < entry.count) drift.push(`${file}: fell from ${entry.count} to ${n}. Lower its LEGACY_POPUPS count`);
    }
    for (const p of LEGACY_POPUPS) if (!counts[p.file]) drift.push(`${p.file}: no raw dialog left. Delete its LEGACY_POPUPS entry`);
    expect(drift).toEqual([]);
  });

  it('every SatinDialog id in source is registered, and every registered id is used where it says', () => {
    const used = new Map();
    for (const f of POPUP_SCOPE) {
      const src = readFileSync(join(ROOT, f), 'utf8');
      for (const m of src.matchAll(/<SatinDialog[^>]*?\bid=["']([^"']+)["']/gs)) used.set(m[1], f);
      expect(src.match(/<SatinDialog(?![^>]*\bid=["'])[\s>]/), `${f}: SatinDialog needs a literal registered id`).toBeNull();
    }
    expect([...used.keys()].filter((id) => !SATIN_DIALOG_IDS[id])).toEqual([]);
    for (const [id, file] of Object.entries(SATIN_DIALOG_IDS)) expect(used.get(id), id).toBe(file);
  });

  // Shrink-only ledger of remaining legacy `fixed inset-0` modal backdrops in
  // pages/commander/** that lack `role="dialog"` / `<dialog>` / `SatinDialog`.
  // Migrate a modal to SatinDialog, then lower or delete its entry here.
  // Never add a new file or raise an existing count.
  const LEGACY_UNREGISTERED_MODAL_BACKDROPS = {
    'pages/commander/comps.js': 3,
    'pages/commander/high-hands.js': 1,
    'pages/commander/leaderboard-builder.js': 1,
    'pages/commander/members/[id].js': 2,
    'pages/commander/td/[tournamentId]/clock.js': 2,
    'pages/commander/td/[tournamentId]/color-up.js': 1,
    'pages/commander/td/[tournamentId]/dealers.js': 1,
    'pages/commander/td/[tournamentId]/index.js': 6,
    'pages/commander/td/[tournamentId]/payouts.js': 1,
    'pages/commander/td/[tournamentId]/results.js': 1,
    'pages/commander/td/[tournamentId]/tables.js': 6,
    'pages/commander/time-billing.js': 1,
    'pages/commander/tournament-maintenance.js': 2,
    'pages/commander/tournament-settings.js': 1,
  };

  it('no page under pages/commander/** adds an unregistered fixed inset-0 modal backdrop missing role="dialog" / SatinDialog', () => {
    const found = {};
    for (const f of PAGE_FILES) {
      const lines = readFileSync(join(ROOT, f), 'utf8').split('\n');
      let missingCount = 0;
      for (let i = 0; i < lines.length; i += 1) {
        if (/\bfixed\b/.test(lines[i]) && /\binset-0\b/.test(lines[i])) {
          const windowTxt = lines.slice(Math.max(0, i - 2), Math.min(lines.length, i + 15)).join('\n');
          const hasDialogRole = /role=["']dialog["']|role=\{["']dialog["']\}|<dialog[\s>]|<SatinDialog[\s>]/.test(windowTxt);
          if (!hasDialogRole) missingCount += 1;
        }
      }
      if (missingCount > 0) found[f] = missingCount;
    }

    const drift = [];
    for (const [file, n] of Object.entries(found)) {
      const allowed = LEGACY_UNREGISTERED_MODAL_BACKDROPS[file];
      if (!allowed) {
        drift.push(`${file}: ${n} unregistered fixed inset-0 modal backdrop(s) missing role="dialog". Build with SatinDialog and register in SATIN_DIALOG_IDS.`);
      } else if (n > allowed) {
        drift.push(`${file}: unregistered fixed inset-0 backdrops grew from ${allowed} to ${n}. Use SatinDialog instead.`);
      } else if (n < allowed) {
        drift.push(`${file}: fell from ${allowed} to ${n}. Lower LEGACY_UNREGISTERED_MODAL_BACKDROPS in staffRouteRegistry.law.test.js.`);
      }
    }
    for (const file of Object.keys(LEGACY_UNREGISTERED_MODAL_BACKDROPS)) {
      if (!found[file]) {
        drift.push(`${file}: 0 unregistered fixed inset-0 backdrops remain. Delete its LEGACY_UNREGISTERED_MODAL_BACKDROPS entry.`);
      }
    }
    expect(drift).toEqual([]);
  });
});

describe('census floor', () => {
  it('never covers fewer than the 85 header routes the census proved on 2026-11-28', () => {
    expect(CENSUS_ROUTES.length).toBeGreaterThanOrEqual(86);
  });
});
