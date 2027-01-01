// @vitest-environment jsdom
/**
 * Phase 19 - Club Commander 45-Second Interactive GM Shift Tryout &
 * Instant Tournament Blind Structure Paste Importer Suite
 *
 * Verifies:
 *   1. ClubJaqkShiftTryoutDrawer lazy-loading in ClubJaqkDemoSandboxBar,
 *      demo@clubjaqk.com (venue 1996) isolation, sessionStorage persistence
 *      under sp_jaqk_shift_tryout_v1, route auto-completion, 1-click Step 3
 *      trial/booking CTAs, and strict same-origin /api/commander/demo/jaqk-heartbeat
 *      telemetry routing (zero cross-origin smarter.poker calls, Law #194).
 *   2. POST /api/demo/jaqk-heartbeat allowlist validation, forwarding of
 *      shift_step_1_waitlist, shift_step_2_clock, and shift_step_3_completed,
 *      rate-limiting, and 100% PII scrubbing.
 *   3. 2FA onboarding prompt (Protect Your Club: Turn On Two-Factor) suppressed
 *      ONLY for demo@clubjaqk.com (venue 1996) and 100% ACTIVE for real Club
 *      Commander accounts (including real Club JAQK owner daniel@bekavactrading.com).
 *   4. parseBlindStructureText & BlindStructureEditor "Paste Blind Sheet (15-Sec Import)"
 *      across full flyers ($150 Buy-In, 20,000 Starting Stack), TDT schedules,
 *      CSV (including quoted thousands), PokerAtlas tables, and breaks.
 *   5. Zero emojis, zero em/en-dashes, and zero /commander/tables bundle imports.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { createElement as h } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { clearCommanderStaffCacheForTests } from '../../src/lib/commander/auth';
import { validateBlindStructure } from '../../src/lib/commander/structureValidation';
import {
  parseBlindStructureText,
  parseBlindStructureFlyer,
  extractBlindSheetMetadata,
} from '../../src/lib/commander/blindStructurePasteParser';
import {
  SHIFT_TRYOUT_SESSION_KEY,
  JAQK_SHIFT_TRYOUT_SURFACES,
  resolveJaqkDemoSurfaceKey,
  mergeExploredDemoSurfaces,
} from '../../src/lib/commander/clubJaqkDemoProspect';

const ROOT = process.cwd();
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

let mockStaffSession = null;
let mockAccessToken = 'demo-token';
const rateLimitCalls = [];

vi.mock('../../src/lib/supabase', () => ({ supabase: { auth: {} } }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => harness.client(),
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => harness.client(),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, auth: {} },
  rateLimit: () => ({ allowed: true }),
}));
vi.mock('../../src/lib/commander/rateLimit', () => ({
  checkMemoryRateLimit: (bucket, limit, windowMs) => {
    rateLimitCalls.push({ bucket, limit, windowMs });
    return { allowed: true, remaining: limit - 1 };
  },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/staffSession', () => ({
  readStaffSession: () => mockStaffSession,
  currentAccessToken: async () => mockAccessToken,
}));

const {
  default: ClubJaqkShiftTryoutDrawer,
  SHIFT_TRYOUT_STEPS,
  isClubJaqkShiftTryoutAuthorized,
  resolveShiftTryoutStepFromPath,
  readShiftTryoutProgress,
  markShiftTryoutStepCompleted,
  pingShiftTryoutHeartbeat,
} = await import('../../src/components/commander/demo/ClubJaqkShiftTryoutDrawer.jsx');

const {
  default: StaffTwoFactorPrompt,
  shouldPrompt,
  isClubJaqkDemoPromptSession,
} = await import('../../src/components/commander/security/StaffTwoFactorPrompt.jsx');

const { default: BlindStructureEditor } = await import(
  '../../src/components/commander/tournaments/BlindStructureEditor.jsx'
);

let jaqkHeartbeatHandler = null;

const REAL_OWNER_USER = {
  id: 'owner-dan-uuid',
  email: 'daniel@bekavactrading.com',
  user_metadata: { full_name: 'Daniel Bekavac' },
};

const DEMO_USER = {
  id: 'demo-user-1996',
  email: 'demo@clubjaqk.com',
  user_metadata: { full_name: 'Marcus Sterling', is_demo_sandbox: true },
};

beforeAll(async () => {
  process.env.COMMANDER_STAFF_SESSION_SECRET = 'p19-test-staff-session-secret';
  process.env.COMMANDER_PIN_SESSION_SECRET = 'p19-test-pin-session-secret';
  process.env.SUPABASE_JWT_SECRET = 'p19-test-jwt-secret';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'p19-test-service-key';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'sb_publishable_test_anon';

  jaqkHeartbeatHandler = (await import('../../pages/api/demo/jaqk-heartbeat')).default;
});

beforeEach(() => {
  rateLimitCalls.length = 0;
  mockStaffSession = {
    id: 'demo-staff-1996',
    venue_id: 1996,
    role: 'manager',
    email: 'demo@clubjaqk.com',
    display_name: 'Marcus Sterling',
    is_demo: true,
  };
  mockAccessToken = 'demo-token';
  window.sessionStorage.clear();
  window.localStorage.clear();
  document.cookie = 'sp_jaqk_outreach=; Max-Age=0; path=/';

  clearCommanderStaffCacheForTests();
  const db = harness.reset({
    poker_venues: [
      {
        id: 1996,
        name: 'Club JAQK',
        city: 'Chicago',
        state: 'IL',
        country: 'US',
        claimed_by: REAL_OWNER_USER.id,
        email: 'daniel@bekavactrading.com',
        commander_enabled: true,
        commander_tier: 'club',
        is_active: true,
      },
    ],
    commander_staff: [
      staffRow('staff-owner-1996', 1996, 'owner', {
        user_id: REAL_OWNER_USER.id,
        linked_user_id: REAL_OWNER_USER.id,
        email: 'daniel@bekavactrading.com',
      }),
      staffRow('demo-staff-1996', 1996, 'manager', {
        user_id: DEMO_USER.id,
        linked_user_id: DEMO_USER.id,
        email: 'demo@clubjaqk.com',
      }),
    ],
  });
  installPinLimiter(db);
  db.users['owner-token'] = REAL_OWNER_USER;
  db.users['demo-token'] = DEMO_USER;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('1. 45-Second Interactive 3-Step GM Shift Tryout (ClubJaqkShiftTryoutDrawer)', () => {
  it('authorizes ONLY demo@clubjaqk.com on venue 1996 and blocks daniel@bekavactrading.com & real clubs', () => {
    expect(SHIFT_TRYOUT_SESSION_KEY).toBe('sp_jaqk_shift_tryout_v1');
    expect(SHIFT_TRYOUT_STEPS).toHaveLength(3);

    expect(
      isClubJaqkShiftTryoutAuthorized({
        venue_id: 1996,
        role: 'manager',
        email: 'demo@clubjaqk.com',
      }),
    ).toBe(true);

    // Real Club JAQK owner is strictly blocked
    expect(
      isClubJaqkShiftTryoutAuthorized({
        venue_id: 1996,
        role: 'owner',
        email: 'daniel@bekavactrading.com',
        is_demo: true,
      }),
    ).toBe(false);

    // Non-demo owner on venue 1996 is blocked
    expect(
      isClubJaqkShiftTryoutAuthorized({
        venue_id: 1996,
        role: 'owner',
        email: 'partner@clubjaqk.com',
      }),
    ).toBe(false);

    // Any real Club Commander venue is blocked
    expect(
      isClubJaqkShiftTryoutAuthorized({
        venue_id: 2450,
        role: 'manager',
        email: 'gm@texascardhouse.com',
      }),
    ).toBe(false);

    // Renders nothing when signed in as a real club manager
    mockStaffSession = {
      id: 'real-gm',
      venue_id: 2450,
      role: 'manager',
      email: 'gm@texascardhouse.com',
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    render(h(ClubJaqkShiftTryoutDrawer, { pathname: '/commander/waitlist/desk' }));
    expect(screen.queryByTestId('jaqk-shift-tryout-toggle')).toBeNull();
    expect(window.sessionStorage.getItem('sp_jaqk_shift_tryout_v1')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('auto-completes Step 1 on /commander/waitlist/desk, Step 2 on /commander/tournaments, and Step 3 on Book 10-Min Setup while pinging same-origin /api/commander/demo/jaqk-heartbeat', async () => {
    const token = 'ao_0123456789abcdef0123456789ab';
    const capturedRequests = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      capturedRequests.push({
        url: String(url),
        method: init.method,
        body: JSON.parse(String(init.body || '{}')),
      });
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
      };
    });

    const onOpenSetupBooking = vi.fn();
    const prospectCtx = {
      outreachToken: token,
      organizationName: 'Lone Star Card Club',
    };

    // 1. Mount on /commander/dashboard -> 0/3 steps
    const view = render(
      h(ClubJaqkShiftTryoutDrawer, {
        pathname: '/commander/dashboard',
        prospectCtx,
        onOpenSetupBooking,
      }),
    );

    const toggleBtn = await screen.findByTestId('jaqk-shift-tryout-toggle');
    expect(toggleBtn.textContent).toContain('Shift Tryout 0/3');
    expect(capturedRequests).toHaveLength(0);

    // 2. Navigate to /commander/waitlist/desk -> Step 1 auto-completes & pings shift_step_1_waitlist
    view.rerender(
      h(ClubJaqkShiftTryoutDrawer, {
        pathname: '/commander/waitlist/desk',
        prospectCtx,
        onOpenSetupBooking,
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('jaqk-shift-tryout-toggle').textContent).toContain(
        'Shift Tryout 1/3',
      );
    });
    await waitFor(() => {
      expect(capturedRequests).toHaveLength(1);
    });
    expect(capturedRequests[0]).toEqual({
      url: '/api/commander/demo/jaqk-heartbeat',
      method: 'POST',
      body: {
        surface: 'shift_step_1_waitlist',
        trackSurface: 'shift_step_1_waitlist',
        outreachToken: token,
      },
    });

    // Re-rendering on same route does NOT duplicate the heartbeat ping
    view.rerender(
      h(ClubJaqkShiftTryoutDrawer, {
        pathname: '/commander/waitlist/desk',
        asPath: '/commander/waitlist/desk?tab=1',
        prospectCtx,
        onOpenSetupBooking,
      }),
    );
    expect(capturedRequests).toHaveLength(1);

    // 3. Navigate to /commander/tournaments -> Step 2 auto-completes & pings shift_step_2_clock
    view.rerender(
      h(ClubJaqkShiftTryoutDrawer, {
        pathname: '/commander/tournaments',
        prospectCtx,
        onOpenSetupBooking,
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('jaqk-shift-tryout-toggle').textContent).toContain(
        'Shift Tryout 2/3',
      );
    });
    await waitFor(() => {
      expect(capturedRequests).toHaveLength(2);
    });
    expect(capturedRequests[1].url).toBe('/api/commander/demo/jaqk-heartbeat');
    expect(capturedRequests[1].body.surface).toBe('shift_step_2_clock');

    // 4. Open drawer & click Step 3 "Book 10-Min Setup" -> all 3 steps checked -> pings shift_step_3_completed
    fireEvent.click(screen.getByTestId('jaqk-shift-tryout-toggle'));
    expect(screen.getByTestId('jaqk-shift-tryout-drawer')).toBeTruthy();
    expect(screen.getByText('Step 1: Call A Waitlist Seat')).toBeTruthy();
    expect(screen.getByText('Step 2: Run 4K Tournament Blind Clock')).toBeTruthy();
    expect(screen.getByText('Step 3: Launch $1 First Month Or Book 10-Min Setup')).toBeTruthy();

    fireEvent.click(screen.getByTestId('jaqk-shift-step-3-book-cta'));
    expect(onOpenSetupBooking).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(screen.getByTestId('jaqk-shift-tryout-toggle').textContent).toContain(
        'Shift Tryout 3/3',
      );
    });
    await waitFor(() => {
      expect(capturedRequests).toHaveLength(3);
    });
    expect(capturedRequests[2]).toEqual({
      url: '/api/commander/demo/jaqk-heartbeat',
      method: 'POST',
      body: {
        surface: 'shift_step_3_completed',
        trackSurface: 'shift_step_3_completed',
        outreachToken: token,
      },
    });

    // Persisted strictly in sessionStorage under sp_jaqk_shift_tryout_v1 (zero localStorage bleed)
    const persisted = JSON.parse(window.sessionStorage.getItem('sp_jaqk_shift_tryout_v1'));
    expect(persisted).toEqual({
      completedSteps: ['step_1', 'step_2', 'step_3'],
      pingedSurfaces: [
        'shift_step_1_waitlist',
        'shift_step_2_clock',
        'shift_step_3_completed',
      ],
    });
    expect(window.localStorage.getItem('sp_jaqk_shift_tryout_v1')).toBeNull();

    // Every browser fetch went strictly same-origin, NEVER cross-origin to smarter.poker
    for (const req of capturedRequests) {
      expect(req.url).toBe('/api/commander/demo/jaqk-heartbeat');
      expect(req.url).not.toContain('smarter.poker');
    }
  });

  it('supports manual click completion via Try Waitlist Desk, Open Tournament Clock, and Launch $1 First Month CTAs', async () => {
    const capturedSurfaces = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init = {}) => {
      capturedSurfaces.push(JSON.parse(String(init.body || '{}')).surface);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    });

    expect(resolveShiftTryoutStepFromPath('/commander/waitlist/desk')).toBe('step_1');
    expect(resolveShiftTryoutStepFromPath('/commander/tournaments')).toBe('step_2');
    expect(resolveShiftTryoutStepFromPath('/commander/td/abc/clock')).toBe('step_2');
    expect(resolveShiftTryoutStepFromPath('/commander/tables')).toBeNull();

    render(
      h(ClubJaqkShiftTryoutDrawer, {
        pathname: '/commander/tables',
        selfServeTrialHref: '/commander/register?tier=club',
      }),
    );

    fireEvent.click(await screen.findByTestId('jaqk-shift-tryout-toggle'));
    fireEvent.click(screen.getByTestId('jaqk-shift-step-1-cta'));
    await waitFor(() => expect(capturedSurfaces).toContain('shift_step_1_waitlist'));

    fireEvent.click(screen.getByTestId('jaqk-shift-tryout-toggle'));
    fireEvent.click(screen.getByTestId('jaqk-shift-step-2-cta'));
    await waitFor(() => expect(capturedSurfaces).toContain('shift_step_2_clock'));

    fireEvent.click(screen.getByTestId('jaqk-shift-tryout-toggle'));
    const trialCta = screen.getByTestId('jaqk-shift-step-3-trial-cta');
    expect(trialCta.getAttribute('href')).toBe('/commander/register?tier=club');
    fireEvent.click(trialCta);

    await waitFor(() => expect(capturedSurfaces).toContain('shift_step_3_completed'));
    expect(readShiftTryoutProgress().allCompleted).toBe(true);

    // Invalid surface rejected by pingShiftTryoutHeartbeat
    const badPing = await pingShiftTryoutHeartbeat('unlisted_surface');
    expect(badPing).toEqual({ ok: false });
    expect(markShiftTryoutStepCompleted('invalid_step').surfacesToPing).toEqual([]);
  });
});

describe('2. POST /api/demo/jaqk-heartbeat Shift Surface Allowlist, Forwarding & PII Scrubbing', () => {
  it('accepts and forwards shift_step_1_waitlist, shift_step_2_clock, and shift_step_3_completed with rate-limiting and PII scrubbing while rejecting unknown surfaces', async () => {
    expect(JAQK_SHIFT_TRYOUT_SURFACES).toEqual([
      'shift_step_1_waitlist',
      'shift_step_2_clock',
      'shift_step_3_completed',
    ]);
    for (const s of JAQK_SHIFT_TRYOUT_SURFACES) {
      expect(resolveJaqkDemoSurfaceKey(s, null)).toBe(s);
    }
    expect(
      mergeExploredDemoSurfaces(['waitlist'], 'shift_step_1_waitlist'),
    ).toEqual(['waitlist', 'shift_step_1_waitlist']);

    const cookieToken = 'ao_99887766554433221100aabbccdd';
    const upstreamHubCalls = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        const body = JSON.parse(String(init.body || '{}'));
        upstreamHubCalls.push({ url: String(url), body });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            surfacesExplored: [body.surface],
            prefill: {
              organizationName: 'Capitol Card Room',
              prospectEmail: 'daniel@bekavactrading.com',
              contactEmail: 'demo@clubjaqk.com',
              phoneE164: '+13125550199',
            },
          }),
        };
      }),
    );

    // Unauthenticated call fails closed with 401
    const unauthRes = await call(jaqkHeartbeatHandler, {
      method: 'POST',
      body: { surface: 'shift_step_1_waitlist' },
    });
    expect(unauthRes.statusCode).toBe(401);

    // Authenticated forwarding for all 3 shift step surface tags
    for (const stepSurface of JAQK_SHIFT_TRYOUT_SURFACES) {
      const res = await call(jaqkHeartbeatHandler, {
        method: 'POST',
        headers: {
          authorization: 'Bearer demo-token',
          cookie: `sp_jaqk_outreach=${cookieToken}`,
        },
        body: { surface: stepSurface },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        ok: true,
        auth: 'demo-session',
        trackedSurface: stepSurface,
        demoSurfacesExplored: [stepSurface],
      });

      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain('daniel@bekavactrading.com');
      expect(serialized).not.toContain('demo@clubjaqk.com');
      expect(serialized).not.toContain('3125550199');
    }

    expect(upstreamHubCalls).toEqual(
      JAQK_SHIFT_TRYOUT_SURFACES.map((surface) => ({
        url: 'https://smarter.poker/api/growth/capture',
        body: {
          action: 'record_demo_engagement',
          outreachToken: cookieToken,
          surface,
        },
      })),
    );

    // Unknown/unallowlisted surface tag is filtered out and NEVER forwarded to World Hub
    const beforeCount = upstreamHubCalls.length;
    const unknownRes = await call(jaqkHeartbeatHandler, {
      method: 'POST',
      headers: {
        authorization: 'Bearer demo-token',
        cookie: `sp_jaqk_outreach=${cookieToken}`,
      },
      body: { surface: 'arbitrary_injected_surface_tag' },
    });
    expect(unknownRes.statusCode).toBe(200);
    expect(unknownRes.body.trackedSurface).toBeNull();
    expect(upstreamHubCalls).toHaveLength(beforeCount);

    // Verify per-IP surface rate-limiter bucket was invoked
    expect(rateLimitCalls.some((c) => c.bucket.startsWith('jaqk-surface:'))).toBe(true);
  });
});

describe('3. 2FA Prompt Isolation (demo@clubjaqk.com Suppressed ONLY; Real Accounts Enforced)', () => {
  function makeStore(entries = {}) {
    const map = new Map(Object.entries(entries));
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
    };
  }

  function makeAuthClient({ userId, email, isDemoMeta = false }) {
    const user = {
      id: userId,
      email,
      user_metadata: isDemoMeta ? { is_demo_sandbox: true } : {},
    };
    return {
      auth: {
        getSession: async () => ({ data: { session: { user } } }),
        getUser: async () => ({ data: { user }, error: null }),
        mfa: {
          listFactors: async () => ({ data: { all: [] }, error: null }),
        },
      },
    };
  }

  it('suppresses Protect Your Club: Turn On Two-Factor ONLY for demo@clubjaqk.com while keeping it 100% active for daniel@bekavactrading.com and real Club Commander accounts', async () => {
    const now = () => new Date('2026-12-31T18:00:00Z');

    // 1. Club JAQK demo@clubjaqk.com session -> suppressed
    const demoStore = makeStore({
      commander_demo_mode: 'jaqk',
      commander_staff: JSON.stringify({
        venue_id: 1996,
        role: 'manager',
        email: 'demo@clubjaqk.com',
        is_demo: true,
      }),
    });
    expect(
      isClubJaqkDemoPromptSession({
        store: demoStore,
        sessionUser: { id: 'demo-user-1996', email: 'demo@clubjaqk.com' },
      }),
    ).toBe(true);
    const demoVerdict = await shouldPrompt({
      client: makeAuthClient({
        userId: 'demo-user-1996',
        email: 'demo@clubjaqk.com',
        isDemoMeta: true,
      }),
      store: demoStore,
      now,
      role: async () => 'manager',
      pathname: '/commander/dashboard',
    });
    expect(demoVerdict).toEqual({ show: false });

    // 2. Real Club JAQK owner (daniel@bekavactrading.com) -> 100% ACTIVE (even if stale commander_demo_mode key exists!)
    const ownerStore = makeStore({
      commander_demo_mode: 'jaqk',
      commander_staff: JSON.stringify({
        venue_id: 1996,
        role: 'owner',
        email: 'daniel@bekavactrading.com',
      }),
    });
    expect(
      isClubJaqkDemoPromptSession({
        store: ownerStore,
        sessionUser: { id: 'owner-dan-uuid', email: 'daniel@bekavactrading.com' },
      }),
    ).toBe(false);
    const ownerVerdict = await shouldPrompt({
      client: makeAuthClient({
        userId: 'owner-dan-uuid',
        email: 'daniel@bekavactrading.com',
      }),
      store: ownerStore,
      now,
      role: async () => 'owner',
      pathname: '/commander/dashboard',
    });
    expect(ownerVerdict).toEqual({ show: true, userId: 'owner-dan-uuid' });

    // 3. Real Club Commander customer account on any club venue -> 100% ACTIVE and renders prompt banner
    const realClubStore = makeStore({
      commander_staff: JSON.stringify({
        venue_id: 2450,
        role: 'owner',
        email: 'owner@lonestarcardclub.com',
      }),
    });
    render(
      h(StaffTwoFactorPrompt, {
        client: makeAuthClient({
          userId: 'real-club-owner-1',
          email: 'owner@lonestarcardclub.com',
        }),
        store: realClubStore,
        now,
        role: async () => 'owner',
        pathname: '/commander/dashboard',
        delayMs: 0,
      }),
    );
    expect(await screen.findByText('Protect Your Club: Turn On Two-Factor')).toBeTruthy();
  });
});

describe('4. Instant Tournament Blind Sheet & Flyer Paste Importer (parseBlindStructureText)', () => {
  it('parses full tournament flyer text with $150 Buy-In, 20,000 Starting Stack, TDT levels, triple-slash levels, and breaks into valid Club Commander blind_structure rows', () => {
    const flyerText = `
      Friday Night Deepstack Championship
      12/31/2026 - Doors Open 6:00 PM | Start 7:00 PM
      $150 Buy-In ($125 + $25)
      20,000 Starting Stack | $10,000 Guaranteed
      20 Minute Levels | Late Registration Through Level 8
      15 Min Breaks Every 4 Levels

      Level 1: 100/200 (200) 20m
      Level 2: 200/400 (400) 20m
      300/600/600 - 15 min
      Level 4: 400/800 (800) 20:00
      Break 15 min - Color Up 100s
      Level 5: 500/1,000 (1,000) 15m
      Level 6: 1K/2K (2K) 15 min
      Dinner Break 60 min
      Level 7: 1.5K/3K (3K) 15m
    `;

    const meta = extractBlindSheetMetadata(flyerText);
    expect(meta).toEqual({
      buyIn: 150,
      buyinAmount: 125,
      buyinFee: 25,
      startingStack: 20000,
      guarantee: 10000,
      lateRegLevels: 8,
      defaultDurationMinutes: 20,
      isBbaHint: false,
    });

    const levels = parseBlindStructureText(flyerText);
    expect(Array.isArray(levels)).toBe(true);
    expect(levels).toEqual([
      { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20, duration_minutes: 20, is_break: false },
      { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 20, duration_minutes: 20, is_break: false },
      { level: 3, small_blind: 300, big_blind: 600, ante: 600, duration: 15, duration_minutes: 15, is_break: false },
      { level: 4, small_blind: 400, big_blind: 800, ante: 800, duration: 20, duration_minutes: 20, is_break: false },
      { level: null, small_blind: 0, big_blind: 0, ante: 0, duration: 15, duration_minutes: 15, is_break: true, label: 'Break + Color Up 100s', color_up: 100 },
      { level: 5, small_blind: 500, big_blind: 1000, ante: 1000, duration: 15, duration_minutes: 15, is_break: false },
      { level: 6, small_blind: 1000, big_blind: 2000, ante: 2000, duration: 15, duration_minutes: 15, is_break: false },
      { level: null, small_blind: 0, big_blind: 0, ante: 0, duration: 60, duration_minutes: 60, is_break: true, label: 'Dinner Break', is_dinner_break: true },
      { level: 7, small_blind: 1500, big_blind: 3000, ante: 3000, duration: 15, duration_minutes: 15, is_break: false },
    ]);

    const validation = validateBlindStructure(levels);
    expect(validation.valid).toBe(true);
    expect(validation.summary).toEqual({
      playing_levels: 7,
      breaks: 2,
      total_minutes: 195,
      first_break_after: 4,
    });
  });

  it('parses CSV (with quoted comma numbers), PokerAtlas whitespace/TSV tables, pipe tables, and JSON schedules', () => {
    const csvSheet = [
      'Level,Small Blind,Big Blind,Ante,Minutes',
      '1,100,200,0,20',
      '2,200,400,400,20',
      'Break,15',
      '3,"1,000","2,000","2,000",15',
    ].join('\n');

    expect(parseBlindStructureText(csvSheet)).toEqual([
      { level: 1, small_blind: 100, big_blind: 200, ante: 0, duration: 20, duration_minutes: 20, is_break: false },
      { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 20, duration_minutes: 20, is_break: false },
      { level: null, small_blind: 0, big_blind: 0, ante: 0, duration: 15, duration_minutes: 15, is_break: true, label: 'Break' },
      { level: 3, small_blind: 1000, big_blind: 2000, ante: 2000, duration: 15, duration_minutes: 15, is_break: false },
    ]);

    const pokerAtlasTable = [
      'Level   Small Blind   Big Blind   Ante   Duration',
      '1       100           200         -      20 min',
      '2       200           400         400    20 min',
      '3       300           600         600    20 min',
      '--- 15 Minute Break ---',
      '4       400           800         800    15 min',
    ].join('\n');

    const atlasLevels = parseBlindStructureText(pokerAtlasTable);
    expect(atlasLevels).toHaveLength(5);
    expect(atlasLevels[0]).toMatchObject({ level: 1, small_blind: 100, big_blind: 200, ante: 0, duration_minutes: 20, is_break: false });
    expect(atlasLevels[3]).toMatchObject({ is_break: true, duration_minutes: 15, label: 'Break' });
    expect(atlasLevels[4]).toMatchObject({ level: 4, small_blind: 400, big_blind: 800, ante: 800, duration_minutes: 15, is_break: false });

    const pipeTable = [
      '| Lvl | SB | BB | Ante | Min |',
      '| 1 | 100 | 200 | 200 | 20m |',
      '| 2 | 200 | 400 | 400 | 20m |',
    ].join('\n');
    expect(parseBlindStructureText(pipeTable)).toHaveLength(2);

    expect(parseBlindStructureText('')).toEqual([]);
    expect(parseBlindStructureFlyer('').warnings.length).toBeGreaterThan(0);
  });

  it('populates blind levels, breaks, and flyer metadata in 1 click via BlindStructureEditor Paste Blind Sheet (15-Sec Import)', () => {
    const onChange = vi.fn();
    const onImportMetadata = vi.fn();

    render(
      h(BlindStructureEditor, {
        structure: [
          { level: 1, small_blind: 100, big_blind: 100, ante: 100, duration: 20 },
        ],
        onChange,
        onImportMetadata,
        startingChips: 15000,
        lateRegLevels: 6,
      }),
    );

    const openBtn = screen.getByTestId('paste-blind-sheet-btn');
    expect(openBtn.textContent).toContain('Paste Blind Sheet (15-Sec Import)');
    fireEvent.click(openBtn);

    const textarea = screen.getByTestId('paste-blind-sheet-textarea');
    fireEvent.change(textarea, {
      target: {
        value: [
          '$150 Buy-In',
          '20,000 Starting Stack',
          'Level 1: 100/200 (200) 20m',
          'Level 2: 200/400 (400) 20m',
          'Break 15 min',
          '300/600/600 - 15 min',
        ].join('\n'),
      },
    });

    const preview = screen.getByTestId('paste-blind-sheet-preview');
    expect(preview.textContent).toContain('Detected 3 Levels, 1 Break');
    expect(preview.textContent).toContain('$150 Buy-In');
    expect(preview.textContent).toContain('20,000 Starting Stack');

    fireEvent.click(screen.getByTestId('apply-pasted-blind-sheet-btn'));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toEqual([
      { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20, duration_minutes: 20, is_break: false },
      { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 20, duration_minutes: 20, is_break: false },
      { level: null, small_blind: 0, big_blind: 0, ante: 0, duration: 15, duration_minutes: 15, is_break: true, label: 'Break' },
      { level: 3, small_blind: 300, big_blind: 600, ante: 600, duration: 15, duration_minutes: 15, is_break: false },
    ]);
    expect(onImportMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        buyIn: 150,
        startingStack: 20000,
      }),
    );
    expect(screen.getByTestId('paste-blind-sheet-feedback').textContent).toContain(
      'Built 3 Levels And 1 Break ($150 Buy-In, 20,000 Stack).',
    );
  });
});

describe('5. Phase 19 Static Guardrails (Bundle Isolation, Same-Origin CORS Bridge, Zero Emojis & Zero Em/En-Dashes)', () => {
  const PHASE_19_FILES = [
    'src/components/commander/demo/ClubJaqkShiftTryoutDrawer.jsx',
    'src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx',
    'src/lib/commander/clubJaqkDemoProspect.js',
    'pages/api/demo/jaqk-heartbeat.js',
    'src/lib/commander/blindStructurePasteParser.js',
    'vendor/commander-shared/src/lib/commander/blindStructurePasteParser.js',
    'vendor/commander-shared/src/components/commander/tournaments/BlindStructureEditor.jsx',
    'vendor/commander-shared/src/components/commander/modals/CreateTournamentModal.jsx',
  ];

  it('co-bundles ClubJaqkShiftTryoutDrawer inside _app.js deferred ClubJaqkDemoSandboxBar chunk and keeps /commander/tables free of tournament importer modules', () => {
    const appSrc = read('pages/_app.js');
    expect(appSrc).toMatch(
      /const\s+ClubJaqkDemoSandboxBar\s*=\s*dynamic\(/,
    );
    const barSrc = read('src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx');
    expect(barSrc).toContain("import ClubJaqkShiftTryoutDrawer from './ClubJaqkShiftTryoutDrawer'");

    const drawerSrc = read('src/components/commander/demo/ClubJaqkShiftTryoutDrawer.jsx');
    expect(drawerSrc).not.toMatch(/fetch\(\s*['"`]https:\/\/smarter\.poker/);
    expect(drawerSrc).toContain("'/api/commander/demo/jaqk-heartbeat'");

    const tablesSrc = read('pages/commander/tables.js');
    expect(tablesSrc).not.toContain('ClubJaqkShiftTryoutDrawer');
    expect(tablesSrc).not.toContain('blindStructurePasteParser');
    expect(tablesSrc).not.toContain('BlindStructureEditor');
    expect(tablesSrc).not.toContain('CreateTournamentModal');
  });

  it('enforces zero emojis and zero em/en-dashes across all Phase 19 touched and created source files', () => {
    for (const relPath of PHASE_19_FILES) {
      const content = read(relPath);
      expect(/\p{Extended_Pictographic}/u.test(content), `Emoji found in ${relPath}`).toBe(false);
      expect(/[\u2013\u2014]/.test(content), `Em/en-dash found in ${relPath}`).toBe(false);
    }
  });

  it('preserves the Import From TTD heading and distinct Import Schedule CTA in BlindStructureEditor for tournament-setup E2E compatibility', () => {
    const editorSrc = read(
      'vendor/commander-shared/src/components/commander/tournaments/BlindStructureEditor.jsx',
    );
    expect(editorSrc).toMatch(/Import From TTD/i);
    expect(editorSrc).toContain('Paste Blind Sheet (15-Sec Import)');
    expect(editorSrc).toContain('Import Schedule');
    expect(editorSrc).not.toContain('Auto-Build Structure');
  });

  it('hardens promo1099MiscAggregator taxYear alias and tax/member tests against UTC vs America/Chicago New Year rollovers', async () => {
    const { aggregateVenuePromo1099Misc } = await import(
      '../../src/lib/commander/promo1099MiscAggregator.js'
    );
    const emptyReport = await aggregateVenuePromo1099Misc(null, {
      venueId: 1996,
      taxYear: 2026,
    });
    expect(emptyReport.year).toBe(2026);

    const p5Src = read('tests/unit/phase5HardeningGuards.law.test.js');
    expect(p5Src).toContain("timeZone: 'America/Chicago'");

    const p6Src = read('tests/unit/phase6LaneCTaxNvrAudit.law.test.js');
    expect(p6Src).not.toMatch(/const\s+TAX_YEAR\s*=\s*2026\b/);
    expect(p6Src).toContain('new Date().getUTCFullYear()');

    const w2Src = read('tests/unit/wave2-members.test.js');
    expect(w2Src).not.toContain("expires_at: '2027-01-01T00:00:00.000Z'");
  });
});

describe('6. Phase 20 Forensic Hardening (#214, #215, #216, #217)', () => {
  it('#214: prioritizes flyer header duration hints, preserves Rebuy/Add-On annotated levels & breaks, caps ante <= bb, and re-opens paste drawer on openPasteRequest increment', () => {
    const flyer = [
      '$150 Buy-In ($125 + $25) | 25,000 Starting Stack',
      '15 Minute Blind Levels',
      'Level 1: 10/20 (30)',
      'Level 2: 100/200',
      'Level 3: 200/400 (400) - Last Rebuy / Add-On',
      'Break - 15 Min (Color Up 100s & End Of Rebuy / Add-On)',
      'Level 4: 300/600 Ante 900',
    ].join('\n');

    const parsed = parseBlindStructureFlyer(flyer, { defaultDuration: 20 });
    expect(parsed.metadata.defaultDurationMinutes).toBe(15);
    expect(parsed.playLevelCount).toBe(4);
    expect(parsed.breakCount).toBe(1);

    // L1: (30) > bb=20 without ante keyword -> duration 30, ante 0
    expect(parsed.levels[0]).toMatchObject({
      level: 1,
      small_blind: 10,
      big_blind: 20,
      ante: 0,
      duration: 30,
      is_break: false,
    });
    // L2: unannotated row inherits 15m from flyer header, NOT 20m fallback!
    expect(parsed.levels[1]).toMatchObject({
      level: 2,
      small_blind: 100,
      big_blind: 200,
      ante: 0,
      duration: 15,
      is_break: false,
    });
    // L3 & Break mentioning Rebuy / Add-On are preserved, never dropped by FLYER_MONEY_LINE_RE
    expect(parsed.levels[2]).toMatchObject({
      level: 3,
      small_blind: 200,
      big_blind: 400,
      ante: 400,
      duration: 15,
      is_break: false,
    });
    expect(parsed.levels[3]).toMatchObject({
      is_break: true,
      duration: 15,
      color_up: 100,
      label: 'Break + Color Up 100s',
    });
    // L4: explicit Ante 900 > bb 600 clamped to 600 so structureValidation passes
    expect(parsed.levels[4]).toMatchObject({
      level: 4,
      small_blind: 300,
      big_blind: 600,
      ante: 600,
      duration: 15,
    });
    expect(validateBlindStructure(parsed.levels).valid).toBe(true);

    // Re-opening Paste Blind Sheet drawer via openPasteRequest counter after user closes it
    const onChange = vi.fn();
    const view = render(
      h(BlindStructureEditor, {
        structure: [{ level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20 }],
        onChange,
        initialTool: 'paste',
        openPasteRequest: 1,
      }),
    );
    expect(screen.getByTestId('paste-blind-sheet-drawer')).toBeTruthy();

    // User closes drawer inside BlindStructureEditor
    fireEvent.click(screen.getByTestId('paste-blind-sheet-btn'));
    expect(screen.queryByTestId('paste-blind-sheet-drawer')).toBeNull();

    // Clicking Step 2 Paste Blind Sheet in CreateTournamentModal increments openPasteRequest -> re-opens drawer!
    view.rerender(
      h(BlindStructureEditor, {
        structure: [{ level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20 }],
        onChange,
        initialTool: 'paste',
        openPasteRequest: 2,
      }),
    );
    expect(screen.getByTestId('paste-blind-sheet-drawer')).toBeTruthy();
  });

  it('#215: wires onImportMetadata and parseBlindStructureFlyer into standalone tournament-settings.js and tournaments/[id]/settings.js', () => {
    const tsPage = read('pages/commander/tournament-settings.js');
    expect(tsPage).toContain('parseBlindStructureFlyer');
    expect(tsPage).toContain('onImportMetadata={handleLaunchImportMetadata}');
    expect(tsPage).toContain('onImportMetadata={handleTemplateImportMetadata}');

    const eventSettingsPage = read('pages/commander/tournaments/[id]/settings.js');
    expect(eventSettingsPage).toContain('onImportMetadata={handleImportedSheetMetadata}');
    expect(eventSettingsPage).toContain("gameVariant={settingsBlob?.game_variant || tournament?.variant || 'nlh'}");
    expect(eventSettingsPage).toContain('expectedEntries={Number(estimatedEntries) || 50}');
  });

  it('#216: enforces /commander/tv auto-collapse, mutual exclusion across Shift Tryout / GM Tour / Owner Proposal, viewport-clamped drawer, and responsive pinned Hide button', async () => {
    let currentPathname = '/commander/tables';
    vi.doMock('next/router', () => ({
      useRouter: () => ({
        pathname: currentPathname,
        asPath: currentPathname,
        query: {},
        push: vi.fn(),
        replace: vi.fn(),
      }),
    }));

    const {
      default: ClubJaqkDemoSandboxBar,
      readSavedCollapsedState,
    } = await import('../../src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx');

    window.localStorage.clear();
    window.sessionStorage.clear();
    expect(readSavedCollapsedState('/commander/displays/waitlist')).toBe(true);
    expect(readSavedCollapsedState('/commander/tv')).toBe(true);
    expect(readSavedCollapsedState('/commander/tv/clock-1')).toBe(true);
    expect(readSavedCollapsedState('/commander/tables')).toBe(false);

    mockStaffSession = {
      id: 'demo-staff-1996',
      venue_id: 1996,
      role: 'manager',
      email: 'demo@clubjaqk.com',
      display_name: 'Marcus Sterling',
      is_demo: true,
    };
    window.localStorage.setItem('commander_demo_mode', 'jaqk');

    render(h(ClubJaqkDemoSandboxBar));

    const nav = await screen.findByRole('navigation', { name: 'Sample Poker Room Surfaces' });
    expect(nav.className).toContain('min-w-[180px]');
    expect(screen.getByTestId('jaqk-demo-collapse-btn')).toBeTruthy();

    // 1. Open Shift Tryout -> drawer opens with left-edge clamping classes
    fireEvent.click(screen.getByTestId('jaqk-shift-tryout-toggle'));
    const shiftDrawer = screen.getByTestId('jaqk-shift-tryout-drawer');
    expect(shiftDrawer.className).toContain('left-3');
    expect(shiftDrawer.className).toContain('max-w-[calc(100vw-1.5rem)]');

    // 2. Open GM Tour -> closes Shift Tryout
    fireEvent.click(screen.getByTestId('jaqk-gm-tour-toggle'));
    expect(screen.queryByTestId('jaqk-shift-tryout-drawer')).toBeNull();
    expect(screen.getByTestId('jaqk-gm-tour-popover')).toBeTruthy();

    // 3. Open Owner Proposal -> closes GM Tour
    fireEvent.click(screen.getByTestId('jaqk-open-owner-proposal-btn'));
    expect(screen.queryByTestId('jaqk-gm-tour-popover')).toBeNull();
    expect(screen.getByTestId('jaqk-owner-proposal-popover')).toBeTruthy();

    // 4. Open Shift Tryout again -> closes Owner Proposal
    fireEvent.click(screen.getByTestId('jaqk-shift-tryout-toggle'));
    expect(screen.queryByTestId('jaqk-owner-proposal-popover')).toBeNull();
    expect(screen.getByTestId('jaqk-shift-tryout-drawer')).toBeTruthy();
  });

  it('#216: blocks manual 2FA/TOTP enrollment on demo@clubjaqk.com across StaffTwoFactorPrompt, StaffTwoFactorPanel, SecondFactorDialog & prunes stray MFA factors in ensureClubJaqkDemoAccount while keeping real accounts 100% active', async () => {
    const { default: StaffTwoFactorPanel } = await import(
      '../../src/components/commander/security/StaffTwoFactorPanel.jsx'
    );
    const { default: SecondFactorDialog } = await import(
      '../../src/components/commander/security/SecondFactorDialog.jsx'
    );
    const { ensureClubJaqkDemoAccount } = await import(
      '../../src/lib/commander/clubJaqkDemo24x7.js'
    );

    const makeMemStore = (entries = {}) => {
      const m = new Map(Object.entries(entries));
      return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
      };
    };

    const demoStore = makeMemStore({
      commander_demo_mode: 'jaqk',
      commander_staff: JSON.stringify({
        venue_id: 1996,
        role: 'manager',
        email: 'demo@clubjaqk.com',
        is_demo: true,
      }),
    });

    const enrollSpy = vi.fn(async () => ({
      data: { id: 'f-1', totp: { qr_code: '<svg/>', secret: 'ABCDEFGH12345678' } },
      error: null,
    }));

    const demoClient = {
      auth: {
        getSession: async () => ({
          data: { session: { user: { id: 'demo-user-1996', email: 'demo@clubjaqk.com' } } },
        }),
        getUser: async () => ({
          data: { user: { id: 'demo-user-1996', email: 'demo@clubjaqk.com' } },
          error: null,
        }),
        mfa: {
          listFactors: async () => ({ data: { all: [] }, error: null }),
          getAuthenticatorAssuranceLevel: async () => ({
            data: { currentLevel: 'aal1' },
            error: null,
          }),
          enroll: enrollSpy,
        },
      },
    };

    // 1. Manual menu openRequest=1 on demo@clubjaqk.com NEVER opens SecondFactorDialog
    const promptView = render(
      h(StaffTwoFactorPrompt, {
        client: demoClient,
        store: demoStore,
        reminderEnabled: false,
        openRequest: 1,
      }),
    );
    await new Promise((r) => setTimeout(r, 25));
    expect(screen.queryByRole('dialog')).toBeNull();
    promptView.unmount();

    // 2. StaffTwoFactorPanel disables Turn On Two-Factor on demo@clubjaqk.com
    const panelView = render(h(StaffTwoFactorPanel, { client: demoClient, store: demoStore }));
    expect(await screen.findByTestId('demo-two-factor-disabled-note')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Turn On Two-Factor' })).toBeNull();
    panelView.unmount();

    // 3. Direct SecondFactorDialog mount refuses enrollment on demo@clubjaqk.com without calling mfa.enroll
    const dlgView = render(
      h(SecondFactorDialog, {
        mfa: demoClient.auth.mfa,
        purpose: 'enrol',
        store: demoStore,
        onDone: vi.fn(),
      }),
    );
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(enrollSpy).not.toHaveBeenCalled();
    dlgView.unmount();

    // 4. Real Club JAQK owner (daniel@bekavactrading.com) STILL opens manual 2FA dialog normally!
    const ownerStore = makeMemStore({
      commander_demo_mode: 'jaqk',
      commander_staff: JSON.stringify({
        venue_id: 1996,
        role: 'owner',
        email: 'daniel@bekavactrading.com',
      }),
    });
    const ownerClient = {
      auth: {
        getSession: async () => ({
          data: { session: { user: { id: 'owner-dan-uuid', email: 'daniel@bekavactrading.com' } } },
        }),
        getUser: async () => ({
          data: { user: { id: 'owner-dan-uuid', email: 'daniel@bekavactrading.com' } },
          error: null,
        }),
        mfa: {
          listFactors: async () => ({ data: { all: [] }, error: null }),
          enroll: enrollSpy,
        },
      },
    };
    const ownerView = render(
      h(StaffTwoFactorPrompt, {
        client: ownerClient,
        store: ownerStore,
        reminderEnabled: false,
        openRequest: 1,
      }),
    );
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(enrollSpy).toHaveBeenCalledTimes(1);
    ownerView.unmount();

    // 5. ensureClubJaqkDemoAccount prunes stray MFA factors on demo@clubjaqk.com
    const deletedFactors = [];
    const baseClient = harness.client();
    const sbClient = {
      from: (table) => baseClient.from(table),
      auth: {
        admin: {
          getUserById: async (uid) => ({
            data: {
              user: {
                id: uid,
                email: 'demo@clubjaqk.com',
                user_metadata: {
                  full_name: 'Marcus Sterling',
                  is_demo_sandbox: true,
                  commander_two_factor_prompt_declined: uid,
                },
              },
            },
            error: null,
          }),
          updateUserById: async (uid, patch) => ({
            data: {
              user: {
                id: uid,
                email: 'demo@clubjaqk.com',
                user_metadata: patch.user_metadata,
              },
            },
            error: null,
          }),
          mfa: {
            listFactors: async ({ userId }) => ({
              data: {
                factors: [
                  { id: 'stray-totp-1', factor_type: 'totp', user_id: userId },
                  { id: 'stray-totp-2', factor_type: 'totp', user_id: userId },
                ],
              },
              error: null,
            }),
            deleteFactor: async ({ id, userId }) => {
              deletedFactors.push({ id, userId });
              return { data: { id }, error: null };
            },
          },
        },
      },
    };
    await ensureClubJaqkDemoAccount(sbClient);
    expect(deletedFactors).toEqual([
      { id: 'stray-totp-1', userId: 'demo-user-1996' },
      { id: 'stray-totp-2', userId: 'demo-user-1996' },
    ]);
  });

  it('#217: unifies 16-64 hex outreach token regexes, supports cookie + venueId trial attribution fallbacks, forwards onboarding outreachToken, and eliminates hardcoded 2026 in populatedRoom.ts', async () => {
    const {
      JAQK_OUTREACH_TOKEN_RE,
      REGISTER_OUTREACH_TOKEN_RE,
    } = await import('../../src/lib/commander/clubJaqkDemoProspect.js');
    const { OWNER_PROPOSAL_TOKEN_RE: BAR_TOKEN_RE } = await import(
      '../../src/components/commander/demo/ClubJaqkDemoSandboxBar.jsx'
    );
    const { OWNER_PROPOSAL_OUTREACH_TOKEN_RE: HB_TOKEN_RE } = await import(
      '../../pages/api/demo/jaqk-heartbeat.js'
    );
    const { notifyWorldHubCommanderTrialProvisioned } = await import(
      '../../src/lib/commander/clubJaqkDemo24x7.js'
    );
    const onboardingRequestHandler = (await import('../../pages/api/onboarding/request.js'))
      .default;

    const tok16 = 'ao_' + 'a1b2c3d4e5f60718'; // 16 hex chars
    const tok64 = 'ao_' + 'a1b2c3d4'.repeat(8); // 64 hex chars
    const tok15 = 'ao_' + 'a1b2c3d4e5f6071'; // 15 hex chars (too short)
    const tok65 = 'ao_' + 'a1b2c3d4'.repeat(8) + 'f'; // 65 hex chars (too long)

    for (const re of [JAQK_OUTREACH_TOKEN_RE, REGISTER_OUTREACH_TOKEN_RE, BAR_TOKEN_RE, HB_TOKEN_RE]) {
      expect(re.test(tok16)).toBe(true);
      expect(re.test(tok64)).toBe(true);
      expect(re.test(tok15)).toBe(false);
      expect(re.test(tok65)).toBe(false);
    }

    // notifyWorldHubCommanderTrialProvisioned fires with venueId even when outreachToken is null
    const hubPayloads = [];
    const venueFallbackRes = await notifyWorldHubCommanderTrialProvisioned({
      outreachToken: null,
      venueId: 2810,
      organizationName: 'Alamo Card House',
      tier: 'club',
      fetchImpl: async (url, init) => {
        hubPayloads.push({ url, body: JSON.parse(init.body) });
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, converted: true }),
        };
      },
    });
    expect(venueFallbackRes.ok).toBe(true);
    expect(hubPayloads).toEqual([
      {
        url: 'https://smarter.poker/api/growth/capture',
        body: {
          action: 'record_commander_trial_provisioned',
          outreachToken: null,
          venueId: 2810,
          organizationName: 'Alamo Card House',
          tier: 'club',
        },
      },
    ]);

    // Verify create-subscription.js cookie + venueId fallback wiring
    const createSubSrc = read('pages/api/create-subscription.js');
    expect(createSubSrc).toContain('readOutreachCookieToken');
    expect(createSubSrc).toContain('if (resolvedOutreachToken || venueId)');

    // Verify onboarding.js forwards outreachToken and POST /api/onboarding/request forwards sp_jaqk_outreach cookie fallback
    const onboardingSrc = read('pages/commander/onboarding.js');
    expect(onboardingSrc).toContain('{ ...formData, outreachToken: resolvedOutreachToken }');
    expect(onboardingSrc).toContain('router.query.email');

    harness.db.rpcHandlers.fn_rate_limit_hit = () => ({
      data: { allowed: true, retry_after: 0 },
      error: null,
    });
    harness.db.tables.commander_onboarding_leads = [];

    const onboardingCaptures = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init = {}) => {
        const urlStr = String(url);
        if (urlStr.includes('/api/growth/capture')) {
          onboardingCaptures.push({
            url: urlStr,
            body: JSON.parse(String(init.body || '{}')),
          });
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true }),
        };
      }),
    );

    const onboardRes = await call(onboardingRequestHandler, {
      method: 'POST',
      headers: {
        cookie: `sp_jaqk_outreach=${tok16}`,
      },
      body: {
        venueName: 'Bayou Poker Social',
        contactName: 'Claire Beaumont',
        email: 'claire@bayoupoker.test',
        phone: '(713) 555-0144',
        city: 'Houston',
        state: 'TX',
        tableCount: '11-20',
      },
    });
    expect(onboardRes.statusCode).toBe(200);
    expect(onboardingCaptures).toEqual([
      {
        url: 'https://smarter.poker/api/growth/capture',
        body: {
          action: 'record_demo_engagement',
          outreachToken: tok16,
          surface: 'trial_started',
        },
      },
    ]);

    // Verify populatedRoom.ts dynamic tax_year
    const popSrc = read('tests/e2e/populatedRoom.ts');
    expect(popSrc).toContain('tax_year: Number(day(-20).slice(0, 4))');
    expect(popSrc).not.toContain('tax_year: 2026');
  });
});
