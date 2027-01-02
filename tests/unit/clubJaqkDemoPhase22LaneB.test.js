// @vitest-environment jsdom
/**
 * Club JAQK 24/7 Live Sample Sandbox - Phase 22 Lane B Regression Suite
 *
 * Covers:
 *   1. Universal `?demo=jaqk` Deep-Link Auto-Sign-In (`clubJaqkDeepLinkAuth.js`,
 *      `_app.js`, `pages/commander/login.js`, `pages/commander/demo.js`,
 *      `ClubJaqkDemoSandboxBar.jsx`) with open-redirect, loop, player-site, and
 *      real-owner (`daniel@bekavactrading.com`) protections.
 *   2. On-Screen Virtual 80mm Star TSP100III Thermal Receipt & CR80 PVC Member
 *      Card Preview Drawer (`receiptTemplates.js`, `memberCardPrint.js`,
 *      `ClubJaqkDemoSandboxBar.jsx`).
 *   3. 1-Tap `Seat Sample Player` & `Push-In Sample Dealer` Pickers inside
 *      `TabletSeatScanModal.jsx`.
 *   4. Role Persona Switcher (`owner`, `floor`, `td`, `cashier`, `tablets`),
 *      1-Click `"Try Live Action"` playbooks, 2-Field `"Clone Into My Room"`
 *      lead capture popover (`POST /api/commander/demo/jaqk-onboarding-lead`),
 *      zero emojis, `#SMARTERDESIGN` Cobalt/Slate styling, and 100% Spanish
 *      dictionary coverage.
 */
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const routerPushMock = vi.fn(() => Promise.resolve(true));
const routerReplaceMock = vi.fn(() => Promise.resolve(true));
const mockRouterState = {
  pathname: '/commander/cashier',
  asPath: '/commander/cashier',
  query: {},
  isReady: true,
  push: (...args) => routerPushMock(...args),
  replace: (...args) => routerReplaceMock(...args),
};

vi.mock('next/router', () => ({
  useRouter: () => mockRouterState,
}));

vi.mock('../../src/lib/commander/scanFeedback', () => ({
  evaluateMemberScanAlerts: () => [],
  getPreferredTabletCameraFacing: () => 'user',
  setPreferredTabletCameraFacing: vi.fn(),
  playScanTone: vi.fn(),
  recordScanTelemetry: vi.fn(),
}));

vi.mock('../../src/lib/commander/soundEngine', () => ({
  playSuccess: () => true,
}));

import {
  JAQK_SAMPLE_PLAYER_CARDS,
  JAQK_SAMPLE_STAFF_BADGE,
  JAQK_VIRTUAL_PRINT_EVENT,
  isClubJaqkDemoBrowserSession,
} from '../../src/lib/commander/clubJaqkDemoSession';
import {
  JAQK_DEMO_ROLE_SESSION_KEY,
  JAQK_ROLE_PERSONAS,
  buildCommanderOriginDemoRedirectUrl,
  capturePendingJaqkDeepLink,
  consumePendingJaqkDeepLink,
  hasExplicitJaqkDemoParam,
  isJaqkDeepLinkInFlight,
  normalizeJaqkRolePersona,
  peekPendingJaqkDeepLink,
  readTabJaqkDemoRole,
  resolveDemoSurfaceTarget,
  runJaqkDeepLinkAutoSignIn,
  sanitizeJaqkNextPath,
  saveTabJaqkDemoRole,
  shouldBlockRealOwnerHijack,
} from '../../src/lib/commander/clubJaqkDeepLinkAuth';
import { autoPrintReceipt, formatSeatAssignmentSlip } from '../../src/lib/commander/receiptTemplates';
import { autoPrintMemberCard } from '../../src/lib/commander/memberCardPrint';
import TabletSeatScanModal from '../../src/components/commander/tablets/TabletSeatScanModal';
import ClubJaqkDemoSandboxBar, {
  buildCloneRoomLeadPayload,
  buildSampleJaqkZTapeHtml,
  evaluateDemoBarVisibility,
  orderDemoSurfacesForPersona,
  parseCloneRoomContact,
  sanitizeCloneRoomRegisterHref,
} from '../../src/components/commander/demo/ClubJaqkDemoSandboxBar';
import { missingSpanish } from '../../scripts/staff-spanish-coverage.mjs';

const ROOT = process.cwd();
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const DEMO_STAFF_SESSION = {
  user_id: '11111111-1111-4111-8111-111111111996',
  venue_id: 1996,
  venue_name: 'Club JAQK',
  role: 'manager',
  email: 'demo@clubjaqk.com',
  display_name: 'Marcus Sterling',
  is_demo: true,
  sig: 'signed-hmac',
  session_ts: Date.now(),
};

