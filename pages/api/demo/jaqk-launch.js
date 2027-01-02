/**
 * POST /api/commander/demo/jaqk-launch
 *
 * 1-click sample launcher for Club JAQK (`venue_id = 1996`, `demo@clubjaqk.com`).
 *  1. Ensures the dedicated `demo@clubjaqk.com` account, manager staff row, and
 *     PIN `1234` hash exist (`ensureClubJaqkDemoAccount`).
 *  2. Pulses the 24/7 floor heartbeat (`runClubJaqk24x7FloorHeartbeat`).
 *  3. Signs in via an isolated non-persisting Supabase client (recovering once
 *     via `updateUserById` if the password ever drifted).
 *  4. Mints the HttpOnly `commander_admin_session` PIN cookie (best-effort).
 *  5. Returns `{ ok: true, access_token, refresh_token, user, floor }` so the
 *     browser can call `supabase.auth.setSession` + `completeCommanderLogin()`.
 */
// Auth: PUBLIC - rate-limited 1-click sandbox launcher strictly scoped to demo@clubjaqk.com (venue 1996)
import { createClient } from '../../../src/lib/supabaseServerClient';
import { resolveAnonKey } from '../../../src/lib/supabaseKeys';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { checkMemoryRateLimit } from '../../../src/lib/commander/rateLimit';
import { trustedClientAddress } from '../../../src/lib/trustedClientAddress';
import { createPinSession, buildSessionCookie } from '../../../src/lib/auth/pinSession.js';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  JAQK_DEMO_EMAIL,
  JAQK_DEMO_PASSWORD,
  JAQK_DEMO_DISPLAY_NAME,
  JAQK_OUTREACH_COOKIE_NAME,
  JAQK_OUTREACH_TOKEN_RE,
  getClubJaqkCentralDateKey,
  readClubJaqkResetMetadata,
  registerClubJaqkWarmCacheInvalidator,
  resolveJaqkDemoSurfaceKey,
  recordJaqkOutreachDemoEngagement,
  checkClubJaqk24x7FloorFreshness,
  computeLiveTournamentClockState,
  ensureClubJaqkDemoAccount,
  runClubJaqk24x7FloorHeartbeat,
} from '../../../src/lib/commander/clubJaqkDemo24x7';

const DEFAULT_SUPABASE_URL = 'https://kuklfnapbkmacvwxktbh.supabase.co';
const JAQK_LAUNCH_WARM_TTL_MS = 60 * 1000;

let _adminSupabase = null;
let _warmLaunchSnapshot = { at: 0, ensured: null, floor: null };

export function invalidateJaqkLaunchWarmCache() {
  _warmLaunchSnapshot = { at: 0, ensured: null, floor: null };
}

export const _resetJaqkLaunchWarmCacheForTests = invalidateJaqkLaunchWarmCache;

registerClubJaqkWarmCacheInvalidator(invalidateJaqkLaunchWarmCache);

function canUseWarmLaunchCache() {
  return process.env.NODE_ENV !== 'test' && !process.env.VITEST;
}

function getAdminSupabase() {
  if (!_adminSupabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || DEFAULT_SUPABASE_URL;
    const key = requireServiceRoleKey('demo/jaqk-launch');
    _adminSupabase = createClient(url, key);
  }
  return _adminSupabase;
}

function buildIsolatedAuthClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || DEFAULT_SUPABASE_URL;
  const anonKey = resolveAnonKey(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY).key;
  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export function extractOutreachTokenFromLaunchRequest(req) {
  const rawBodyToken =
    typeof req?.body?.outreachToken === 'string' ? req.body.outreachToken.trim() : '';
  if (rawBodyToken) {
    return JAQK_OUTREACH_TOKEN_RE.test(rawBodyToken) ? rawBodyToken : '';
  }

  const rawCookieHeader =
    typeof req?.headers?.cookie === 'string'
      ? req.headers.cookie
      : Array.isArray(req?.headers?.cookie)
        ? req.headers.cookie.join('; ')
        : '';
  if (!rawCookieHeader) return '';

  const cookieName = JAQK_OUTREACH_COOKIE_NAME || 'sp_jaqk_outreach';
  for (const segment of rawCookieHeader.split(';')) {
    const eqIndex = segment.indexOf('=');
    if (eqIndex === -1) continue;
    const name = segment.slice(0, eqIndex).trim();
    if (name !== cookieName) continue;
    const rawValue = segment.slice(eqIndex + 1).trim();
    if (!rawValue) continue;
    let decoded = rawValue;
    try {
      decoded = decodeURIComponent(rawValue).replace(/^"|"$/g, '').trim();
    } catch {
      continue;
    }
    if (JAQK_OUTREACH_TOKEN_RE.test(decoded)) {
      return decoded;
    }
  }
  return '';
}

