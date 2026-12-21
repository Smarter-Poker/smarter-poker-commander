/**
 * CLUB COMMANDER VISUAL & EVERY-PAGE / SUB-PAGE / POP-UP CONTRACT (2026-12-12, Wave 4)
 *
 * Enforces the owner's four permanent #SmarterDesign visual benchmarks on real
 * rendered pages and interactive pop-ups in Chromium:
 *   1. World Hub Global Header (`header.approved-global-header`) mounted with
 *      exact geometry and zero failed `/images/global-header/*` assets.
 *   2. Page Image Header right-side photorealistic scene loaded (`naturalWidth > 0`),
 *      served as AVIF via `<picture>`, flush inside the bezel, and carrying the
 *      multi-stop horizontal alpha `mask-image` (no visible rectangular box edge).
 *   3. Zero rendered unauthorized baby-blue/cyan pixels (`h 175-212, s >= 65%,
 *      l 42-86%`, alpha >= 0.25) anywhere outside the approved World Hub global
 *      header chrome.
 *   4. Zero unauthorized 2-stop full-height middle-band gradient washes on
 *      visible buttons, panels, cards, and pop-ups/dialogs.
 *   5. Sticky page bars stay strictly below the World Hub global header (`z < 50`).
 *   6. Zero uncaught `pageerror`s and zero Next.js `Application error` overlays.
 *
 * Default CI shard run exercises the representative cross-section of staff pages,
 * sub-pages, public/TV routes, and interactive pop-ups (all 6 Room Tools modals,
 * PageHelp dialog, Add Member modal, Add Player modal, navigation drawer, and
 * Quick Jump / High-Contrast dock).
 *
 * Exhaustive local audit mode (`FULL_AUDIT=1`) visits EVERY SINGLE ONE of the
 * 115 routes registered in `STAFF_ROUTE_REGISTRY` plus interactive pop-ups and
 * optionally writes screenshots + JSON report to `AUDIT_SHOTS_DIR`.
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PAGE_HEADERS } from '../../src/components/commander/shared/pageHeaders.js';
import { STAFF_ROUTE_REGISTRY } from '../../src/components/commander/shared/staffRouteRegistry.js';

test.use({ serviceWorkers: 'block', video: 'off', viewport: { width: 1440, height: 900 } });

function fulfillExternal(route: Route) {
  const req = route.request();
  const url = new URL(req.url());
  if (/supabase\.co$/i.test(url.hostname)) {
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [], error: null }),
    });
  }
  const type = req.resourceType();
  if (type === 'stylesheet' || type === 'font') {
    return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
  }
  return route.fulfill({ status: 204, body: '' });
}

const FULL_AUDIT = process.env.FULL_AUDIT === '1';
const AUDIT_SHOTS_DIR = process.env.AUDIT_SHOTS_DIR || '';

// Routes that intentionally omit the global header (display/TV-connected screens
// per PR #452 / isDisplayOrTvRoute in pages/_app.js, plus chroma overlays).
const PAIRING_ROUTES = new Map([
  ['/commander/desk-display', 'Pair This Counter Screen'],
  ['/commander/tv', 'Wall TV Quick Pairing'],
]);
const NO_GLOBAL_HEADER_ROUTES = new Set([
  ...PAIRING_ROUTES.keys(),
  '/commander/kiosk',
  '/commander/lobby',
  '/commander/player/[tableNumber]',
  '/commander/tablet/[tableNumber]',
  '/commander/dealer/[tableNumber]',
  '/commander/tournaments/[id]/clock-display',
  '/commander/tournaments/[id]/seating-display',
  '/commander/tournaments/[id]/structure-display',
]);

function expectsNoGlobalHeader(route: string): boolean {
  return route.startsWith('/commander/displays/') || NO_GLOBAL_HEADER_ROUTES.has(route);
}

// Routes that redirect immediately to another route when signed in as staff
const REDIRECTING_ROUTES = new Set([
  '/commander/choose-club',
]);

// Core CI matrix spanning every operational category + public/entry/TV surfaces
const CI_REPRESENTATIVE_ROUTES = [
  '/commander/dashboard',
  '/commander/members',
  '/commander/membership-plans',
  '/commander/waitlist/desk',
  '/commander/tables',
  '/commander/floor',
  '/commander/cashier',
  '/commander/reports/daily-summary',
  '/commander/settings',
  '/commander/staff',
  '/commander/game-types',
  '/commander/tournaments',
  '/commander/tournament-maintenance',
  '/commander/tournament-settings',
  '/commander/desk-display',
  '/commander/tv',
  '/commander/rewards/[venueId]',
  '/commander/pass/[token]',
  '/commander/promotions',
  '/commander/displays',
  '/commander/system-info',
  '/commander/login',
  '/commander/register',
  '/commander/displays/waitlist',
];

function materializeRoute(route: string): string {
  return route
    .replace(/\[tournamentId\]/g, 'demo-t1')
    .replace(/\[tableNumber\]/g, '1')
    .replace(/\[code\]/g, 'DEMO123')
    .replace(/\[venueId\]/g, '3706')
    .replace(/\[token\]/g, 'demo-pass-token')
    .replace(/\[id\]/g, route.includes('/tournaments/') ? 'demo-t1' : route.includes('/table/') ? 'demo-table-1' : 'demo-1');
}

async function seedMockStaffAndApis(page: Page) {
  await page.context().addInitScript(() => {
    const staff = {
      id: 'audit-owner-1',
      user_id: 'audit-user-1',
      venue_id: 3706,
      venue_name: 'Club JAQK',
      name: 'Audit Owner',
      display_name: 'Audit Owner',
      role: 'owner',
      auth_type: 'pin',
      pin_verified: true,
      sig: 'local-visual-contract-fixture',
      session_ts: Date.now(),
      expires_at: new Date(Date.now() + 6 * 864e5).toISOString(),
    };
    localStorage.setItem('commander_staff', JSON.stringify(staff));
    localStorage.setItem('commander_subscription', JSON.stringify({
      tier: 'enterprise',
      status: 'active',
      venue_id: 3706,
      venue_name: 'Club JAQK',
      club_page_id: 'demo-club-page',
    }));
    localStorage.setItem('commander_venue', JSON.stringify({
      id: 3706,
      name: 'Club JAQK',
      slug: 'club-jaqk',
      city: 'Austin',
      state: 'TX',
    }));
    // Suppress the 2s delayed club-page setup reminder using CommanderLayout's exact dismissal key
    localStorage.setItem('club_page_popup_dismissed', new Date().toISOString());
    // Prevent /commander/login from redirecting out to live https://smarter.poker/commander/login?bridge=1
    // during local visual-contract runs (same loop-breaker used by login-bridge/pin-gate/cobalt-dashboard specs).
    sessionStorage.setItem('commander_auto_bridge_ts', String(Date.now()));
  });

  // Fulfill all non-loopback external requests deterministically so offline/mock audits never stall
  await page.context().routeWebSocket('**/*', (ws) => ws.close());
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
      return route.continue();
    }
    return fulfillExternal(route);
  });

  // Fulfill Commander API calls with realistic Club JAQK fixtures
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p === '/api/health') {
      await route.continue();
      return;
    }

    const ok = (data: unknown) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data }),
    });

    if (p.includes('/floor/attention')) {
      return ok({ calls: { rows: [] }, dealers: { rows: [] }, moves: { rows: [] }, tablets: { rows: [] }, clocks: { rows: [] } });
    }
    if (p.includes('/memberships/rewards')) {
      return ok({
        enabled: true,
        can_edit: true,
        rules: { enabled: true, points_per_hour: 10, gold_points: 100, platinum_points: 250, vip_points: 500, max_session_hours: 24, revision: 1 },
        tier: 'Gold',
        points: 180,
        hours: 18,
        next_tier: 'Platinum',
        points_to_next: 70,
      });
    }
    if (p.includes('/memberships') || p.includes('/membership-plans')) {
      return ok({
        plans: [
          { id: 'plan-1', name: 'Daily Membership', tier: 'daily', price: 5, billing_cycle: 'day', color: '#1054AE', is_active: true, active_subscribers: 13, auto_renew_enabled: false, description: 'One-Day Access Pass' },
          { id: 'plan-2', name: 'Monthly Membership', tier: 'monthly', price: 25, billing_cycle: 'month', color: '#1054AE', is_active: true, active_subscribers: 50, auto_renew_enabled: false, description: '30-Day Access Pass' },
        ],
        total_active: 63,
      });
    }
    if (p.includes('/members')) {
      return ok({
        members: [
          { id: 'demo-1', first_name: 'Jacob', last_name: 'Miller', member_number: 'WEB-E1CVH', membership_status: 'active', membership_tier: 'daily', time_balance_minutes: 0, comp_balance: 0, phone: '555-0101', email: 'jacob@example.com' },
          { id: 'demo-2', first_name: 'Tony', last_name: 'Rizzo', member_number: 'STAFF-MM93CVSM', membership_status: 'active', membership_tier: 'monthly', time_balance_minutes: 120, comp_balance: 25, phone: '555-0102', email: 'tony@example.com' },
        ],
        member: { id: 'demo-1', first_name: 'Jacob', last_name: 'Miller', member_number: 'WEB-E1CVH', membership_status: 'active', time_balance_minutes: 60, comp_balance: 15 },
        total: 2,
      });
    }
    if (p.includes('/waitlist')) {
      return ok({
        entries: [
          { id: 'w-1', player_name: 'Alex Rivera', game_type: 'NLH', stakes: '1/2', status: 'waiting', position: 1, created_at: new Date().toISOString() },
        ],
        waitlist: [
          { id: 'w-1', player_name: 'Alex Rivera', game_type: 'NLH', stakes: '1/2', status: 'waiting', position: 1, created_at: new Date().toISOString() },
        ],
        games: [
          { id: 'g-1', game_type: 'NLH', stakes: '1/2', status: 'running', table_number: 1, max_players: 9, current_players: 7 },
        ],
        venue: { id: 3706, name: 'Club JAQK' },
      });
    }
    if (p.includes('/tables')) {
      return ok({
        tables: [
          { id: 'demo-table-1', table_number: 1, table_name: 'Table 1', max_seats: 9, status: 'in_use', game_type: 'NLH', stakes: '1/2', seated_count: 6, seats: [] },
          { id: 'demo-table-2', table_number: 2, table_name: 'Table 2', max_seats: 9, status: 'available', game_type: 'PLO', stakes: '1/2', seated_count: 0, seats: [] },
        ],
        table: { id: 'demo-table-1', table_number: 1, table_name: 'Table 1', max_seats: 9, status: 'in_use', seats: [] },
      });
    }
    if (p.includes('/games') || p.includes('/game-types')) {
      return ok({
        games: [
          { id: 'g-1', name: 'NLH 1/2', game_type: 'NLH', stakes: '1/2', status: 'running', table_number: 1, color: '#1054AE', is_active: true },
        ],
        game_types: [
          { id: 'gt-1', name: 'NLH 1/2', short_code: 'NLH', stakes: '1/2', min_buyin: 100, max_buyin: 500, color: '#1054AE', is_active: true },
        ],
      });
    }
    if (p.includes('/tournaments')) {
      return ok({
        tournaments: [
          { id: 'demo-t1', name: 'Saturday Deepstack', status: 'running', buyin_amount: 150, buyin_fee: 25, starting_chips: 25000, current_level: 1, players_remaining: 24, total_entries: 48, scheduled_start: new Date().toISOString() },
        ],
        tournament: {
          id: 'demo-t1',
          name: 'Saturday Deepstack',
          status: 'running',
          buyin_amount: 150,
          buyin_fee: 25,
          starting_chips: 25000,
          current_level: 1,
          players_remaining: 24,
          total_entries: 48,
          blind_structure: [{ level: 1, small_blind: 100, big_blind: 200, ante: 200, duration_minutes: 20 }],
        },
        entries: [],
        clock: { status: 'running', level: 1, seconds_remaining: 900 },
      });
    }
    if (p.includes('/settings')) {
      return ok({
        venue_id: 3706,
        venue_name: 'Club JAQK',
        settings: {
          venue_id: 3706,
          venue_name: 'Club JAQK',
          desk_customization: {
            headerColor: '#1054AE',
            accentColor: '#1054AE',
            bgColor: '#040D18',
            cardBgColor: '#0A1829',
            borderColor: '#445E77',
            textColor: '#F2F7FF',
          },
        },
      });
    }
    if (p.includes('/staff-session') || p.includes('/staff')) {
      return ok({
        valid: true,
        staff: [
          { id: 's-1', display_name: 'Audit Owner', role: 'owner', is_active: true, email: 'owner@clubjaqk.com' },
        ],
      });
    }
    if (p.includes('/cashier')) {
      return ok({
        summary: { net_drop: 1250, buyins: 3200, cashouts: 1950, active_players: 12 },
        transactions: [],
        vault: { balance: 15000 },
      });
    }
    if (p.includes('/reports') || p.includes('/analytics')) {
      return ok({
        summary: { total_buyins: 3200, total_cashouts: 1950, net_drop: 1250, active_tables: 3, total_players: 28 },
        rows: [],
        days: [],
      });
    }
    return ok({
      venue: { id: 3706, name: 'Club JAQK' },
      items: [],
      rows: [],
      entries: [],
      promotions: [],
      dealers: [],
      displays: [],
      notifications: [],
      incidents: [],
      leagues: [],
      presets: [],
      schedules: [],
      handoffs: [],
      summary: {},
    });
  });
}

