// @vitest-environment jsdom
/**
 * PERMANENT REGRESSION & FORENSIC ROOT-CAUSE LAW SUITE - Phase 9 Lane B (2026-12-29)
 *
 * Covers P9-06 through P9-09 end-to-end:
 *  - P9-06 & P9-08: Dual-mode `TableBalanceAdvisorDrawer` (`mode="cash"` vs `mode="tournament"`
 *    forwarding `tournament_id`, `SatinButton` controls), dynamic mount on `pages/commander/must-move.js`
 *    and `pages/commander/td/[tournamentId]/tables.js`, dynamic `HandForHandBarrierCard` mount on
 *    `td/[tournamentId]/tables.js`, and on-demand `import(...)` split for `receiptTemplates`.
 *  - P9-07: `// @ts-check` + `readAllPages` paged session aggregation in `pages/api/loyalty/arena-flywheel.js`
 *    (verified with a real 2,100-session 3-page invocation proving zero 1,000-row cap),
 *    `MemberArenaFlywheelPanel.jsx` behavioral UI & ring-fence verification, and `pages/commander/members/[id].js`
 *    dynamic mount + on-demand `registerPdf417Fallback`/`registerFaceReader`/`cardTimeSlip`/`receiptTemplates`
 *    splits + `useVisibilityPolling`.
 *  - P9-09: `PrivateTableBookingModal` dynamic mount + `useVisibilityPolling` on `pages/commander/tables.js`,
 *    `NvrCameraBookmarkLink` integration inside `SurveillanceBookmarksPanel.jsx`, and on-demand
 *    `SandboxIsolationAuditCard.jsx` inside `SystemInfoDetails.jsx` calling `/api/commander/floor/sandbox-status`
 *    (including HTTP 503 graceful `role="status"` handling).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ts from 'typescript';
import { scan as scanTitleCase } from '../../scripts/title-case-scan.mjs';

globalThis.React = React;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── Shared mocks for API + UI behavioral tests ──
const mockState = vi.hoisted(() => ({
  staff: null,
  user: null,
  tables: {},
  tableSessionPageCalls: 0,
  commanderFetchMock: vi.fn(),
}));

function buildPagedSupabaseQuery(tableName) {
  const filters = [];
  let gtFilter = null;
  let orderSpec = null;
  let rowLimit = null;
  let singleMode = false;

  const evaluate = () => {
    if (tableName === 'commander_table_sessions') {
      mockState.tableSessionPageCalls += 1;
    }
    let rows = [...(mockState.tables[tableName] || [])].map((r) => ({ ...r }));
    for (const fn of filters) {
      rows = rows.filter(fn);
    }
    if (gtFilter) {
      const { col, val } = gtFilter;
      rows = rows.filter((r) => String(r?.[col] ?? '') > String(val));
    }
    if (orderSpec) {
      const { col, ascending } = orderSpec;
      rows.sort((a, b) => {
        const cmp = String(a?.[col] ?? '').localeCompare(String(b?.[col] ?? ''));
        return ascending ? cmp : -cmp;
      });
    }
    // Enforce PostgREST's real 1,000-row ceiling per HTTP request!
    const effectiveLimit = rowLimit !== null ? Math.min(1000, rowLimit) : 1000;
    rows = rows.slice(0, effectiveLimit);
    if (singleMode) {
      return { data: rows[0] || null, error: null };
    }
    return { data: rows, error: null };
  };

  const builder = {
    select() {
      return builder;
    },
    eq(col, val) {
      filters.push((r) => String(r?.[col]) === String(val));
      return builder;
    },
    in(col, vals) {
      const set = new Set((vals || []).map((v) => String(v)));
      filters.push((r) => set.has(String(r?.[col])));
      return builder;
    },
    gt(col, val) {
      gtFilter = { col, val };
      return builder;
    },
    order(col, opts = {}) {
      orderSpec = { col, ascending: opts.ascending !== false };
      return builder;
    },
    limit(n) {
      rowLimit = Number(n);
      return builder;
    },
    maybeSingle() {
      singleMode = true;
      return Promise.resolve(evaluate());
    },
    single() {
      singleMode = true;
      return Promise.resolve(evaluate());
    },
    then(onOk, onErr) {
      return Promise.resolve(evaluate()).then(onOk, onErr);
    },
  };
  return builder;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (tableName) => buildPagedSupabaseQuery(tableName),
  }),
}));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({
  requireServiceRoleKey: () => 'unit-test-service-role-key',
}));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));
vi.mock('../../src/lib/commander/auth', () => ({
  extractCommanderApiKey: () => '',
  guardStaff: async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Auth Required' } });
      return null;
    }
    return mockState.staff;
  },
  guardUser: async (_req, res) => {
    if (!mockState.user) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Player Auth Required' } });
      return null;
    }
    return mockState.user;
  },
}));
vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: (...args) => mockState.commanderFetchMock(...args),
}));

import TableBalanceAdvisorDrawer from '../../src/components/commander/floor/TableBalanceAdvisorDrawer.jsx';
import MemberArenaFlywheelPanel from '../../src/components/commander/members/MemberArenaFlywheelPanel.jsx';
import SurveillanceBookmarksPanel from '../../src/components/commander/incidents/SurveillanceBookmarksPanel.jsx';
import SandboxIsolationAuditCard from '../../src/components/commander/system/SandboxIsolationAuditCard.jsx';
import arenaFlywheelHandler, {
  RING_FENCE_NOTICE,
  POINTS_PER_LIVE_HOUR,
} from '../../pages/api/loyalty/arena-flywheel.js';

function invokeApi(handler, { method = 'GET', query = {}, headers = {} } = {}) {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(k, v) {
      this.headers[String(k).toLowerCase()] = v;
      return this;
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(payload) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
  };
  return handler({ method, query, headers }, res).then(() => res);
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function getStaticImportSpecifiers(relPath) {
  const src = read(relPath);
  const sf = ts.createSourceFile(relPath, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX);
  const out = [];
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      out.push(stmt.moduleSpecifier.text);
    }
  }
  return out;
}

const LANE_B_MODIFIED_AND_NEW_FILES = [
  'src/components/commander/floor/TableBalanceAdvisorDrawer.jsx',
  'pages/commander/must-move.js',
  'pages/commander/td/[tournamentId]/tables.js',
  'pages/api/loyalty/arena-flywheel.js',
  'src/components/commander/members/MemberArenaFlywheelPanel.jsx',
  'pages/commander/members/[id].js',
  'pages/commander/tables.js',
  'src/components/commander/incidents/SurveillanceBookmarksPanel.jsx',
  'src/components/commander/system/SandboxIsolationAuditCard.jsx',
  'src/components/commander/system/SystemInfoDetails.jsx',
];

const LANE_B_NEW_AND_REWRITTEN_FILES = [
  'src/components/commander/floor/TableBalanceAdvisorDrawer.jsx',
  'pages/api/loyalty/arena-flywheel.js',
  'src/components/commander/members/MemberArenaFlywheelPanel.jsx',
  'src/components/commander/incidents/SurveillanceBookmarksPanel.jsx',
  'src/components/commander/system/SandboxIsolationAuditCard.jsx',
];

describe('Phase 9 Lane B: P9-06, P9-07, P9-08 & P9-09 Permanent Law Suite', () => {
  let container;
  let root;

  beforeEach(() => {
    mockState.staff = { id: 'staff-901', venue_id: 101, role: 'manager', display_name: 'Floor Lead' };
    mockState.user = null;
    mockState.tables = {};
    mockState.tableSessionPageCalls = 0;
    mockState.commanderFetchMock.mockReset();

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // P9-06 & P9-08: Dual-Mode TableBalanceAdvisorDrawer, HandForHandBarrierCard,
  //                and On-Demand receiptTemplates Split on TD Tables
  // ═══════════════════════════════════════════════════════════════════════════
  describe('P9-06 & P9-08: Dual-Mode TableBalanceAdvisorDrawer, HandForHandBarrierCard & TD receiptTemplates Split', () => {
    it('supports both mode="cash" and mode="tournament" with tournament_id forwarding and SatinButton controls', async () => {
      mockState.commanderFetchMock.mockImplementation(async (url) => {
        if (String(url).includes('mode=tournament')) {
          return jsonResponse(200, {
            success: true,
            data: {
              mode: 'tournament',
              table_summaries: [{ table_number: 1 }, { table_number: 2 }],
              recommendations: [
                {
                  step: 1,
                  type: 'tournament_balance',
                  from_table: 2,
                  from_seat: 8,
                  to_table: 1,
                  to_seat: 3,
                  player_name: 'Elena Rivers',
                  reason: 'Balance Table 2 (9 -> 8) To Table 1 (7 -> 8)',
                },
              ],
            },
          });
        }
        return jsonResponse(200, {
          success: true,
          data: {
            mode: 'cash',
            table_summaries: [{ table_number: 4 }, { table_number: 5 }],
            recommendations: [
              {
                step: 1,
                type: 'cash_must_move',
                from_table: 5,
                from_seat: 2,
                to_table: 4,
                to_seat: 7,
                player_name: 'Marcus Cole',
                reason: 'Must-Move Feeder Table 5 -> Main Table 4 Seat 7',
              },
            ],
          },
        });
      });

      // 1. Default cash mode preserves ?mode=cash&venue_id=...
      await act(async () => {
        root.render(React.createElement(TableBalanceAdvisorDrawer, { venueId: 101, onClose: () => { /* close */ } }));
      });

      expect(mockState.commanderFetchMock).toHaveBeenCalledTimes(1);
      expect(mockState.commanderFetchMock.mock.calls[0][0]).toBe(
        '/api/commander/tables/balance-advisor?mode=cash&venue_id=101',
      );
      expect(container.textContent).toContain('Table Balance & Must-Move Advisor');
      expect(container.textContent).toContain('Marcus Cole');
      expect(container.textContent).toContain('Must-Move');

      const refreshBtn = container.querySelector('[data-testid="table-balance-advisor-refresh"]');
      expect(refreshBtn).toBeTruthy();
      expect(refreshBtn.className).toContain('cmd-satin-btn');

      // 2. Tournament mode without tournamentId does NOT issue an invalid network fetch
      mockState.commanderFetchMock.mockClear();
      await act(async () => {
        root.render(
          React.createElement(TableBalanceAdvisorDrawer, {
            mode: 'tournament',
            tournamentId: null,
            venueId: 101,
          }),
        );
      });
      expect(mockState.commanderFetchMock).not.toHaveBeenCalled();

      // 3. Tournament mode WITH tournamentId forwards ?mode=tournament&tournament_id=...&venue_id=...
      await act(async () => {
        root.render(
          React.createElement(TableBalanceAdvisorDrawer, {
            mode: 'tournament',
            tournamentId: '77777777-8888-4999-8aaa-bbbbbbbbbbbb',
            venueId: 101,
            onClose: () => { /* close */ },
          }),
        );
      });

      expect(mockState.commanderFetchMock).toHaveBeenCalledTimes(1);
      expect(mockState.commanderFetchMock.mock.calls[0][0]).toBe(
        '/api/commander/tables/balance-advisor?mode=tournament&tournament_id=77777777-8888-4999-8aaa-bbbbbbbbbbbb&venue_id=101',
      );
      expect(container.textContent).toContain('Tournament Table Balance & Break Advisor');
      expect(container.textContent).toContain('TDA Seat-Spread & Table-Break Move Recommendations');
      expect(container.textContent).toContain('Elena Rivers');
      expect(container.textContent).toContain('TDA Balance');

      // Drawer source has zero raw <button> tags
      const drawerSrc = read('src/components/commander/floor/TableBalanceAdvisorDrawer.jsx');
      expect(drawerSrc).not.toMatch(/<button\b/);
      expect(drawerSrc).toContain('SatinButton');
    });

    it('dynamically mounts TableBalanceAdvisorDrawer on must-move.js and BOTH TableBalanceAdvisorDrawer + HandForHandBarrierCard on td/[tournamentId]/tables.js with on-demand receiptTemplates split', () => {
      const mustMoveSrc = read('pages/commander/must-move.js');
      expect(mustMoveSrc).toMatch(
        /const\s+TableBalanceAdvisorDrawer\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/src\/components\/commander\/floor\/TableBalanceAdvisorDrawer['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}/,
      );
      expect(mustMoveSrc).toContain('data-testid="must-move-balance-advisor-toggle"');
      expect(mustMoveSrc).toContain('Balance &amp; Must-Move Advisor');
      expect(mustMoveSrc).toMatch(/<TableBalanceAdvisorDrawer[\s\S]*?mode="cash"[\s\S]*?venueId=\{venueId\}/);

      const tdTablesSrc = read('pages/commander/td/[tournamentId]/tables.js');
      expect(tdTablesSrc).toMatch(
        /const\s+TableBalanceAdvisorDrawer\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/\.\.\/\.\.\/src\/components\/commander\/floor\/TableBalanceAdvisorDrawer['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}/,
      );
      expect(tdTablesSrc).toMatch(
        /const\s+HandForHandBarrierCard\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/\.\.\/\.\.\/src\/components\/commander\/td\/HandForHandBarrierCard['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}/,
      );
      expect(tdTablesSrc).toContain('data-testid="td-tables-balance-advisor-toggle"');
      expect(tdTablesSrc).toContain('TDA Balance Advisor');
      expect(tdTablesSrc).toMatch(/<HandForHandBarrierCard[\s\S]*?tournamentId=\{tournamentId\}[\s\S]*?canManageDirector=\{true\}/);
      expect(tdTablesSrc).toMatch(
        /<TableBalanceAdvisorDrawer[\s\S]*?mode="tournament"[\s\S]*?tournamentId=\{tournamentId\}/,
      );

      // Static top-level receiptTemplates import MUST be eliminated on td/[tournamentId]/tables.js
      const tdStaticImports = getStaticImportSpecifiers('pages/commander/td/[tournamentId]/tables.js');
      expect(tdStaticImports.some((spec) => spec.includes('receiptTemplates'))).toBe(false);
      expect(tdTablesSrc).toContain("import('../../../../src/lib/commander/receiptTemplates')");
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // P9-07: arena-flywheel.js @ts-check + 2,100-Row Paged Read,
  //        MemberArenaFlywheelPanel.jsx, and members/[id].js Splits & Polling
  // ═══════════════════════════════════════════════════════════════════════════
  describe('P9-07: arena-flywheel.js 2,100-Session Paged Read, MemberArenaFlywheelPanel & members/[id].js Cold-Boot Splits', () => {
    it('enforces // @ts-check with 0 TypeScript diagnostics and aggregates > 1,000 sessions (2,100 rows across 3 pages) with zero truncation', async () => {
      const apiRel = 'pages/api/loyalty/arena-flywheel.js';
      const apiAbs = path.join(ROOT, apiRel);
      const apiSrc = read(apiRel);

      expect(apiSrc.startsWith('// @ts-check\n')).toBe(true);
      expect(apiSrc).not.toMatch(/@ts-ignore|@ts-expect-error/);
      expect(apiSrc).toContain('readAllPages');
      expect(apiSrc).not.toContain('.limit(1000)');

      // Semantic checkJs verification via TypeScript Compiler API
      const program = ts.createProgram([apiAbs], {
        allowJs: true,
        checkJs: true,
        noEmit: true,
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        skipLibCheck: true,
      });
      const sf = program.getSourceFile(apiAbs);
      expect(sf).toBeTruthy();
      const diags = [
        ...program.getSyntacticDiagnostics(sf),
        ...program.getSemanticDiagnostics(sf),
      ];
      expect(
        diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
      ).toEqual([]);

      // Seed 2,100 live sessions (6 minutes = 0.1h each => 210.0 exact live hours => 5,250 live tier points => Diamond!)
      const userId = '11111111-2222-4333-8444-555555555555';
      const memberVenue101 = 'aaaaaaaa-1111-4111-8111-111111111101';
      const memberVenue202 = 'bbbbbbbb-2222-4222-8222-222222222202';
      const memberVenue303 = 'cccccccc-3333-4333-8333-333333333303';

      mockState.tables.commander_members = [
        { id: memberVenue101, venue_id: 101, user_id: userId, total_hours_played: 12 },
        { id: memberVenue202, venue_id: 202, user_id: userId, total_hours_played: 10 },
        { id: memberVenue303, venue_id: 303, user_id: userId, total_hours_played: 8 },
      ];
      mockState.tables.commander_table_sessions = Array.from({ length: 2100 }, (_, idx) => {
        const venuePool = [
          { vid: 101, mid: memberVenue101 },
          { vid: 202, mid: memberVenue202 },
          { vid: 303, mid: memberVenue303 },
        ];
        const pick = venuePool[idx % 3];
        return {
          id: `sess-${String(idx + 1).padStart(5, '0')}`,
          venue_id: pick.vid,
          member_id: pick.mid,
          duration_minutes: 6,
          status: 'completed',
        };
      });
      mockState.tables.profiles = [
        { id: userId, display_name: 'Volume Grinder', total_hands_played: 2000, vip_tier: 'platinum' }, // +100 online pts
      ];

      const res = await invokeApi(arenaFlywheelHandler, {
        method: 'GET',
        query: { venue_id: '101', member_id: memberVenue101 },
        headers: { 'x-staff-session': 'signed-session' },
      });

      expect(res.statusCode).toBe(200);
      expect(mockState.tableSessionPageCalls).toBe(3); // 1000 + 1000 + 100
      expect(res.body.data).toMatchObject({
        auth_mode: 'staff',
        venue_id: 101,
        live_sessions_count: 2100,
        partnered_venue_count: 3,
        live_hours: 210,
        live_tier_points: 210 * POINTS_PER_LIVE_HOUR, // 5,250
        online_hands_played: 2000,
        online_tier_points: 100,
        total_tier_points: 5350,
        vip_tier: 'Diamond',
        next_tier: null,
        tier_progress_pct: 100,
        real_money_ring_fenced: true,
        ring_fence_notice: RING_FENCE_NOTICE,
      });
    });

    it('renders MemberArenaFlywheelPanel with VIP tier, progressbar, benefits & statutory ring-fence notice', async () => {
      const memberUuid = 'aaaaaaaa-1111-4111-8111-111111111101';
      mockState.commanderFetchMock.mockResolvedValueOnce(
        jsonResponse(200, {
          success: true,
          data: {
            vip_tier: 'Platinum',
            total_tier_points: 3100,
            live_hours: 112,
            live_tier_points: 2800,
            online_hands_played: 6000,
            online_tier_points: 300,
            partnered_venue_count: 2,
            next_tier: 'Diamond',
            points_to_next_tier: 1900,
            tier_progress_pct: 24,
            unlocked_benefits: [
              'Digital Smarter.Poker Club Card & Mobile Waitlist Check-In',
              'Priority Waitlist Seating Queue & Reserved Feature-Table Eligibility',
            ],
            ring_fence_notice: RING_FENCE_NOTICE,
          },
        }),
      );

      await act(async () => {
        root.render(
          React.createElement(MemberArenaFlywheelPanel, {
            memberId: memberUuid,
            venueId: 101,
          }),
        );
      });

      expect(mockState.commanderFetchMock).toHaveBeenCalledTimes(1);
      expect(mockState.commanderFetchMock.mock.calls[0][0]).toBe(
        `/api/commander/loyalty/arena-flywheel?member_id=${memberUuid}&venue_id=101`,
      );

      const panel = container.querySelector('[data-testid="member-arena-flywheel-panel"]');
      expect(panel).toBeTruthy();
      expect(container.querySelector('[data-testid="flywheel-vip-tier-badge"]')?.textContent).toBe('Platinum');
      expect(container.querySelector('[data-testid="flywheel-total-points"]')?.textContent).toBe('3,100');
      expect(container.querySelector('[data-testid="flywheel-live-hours"]')?.textContent).toContain('112.0h');
      expect(container.querySelector('[data-testid="flywheel-partnered-venues"]')?.textContent).toBe('2');
      expect(container.querySelector('[data-testid="flywheel-ring-fence-notice"]')?.textContent).toBe(
        RING_FENCE_NOTICE,
      );

      const progressBar = container.querySelector('[role="progressbar"]');
      expect(progressBar).toBeTruthy();
      expect(progressBar.getAttribute('aria-valuenow')).toBe('24');
      expect(progressBar.getAttribute('aria-valuemin')).toBe('0');
      expect(progressBar.getAttribute('aria-valuemax')).toBe('100');
    });

    it('dynamically mounts MemberArenaFlywheelPanel on members/[id].js, splits heavy scanner/print imports on demand, and wires useVisibilityPolling', () => {
      const memberDetailSrc = read('pages/commander/members/[id].js');

      expect(memberDetailSrc).toMatch(
        /const\s+MemberArenaFlywheelPanel\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/\.\.\/src\/components\/commander\/members\/MemberArenaFlywheelPanel['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}/,
      );
      expect(memberDetailSrc).toContain('<MemberArenaFlywheelPanel');

      // Zero cold-boot static imports of PDF417, FaceReader, cardTimeSlip, or receiptTemplates
      const memberStaticImports = getStaticImportSpecifiers('pages/commander/members/[id].js');
      expect(memberStaticImports.some((spec) => spec.includes('registerPdf417Fallback'))).toBe(false);
      expect(memberStaticImports.some((spec) => spec.includes('registerFaceReader'))).toBe(false);
      expect(memberStaticImports.some((spec) => spec.includes('cardTimeSlip'))).toBe(false);
      expect(memberStaticImports.some((spec) => spec.includes('receiptTemplates'))).toBe(false);

      // All 4 are loaded via on-demand dynamic import(...)
      expect(memberDetailSrc).toContain("import('../../../src/lib/idscan/registerPdf417Fallback')");
      expect(memberDetailSrc).toContain("import('../../../src/lib/idscan/registerFaceReader')");
      expect(memberDetailSrc).toContain("import('../../../src/lib/commander/cardTimeSlip')");
      expect(memberDetailSrc).toContain("import('../../../src/lib/commander/receiptTemplates')");

      // Visibility-aware background polling wired
      expect(memberDetailSrc).toContain("import useVisibilityPolling from '../../../src/hooks/useVisibilityPolling'");
      expect(memberDetailSrc).toMatch(/\buseVisibilityPolling\s*\(/);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // P9-09: PrivateTableBookingModal + useVisibilityPolling on tables.js,
  //        NvrCameraBookmarkLink in SurveillanceBookmarksPanel, and
  //        SandboxIsolationAuditCard in SystemInfoDetails
  // ═══════════════════════════════════════════════════════════════════════════
  describe('P9-09: PrivateTableBookingModal on open-game.js, useVisibilityPolling on tables.js, NvrCameraBookmarkLink in SurveillanceBookmarksPanel & SandboxIsolationAuditCard', () => {
    it('dynamically mounts PrivateTableBookingModal on pages/commander/open-game.js and migrates background polling to useVisibilityPolling on pages/commander/tables.js', () => {
      const openGameSrc = read('pages/commander/open-game.js');
      const tablesSrc = read('pages/commander/tables.js');

      expect(openGameSrc).toMatch(
        /const\s+PrivateTableBookingModal\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/src\/components\/commander\/tables\/PrivateTableBookingModal['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}/,
      );
      expect(openGameSrc).toContain('data-testid="open-private-table-booking-btn"');
      expect(openGameSrc).toContain('Private Bookings');
      expect(openGameSrc).toContain('<PrivateTableBookingModal');

      expect(tablesSrc).toContain("import useVisibilityPolling from '../../src/hooks/useVisibilityPolling'");
      expect(tablesSrc).toContain('useVisibilityPolling(fetchTables, 30000');
      expect(tablesSrc).not.toContain('setInterval(');
    });

    it('renders NvrCameraBookmarkLink ("Open Camera (T-30s)") and Copy Timecode control inside SurveillanceBookmarksPanel bookmark rows', async () => {
      mockState.commanderFetchMock.mockResolvedValueOnce(
        jsonResponse(200, {
          success: true,
          data: {
            bookmarks: [
              {
                id: 'bm-501',
                camera_channel: 'CAM-TBL-05',
                table_number: 5,
                event_type: 'hand_dispute',
                event_utc: '2026-12-29T04:15:30.000Z',
                vms_provider: 'unifi_protect',
                clip_jump_url: 'https://nvr.austinclub.example/protect/timelapse/CAM-TBL-05?start=1798517700000&end=1798517790000',
                notes: 'River All-In Pot Verification',
              },
            ],
          },
        }),
      );

      await act(async () => {
        root.render(React.createElement(SurveillanceBookmarksPanel, { venueId: 101 }));
      });

      const toggleBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Open NVR Bookmarks'),
      );
      expect(toggleBtn).toBeTruthy();

      await act(async () => {
        toggleBtn.click();
      });

      const nvrLink = container.querySelector('[data-testid="surveillance-nvr-link-bm-501"]');
      expect(nvrLink).toBeTruthy();
      expect(nvrLink.textContent).toContain('Open Camera (T-30s)');
      expect(nvrLink.getAttribute('href')).toContain('https://nvr.austinclub.example/protect/timelapse/CAM-TBL-05');

      const copyBtn = container.querySelector('[data-testid="surveillance-copy-link-bm-501"]');
      expect(copyBtn).toBeTruthy();
      expect(copyBtn.textContent).toContain('Copy Timecode');
    });

    it('dynamically mounts SandboxIsolationAuditCard in SystemInfoDetails.jsx and renders both 200 audit facts and 503 role="status" unavailable notice', async () => {
      const sysDetailsSrc = read('src/components/commander/system/SystemInfoDetails.jsx');
      expect(sysDetailsSrc).toMatch(
        /const\s+SandboxIsolationAuditCard\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\/SandboxIsolationAuditCard['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}/,
      );
      expect(sysDetailsSrc).toContain('data-testid="sysinfo-toggle-sandbox-audit"');
      expect(sysDetailsSrc).toContain('Sandbox Isolation Audit');
      expect(sysDetailsSrc).toContain('<SandboxIsolationAuditCard');

      // 1. 200 OK isolated production venue audit
      mockState.commanderFetchMock.mockResolvedValueOnce(
        jsonResponse(200, {
          success: true,
          data: {
            venue_id: 101,
            venue_found: true,
            venue_is_sandbox: false,
            commander_enabled: true,
            tables_total: 18,
            tables_not_sandbox: 18,
            dealers_total: 24,
            dealers_not_sandbox: 24,
            members_total: 1450,
            members_not_sandbox: 1450,
            members_with_balance: 312,
            cash_transactions: 8420,
            comp_transactions: 940,
            time_purchases: 5110,
            card_time_receipts: 410,
            jackpot_ledger: 125,
            tournaments: 62,
            timed_sessions: 12400,
            seats_with_buyin: 38,
            open_games: 6,
            active_waitlist: 14,
            occupied_table_seats: 51,
            open_floor_calls: 1,
          },
        }),
      );

      await act(async () => {
        root.render(React.createElement(SandboxIsolationAuditCard, { venueId: 101 }));
      });

      expect(mockState.commanderFetchMock).toHaveBeenCalledWith(
        '/api/commander/floor/sandbox-status?venue_id=101',
        expect.any(Object),
      );
      expect(container.querySelector('[data-testid="sandbox-isolation-audit-card"]')).toBeTruthy();
      expect(container.querySelector('[data-testid="sandbox-isolation-mode-badge"]')?.textContent).toBe(
        'Isolated Production Venue',
      );
      expect(container.textContent).toContain('8,420');

      // 2. 503 Sandbox Status Unavailable -> clean role="status" message
      mockState.commanderFetchMock.mockResolvedValueOnce(
        jsonResponse(503, {
          success: false,
          error: 'Sandbox Status Unavailable',
        }),
      );

      const refreshBtn = container.querySelector('[data-testid="sandbox-isolation-audit-refresh"]');
      await act(async () => {
        refreshBtn.click();
      });

      const statusBox = container.querySelector('[data-testid="sandbox-audit-unavailable"]');
      expect(statusBox).toBeTruthy();
      expect(statusBox.getAttribute('role')).toBe('status');
      expect(statusBox.textContent).toContain('Sandbox Status Unavailable');
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // Cobalt Palette, Title Case, Dash & Catch Hygiene Laws
  // ═══════════════════════════════════════════════════════════════════════════
  describe('Commander Cobalt Palette, Title Case & Structural Hygiene Across Lane B Files', () => {
    it('enforces zero banned baby-blue/yellow hexes, zero en/em-dashes in new files, and 0 Title Case violations across all 10 Lane B files', () => {
      const BANNED_HEX_RE = /#(?:1981EC|00D4FF|38BDF8|60A5FA|3B82F6|F59E0B|EAB308|FACC15)\b/i;

      for (const rel of LANE_B_MODIFIED_AND_NEW_FILES) {
        const src = read(rel);
        expect(src, `${rel} contains banned baby-blue or yellow hex`).not.toMatch(BANNED_HEX_RE);
      }

      for (const rel of LANE_B_NEW_AND_REWRITTEN_FILES) {
        const src = read(rel);
        expect(src, `${rel} contains en/em-dash`).not.toMatch(/[\u2013\u2014]/);
        expect(src, `${rel} contains window.open`).not.toContain('window.open(');
      }

      const { findings } = scanTitleCase(LANE_B_MODIFIED_AND_NEW_FILES);
      expect(findings.filter((f) => !f.allowed)).toEqual([]);
    });
  });
});
