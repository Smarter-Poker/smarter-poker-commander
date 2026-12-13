/**
 * E2E REAL-CHROME NETWORK, SERVICE-WORKER & TIMEZONE FLAKE GUARDS (Round 7, R7-4)
 *
 * Prevents regressions of the CI Shard 6/6 real-Chrome failure class (4f1d350 / Issue #32):
 *  1. Uncaught `page.waitForLoadState('networkidle')` in CI browser specs stalls or flakes
 *     under background polling / realtime reconnects -> strictly 0 allowed across all specs
 *     listed in scripts/ci/browser-specs.txt.
 *  2. External-origin `route.abort(...)` emits `net::ERR_BLOCKED_BY_CLIENT.Inspector` in
 *     real Google Chrome -> strictly ratcheted downward per file (no new files, no increases;
 *     hardened specs pinned at 0 and must use local `route.fulfill(...)`).
 *  3. Isolated browser contexts must pass `serviceWorkers: 'block'` and fulfill external
 *     origins locally so CI never hits live internet (Google Fonts, etc.).
 *  4. Report specs must format business dates explicitly in `America/Chicago` instead of
 *     runner-local UTC (`new Date().toISOString().slice(0, 10)` / `.getFullYear()`).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const ROOT = join(__dirname, '..', '..');
const E2E_DIR = join(ROOT, 'tests/e2e');

const SIMULATED_FAULT_ERRORS = new Set([
  'connectionreset',
  'internetdisconnected',
  'connectionrefused',
  'failed',
  'aborted',
  'timedout',
  'namenotresolved',
]);

/**
 * Returns [{ line, text }] for every uncaught `.waitForLoadState('networkidle', ...)` call.
 * A call is considered caught if it is directly chained with `.catch(...)`, handled by a
 * two-argument `.then(..., onRejected)`, or inside a `try { ... } catch` block.
 */