type VisualAuditResult = {
  route: string;
  babyBlueViolations: Array<{ tag: string; cls: string; prop: string; value: string; hsl: string }>;
  gradientViolations: Array<{ tag: string; cls: string; bg: string }>;
  stickyViolations: Array<{ tag: string; cls: string; zIndex: string; top: string }>;
  compositeInputViolations: Array<{ kind: string; detail: string }>;
  pulseSeamViolations: Array<{ detail: string }>;
  headerCheck: {
    hasGlobalHeader: boolean;
    globalHeaderHeight: number;
    hasPageImageHeader: boolean;
    sceneLoaded: boolean;
    sceneCurrentSrc: string;
    sceneMaskOk: boolean;
    sceneFitOk: boolean;
    sceneBlendNormal: boolean;
    sceneWidthRatio: number;
    sceneInsideRim: boolean;
  };
};

async function runVisualAuditOnPage(page: Page, routePath: string, expectsPageImageHeader: boolean, isOutputOnly: boolean): Promise<VisualAuditResult> {
  return page.evaluate(({ routePath: rp, expectsPageImageHeader: expectsHeader, isOutputOnly: outputOnly }) => {
    function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
      const rn = r / 255, gn = g / 255, bn = b / 255;
      const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
      const l = (max + min) / 2;
      if (max === min) return [0, 0, l];
      const d = max - min;
      const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      let h = 0;
      if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
      else if (max === gn) h = ((bn - rn) / d + 2) / 6;
      else h = ((rn - gn) / d + 4) / 6;
      return [h * 360, s, l];
    }

    function isBannedBabyBlue(val: string): string | null {
      const m = val && val.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/);
      if (!m) return null;
      const a = m[4] !== undefined ? Number(m[4]) : 1;
      if (a < 0.25) return null;
      const [h, s, l] = rgbToHsl(Number(m[1]), Number(m[2]), Number(m[3]));
      if (h >= 175 && h <= 212 && s >= 0.65 && l >= 0.42 && l <= 0.86) {
        return `h=${h.toFixed(0)} s=${(s * 100).toFixed(0)}% l=${(l * 100).toFixed(0)}%`;
      }
      return null;
    }

    function isVisible(el: Element): boolean {
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return false;
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0.05;
    }

    const babyBlueViolations: VisualAuditResult['babyBlueViolations'] = [];
    const gradientViolations: VisualAuditResult['gradientViolations'] = [];
    const stickyViolations: VisualAuditResult['stickyViolations'] = [];
    const compositeInputViolations: VisualAuditResult['compositeInputViolations'] = [];
    const pulseSeamViolations: VisualAuditResult['pulseSeamViolations'] = [];

    const all = document.querySelectorAll('*');
    for (const el of all) {
      // Approved World Hub Global Header owns its own chrome LED glow verbatim from World Hub
      if (el.closest('header.approved-global-header')) continue;
      if (!isVisible(el)) continue;

      const st = getComputedStyle(el);
      const cls = typeof el.className === 'string' ? el.className.slice(0, 80) : '';

      // 1. Baby-blue / cyan computed color check
      for (const prop of ['color', 'backgroundColor', 'borderTopColor'] as const) {
        const hit = isBannedBabyBlue(st[prop]);
        if (hit && babyBlueViolations.length < 10) {
          babyBlueViolations.push({ tag: el.tagName.toLowerCase(), cls, prop, value: st[prop], hsl: hit });
        }
      }

      // 2. Unauthorized full-height 2-stop vertical middle-band gradient check on interactive surfaces/cards/dialogs
      const isSurface = el.matches('button, [role="button"], [role="dialog"], dialog, .cmd-card, .cmd-panel, .sd-panel');
      if (isSurface && st.backgroundImage && st.backgroundImage.includes('linear-gradient(')) {
        // Count color stops in vertical 180deg linear-gradient declarations (ignoring grain/url layers and approved multi-stop satin gradients)
        const grads = st.backgroundImage.match(/linear-gradient\([^)]+\)/g) || [];
        for (const g of grads) {
          // Multi-stop satin gradients have >= 4 stops (top edge, solid middle start, solid middle end, bottom edge)
          // Ignore 90deg horizontal lines/dividers and 0-stop/transparent masks
          const isVertical = /^linear-gradient\((?:180deg|to bottom|rgb)/i.test(g);
          const stopCount = (g.match(/rgba?\(/g) || []).length;
          if (isVertical && stopCount === 2 && !g.includes('transparent') && !el.closest('.cmd-sd-header')) {
            if (gradientViolations.length < 10) {
              gradientViolations.push({ tag: el.tagName.toLowerCase(), cls, bg: g.slice(0, 140) });
            }
          }
        }
      }

      // 3. Sticky page bar z-index check (must not paint over sticky World Hub Global Header at z=50)
      if (el.matches('[data-page-bar], .cmd-page-bar') && st.position === 'sticky') {
        const z = Number.parseInt(st.zIndex, 10);
        if (Number.isFinite(z) && z >= 50) {
          stickyViolations.push({ tag: el.tagName.toLowerCase(), cls, zIndex: st.zIndex, top: st.top });
        }
      }
    }

    // 3b. Composite / bare search & field input check (no double borders, shadows, or icon overlap)
    const inputs = document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]), textarea');
    for (const inp of inputs) {
      if (!isVisible(inp)) continue;
      const st = getComputedStyle(inp);
      const rect = inp.getBoundingClientRect();
      const shell = inp.closest('.cmd-field-shell, .wl-search, [data-search-shell]');
      const isBare = Boolean(shell) || inp.matches('.bg-transparent, .border-0, .border-none, [data-bare-input]');
      if (isBare) {
        const borderSum = ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth']
          .reduce((sum, k) => sum + (Number.parseFloat(st[k as keyof CSSStyleDeclaration] as string) || 0), 0);
        if (borderSum > 0.5 || (st.boxShadow && st.boxShadow !== 'none') || (st.backgroundImage && st.backgroundImage !== 'none')) {
          compositeInputViolations.push({
            kind: 'double-framed-input',
            detail: `${inp.getAttribute('aria-label') || inp.getAttribute('placeholder') || inp.tagName}: borderSum=${borderSum} shadow=${st.boxShadow} bgImg=${st.backgroundImage}`,
          });
        }
        if (shell) {
          for (const sib of shell.children) {
            if (sib === inp || !isVisible(sib)) continue;
            const sr = sib.getBoundingClientRect();
            const overlapX = Math.min(rect.right, sr.right) - Math.max(rect.left, sr.left);
            const overlapY = Math.min(rect.bottom, sr.bottom) - Math.max(rect.top, sr.top);
            if (overlapX > 1 && overlapY > 1) {
              compositeInputViolations.push({
                kind: 'shell-sibling-overlap',
                detail: `${inp.getAttribute('aria-label') || inp.getAttribute('placeholder') || 'input'} overlaps ${sib.tagName.toLowerCase()} by ${Math.round(overlapX)}x${Math.round(overlapY)}px`,
              });
            }
          }
        }
      } else if (inp.parentElement) {
        // Standalone input with an absolute-positioned leading icon inside the same relative wrapper
        const padLeft = Number.parseFloat(st.paddingLeft) || 0;
        for (const sib of inp.parentElement.children) {
          if (sib === inp || !isVisible(sib)) continue;
          const sibStyle = getComputedStyle(sib);
          if (sibStyle.position !== 'absolute') continue;
          const sr = sib.getBoundingClientRect();
          // Leading icon on left half of the input
          if (sr.left >= rect.left - 2 && sr.right < rect.left + rect.width * 0.35) {
            const needed = sr.right - rect.left;
            if (padLeft < needed - 1) {
              compositeInputViolations.push({
                kind: 'leading-icon-overlap',
                detail: `${inp.getAttribute('aria-label') || inp.getAttribute('placeholder') || 'input'}: paddingLeft=${padLeft}px < iconRightOffset=${Math.round(needed)}px`,
              });
            }
          }
        }
      }
    }

    // 3c. Split-background header bar seam check (e.g. Live Room Pulse header + Room Controls)
    const pulseSection = document.querySelector('section[aria-label="Live Room Pulse And Quick Search"]');
    if (pulseSection) {
      const pulseHeader = pulseSection.querySelector('header');
      const pulseControls = pulseSection.querySelector('[aria-label="Room Controls"]');
      if (pulseHeader && pulseControls && isVisible(pulseHeader) && isVisible(pulseControls)) {
        const hr = pulseHeader.getBoundingClientRect();
        const cr = pulseControls.getBoundingClientRect();
        if (Math.abs(hr.top - cr.top) < 4) {
          const hs = getComputedStyle(pulseHeader);
          const cs = getComputedStyle(pulseControls);
          if (Math.abs(hr.height - cr.height) > 1.5) {
            pulseSeamViolations.push({ detail: `header height ${Math.round(hr.height)}px != roomControls height ${Math.round(cr.height)}px` });
          }
          if (hs.backgroundImage !== cs.backgroundImage || cs.backgroundImage === 'none') {
            pulseSeamViolations.push({ detail: `header background (${hs.backgroundImage.slice(0, 60)}) != roomControls background (${cs.backgroundImage.slice(0, 60)})` });
          }
        }
      }
    }

    // 4. Global header & page image header checks
    const globalHeader = document.querySelector('header.approved-global-header');
    const globalRect = globalHeader ? globalHeader.getBoundingClientRect() : null;
    const hasGlobalHeader = Boolean(globalHeader && globalRect && globalRect.height >= 44 && globalRect.width > 0);

    const masthead = document.querySelector('.cmd-sd-header');
    const sceneImg = masthead ? (masthead.querySelector('.cmd-sd-header__scene') as HTMLImageElement | null) : null;
    let sceneLoaded = false;
    let sceneCurrentSrc = '';
    let sceneMaskOk = false;
    let sceneFitOk = false;
    let sceneBlendNormal = false;
    let sceneWidthRatio = 0;
    let sceneInsideRim = false;

    if (masthead && sceneImg) {
      sceneLoaded = sceneImg.complete && sceneImg.naturalWidth > 0 && sceneImg.naturalHeight > 0;
      sceneCurrentSrc = sceneImg.currentSrc || sceneImg.src || '';
      const sc = getComputedStyle(sceneImg);
      const mask = sc.maskImage && sc.maskImage !== 'none' ? sc.maskImage : sc.webkitMaskImage;
      sceneMaskOk = Boolean(mask && mask.includes('linear-gradient('));
      sceneFitOk = sc.objectFit === 'cover';
      sceneBlendNormal = sc.mixBlendMode === 'normal';
      const outer = masthead.getBoundingClientRect();
      const art = sceneImg.getBoundingClientRect();
      sceneWidthRatio = outer.width > 0 ? Number((art.width / outer.width).toFixed(3)) : 0;
      sceneInsideRim = art.left >= outer.left - 1 && art.right <= outer.right + 1 && art.top > outer.top && art.bottom < outer.bottom;
    }

    return {
      route: rp,
      babyBlueViolations,
      gradientViolations,
      stickyViolations,
      compositeInputViolations,
      pulseSeamViolations,
      headerCheck: {
        hasGlobalHeader: outputOnly ? true : hasGlobalHeader,
        globalHeaderHeight: globalRect ? Math.round(globalRect.height) : 0,
        hasPageImageHeader: Boolean(masthead) || !expectsHeader,
        sceneLoaded: masthead ? sceneLoaded : true,
        sceneCurrentSrc,
        sceneMaskOk: masthead ? sceneMaskOk : true,
        sceneFitOk: masthead ? sceneFitOk : true,
        sceneBlendNormal: masthead ? sceneBlendNormal : true,
        sceneWidthRatio: masthead ? sceneWidthRatio : 1,
        sceneInsideRim: masthead ? sceneInsideRim : true,
      },
    };
  }, { routePath, expectsPageImageHeader, isOutputOnly });
}