function sanitizeLaunchProspectPrefill(prefill, outreachToken) {
  if (!prefill || typeof prefill !== 'object') {
    return { outreachToken };
  }
  const cleanStr = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const rawState = cleanStr(prefill.state);
  return {
    outreachToken,
    organizationName: cleanStr(prefill.organizationName),
    city: cleanStr(prefill.city),
    state: rawState ? rawState.toUpperCase() : null,
    venueId: Number.isFinite(Number(prefill.venueId)) && Number(prefill.venueId) > 0
      ? Number(prefill.venueId)
      : null,
    venueSlug: cleanStr(prefill.venueSlug),
    pokerTables: Number.isFinite(Number(prefill.pokerTables)) && Number(prefill.pokerTables) > 0
      ? Number(prefill.pokerTables)
      : null,
    vertical: cleanStr(prefill.vertical) || 'poker_clubs',
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.auth)) return;

    const ip = trustedClientAddress(req);
    const rl = checkMemoryRateLimit(`jaqk-launch:${ip}`, 20, 60000);
    if (!rl.allowed) {
      return res.status(429).json({ error: 'Too Many Sample Launch Requests. Please Try Again Shortly.' });
    }

    const adminSupabase = getAdminSupabase();
    const nowMs = Date.now();
    const todayCt = getClubJaqkCentralDateKey(new Date(nowMs));
    const forceFactoryReset = Boolean(
      req.body?.resetFloor === true
      || req.body?.forceRefresh === true
      || req.body?.fullFactoryReset === true,
    );
    const warmCandidate = Boolean(
      !forceFactoryReset
      && canUseWarmLaunchCache()
      && _warmLaunchSnapshot.floor
      && _warmLaunchSnapshot.floor.lastDailyResetCtDate === todayCt
      && _warmLaunchSnapshot.ensured?.user?.id
      && nowMs - _warmLaunchSnapshot.at < JAQK_LAUNCH_WARM_TTL_MS,
    );
    let useWarm = false;
    if (warmCandidate) {
      const liveMeta = await readClubJaqkResetMetadata(adminSupabase, {
        now: new Date(nowMs),
      });
      if (
        !liveMeta.needsDailyReset
        && liveMeta.lastDailyResetCtDate === todayCt
        && Number(_warmLaunchSnapshot.floor.resetEpoch) === Number(liveMeta.resetEpoch)
      ) {
        useWarm = true;
      } else {
        invalidateJaqkLaunchWarmCache();
      }
    }

    let ensured = useWarm ? _warmLaunchSnapshot.ensured : null;
    let floor = useWarm ? _warmLaunchSnapshot.floor : null;
    if (!useWarm) {
      const fastCheck = forceFactoryReset
        ? { fresh: false, reason: 'explicit_factory_reset' }
        : await checkClubJaqk24x7FloorFreshness(adminSupabase, {
            nowMs,
            computeClockState: computeLiveTournamentClockState,
          });
      if (fastCheck?.fresh && fastCheck.ensured?.user?.id && fastCheck.floor) {
        ensured = fastCheck.ensured;
        floor = fastCheck.floor;
      } else {
        ensured = await ensureClubJaqkDemoAccount(adminSupabase);
        floor = await runClubJaqk24x7FloorHeartbeat(adminSupabase, {
          forceReset: forceFactoryReset,
          fullFactoryReset: forceFactoryReset,
          now: new Date(nowMs),
        });
      }
      if (canUseWarmLaunchCache() && ensured?.user?.id && floor) {
        _warmLaunchSnapshot = { at: Date.now(), ensured, floor };
      }
    }

    const rawSurface = typeof req.body?.surface === 'string' ? req.body.surface.trim() : '/commander/dashboard';
    const pulseOnly = req.body?.pulseOnly === true;
    const outreachToken = extractOutreachTokenFromLaunchRequest(req);
    let prospectPrefill = null;

    if (outreachToken) {
      const initialSurfaceKey = resolveJaqkDemoSurfaceKey(rawSurface, 'dashboard');
      const engagement = await recordJaqkOutreachDemoEngagement({
        outreachToken,
        surface: initialSurfaceKey,
      });
      prospectPrefill = engagement?.prefill
        ? sanitizeLaunchProspectPrefill({ ...engagement.prefill, outreachToken }, outreachToken)
        : { outreachToken };
    }

    if (pulseOnly) {
      if (ensured?.user?.id) {
        try {
          const cookieVal = await createPinSession(ensured.user.id);
          res.setHeader('Set-Cookie', buildSessionCookie(cookieVal));
        } catch {
          /* PIN secret optional in local/test builds */
        }
      }
      return res.status(200).json({
        ok: true,
        pulseOnly: true,
        resetEpoch: floor?.resetEpochToken || floor?.resetEpoch || 1,
        lastDailyResetCtDate: floor?.lastDailyResetCtDate || todayCt,
        floor,
        prospectPrefill,
      });
    }

    const authClient = buildIsolatedAuthClient();
    let signInRes = await authClient.auth.signInWithPassword({
      email: JAQK_DEMO_EMAIL,
      password: JAQK_DEMO_PASSWORD,
    });

    // Self-heal once if the sample account password ever drifted in GoTrue
    if ((signInRes.error || !signInRes.data?.session) && ensured?.user?.id && adminSupabase.auth?.admin?.updateUserById) {
      const { error: resetErr } = await adminSupabase.auth.admin.updateUserById(ensured.user.id, {
        password: JAQK_DEMO_PASSWORD,
        email_confirm: true,
        user_metadata: {
          full_name: JAQK_DEMO_DISPLAY_NAME,
          is_demo_sandbox: true,
          commander_two_factor_prompt_declined: ensured.user.id,
        },
      });
      if (resetErr) {
        console.warn('[demo/jaqk-launch] password self-heal warning:', resetErr.message || resetErr);
      } else {
        signInRes = await authClient.auth.signInWithPassword({
          email: JAQK_DEMO_EMAIL,
          password: JAQK_DEMO_PASSWORD,
        });
      }
    }

    const session = signInRes.data?.session;
    const sessionUser = signInRes.data?.user || session?.user;
    if (signInRes.error || !session?.access_token || !sessionUser?.id) {
      console.warn('[demo/jaqk-launch] signInWithPassword failed:', signInRes.error?.message || 'no session');
      return res.status(503).json({ error: 'Sample Floor Sign-In Is Temporarily Unavailable. Please Try Again.' });
    }

    // Best-effort admin PIN session cookie so PIN-gated surfaces open seamlessly
    try {
      const cookieVal = await createPinSession(sessionUser.id);
      res.setHeader('Set-Cookie', buildSessionCookie(cookieVal));
    } catch {
      /* PIN secret optional in local/test builds */
    }

    return res.status(200).json({
      ok: true,
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      user: {
        id: sessionUser.id,
        email: sessionUser.email || JAQK_DEMO_EMAIL,
        user_metadata: sessionUser.user_metadata || {
          full_name: JAQK_DEMO_DISPLAY_NAME,
          is_demo_sandbox: true,
        },
      },
      resetEpoch: floor?.resetEpochToken || floor?.resetEpoch || 1,
      lastDailyResetCtDate: floor?.lastDailyResetCtDate || todayCt,
      floor,
      prospectPrefill,
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch {
      /* ignore reporting error */
    }
    console.warn('[demo/jaqk-launch] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ error: 'Internal Server Error' });
    }
  }
}