export function findUncaughtNetworkIdleCalls(source, fileName = 'spec.ts') {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const hits = [];

  const isCaught = (callNode) => {
    let cur = callNode;
    while (cur && cur.parent) {
      const parent = cur.parent;
      if (
        ts.isPropertyAccessExpression(parent) &&
        parent.expression === cur &&
        parent.name.text === 'catch' &&
        parent.parent &&
        ts.isCallExpression(parent.parent)
      ) {
        return true;
      }
      if (
        ts.isPropertyAccessExpression(parent) &&
        parent.expression === cur &&
        parent.name.text === 'then' &&
        parent.parent &&
        ts.isCallExpression(parent.parent) &&
        parent.parent.arguments.length >= 2
      ) {
        return true;
      }
      if (ts.isTryStatement(parent) && parent.catchClause) {
        // Ensure callNode is inside the tryBlock, not inside catch/finally
        const start = callNode.getStart(sf);
        if (start >= parent.tryBlock.getStart(sf) && start <= parent.tryBlock.getEnd()) {
          return true;
        }
      }
      if (ts.isFunctionLike(parent)) break;
      cur = parent;
    }
    return false;
  };

  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'waitForLoadState'
    ) {
      const arg0 = node.arguments[0];
      if (arg0 && ts.isStringLiteral(arg0) && arg0.text === 'networkidle') {
        if (!isCaught(node)) {
          hits.push({
            line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
            text: node.getText(sf),
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

/**
 * Returns [{ line, text }] for every external-origin `route.abort(...)` call.
 * Intentional offline / transport-failure simulations (connectionreset, internetdisconnected,
 * connectionrefused, failed, aborted, timedout, namenotresolved) are excluded.
 */
export function findExternalRouteAborts(source, fileName = 'spec.ts') {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const hits = [];

  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'abort'
    ) {
      const arg0 = node.arguments[0];
      const argText = arg0 && ts.isStringLiteral(arg0) ? arg0.text.toLowerCase() : '';
      if (!SIMULATED_FAULT_ERRORS.has(argText)) {
        let isExternal = argText === 'blockedbyclient';
        if (!isExternal) {
          let cur = node.parent;
          while (cur) {
            if (ts.isIfStatement(cur) && /\.origin\b/.test(cur.expression.getText(sf))) {
              isExternal = true;
              break;
            }
            if (ts.isFunctionLike(cur)) break;
            cur = cur.parent;
          }
        }
        if (isExternal) {
          hits.push({
            line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
            text: node.getText(sf),
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

/**
 * Shrink-only ceiling of remaining legacy external-origin `route.abort(...)` calls per spec.
 * Never add a new file or raise an existing count; migrate external routes to `route.fulfill(...)`.
 */
const LEGACY_EXTERNAL_ROUTE_ABORT_MAX = {
  'tests/e2e/accounting-connections.spec.ts': 1,
  'tests/e2e/autoprint-star-tsp100iii.spec.ts': 8,
  'tests/e2e/commander-forms.spec.ts': 3,
  'tests/e2e/commander-metrics.spec.ts': 1,
  'tests/e2e/comps-kiosk-upgrade.spec.ts': 1,
  'tests/e2e/id-scanner-webserial.spec.ts': 1,
  'tests/e2e/member-card-time.spec.ts': 2,
  'tests/e2e/member-directory.spec.ts': 2,
  'tests/e2e/member-player-winback.spec.ts': 4,
  'tests/e2e/phase4-money-roundtrip.spec.ts': 1,
  'tests/e2e/pin-gate.spec.ts': 1,
  'tests/e2e/promotions-compliance.spec.ts': 1,
  'tests/e2e/promotions-operations.spec.ts': 1,
  'tests/e2e/qr-scanner-workflows.spec.ts': 7,
  'tests/e2e/quick-jump-dock.spec.ts': 1,
  'tests/e2e/r3-owner-reports.spec.ts': 1,
  'tests/e2e/reports-systems-lane-a.spec.ts': 1,
  'tests/e2e/reports-systems-lane-b.spec.ts': 1,
  'tests/e2e/reports-systems-lane-d.spec.ts': 1,
  'tests/e2e/reports-systems-lane-e.spec.ts': 1,
  'tests/e2e/reports-systems-lane-f.spec.ts': 1,
  'tests/e2e/reports-systems-polish.spec.ts': 1,
  'tests/e2e/room-opening-authority.spec.ts': 1,
  'tests/e2e/table-tablet-qr-and-verify.spec.ts': 1,
  'tests/e2e/title31-currency-reports.spec.ts': 1,
  'tests/e2e/tournament-director-operations.spec.ts': 1,
  'tests/e2e/tournament-operations-review.spec.ts': 1,
  'tests/e2e/tournament-schedule.spec.ts': 1,
  'tests/e2e/tournament-setup.spec.ts': 1,
  'tests/e2e/tv-hub-device-control.spec.ts': 1,
  'tests/e2e/tv-pair-device.spec.ts': 1,
  'tests/e2e/tv-upgrade-and-streaming.spec.ts': 1,
  'tests/e2e/venue-desk-renderer.spec.ts': 1,
  'tests/e2e/waitlist-boards.spec.ts': 2,
};

const HARDENED_ZERO_ABORT_SPECS = [
  'tests/e2e/player-kiosk-approved.spec.ts',
  'tests/e2e/qr-chaos-stress.spec.ts',
  'tests/e2e/firetv-pro-wall.spec.ts',
  'tests/e2e/commander-visual-contract.spec.ts',
  'tests/e2e/cobalt-dashboard.spec.ts',
  'tests/e2e/reports-systems-lane-c.spec.ts',
  'tests/e2e/reports-systems-r4-r5-workflows.spec.ts',
  'tests/e2e/reports-systems-full-a11y-and-empty.spec.ts',
];

describe('E2E networkidle & external route.abort AST detectors', () => {
  it('flags uncaught waitForLoadState("networkidle") and allows caught calls', () => {
    const src = `
      async function t(page) {
        await page.waitForLoadState('networkidle');
        await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
        try { await page.waitForLoadState('networkidle'); } catch {}
        await page.waitForLoadState('domcontentloaded');
      }
    `;
    const hits = findUncaughtNetworkIdleCalls(src);
    expect(hits).toHaveLength(1);
    expect(hits[0].line).toBe(3);
  });

  it('flags external-origin route.abort() and allows simulated transport errors or fulfill()', () => {
    const src = `
      async function r(route, url, origin) {
        if (url.origin !== origin) return route.abort();
        if (url.origin !== origin) return route.abort('blockedbyclient');
        if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
        if (drop) return route.abort('connectionreset');
        if (offline) return route.abort('internetdisconnected');
      }
    `;
    const hits = findExternalRouteAborts(src);
    expect(hits.map((h) => h.line)).toEqual([3, 4]);
  });
});

describe('CI browser specs network, service-worker & timezone flake law', () => {
  const browserSpecs = readFileSync(join(ROOT, 'scripts/ci/browser-specs.txt'), 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  it('has ZERO uncaught waitForLoadState("networkidle") calls across all CI browser specs', () => {
    expect(browserSpecs.length).toBeGreaterThanOrEqual(50);
    const violations = [];
    for (const rel of browserSpecs) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      for (const hit of findUncaughtNetworkIdleCalls(src, rel)) {
        violations.push(`${rel}:${hit.line} uncaught ${hit.text}`);
      }
    }
    expect(
      violations,
      'Replace uncaught waitForLoadState("networkidle") with deterministic waitForResponse/locator assertions',
    ).toEqual([]);
  });

  it('ratchets external-origin route.abort() downward across tests/e2e/*.spec.ts (no new files, no increases)', () => {
    const specFiles = readdirSync(E2E_DIR)
      .filter((f) => f.endsWith('.spec.ts'))
      .sort()
      .map((f) => `tests/e2e/${f}`);

    const violations = [];
    let total = 0;

    for (const rel of specFiles) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      const hits = findExternalRouteAborts(src, rel);
      total += hits.length;
      const maxAllowed = LEGACY_EXTERNAL_ROUTE_ABORT_MAX[rel] ?? 0;
      if (hits.length > maxAllowed) {
        const lines = hits.map((h) => `L${h.line}`).join(', ');
        violations.push(
          `${rel}: ${hits.length} external route.abort() call(s) exceeds ceiling ${maxAllowed} (${lines}). Use route.fulfill({ status: 204, body: '' }) / 200 text/css instead.`,
        );
      }
    }

    for (const rel of HARDENED_ZERO_ABORT_SPECS) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      expect(findExternalRouteAborts(src, rel), `${rel} must remain at 0 external route.abort()`).toEqual([]);
    }

    const totalCeiling = Object.values(LEGACY_EXTERNAL_ROUTE_ABORT_MAX).reduce((a, b) => a + b, 0);
    expect(violations).toEqual([]);
    expect(total).toBeLessThanOrEqual(totalCeiling);
  });

  it('keeps serviceWorkers: "block", deterministic /members/scan wait, and external fulfill on hardened specs', () => {
    const kiosk = readFileSync(join(ROOT, 'tests/e2e/player-kiosk-approved.spec.ts'), 'utf8');
    expect(kiosk).toContain("waitForResponse((r) => r.url().includes('/members/scan'))");
    expect(kiosk).not.toContain("waitForLoadState('networkidle')");

    const qrChaos = readFileSync(join(ROOT, 'tests/e2e/qr-chaos-stress.spec.ts'), 'utf8');
    expect(qrChaos).toContain('if (url.origin !== origin) return fulfillExternal(route);');

    const fireTv = readFileSync(join(ROOT, 'tests/e2e/firetv-pro-wall.spec.ts'), 'utf8');
    const fireTvContexts = [...fireTv.matchAll(/browser\.newContext\(\{[\s\S]*?\}\)/g)];
    expect(fireTvContexts.length).toBeGreaterThanOrEqual(5);
    for (const m of fireTvContexts) {
      expect(m[0], 'Every Fire TV newContext must block service workers').toContain("serviceWorkers: 'block'");
    }
    expect(fireTv).toContain('if (url.origin !== origin) return fulfillExternal(route);');

    const visual = readFileSync(join(ROOT, 'tests/e2e/commander-visual-contract.spec.ts'), 'utf8');
    expect(visual).toMatch(/test\.use\(\{[^}]*serviceWorkers:\s*'block'/);
    const visualContexts = [...visual.matchAll(/newContext\(\{[\s\S]*?\}\)/g)];
    expect(visualContexts.length).toBeGreaterThanOrEqual(1);
    for (const m of visualContexts) {
      expect(m[0], 'commander-visual-contract newContext must block service workers').toContain("serviceWorkers: 'block'");
    }

    const cobalt = readFileSync(join(ROOT, 'tests/e2e/cobalt-dashboard.spec.ts'), 'utf8');
    const cobaltContexts = [...cobalt.matchAll(/browser\.newContext\(\{[\s\S]*?\}\)/g)];
    expect(cobaltContexts.length).toBeGreaterThanOrEqual(2);
    for (const m of cobaltContexts) {
      expect(m[0], 'cobalt-dashboard newContext must block service workers').toContain("serviceWorkers: 'block'");
    }
  });

  it('formats business dates explicitly in America/Chicago across hardened report specs', () => {
    for (const rel of [
      'tests/e2e/reports-systems-lane-c.spec.ts',
      'tests/e2e/reports-systems-r4-r5-workflows.spec.ts',
      'tests/e2e/reports-systems-full-a11y-and-empty.spec.ts',
    ]) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      expect(src, `${rel} must pin timezoneId: 'America/Chicago'`).toContain("timezoneId: 'America/Chicago'");
      expect(src, `${rel} must not slice UTC toISOString() for local business dates`).not.toContain('new Date().toISOString().slice(0, 10)');
      expect(src, `${rel} must not use runner-local .getFullYear()`).not.toMatch(/\.getFullYear\(\)/);
      expect(src, `${rel} must format dates in America/Chicago`).toContain("timeZone: 'America/Chicago'");
    }
  });
});