test.describe('Club Commander visual contract (every page, sub-page, and pop-up)', () => {
  test('verifies World Hub header, AVIF seamless scene fade, zero baby-blue, and solid-middle satin across routes', async ({ page }) => {
    test.setTimeout(FULL_AUDIT ? 600_000 : 120_000);
    await seedMockStaffAndApis(page);

    const failedHeaderAssets: string[] = [];
    page.on('response', (res) => {
      if (res.url().includes('/images/global-header/') && res.status() >= 400) {
        failedHeaderAssets.push(`${res.status()} ${res.url()}`);
      }
      if (res.url().includes('/images/smarterdesign/headers/') && res.status() >= 400) {
        failedHeaderAssets.push(`${res.status()} ${res.url()}`);
      }
    });

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => {
      pageErrors.push(`${page.url()}: ${err.message}`);
    });

    const targetRoutes = FULL_AUDIT
      ? STAFF_ROUTE_REGISTRY.map((r) => r.route).filter((r) => !REDIRECTING_ROUTES.has(r))
      : CI_REPRESENTATIVE_ROUTES;

    if (AUDIT_SHOTS_DIR) {
      mkdirSync(AUDIT_SHOTS_DIR, { recursive: true });
    }

    const report: VisualAuditResult[] = [];
    const failures: string[] = [];

    for (const route of targetRoutes) {
      const concrete = materializeRoute(route);
      await page.goto(concrete, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForTimeout(FULL_AUDIT ? 350 : 250);

      // Dismiss club-page dialog if rendered
      const remindLater = page.getByRole('button', { name: 'Remind Me Later' });
      if (await remindLater.isVisible().catch(() => false)) {
        await remindLater.click().catch(() => {});
      }

      // Wait briefly for header scene image to decode if present
      const sceneLoc = page.locator('.cmd-sd-header__scene');
      if (await sceneLoc.count()) {
        await expect.poll(
          () => sceneLoc.first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
          { timeout: 10_000, message: `${route}: header scene failed to load` }
        ).toBe(true);
      }

      const appError = await page.getByText(/Application error: a client-side exception/i).count();
      if (appError > 0) {
        failures.push(`${route}: Next.js Application error rendered`);
        continue;
      }

      const expectsPageImageHeader = Boolean(PAGE_HEADERS[route]) && !page.url().includes('/pin-entry');
      const isOutputOnly = expectsNoGlobalHeader(route);
      const pairingTitle = PAIRING_ROUTES.get(route);
      if (pairingTitle) {
        await expect(page.getByText(pairingTitle, { exact: true })).toBeVisible();
        await expect(page.locator('header.approved-global-header')).toHaveCount(0);
      }
      const res = await runVisualAuditOnPage(page, route, expectsPageImageHeader, isOutputOnly);
      report.push(res);

      if (!res.headerCheck.hasGlobalHeader) {
        failures.push(`${route}: missing visible World Hub global header`);
      }
      if (res.headerCheck.sceneCurrentSrc && !res.headerCheck.sceneCurrentSrc.endsWith('.avif')) {
        failures.push(`${route}: header scene did not resolve to AVIF (${res.headerCheck.sceneCurrentSrc})`);
      }
      if (!res.headerCheck.sceneLoaded || !res.headerCheck.sceneMaskOk || !res.headerCheck.sceneFitOk || !res.headerCheck.sceneBlendNormal || !res.headerCheck.sceneInsideRim || res.headerCheck.sceneWidthRatio < 0.48) {
        failures.push(`${route}: header scene geometry/fade/contrast defect (${JSON.stringify(res.headerCheck)})`);
      }
      if (res.babyBlueViolations.length > 0) {
        failures.push(`${route}: baby-blue rendered violations: ${JSON.stringify(res.babyBlueViolations)}`);
      }
      if (res.gradientViolations.length > 0) {
        failures.push(`${route}: 2-stop middle-gradient violations: ${JSON.stringify(res.gradientViolations)}`);
      }
      if (res.stickyViolations.length > 0) {
        failures.push(`${route}: sticky bar z-index >= 50 over global header: ${JSON.stringify(res.stickyViolations)}`);
      }
      if (res.compositeInputViolations.length > 0) {
        failures.push(`${route}: broken/overlapping search or composite input: ${JSON.stringify(res.compositeInputViolations)}`);
      }
      if (res.pulseSeamViolations.length > 0) {
        failures.push(`${route}: split-background frame seam: ${JSON.stringify(res.pulseSeamViolations)}`);
      }

      if (AUDIT_SHOTS_DIR && (CI_REPRESENTATIVE_ROUTES.includes(route) || route === '/commander/reports/tax-compliance' || route === '/commander/table-assignments' || route === '/commander/room-presets' || route === '/commander/dealers')) {
        const slug = route.replace(/^\//, '').replace(/[^a-zA-Z0-9-]+/g, '_');
        await page.screenshot({ path: join(AUDIT_SHOTS_DIR, `page_${slug}.png`), fullPage: false });
        const mh = page.locator('.cmd-sd-header').first();
        if (await mh.isVisible().catch(() => false)) {
          await mh.screenshot({ path: join(AUDIT_SHOTS_DIR, `zoom_header_${slug}.png`) }).catch(() => {});
        }
        if (route === '/commander/dashboard') {
          const pulse = page.locator('section[aria-label="Live Room Pulse And Quick Search"]').first();
          if (await pulse.isVisible().catch(() => false)) {
            await pulse.screenshot({ path: join(AUDIT_SHOTS_DIR, 'zoom_dashboard_pulse_full.png') }).catch(() => {});
          }
          const searchShell = page.locator('[data-search-shell]').first();
          if (await searchShell.isVisible().catch(() => false)) {
            await searchShell.screenshot({ path: join(AUDIT_SHOTS_DIR, 'zoom_dashboard_search_bar.png') }).catch(() => {});
          }
        }
        if (route === '/commander/waitlist/desk') {
          const wlToolbar = page.locator('.wl-toolbar').first();
          if (await wlToolbar.isVisible().catch(() => false)) {
            await wlToolbar.screenshot({ path: join(AUDIT_SHOTS_DIR, 'zoom_waitlist_desk_toolbar.png') }).catch(() => {});
          }
        }
      }
    }

    if (AUDIT_SHOTS_DIR) {
      writeFileSync(join(AUDIT_SHOTS_DIR, 'audit-report.json'), JSON.stringify({
        checkedRoutes: report.length,
        failedHeaderAssets,
        pageErrors,
        failures,
        report,
      }, null, 2));
    }

    expect(failedHeaderAssets, 'header assets returned 4xx/5xx').toEqual([]);
    expect(pageErrors, 'uncaught page errors across routes').toEqual([]);
    expect(failures, 'visual contract failures across pages').toEqual([]);
  });

  test('verifies interactive pop-ups, modals, drawers, and high-contrast dock mode', async ({ page }) => {
    test.setTimeout(90_000);
    await seedMockStaffAndApis(page);

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    if (AUDIT_SHOTS_DIR) mkdirSync(AUDIT_SHOTS_DIR, { recursive: true });

    // 1. Dashboard: ALL 6 Room Tools pop-ups + menu drawer + High-Contrast dock
    await page.goto('/commander/dashboard', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(400);

    const roomCategories = ['Waiting List & Player Management', 'Tournaments & Events', 'Tables & Floor', 'Staff & Operations', 'Promotions & Displays', 'Reports & System'];
    for (const cat of roomCategories) {
      const cardBtn = page.getByRole('button', { name: `Open ${cat} Tools`, exact: true });
      if (await cardBtn.isVisible().catch(() => false)) {
        await cardBtn.click();
        const dialog = page.getByRole('dialog', { name: cat, exact: true });
        await expect(dialog, `Room Tools dialog for ${cat}`).toBeVisible({ timeout: 5_000 });
        const audit = await runVisualAuditOnPage(page, `/commander/dashboard#modal-${cat}`, false, false);
        expect(audit.babyBlueViolations, `Room Tools ${cat} baby-blue`).toEqual([]);
        expect(audit.gradientViolations, `Room Tools ${cat} middle-gradient`).toEqual([]);
        expect(audit.compositeInputViolations, `Room Tools ${cat} composite inputs`).toEqual([]);
        if (AUDIT_SHOTS_DIR && (cat === 'Waiting List & Player Management' || cat === 'Tournaments & Events')) {
          await page.screenshot({ path: join(AUDIT_SHOTS_DIR, `popup_room_tools_${cat.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.png`) });
        }
        await dialog.getByRole('button', { name: 'Close Tools' }).click();
        await expect(dialog).not.toBeVisible({ timeout: 5_000 });
      }
    }

    // 2. Members: Add Member SatinDialog + PageHelp "?" dialog
    await page.goto('/commander/members', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(400);
    const addMemberBtn = page.getByRole('button', { name: /Add Member/i }).first();
    if (await addMemberBtn.isVisible().catch(() => false)) {
      await addMemberBtn.click();
      const modal = page.locator('[role="dialog"]').first();
      await expect(modal, 'Add Member modal').toBeVisible({ timeout: 5_000 });
      const audit = await runVisualAuditOnPage(page, '/commander/members#add-member-modal', true, false);
      expect(audit.babyBlueViolations, 'Add Member modal baby-blue').toEqual([]);
      expect(audit.gradientViolations, 'Add Member modal middle-gradient').toEqual([]);
      expect(audit.compositeInputViolations, 'Add Member modal composite inputs').toEqual([]);
      if (AUDIT_SHOTS_DIR) {
        await page.screenshot({ path: join(AUDIT_SHOTS_DIR, 'popup_add_member_modal.png') });
      }
      await page.keyboard.press('Escape');
    }

    const helpBtn = page.locator('[data-page-help] button, button[aria-label*="Help" i], .sd-header-help').first();
    if (await helpBtn.isVisible().catch(() => false)) {
      await helpBtn.click();
      await page.waitForTimeout(250);
      const audit = await runVisualAuditOnPage(page, '/commander/members#page-help', true, false);
      expect(audit.babyBlueViolations, 'PageHelp dialog baby-blue').toEqual([]);
      expect(audit.gradientViolations, 'PageHelp dialog middle-gradient').toEqual([]);
      if (AUDIT_SHOTS_DIR) {
        await page.screenshot({ path: join(AUDIT_SHOTS_DIR, 'popup_page_help.png') });
      }
      await page.keyboard.press('Escape');
    }

    // 3. Waitlist Desk: Add Player modal + StandaloneGlobalHeader menu drawer
    await page.goto('/commander/waitlist/desk', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(400);
    const addPlayerBtn = page.getByRole('button', { name: /Add Player/i }).first();
    if (await addPlayerBtn.isVisible().catch(() => false)) {
      await addPlayerBtn.click();
      await page.waitForTimeout(250);
      const audit = await runVisualAuditOnPage(page, '/commander/waitlist/desk#add-player-modal', true, false);
      expect(audit.babyBlueViolations, 'Add Player modal baby-blue').toEqual([]);
      expect(audit.gradientViolations, 'Add Player modal middle-gradient').toEqual([]);
      expect(audit.compositeInputViolations, 'Add Player modal composite inputs').toEqual([]);
      if (AUDIT_SHOTS_DIR) {
        await page.screenshot({ path: join(AUDIT_SHOTS_DIR, 'popup_add_player_modal.png') });
      }
      await page.keyboard.press('Escape');
    }

    const menuBtn = page.locator('header.approved-global-header button[aria-label*="Menu" i]').first();
    if (await menuBtn.isVisible().catch(() => false)) {
      await menuBtn.click();
      await page.waitForTimeout(250);
      const audit = await runVisualAuditOnPage(page, '/commander/waitlist/desk#global-menu-drawer', true, false);
      expect(audit.babyBlueViolations, 'Global menu drawer baby-blue').toEqual([]);
      expect(audit.gradientViolations, 'Global menu drawer middle-gradient').toEqual([]);
      if (AUDIT_SHOTS_DIR) {
        await page.screenshot({ path: join(AUDIT_SHOTS_DIR, 'popup_global_menu_drawer.png') });
      }
      await page.keyboard.press('Escape');
    }

    // 4. Membership Plans: Add Custom Plan modal
    await page.goto('/commander/membership-plans', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(400);
    const addPlanBtn = page.getByRole('button', { name: /Add Custom Plan/i }).first();
    if (await addPlanBtn.isVisible().catch(() => false)) {
      await addPlanBtn.click();
      await page.waitForTimeout(250);
      const audit = await runVisualAuditOnPage(page, '/commander/membership-plans#add-plan-modal', true, false);
      expect(audit.babyBlueViolations, 'Add Custom Plan modal baby-blue').toEqual([]);
      expect(audit.gradientViolations, 'Add Custom Plan modal middle-gradient').toEqual([]);
      if (AUDIT_SHOTS_DIR) {
        await page.screenshot({ path: join(AUDIT_SHOTS_DIR, 'popup_add_plan_modal.png') });
      }
      await page.keyboard.press('Escape');
    }

    // 5. High-Contrast Floor/TV Mode toggle via PowerHost dock (hover expands dock; clicking while hovered opens Command Palette)
    const dockExpand = page.locator('button[aria-label*="Quick Tools" i], button[aria-label*="Commander Tools" i], button[title*="Quick" i]').first();
    if (await dockExpand.isVisible().catch(() => false)) {
      await dockExpand.hover().catch(() => {});
    }
    const hcBtn = page.getByRole('button', { name: /Enable High-Contrast Floor Mode/i });
    if (await hcBtn.isVisible().catch(() => false)) {
      await hcBtn.click();
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.sdContrast)).toBe('high');
      const hcAudit = await runVisualAuditOnPage(page, '/commander/membership-plans#high-contrast', true, false);
      expect(hcAudit.babyBlueViolations, 'High-contrast mode baby-blue').toEqual([]);
      if (AUDIT_SHOTS_DIR) {
        await page.screenshot({ path: join(AUDIT_SHOTS_DIR, 'page_high_contrast_mode.png') });
      }
      await page.getByRole('button', { name: /Disable High-Contrast Floor Mode/i }).click();
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.sdContrast || '')).toBe('');
    }

    // 6. Kiosk top-right hardware/language bar sits cleanly below the World Hub global header
    await page.goto('/commander/kiosk', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(350);
    const kioskLayout = await page.evaluate(() => {
      const gh = document.querySelector('header.approved-global-header');
      const lang = document.querySelector('[role="group"][aria-label="Language Selector"]');
      if (!gh || !lang) return { ok: true, headerBottom: 0, barTop: 0 };
      const gr = gh.getBoundingClientRect();
      const lr = lang.getBoundingClientRect();
      return { ok: lr.top >= gr.bottom - 1, headerBottom: Math.round(gr.bottom), barTop: Math.round(lr.top) };
    });
    expect(kioskLayout.ok, `Kiosk language/hardware bar overlapped global header: ${JSON.stringify(kioskLayout)}`).toBe(true);
    if (AUDIT_SHOTS_DIR) {
      await page.screenshot({ path: join(AUDIT_SHOTS_DIR, 'page_commander_kiosk_fixed.png') });
    }

    expect(pageErrors, 'uncaught page errors across pop-ups').toEqual([]);
  });

  test('verifies Light Mode toggle in both hamburger drawers, sign-up preview, TV isolation, and WCAG contrast', async ({ page }) => {
    test.setTimeout(120_000);
    await seedMockStaffAndApis(page);

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(`${page.url()}: ${err.message}`));

    if (AUDIT_SHOTS_DIR) mkdirSync(AUDIT_SHOTS_DIR, { recursive: true });

    // 1. Toggle Light Mode via CommanderLayout hamburger drawer on Dashboard + verify persistence on reload
    await page.goto('/commander/dashboard', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('dark');

    const dashMenuBtn = page.locator('header.approved-global-header button[aria-label*="Menu" i]').first();
    await expect(dashMenuBtn).toBeVisible({ timeout: 5_000 });
    await dashMenuBtn.click();
    const drawerToggle = page.locator('[data-theme-toggle]').first();
    await expect(drawerToggle, 'ThemeModeToggle inside CommanderLayout hamburger menu').toBeVisible({ timeout: 5_000 });
    if (AUDIT_SHOTS_DIR) {
      await page.screenshot({ path: join(AUDIT_SHOTS_DIR, 'light_01_dark_drawer_toggle.png') });
    }
    await drawerToggle.locator('[data-theme-option="light"]').click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('light');
    expect(await page.evaluate(() => localStorage.getItem('smarter-poker-theme'))).toBe('light');
    expect(await page.evaluate(() => document.querySelector('meta[name="theme-color"]')?.getAttribute('content'))).toBe('#E6EDF5');
    // Verify instant crisp dark navy ink on inactive CommanderLayout drawer items (no white-on-white transition lag)
    const drawerItemColor = await page.locator('.cmd-menu-panel .cmd-menu-item:not(.active):not(.danger)').first().evaluate((el) => getComputedStyle(el).color);
    expect(drawerItemColor, 'CommanderLayout inactive menu item ink in Light Mode').toBe('rgb(11, 28, 46)');
    if (AUDIT_SHOTS_DIR) {
      await page.screenshot({ path: join(AUDIT_SHOTS_DIR, 'light_02_light_drawer_toggle.png') });
    }
    await page.keyboard.press('Escape');

    // Reload and confirm zero-FOUC persistence in Light Mode
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(350);
    expect(await page.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('light');

    // 2. Verify StandaloneGlobalHeader hamburger drawer also mounts ThemeModeToggle & toggles live
    await page.goto('/commander/waitlist/desk', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('light');
    const standaloneMenuBtn = page.locator('header.approved-global-header button[aria-label*="Menu" i]').first();
    await expect(standaloneMenuBtn).toBeVisible({ timeout: 5_000 });
    await standaloneMenuBtn.click();
    const standaloneToggle = page.locator('[data-theme-toggle]').first();
    await expect(standaloneToggle, 'ThemeModeToggle inside StandaloneGlobalHeader hamburger menu').toBeVisible({ timeout: 5_000 });
    await standaloneToggle.locator('[data-theme-option="dark"]').click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('dark');
    await standaloneToggle.locator('[data-theme-option="light"]').click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('light');
    if (AUDIT_SHOTS_DIR) {
      await page.screenshot({ path: join(AUDIT_SHOTS_DIR, 'light_03_standalone_drawer.png') });
    }
    await page.keyboard.press('Escape');

    // 3. Light Mode visual + contrast contract across representative staff & public pages
    const lightRoutes = [
      '/commander/dashboard',
      '/commander/members',
      '/commander/membership-plans',
      '/commander/waitlist/desk',
      '/commander/tables',
      '/commander/table-assignments',
      '/commander/cashier',
      '/commander/settings',
      '/commander/room-presets',
      '/commander/tournaments',
      '/commander/dealers',
      '/commander/dealer-rotation',
      '/commander/floor-calls',
      '/commander/promotions',
      '/commander/clock-setup',
      '/commander/reports',
      '/commander/docs/troubleshooting',
      '/commander/register',
      '/commander/lobby',
      '/commander/displays/promotions?theme=light',
      '/commander/displays/tables?theme=light',
      '/commander/displays/dealers?theme=light',
    ];

    const contrastFailures: string[] = [];
    const lightVisualFailures: string[] = [];

    for (const route of lightRoutes) {
      await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForTimeout(350);
      const remindLater = page.getByRole('button', { name: 'Remind Me Later' });
      if (await remindLater.isVisible().catch(() => false)) {
        await remindLater.click().catch(() => {});
      }

      const activeTheme = await page.evaluate(() => document.documentElement.dataset.sdTheme);
      expect(activeTheme, `${route} should render in Light Mode`).toBe('light');

      const expectsHeader = Boolean(PAGE_HEADERS[route]) && !page.url().includes('/pin-entry');
      const audit = await runVisualAuditOnPage(page, `${route}#light`, expectsHeader, expectsNoGlobalHeader(route));
      if (audit.babyBlueViolations.length > 0) lightVisualFailures.push(`${route} [light] baby-blue: ${JSON.stringify(audit.babyBlueViolations)}`);
      if (audit.gradientViolations.length > 0) lightVisualFailures.push(`${route} [light] 2-stop gradient: ${JSON.stringify(audit.gradientViolations)}`);
      if (audit.compositeInputViolations.length > 0) lightVisualFailures.push(`${route} [light] composite input: ${JSON.stringify(audit.compositeInputViolations)}`);
      if (audit.pulseSeamViolations.length > 0) lightVisualFailures.push(`${route} [light] pulse seam: ${JSON.stringify(audit.pulseSeamViolations)}`);

      // Automated Light Mode text contrast audit (catches invisible white-on-light or dark-on-dark text)
      const invisibleHits = await page.evaluate(() => {
        function parseRgb(str: string): [number, number, number, number] | null {
          const m = str && str.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/);
          if (!m) return null;
          return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1];
        }
        function relLum(r: number, g: number, b: number): number {
          const toLin = (c: number) => {
            const s = c / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
        }
        function effectiveBg(el: Element): [number, number, number] | null {
          let cur: Element | null = el;
          while (cur) {
            const st = getComputedStyle(cur);
            if (st.backgroundClip !== 'text' && st.webkitBackgroundClip !== 'text' && st.backgroundImage && st.backgroundImage.includes('linear-gradient')) {
              // Sample the center stop (solid body of a satin control/panel) rather than the 0% top specular highlight
              const allRgbs = [...st.backgroundImage.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/g)]
                .map((m) => [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1] as [number, number, number, number])
                .filter((c) => c[3] >= 0.5);
              if (allRgbs.length > 0) {
                const mid = allRgbs[Math.floor(allRgbs.length / 2)];
                return [mid[0], mid[1], mid[2]];
              }
            }
            const bg = parseRgb(st.backgroundColor);
            if (bg && bg[3] >= 0.7) return [bg[0], bg[1], bg[2]];
            cur = cur.parentElement;
          }
          return [228, 236, 245];
        }

        const hits: Array<{ text: string; tag: string; cls: string; fg: string; bg: string; ratio: string }> = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walker.nextNode())) {
          const text = (node.nodeValue || '').trim();
          if (text.length < 2) continue;
          const el = node.parentElement;
          if (!el) continue;
          if (el.closest('header.approved-global-header, .cmd-sd-header, [data-dark-surface], [aria-hidden="true"], .sr-only')) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) continue;
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.2) continue;
          const fg = parseRgb(st.color);
          const bg = effectiveBg(el);
          if (!fg || !bg || fg[3] < 0.4) continue;
          const lf = relLum(fg[0], fg[1], fg[2]);
          const lb = relLum(bg[0], bg[1], bg[2]);
          const ratio = (Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05);
          // Flag hard contrast failures (< 3.0) where white text leaked onto a light surface or dark text onto dark surface
          if (ratio < 3.0 && hits.length < 12) {
            hits.push({
              text: text.slice(0, 40),
              tag: el.tagName.toLowerCase(),
              cls: (typeof el.className === 'string' ? el.className : '').slice(0, 60),
              fg: st.color,
              bg: `rgb(${bg[0]}, ${bg[1]}, ${bg[2]})`,
              ratio: ratio.toFixed(2),
            });
          }
        }
        return hits;
      });
      if (invisibleHits.length > 0) {
        contrastFailures.push(`${route} [light] low-contrast text: ${JSON.stringify(invisibleHits)}`);
      }

      if (AUDIT_SHOTS_DIR) {
        const slug = route.replace(/^\//, '').replace(/[^a-zA-Z0-9-]+/g, '_');
        await page.screenshot({ path: join(AUDIT_SHOTS_DIR, `light_page_${slug}.png`), fullPage: false });
      }
    }

    // 4. Light Mode interactive Room Tools modal + Add Member modal screenshots & checks
    await page.goto('/commander/dashboard', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(350);
    const waitBtn = page.getByRole('button', { name: 'Open Waiting List & Player Management Tools', exact: true });
    if (await waitBtn.isVisible().catch(() => false)) {
      await waitBtn.click();
      const dialog = page.getByRole('dialog', { name: 'Waiting List & Player Management', exact: true });
      await expect(dialog).toBeVisible({ timeout: 5_000 });
      if (AUDIT_SHOTS_DIR) {
        await page.screenshot({ path: join(AUDIT_SHOTS_DIR, 'light_popup_room_tools_waitlist.png') });
      }
      await dialog.getByRole('button', { name: 'Close Tools' }).click();
    }

    // 5. Sign-Up (/commander/register) quick toggle switches Dark <-> Light live
    await page.goto('/commander/register', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    const regDarkBtn = page.locator('[data-register-theme-quick="dark"]');
    const regLightBtn = page.locator('[data-register-theme-quick="light"]');
    await expect(regDarkBtn).toBeVisible({ timeout: 5_000 });
    await regDarkBtn.click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('dark');
    await regLightBtn.click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('light');

    // 6. TV Display isolation: defaults Dark even while staff device is Light, unless ?theme=light
    await page.goto('/commander/displays/waitlist', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('dark');
    await page.goto('/commander/displays/waitlist?theme=light', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('light');

    // 6a. Approved Player Kiosk ([data-player-kiosk]) keeps crisp bright text on its dark WebP
    //     flow-board artwork even while Light Mode is active, and omits the dead floating pill.
    await page.goto('/commander/kiosk', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(350);
    await expect(page.locator('[data-player-kiosk]')).toBeVisible({ timeout: 5_000 });
    await expect(page.locator('[data-public-theme-toggle]')).toHaveCount(0);
    const kioskInvertedDarkText = await page.locator('[data-player-kiosk]').evaluate((kioskEl) => {
      const bad: Array<{ text: string; fg: string }> = [];
      const walker = document.createTreeWalker(kioskEl, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const text = (node.nodeValue || '').trim();
        if (text.length < 3) continue;
        const el = node.parentElement;
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') continue;
        const m = st.color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
        if (!m) continue;
        // Dark navy ink (#0B1C2E / #334D68) leaked onto opaque dark kiosk art has luminance < 0.1
        const lum = (0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])) / 255;
        if (lum < 0.35 && bad.length < 6) bad.push({ text: text.slice(0, 32), fg: st.color });
      }
      return bad;
    });
    if (kioskInvertedDarkText.length > 0) {
      contrastFailures.push(`/commander/kiosk [light] dark-text leak on dark kiosk artwork: ${JSON.stringify(kioskInvertedDarkText)}`);
    }

    // 6b. Public /commander/login in Light Mode (unauthenticated context so it does not auto-redirect)
    //     Audits the frosted sign-in card inside the dark entry hero so labels, OAuth button, and inputs keep crisp contrast.
    const loginOrigin = new URL(page.url()).origin;
    const loginCtx = await page.context().browser()!.newContext({
      baseURL: loginOrigin,
      viewport: { width: 1440, height: 900 },
      serviceWorkers: 'block',
    });
    try {
      await loginCtx.routeWebSocket('**/*', (ws) => ws.close());
      await loginCtx.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin === loginOrigin) return route.continue();
        return fulfillExternal(route);
      });
      await loginCtx.addInitScript(() => {
        try {
          window.localStorage.setItem('smarter-poker-theme', 'light');
          window.localStorage.setItem('smarter-poker-theme-preference', 'light');
          window.sessionStorage.setItem('commander_explicit_logout', '1');
          window.sessionStorage.setItem('commander_auto_bridge_ts', String(Date.now()));
        } catch {
          // ignore
        }
      });
      const loginPage = await loginCtx.newPage();
      await loginPage.route('**/api/commander/staff/session**', async (route) => {
        await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ success: false }) });
      });
      await loginPage.goto('/commander/login', { waitUntil: 'domcontentloaded', timeout: 30_000 });
      const loginPanel = loginPage.locator('section[aria-labelledby="commander-login-title"]');
      await expect(loginPanel).toBeVisible({ timeout: 10_000 });
      expect(await loginPage.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('light');
      const loginContrastHits = await loginPanel.evaluate((panelEl) => {
        function parseRgb(str: string): [number, number, number, number] | null {
          const m = str && str.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/);
          if (!m) return null;
          return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1];
        }
        function relLum(r: number, g: number, b: number): number {
          const toLin = (c: number) => {
            const s = c / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
        }
        function effectiveBg(el: Element): [number, number, number] {
          let cur: Element | null = el;
          while (cur) {
            const st = getComputedStyle(cur);
            if (st.backgroundClip !== 'text' && st.webkitBackgroundClip !== 'text' && st.backgroundImage && st.backgroundImage.includes('linear-gradient')) {
              const allRgbs = [...st.backgroundImage.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/g)]
                .map((m) => [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1] as [number, number, number, number])
                .filter((c) => c[3] >= 0.5);
              if (allRgbs.length > 0) {
                const mid = allRgbs[Math.floor(allRgbs.length / 2)];
                return [mid[0], mid[1], mid[2]];
              }
            }
            const bg = parseRgb(st.backgroundColor);
            if (bg && bg[3] >= 0.7) return [bg[0], bg[1], bg[2]];
            cur = cur.parentElement;
          }
          return [244, 248, 252];
        }
        const hits: Array<{ text: string; fg: string; bg: string; ratio: string }> = [];
        const walker = document.createTreeWalker(panelEl, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walker.nextNode())) {
          const text = (node.nodeValue || '').trim();
          if (text.length < 2) continue;
          const el = node.parentElement;
          if (!el) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) continue;
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.2) continue;
          const fg = parseRgb(st.color);
          const bg = effectiveBg(el);
          if (!fg || fg[3] < 0.4) continue;
          const lf = relLum(fg[0], fg[1], fg[2]);
          const lb = relLum(bg[0], bg[1], bg[2]);
          const ratio = (Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05);
          if (ratio < 4.5) {
            hits.push({ text: text.slice(0, 40), fg: st.color, bg: `rgb(${bg[0]}, ${bg[1]}, ${bg[2]})`, ratio: ratio.toFixed(2) });
          }
        }
        // Also assert email/password inputs render light background with dark ink
        const emailInput = panelEl.querySelector('#commander-login-email');
        if (emailInput) {
          const st = getComputedStyle(emailInput);
          const bg = parseRgb(st.backgroundColor);
          const fg = parseRgb(st.color);
          if (!bg || relLum(bg[0], bg[1], bg[2]) < 0.7 || !fg || relLum(fg[0], fg[1], fg[2]) > 0.15) {
            hits.push({ text: '#commander-login-email', fg: st.color, bg: st.backgroundColor, ratio: 'input-mismatch' });
          }
        }
        return hits;
      });
      if (loginContrastHits.length > 0) {
        contrastFailures.push(`/commander/login [light] panel contrast: ${JSON.stringify(loginContrastHits)}`);
      }
      if (AUDIT_SHOTS_DIR) {
        await loginPage.screenshot({ path: join(AUDIT_SHOTS_DIR, 'light_page_commander_login.png'), fullPage: false });
      }
    } finally {
      await loginCtx.close();
    }

    // 7. Mobile 390px Light Mode screenshot on Dashboard
    if (AUDIT_SHOTS_DIR) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/commander/dashboard', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(350);
      await page.screenshot({ path: join(AUDIT_SHOTS_DIR, 'light_mobile_390_dashboard.png'), fullPage: false });
      await page.setViewportSize({ width: 1440, height: 900 });
    }

    expect(lightVisualFailures, 'Light Mode visual contract failures').toEqual([]);
    expect(contrastFailures, 'Light Mode contrast failures').toEqual([]);
    expect(pageErrors, 'Light Mode uncaught page errors').toEqual([]);
  });

  test('Wave 2 theme ergonomics, layout geometry (zero overflow/overlap), per-TV overrides, 404 recovery, and shortcuts', async ({ page }) => {
    test.setTimeout(90_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await seedMockStaffAndApis(page);

    // 1. Seed Light Mode once (without addInitScript so subsequent dark/reset steps are not overwritten)
    await page.goto('/commander/dashboard', { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.evaluate(() => {
      window.localStorage.setItem('smarter-poker-theme', 'light');
      document.cookie = 'sp_theme=light; Path=/; SameSite=Lax';
    });

    const geometryRoutes = [
      '/commander/dashboard',
      '/commander/members',
      '/commander/waitlist/desk',
      '/commander/settings',
      '/commander/floor-calls',
      '/commander/dealer-rotation',
      '/commander/docs/troubleshooting',
      '/commander/system-info',
    ];

    for (const route of geometryRoutes) {
      await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForTimeout(300);
      const geo = await page.evaluate(() => {
        const overflowPx = document.documentElement.scrollWidth - document.documentElement.clientWidth;
        const overlaps: Array<{ a: string; b: string }> = [];
        // Check visible direct sibling interactive controls inside pulse/toolbars for accidental bounding-box overlap
        const containers = document.querySelectorAll('.wl-toolbar, [data-cobalt-page-header], [data-theme-toggle]');
        for (const container of containers) {
          const kids = [...container.querySelectorAll(':scope > button, :scope > input, :scope > select, :scope > a')]
            .filter((el) => {
              const st = getComputedStyle(el);
              const r = el.getBoundingClientRect();
              return st.display !== 'none' && st.visibility !== 'hidden' && r.width > 4 && r.height > 4;
            });
          for (let i = 0; i < kids.length; i += 1) {
            const r1 = kids[i].getBoundingClientRect();
            for (let j = i + 1; j < kids.length; j += 1) {
              const r2 = kids[j].getBoundingClientRect();
              const ix = Math.min(r1.right, r2.right) - Math.max(r1.left, r2.left);
              const iy = Math.min(r1.bottom, r2.bottom) - Math.max(r1.top, r2.top);
              if (ix > 4 && iy > 4) {
                overlaps.push({
                  a: (kids[i].textContent || kids[i].getAttribute('aria-label') || kids[i].tagName).trim().slice(0, 24),
                  b: (kids[j].textContent || kids[j].getAttribute('aria-label') || kids[j].tagName).trim().slice(0, 24),
                });
              }
            }
          }
        }
        return { overflowPx, overlaps };
      });
      expect(geo.overflowPx, `${route} horizontal overflow`).toBeLessThanOrEqual(4);
      expect(geo.overlaps, `${route} sibling toolbar overlap`).toEqual([]);
    }

    // 2. Dashboard Quick-Jump (/) switches themes + Alt+Shift+T flips theme outside inputs + Use Room Default resets override
    await page.goto('/commander/dashboard', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(350);
    expect(await page.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('light');

    // Alt+Shift+T flips Light -> Dark outside editable inputs (works on macOS + Windows via e.code === 'KeyT')
    await page.keyboard.press('Alt+Shift+KeyT');
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('dark');

    // Dashboard Quick-Jump search bar switches back to Light Mode
    const quickJump = page.locator('input[placeholder*="Quick-Jump"]').first();
    await page.keyboard.press('/');
    await expect(quickJump).toBeFocused();
    await expect(quickJump).toBeVisible({ timeout: 5_000 });
    await quickJump.fill('Switch To Light Mode');
    await page.waitForTimeout(150);
    await quickJump.press('Enter');
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('light');

    // Open hamburger menu -> verify "Use Room Default" button clears override cleanly
    const wave2MenuBtn = page.locator('header.approved-global-header button[aria-label*="Menu" i]').first();
    await expect(wave2MenuBtn).toBeVisible({ timeout: 5_000 });
    await wave2MenuBtn.click();
    const resetBtn = page.locator('[data-theme-reset]').first();
    await expect(resetBtn).toBeVisible({ timeout: 5_000 });
    await resetBtn.click();
    await expect.poll(() => page.evaluate(() => window.localStorage.getItem('smarter-poker-theme'))).toBeNull();
    await page.keyboard.press('Escape');

    // 3. ?theme=reset clears any explicit override and strips query param
    await page.evaluate(() => {
      window.localStorage.setItem('smarter-poker-theme', 'light');
      document.cookie = 'sp_theme=light; Path=/; SameSite=Lax';
    });
    await page.goto('/commander/dashboard?theme=reset&keep=1', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.localStorage.getItem('smarter-poker-theme'))).toBeNull();
    expect(await page.evaluate(() => window.location.search)).not.toContain('theme=reset');

    // 4. First-party theme diagnostics helper & Settings Live Schedule Preview + Night Dim
    const diag = await page.evaluate(() => (typeof (window as any).__SP_THEME_DIAGNOSTICS__ === 'function' ? (window as any).__SP_THEME_DIAGNOSTICS__() : null));
    expect(diag).not.toBeNull();
    expect(diag.routeKind).toBe('staff');

    await page.evaluate(() => {
      window.localStorage.setItem('cmd_night_dim', '1');
      window.localStorage.setItem('smarter-poker-theme', 'dark');
      document.cookie = 'sp_theme=dark; Path=/; SameSite=Lax';
    });
    await page.goto('/commander/dashboard', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(250);
    expect(await page.evaluate(() => document.documentElement.dataset.sdNightDim)).toBe('true');

    // 5. Branded 404 page renders cleanly in Light Mode
    await page.evaluate(() => {
      window.localStorage.removeItem('cmd_night_dim');
      window.localStorage.setItem('smarter-poker-theme', 'light');
      document.cookie = 'sp_theme=light; Path=/; SameSite=Lax';
    });
    await page.goto('/commander/this-route-does-not-exist-404-check', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    await expect(page.locator('[data-commander-error-page="404"]')).toBeVisible({ timeout: 5_000 });
    expect(await page.evaluate(() => document.documentElement.dataset.sdTheme)).toBe('light');

    expect(pageErrors, 'Wave 2 uncaught page errors').toEqual([]);
  });
});

test('station copy on a narrow phone reports denied writes and only confirms the selected URL', async ({ page }) => {
  await seedMockStaffAndApis(page);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.addInitScript(() => {
    let blocked = true;
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (text: string) => {
        if (blocked) { blocked = false; throw new Error('Permission denied'); }
        sessionStorage.setItem('station-copy', text);
      },
    } });
  });
  await page.goto('/commander/install');
  const copy = page.getByRole('button', { name: 'Copy Station URL' });
  await copy.click();
  await expect(page.getByText(/Copy Blocked. Select The Station URL/)).toBeVisible();
  await expect(page.getByText('Copied URL')).toHaveCount(0);
  await copy.click();
  await expect(page.getByText('Copied URL')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('station-copy'))).toBe(new URL('/commander/dashboard', page.url()).href);
  await page.getByRole('button', { name: 'Player Check-In Kiosk', exact: true }).click();
  await expect(copy).toBeVisible();
  await expect(page.getByText(/Copy Blocked. Select The Station URL/)).toHaveCount(0);
});