function seedDemoBrowserSession() {
  window.localStorage.setItem('commander_staff', JSON.stringify({
    ...DEMO_STAFF_SESSION,
    session_ts: Date.now(),
  }));
  window.localStorage.setItem('commander_demo_mode', 'jaqk');
  window.localStorage.setItem('commander_active_venue_id', '1996');
}

describe('Phase 22 Lane B: Club JAQK Universal Deep-Link, Virtual Print, Tablet Pickers & Role/Clone Conversion', () => {
  beforeEach(() => {
    routerPushMock.mockClear();
    routerReplaceMock.mockClear();
    mockRouterState.pathname = '/commander/cashier';
    mockRouterState.asPath = '/commander/cashier';
    mockRouterState.query = {};
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('Item #1: sanitizeJaqkNextPath blocks open redirects, disallows auth loops, and strips demo=jaqk', () => {
    expect(sanitizeJaqkNextPath('/commander/cashier?demo=jaqk')).toBe('/commander/cashier');
    expect(
      sanitizeJaqkNextPath('/commander/tournaments?demo=jaqk&org=Lodge+Card+Club&role=td'),
    ).toBe('/commander/tournaments?org=Lodge+Card+Club&role=td');
    expect(sanitizeJaqkNextPath('/commander/tablet/1?demo=jaqk')).toBe('/commander/tablet/1');
    expect(sanitizeJaqkNextPath('/commander/close-day?demo=JAQK&tab=2')).toBe('/commander/close-day?tab=2');
    expect(sanitizeJaqkNextPath('/commander')).toBe('/commander/dashboard');

    // Open-redirect & auth-loop rejections
    expect(sanitizeJaqkNextPath('//evil.example/commander/cashier')).toBe('/commander/dashboard');
    expect(sanitizeJaqkNextPath('https://evil.example/commander/cashier')).toBe('/commander/dashboard');
    expect(sanitizeJaqkNextPath('javascript:alert(1)')).toBe('/commander/dashboard');
    expect(sanitizeJaqkNextPath('/hub/poker-near-me')).toBe('/commander/dashboard');
    expect(sanitizeJaqkNextPath('/commander/login?demo=jaqk')).toBe('/commander/dashboard');
    expect(sanitizeJaqkNextPath('/commander/demo?fast=1')).toBe('/commander/dashboard');
    expect(sanitizeJaqkNextPath('')).toBe('/commander/dashboard');

    expect(resolveDemoSurfaceTarget('/commander/churn-prediction?demo=jaqk')).toBe(
      '/commander/churn-prediction',
    );
    expect(resolveDemoSurfaceTarget('//evil.example')).toBeNull();
  });

  it('Item #1: runJaqkDeepLinkAutoSignIn signs signed-out deep links straight onto target surface with org, role & outreach hydrated and protects real owners', async () => {
    expect(hasExplicitJaqkDemoParam('?demo=jaqk&role=td')).toBe(true);
    expect(hasExplicitJaqkDemoParam('?demo=1')).toBe(false);

    // Real owner protection when ?demo=jaqk is not requested
    expect(
      shouldBlockRealOwnerHijack({
        staff: {
          user_id: 'owner-1',
          venue_id: 1996,
          role: 'owner',
          email: 'daniel@bekavactrading.com',
          sig: 'sig',
          session_ts: Date.now(),
        },
        explicitDemoRequested: false,
      }),
    ).toBe(true);

    // Player-site hop protection
    const offSite = buildCommanderOriginDemoRedirectUrl(
      { hostname: 'smarter.poker' },
      '/commander/tournaments',
      ['/commander/tournaments?demo=jaqk&org=Lodge+Card+Club&role=td&outreach=ao_0123456789abcdef0123456789ab'],
    );
    expect(offSite).toBe(
      'https://commander.smarter.poker/commander/demo?fast=1&next=%2Fcommander%2Ftournaments&role=td&org=Lodge+Card+Club&outreach=ao_0123456789abcdef0123456789ab',
    );
    expect(
      buildCommanderOriginDemoRedirectUrl({ hostname: 'commander.smarter.poker' }, '/commander/cashier'),
    ).toBeNull();

    // Simulate signed-out user opening /commander/tournaments?demo=jaqk&org=Lodge+Card+Club&role=td&outreach=ao_0123456789abcdef0123456789ab
    // -> _app captures jaqk_dl -> page bounces to /commander/login -> login runs runJaqkDeepLinkAutoSignIn
    const captured = capturePendingJaqkDeepLink(
      '/commander/tournaments?demo=jaqk&org=Lodge+Card+Club&role=td&outreach=ao_0123456789abcdef0123456789ab',
      window.sessionStorage,
    );
    expect(captured).toBe(true);

    const setSessionSpy = vi.fn(async () => ({ error: null }));
    const completeLoginSpy = vi.fn(async () => true);
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        access_token: 'jaqk-jwt-123',
        refresh_token: 'jaqk-refresh-456',
        user: {
          id: DEMO_STAFF_SESSION.user_id,
          email: 'demo@clubjaqk.com',
          user_metadata: { full_name: 'Marcus Sterling', is_demo_sandbox: true },
        },
        prospectPrefill: {
          city: 'Round Rock',
          state: 'TX',
          pokerTables: 65,
        },
      }),
    }));

    const outcome = await runJaqkDeepLinkAutoSignIn({
      currentUrl: '/commander/login',
      routerQuery: {},
      fetchImpl: fetchSpy,
      loadSupabaseClient: async () => ({ auth: { setSession: setSessionSpy } }),
      completeLoginFn: completeLoginSpy,
    });

    expect(outcome).toMatchObject({
      triggered: true,
      signedIn: true,
      redirectTo: '/commander/tournaments?org=Lodge+Card+Club&role=td&outreach=ao_0123456789abcdef0123456789ab',
      rolePersona: 'td',
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(setSessionSpy).toHaveBeenCalledWith({
      access_token: 'jaqk-jwt-123',
      refresh_token: 'jaqk-refresh-456',
    });
    expect(completeLoginSpy).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'demo@clubjaqk.com' }),
      'jaqk-jwt-123',
      expect.objectContaining({
        preferredVenueId: 1996,
        remember: true,
        redirectTo: '/commander/tournaments?org=Lodge+Card+Club&role=td&outreach=ao_0123456789abcdef0123456789ab',
      }),
    );
    expect(window.localStorage.getItem('commander_demo_mode')).toBe('jaqk');
    expect(window.localStorage.getItem('commander_active_venue_id')).toBe('1996');
    expect(window.sessionStorage.getItem(JAQK_DEMO_ROLE_SESSION_KEY)).toBe('td');
    const savedProspect = JSON.parse(window.sessionStorage.getItem('jaqk_prospect_context'));
    expect(savedProspect).toMatchObject({
      organizationName: 'Lodge Card Club',
      outreachToken: 'ao_0123456789abcdef0123456789ab',
      city: 'Round Rock',
      state: 'TX',
      pokerTables: 65,
    });
    // Single-use marker was consumed after completion
    expect(consumePendingJaqkDeepLink(window.sessionStorage)).toBeNull();

    // Concurrent SPA race anti-regression: when ClubJaqkDemoSandboxBar begins runJaqkDeepLinkAutoSignIn
    // on /commander/cashier?demo=jaqk&org=Lodge+Card+Club&role=cashier and a protected page bounces
    // SPA-side to /commander/login?redirect=/commander/cashier while jaqk-launch is still in flight,
    // jaqk_dl MUST remain readable mid-flight so login.js joins _inFlightDeepLinkPromise instead of
    // falling through to autoBridgeThroughHub(), and pendingDeepLink preserves ?org=&role= over ?redirect=!
    capturePendingJaqkDeepLink(
      '/commander/cashier?demo=jaqk&org=Lodge+Card+Club&role=cashier',
      window.sessionStorage,
    );
    let resolveLaunch;
    const delayedFetch = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveLaunch = resolve;
        }),
    );
    const raceLoginSpy = vi.fn(async () => true);

    const p1 = runJaqkDeepLinkAutoSignIn({
      currentUrl: '/commander/cashier?demo=jaqk&org=Lodge+Card+Club&role=cashier',
      routerQuery: { demo: 'jaqk', org: 'Lodge Card Club', role: 'cashier' },
      fetchImpl: delayedFetch,
      loadSupabaseClient: async () => ({ auth: { setSession: vi.fn() } }),
      completeLoginFn: raceLoginSpy,
    });

    // Mid-flight invariants while fetch is still pending:
    expect(isJaqkDeepLinkInFlight()).toBe(true);
    expect(peekPendingJaqkDeepLink(window.sessionStorage)).toBe(
      '/commander/cashier?demo=jaqk&org=Lodge+Card+Club&role=cashier',
    );

    // Concurrent call from /commander/login?redirect=/commander/cashier joins p1 with 0 extra fetches
    const p2 = runJaqkDeepLinkAutoSignIn({
      currentUrl: '/commander/login?redirect=/commander/cashier',
      routerQuery: { redirect: '/commander/cashier' },
      fetchImpl: delayedFetch,
      completeLoginFn: raceLoginSpy,
    });

    resolveLaunch({
      ok: true,
      json: async () => ({
        ok: true,
        access_token: 'jaqk-race-jwt',
        refresh_token: 'jaqk-race-refresh',
        user: {
          id: DEMO_STAFF_SESSION.user_id,
          email: 'demo@clubjaqk.com',
          user_metadata: { full_name: 'Marcus Sterling', is_demo_sandbox: true },
        },
      }),
    });

    const [out1, out2] = await Promise.all([p1, p2]);
    expect(out1).toEqual(out2);
    expect(out1.redirectTo).toBe('/commander/cashier?org=Lodge+Card+Club&role=cashier');
    expect(delayedFetch).toHaveBeenCalledTimes(1);
    expect(isJaqkDeepLinkInFlight()).toBe(false);
    expect(peekPendingJaqkDeepLink(window.sessionStorage)).toBeNull();
  });

  it('Item #2: autoPrintReceipt and autoPrintMemberCard dispatch jaqk:virtual-print-preview and ClubJaqkDemoSandboxBar opens Virtual Hardware Preview Drawer', async () => {
    seedDemoBrowserSession();
    expect(isClubJaqkDemoBrowserSession()).toBe(true);

    const events = [];
    const onPreview = (ev) => events.push(ev.detail);
    window.addEventListener(JAQK_VIRTUAL_PRINT_EVENT, onPreview);

    try {
      render(React.createElement(ClubJaqkDemoSandboxBar));

      const slip = formatSeatAssignmentSlip({
        venueName: 'Club JAQK',
        tournamentName: 'Club JAQK 24/7 Live Deepstack Championship',
        playerName: 'Marcus Chen',
        tableNumber: 7,
        seatNumber: 4,
        startingChips: 40000,
        buyinAmount: 240,
        qrCode: 'CMD-1996-JAQK00001',
      });

      const receiptRes = await autoPrintReceipt({
        html: slip.html,
        thermalReceipts: slip.thermalReceipts,
        title: slip.title,
      });
      expect(receiptRes).toEqual({ printed: true, method: 'virtual-preview', error: '' });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        kind: 'receipt',
        format: '80mm',
        title: slip.title,
      });
      expect(events[0].html).toContain('Marcus Chen');

      const drawer = await screen.findByTestId('jaqk-virtual-print-drawer');
      expect(drawer.className).toContain('z-[190]');
      expect(drawer.textContent).toContain('Virtual Hardware Preview');
      expect(drawer.textContent).toContain('Star TSP100III 80mm Thermal');
      const iframe = screen.getByTestId('jaqk-virtual-print-iframe');
      expect(iframe.getAttribute('sandbox')).toBe('');
      expect(iframe.getAttribute('srcdoc')).toContain('Marcus Chen');
      expect(screen.getByTestId('jaqk-virtual-print-browser-btn').className).toContain('min-h-[44px]');
      expect(screen.getByTestId('jaqk-virtual-print-close-btn').className).toContain('min-h-[44px]');

      // Member Card print switches drawer to CR80 PVC Member Card mode
      const cardRes = await autoPrintMemberCard(
        {
          first_name: 'Sarah',
          last_name: 'Rodriguez',
          member_number: 'JAQK-00002',
          qr_code: 'CMD-1996-JAQK00002',
          membership_tier: 'gold',
        },
        { venueName: 'Club JAQK', format: 'cr80', theme: 'dark' },
      );
      expect(cardRes).toMatchObject({
        printed: true,
        method: 'virtual-preview',
        error: '',
        format: 'cr80',
      });
      expect(events).toHaveLength(2);
      expect(events[1]).toMatchObject({
        kind: 'member_card',
        format: 'cr80',
      });

      await waitFor(() => {
        expect(screen.getByTestId('jaqk-virtual-print-drawer').textContent).toContain(
          'CR80 PVC Member Card',
        );
      });

      // Dismisses cleanly when Close Preview is clicked
      fireEvent.click(screen.getByTestId('jaqk-virtual-print-close-btn'));
      await waitFor(() => {
        expect(screen.queryByTestId('jaqk-virtual-print-drawer')).toBeNull();
      });
    } finally {
      window.removeEventListener(JAQK_VIRTUAL_PRINT_EVENT, onPreview);
    }
  });

  it('Item #3: TabletSeatScanModal renders 1-tap Seat Sample Player & Push-In Sample Dealer pickers in Club JAQK demo sessions only', async () => {
    // Non-demo session: sample picker must NOT render
    const { unmount } = render(
      React.createElement(TabletSeatScanModal, {
        open: true,
        tableNumber: 1,
        venueId: 1828,
        initialSeat: 3,
        openSeats: [3, 6],
        onClose: () => {},
      }),
    );
    expect(screen.queryByTestId('jaqk-tablet-seat-sample-picker')).toBeNull();
    unmount();

    // Active Club JAQK demo session: renders both player cards + dealer push-in badge
    seedDemoBrowserSession();
    const scanCalls = [];
    const fakeTabletFetch = vi.fn(async (url, init) => {
      const body = JSON.parse(init?.body || '{}');
      scanCalls.push({ url, body });
      if (url === '/api/commander/tables/dealer-scan') {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              success: true,
              data: { dealer_name: 'Marcus Sterling', table_number: 1 },
            }),
          json: async () => ({
            success: true,
            data: { dealer_name: 'Marcus Sterling', table_number: 1 },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            success: true,
            data: { player_name: 'Marcus Chen', seat_number: 3, member_id: 'm-1' },
          }),
        json: async () => ({
          success: true,
          data: { player_name: 'Marcus Chen', seat_number: 3, member_id: 'm-1' },
        }),
      };
    });

    const { rerender } = render(
      React.createElement(TabletSeatScanModal, {
        open: true,
        tableNumber: 1,
        venueId: 1996,
        initialSeat: 3,
        openSeats: [3, 6],
        fetchFn: fakeTabletFetch,
        onClose: () => {},
      }),
    );

    expect(screen.getByTestId('jaqk-tablet-seat-sample-picker')).toBeTruthy();
    const seatPlayer0 = screen.getByTestId('jaqk-sample-seat-player-0');
    const seatPlayer1 = screen.getByTestId('jaqk-sample-seat-player-1');
    const pushDealer = screen.getByTestId('jaqk-sample-push-dealer');
    expect(seatPlayer0.textContent).toContain(JAQK_SAMPLE_PLAYER_CARDS[0].label);
    expect(seatPlayer1.textContent).toContain(JAQK_SAMPLE_PLAYER_CARDS[1].label);
    expect(pushDealer.textContent).toContain(JAQK_SAMPLE_STAFF_BADGE.code);

    fireEvent.click(seatPlayer0);
    await waitFor(() => {
      expect(scanCalls).toHaveLength(1);
    });
    expect(scanCalls[0]).toMatchObject({
      url: '/api/commander/dealer/player-scan-in',
      body: {
        qr_code: 'CMD-1996-JAQK00001',
        table_number: 1,
        seat_number: 3,
        venue_id: 1996,
      },
    });

    // Re-open fresh modal to test 1-tap Push-In Sample Dealer
    rerender(
      React.createElement(TabletSeatScanModal, {
        open: false,
        tableNumber: 1,
        venueId: 1996,
        fetchFn: fakeTabletFetch,
        onClose: () => {},
      }),
    );
    rerender(
      React.createElement(TabletSeatScanModal, {
        open: true,
        tableNumber: 1,
        venueId: 1996,
        initialSeat: 6,
        openSeats: [6],
        fetchFn: fakeTabletFetch,
        onClose: () => {},
      }),
    );

    fireEvent.click(screen.getByTestId('jaqk-sample-push-dealer'));
    await waitFor(() => {
      expect(scanCalls).toHaveLength(2);
    });
    expect(scanCalls[1]).toMatchObject({
      url: '/api/commander/tables/dealer-scan',
      body: {
        qr_code: 'STAFF-1996-JAQKDEMO',
        table_number: 1,
        venue_id: 1996,
      },
    });
  });

  it('Items #6 & #7 UI: Role Persona Switcher, 1-Click Try Live Action playbooks, and 2-Field Clone Into My Room lead capture popover work end-to-end', async () => {
    expect(JAQK_ROLE_PERSONAS.map((p) => p.id)).toEqual([
      'owner',
      'floor',
      'td',
      'cashier',
      'tablets',
    ]);
    expect(normalizeJaqkRolePersona('brush')).toBe('floor');
    expect(normalizeJaqkRolePersona('tournament')).toBe('td');
    expect(normalizeJaqkRolePersona('cage')).toBe('cashier');
    expect(normalizeJaqkRolePersona('ipad')).toBe('tablets');
    saveTabJaqkDemoRole('floor', window.sessionStorage);
    expect(readTabJaqkDemoRole(window.sessionStorage)).toBe('floor');

    const tdOrdered = orderDemoSurfacesForPersona('td', {
      tdConsoleHref: '/commander/td/t-99',
      clockTvHref: '/commander/tournaments/t-99/clock-display',
    });
    expect(tdOrdered[0].href).toBe('/commander/tournaments');
    expect(tdOrdered[1].href).toBe('/commander/td/t-99');
    expect(tdOrdered[2].href).toBe('/commander/tournaments/t-99/clock-display');

    expect(parseCloneRoomContact('gm@texascardhouse.com')).toEqual({
      ok: true,
      email: 'gm@texascardhouse.com',
      phone: null,
    });
    expect(parseCloneRoomContact('(512) 488-7291')).toEqual({
      ok: true,
      email: null,
      phone: '+15124887291',
    });
    expect(parseCloneRoomContact('demo@clubjaqk.com').ok).toBe(false);

    const builtLead = buildCloneRoomLeadPayload({
      venueName: 'Lodge Card Club',
      contact: 'gm@thelodgepokerclub.com',
      rolePersona: 'td',
      prospectCtx: {
        organizationName: 'Lodge Card Club',
        outreachToken: 'ao_0123456789abcdef0123456789ab',
        exploredSurfaces: ['tournaments', 'cashier'],
      },
    });
    expect(builtLead).toEqual({
      ok: true,
      payload: {
        venue_name: 'Lodge Card Club',
        email: 'gm@thelodgepokerclub.com',
        phone: null,
        role_persona: 'td',
        explored_surfaces: ['tournaments', 'cashier'],
        outreach_token: 'ao_0123456789abcdef0123456789ab',
      },
    });
    expect(
      sanitizeCloneRoomRegisterHref('//evil.com/phish', { organizationName: 'Lodge Card Club' }),
    ).toBe('/commander/register?tier=club&org=Lodge+Card+Club');
    expect(buildSampleJaqkZTapeHtml()).toContain('END-OF-SHIFT CAGE Z-TAPE');

    seedDemoBrowserSession();
    window.sessionStorage.setItem(
      'jaqk_prospect_context',
      JSON.stringify({
        organizationName: 'Lodge Card Club',
        outreachToken: 'ao_0123456789abcdef0123456789ab',
        exploredSurfaces: ['tournaments'],
      }),
    );
    window.sessionStorage.setItem(JAQK_DEMO_ROLE_SESSION_KEY, 'owner');

    const leadPostBodies = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        if (String(url).includes('/api/commander/demo/jaqk-status')) {
          return {
            ok: true,
            json: async () => ({ floor: { liveTournament: { id: 'tourney-1996-live' } } }),
          };
        }
        if (String(url) === '/api/commander/demo/jaqk-onboarding-lead') {
          leadPostBodies.push(JSON.parse(init?.body || '{}'));
          return {
            ok: true,
            json: async () => ({
              ok: true,
              register_href:
                '/commander/register?tier=club&org=Lodge+Card+Club&email=gm%40thelodgepokerclub.com',
            }),
          };
        }
        return { ok: true, json: async () => ({ ok: true }) };
      }),
    );

    render(React.createElement(ClubJaqkDemoSandboxBar));

    const roleSelect = await screen.findByTestId('jaqk-role-persona-select');
    const tryBtn = screen.getByTestId('jaqk-try-live-action-btn');
    expect(tryBtn.textContent).toContain('Preview 80mm Z-Tape');

    // Owner action opens Virtual 80mm Z-Tape Drawer immediately
    fireEvent.click(tryBtn);
    expect(await screen.findByTestId('jaqk-virtual-print-drawer')).toBeTruthy();
    fireEvent.click(screen.getByTestId('jaqk-virtual-print-close-btn'));

    // Switch persona to Floor -> Inspect Must-Move
    fireEvent.change(roleSelect, { target: { value: 'floor' } });
    expect(screen.getByTestId('jaqk-try-live-action-btn').textContent).toContain('Inspect Must-Move');
    fireEvent.click(screen.getByTestId('jaqk-try-live-action-btn'));
    expect(routerPushMock).toHaveBeenCalledWith('/commander/must-move');

    // Switch persona to Tablets -> Open Table 1 iPad
    fireEvent.change(roleSelect, { target: { value: 'tablets' } });
    expect(screen.getByTestId('jaqk-try-live-action-btn').textContent).toContain('Open Table 1 iPad');
    fireEvent.click(screen.getByTestId('jaqk-try-live-action-btn'));
    expect(routerPushMock).toHaveBeenCalledWith('/commander/tablet/1');

    // Open 2-field Clone Into My Room popover
    fireEvent.click(screen.getByTestId('jaqk-clone-room-btn'));
    const clonePopover = await screen.findByTestId('jaqk-clone-room-popover');
    expect(clonePopover.className).toContain('z-[185]');

    const nameInput = screen.getByTestId('jaqk-clone-room-name-input');
    expect(nameInput.value).toBe('Lodge Card Club');

    // Blank contact triggers inline validation error
    fireEvent.click(screen.getByTestId('jaqk-clone-room-submit-btn'));
    expect(await screen.findByTestId('jaqk-clone-room-error')).toBeTruthy();

    // Enter work email and submit
    fireEvent.change(screen.getByTestId('jaqk-clone-room-contact-input'), {
      target: { value: 'gm@thelodgepokerclub.com' },
    });
    fireEvent.click(screen.getByTestId('jaqk-clone-room-submit-btn'));

    const continueLink = await screen.findByTestId('jaqk-clone-room-continue-link');
    expect(continueLink.getAttribute('href')).toBe(
      '/commander/register?tier=club&org=Lodge+Card+Club&email=gm%40thelodgepokerclub.com',
    );
    expect(leadPostBodies).toHaveLength(1);
    expect(leadPostBodies[0]).toMatchObject({
      venue_name: 'Lodge Card Club',
      email: 'gm@thelodgepokerclub.com',
      phone: null,
      role_persona: 'tablets',
      outreach_token: 'ao_0123456789abcdef0123456789ab',
    });
  });

  it('Item #19: enforces zero emojis, zero em/en-dashes, #SMARTERDESIGN colors, and 100% Spanish coverage across all Lane B files', () => {
    const emojiRe = /\p{Extended_Pictographic}/u;
    const bannedColorRe =
      /#(?:1981EC|168FFF|42B9FF|22D3EE|5AA9FF|38BDF8|60A5FA|00D4FF|06B6D4|3B82F6|F59E0B|EAB308|FACC15|A855F7|9333EA|EC4899|F472B6)\b|\b(?:bg|text|border)-(?:cyan|sky|amber|yellow|purple|violet|pink|fuchsia)-\d{2,3}\b/i;

    const laneBFiles = [
      'src/lib/commander/clubJaqkDeepLinkAuth.js',
      'src/lib/commander/clubJaqkDemoSession.js',
      'src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx',
      'src/components/commander/tablets/TabletSeatScanModal.jsx',
      'pages/commander/demo.js',
      'pages/commander/login.js',
    ];

    for (const rel of laneBFiles) {
      const src = readRepo(rel);
      expect(emojiRe.test(src), `${rel} must contain zero emojis`).toBe(false);
    }

    for (const rel of [
      'src/lib/commander/clubJaqkDeepLinkAuth.js',
      'src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx',
    ]) {
      const src = readRepo(rel);
      expect(src, `${rel} must contain zero em/en dashes`).not.toMatch(/[\u2013\u2014]/);
      expect(src, `${rel} must contain zero banned colors`).not.toMatch(bannedColorRe);
    }

    const spanishUiFiles = [
      'src/lib/commander/clubJaqkDeepLinkAuth.js',
      'src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx',
      'src/components/commander/demo/ClubJaqkShiftTryoutDrawer.jsx',
      'src/components/commander/tablets/TabletSeatScanModal.jsx',
      'pages/commander/demo.js',
      'pages/commander/login.js',
    ];
    const dict = JSON.parse(readRepo('src/lib/commander/i18n/staff-es.json'));
    const missing = missingSpanish(dict, spanishUiFiles);
    expect(missing.map((m) => `${m.file}:${m.line} ${m.text}`)).toEqual([]);
  });

  it('Phase 23 #259, #261, #262 & #263: register demo hijack guard, sandbox bar exclusion, full prospect clone forwarding, Dan explicit-link immunity, cold device hold, and instant TD clock resolution', async () => {
    // #259: Sandbox bar hides on /commander/register and /commander/onboarding even with an active demo session
    seedDemoBrowserSession();
    expect(evaluateDemoBarVisibility('/commander/dashboard')).toBe(true);
    expect(evaluateDemoBarVisibility('/commander/register')).toBe(false);
    expect(evaluateDemoBarVisibility('/commander/onboarding')).toBe(false);
    expect(evaluateDemoBarVisibility('/commander/login')).toBe(false);
    expect(evaluateDemoBarVisibility('/commander/demo')).toBe(false);

    const registerSrc = readRepo('pages/commander/register.js');
    expect(registerSrc).toContain('isDemoSandboxUser');
    expect(registerSrc).toContain('if (!user || !accessToken || isDemoSandboxUser)');
    expect(registerSrc).toContain("window.localStorage.removeItem('commander_demo_mode')");

    // #261: buildCloneRoomLeadPayload forwards city, state, table_count, venue_id (!== 1996), and vertical
    const fullClonePayload = buildCloneRoomLeadPayload({
      venueName: 'Windy City Charity Poker',
      contact: '(312) 640-7788',
      rolePersona: 'td',
      prospectCtx: {
        organizationName: 'Windy City Charity Poker',
        city: 'Chicago',
        state: 'IL',
        pokerTables: 14,
        venueId: 2411,
        vertical: 'charity',
        outreachToken: 'ao_0123456789abcdef0123456789ab',
      },
    });
    expect(fullClonePayload).toEqual({
      ok: true,
      payload: {
        venue_name: 'Windy City Charity Poker',
        email: null,
        phone: '+13126407788',
        role_persona: 'td',
        explored_surfaces: [],
        outreach_token: 'ao_0123456789abcdef0123456789ab',
        city: 'Chicago',
        state: 'IL',
        table_count: '14',
        venue_id: 2411,
        vertical: 'charity',
      },
    });
    // Excludes venue_id = 1996 from clone lead payload
    const jaqkVidClone = buildCloneRoomLeadPayload({
      venueName: 'Austin Social Club',
      contact: 'owner@austinsocial.com',
      prospectCtx: { venueId: 1996, city: 'Austin', state: 'TX' },
    });
    expect(jaqkVidClone.payload.venue_id).toBeUndefined();

    // #262: Dan's real owner session is ALWAYS immune even when explicitDemoRequested is true
    expect(
      shouldBlockRealOwnerHijack({
        staff: {
          user_id: '47965354-0e56-43ef-931c-ddaab82af765',
          venue_id: 1996,
          role: 'owner',
          email: 'daniel@bekavactrading.com',
          sig: 'sig',
          session_ts: Date.now(),
        },
        explicitDemoRequested: true,
      }),
    ).toBe(true);
    // Other club owners still allow explicit ?demo=jaqk exploration
    expect(
      shouldBlockRealOwnerHijack({
        staff: {
          user_id: 'other-owner-uuid',
          venue_id: 1828,
          role: 'owner',
          email: 'gm@otherclub.com',
          sig: 'sig',
          session_ts: Date.now(),
        },
        explicitDemoRequested: true,
      }),
    ).toBe(false);

    for (const rel of [
      'pages/commander/cashier.js',
      'pages/commander/tablet/[tableNumber].js',
      'pages/commander/kiosk.js',
    ]) {
      expect(readRepo(rel)).toContain('/[?&]demo=jaqk(?:&|$)/i.test(window.location.search)');
    }
    expect(readRepo('pages/commander/demo.js')).toContain("redirectTo: safeTarget || '/commander/dashboard'");

    // #263: runJaqkDeepLinkAutoSignIn stores liveTournament.id & TD Try Live Action resolves jaqk-status on demand
    window.localStorage.clear();
    window.sessionStorage.clear();
    await runJaqkDeepLinkAutoSignIn({
      currentUrl: '/commander/tournaments?demo=jaqk&role=td',
      routerQuery: { demo: 'jaqk', role: 'td' },
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          ok: true,
          access_token: 'jaqk-td-jwt',
          user: { id: DEMO_STAFF_SESSION.user_id, email: 'demo@clubjaqk.com' },
          floor: { liveTournament: { id: 'live-tourney-uuid-1996' } },
        }),
      }),
      loadSupabaseClient: async () => ({ auth: { setSession: vi.fn() } }),
      completeLoginFn: async () => true,
    });
    expect(window.sessionStorage.getItem('jaqk_live_tournament_id')).toBe('live-tourney-uuid-1996');

    // On-demand fallback when jaqk_live_tournament_id is not yet in sessionStorage on initial click
    window.sessionStorage.removeItem('jaqk_live_tournament_id');
    seedDemoBrowserSession();
    window.sessionStorage.setItem(JAQK_DEMO_ROLE_SESSION_KEY, 'td');
    let callCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/api/commander/demo/jaqk-status')) {
          callCount += 1;
          // First mount call returns empty so liveTournamentId starts empty; on-demand click resolves it!
          if (callCount === 1) {
            return { ok: true, json: async () => ({ floor: {} }) };
          }
          return {
            ok: true,
            json: async () => ({ floor: { liveTournament: { id: 'on-demand-tourney-777' } } }),
          };
        }
        return { ok: true, json: async () => ({ ok: true }) };
      }),
    );

    render(React.createElement(ClubJaqkDemoSandboxBar));
    const tdTryBtn = await screen.findByTestId('jaqk-try-live-action-btn');
    expect(tdTryBtn.textContent).toContain('Open Live Clock TV');
    fireEvent.click(tdTryBtn);
    await waitFor(() => {
      expect(routerPushMock).toHaveBeenCalledWith(
        '/commander/tournaments/on-demand-tourney-777/clock-display',
      );
    });
  });
});