test('fleet tools distinguish a refused log from a failed clipboard write', async ({ page }) => {
  await seedMockStaffAndApis(page);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.addInitScript(() => {
    let copied = false;
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async () => {
        if (copied) throw new Error('Denied');
        copied = true;
      },
    } });
  });
  let attempts = 0;
  await page.route('**/api/commander/dealer/device-token*', route => {
    const request = route.request();
    if (request.method() !== 'POST' || request.postDataJSON()?.action !== 'send_health_digest') return route.fallback();
    attempts++;
    return attempts === 1
      ? route.fulfill({ status: 503, json: { success: false } })
      : route.fulfill({ json: { success: true, data: { recorded: true } } });
  });
  await page.goto('/commander/table-tablets');
  await page.getByTestId('fleet-tools-nav-btn').click();
  const record = page.getByTestId('record-health-digest-btn');
  await record.click();
  await expect(page.getByRole('status').filter({ hasText: /Log Entry Not Confirmed.*Digest Copied/ })).toBeVisible();
  await record.click();
  await expect(page.getByRole('status').filter({ hasText: /Digest Logged.*Copy Blocked/ })).toBeVisible();
  expect(attempts).toBe(2);
});

test('narrow tournament level controls are finger sized and can edit a level', async ({ page }) => {
  await seedMockStaffAndApis(page);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/commander/tournaments/demo-t1/settings');
  const insert = page.getByTitle('Insert Break After').first();
  await expect(insert).toBeAttached();
  for (const title of ['Move Up', 'Move Down', 'Insert Break After', 'Remove Level']) {
    const button = page.getByTitle(title, { exact: true }).first();
    const box = await button.boundingBox();
    expect(box?.height, title).toBeGreaterThanOrEqual(44);
    expect(box?.width, title).toBeGreaterThanOrEqual(44);
  }
  const breaks = page.getByTitle('Remove Break', { exact: true });
  const before = await breaks.count();
  await insert.click();
  await expect(breaks).toHaveCount(before + 1);
  await breaks.first().click();
  await expect(breaks).toHaveCount(before);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('desk status includes the default station and never reports an unverified printer online', async ({ page }) => {
  await seedMockStaffAndApis(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/commander/print-station');
  const panel = page.getByRole('region', { name: 'Receipt Station Readiness' });
  await panel.getByRole('button', { name: 'Check Desk Printers' }).click();
  await expect(panel.getByText('Printer Check Unavailable')).toHaveCount(3);
  await expect(panel.getByText('Printer Online')).toHaveCount(0);
});
