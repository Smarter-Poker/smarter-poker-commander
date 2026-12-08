/**
 * Commander Verify PIN API - POST /api/commander/staff/verify-pin
 * Verify staff PIN for terminal login
 *
 * SECURITY (2026-12-08, F2.2). A staff PIN is four digits and the PIN picks
 * the staff member, so the only thing between an outsider and a staff session
 * is how many guesses a room allows. Every attempt is one of three callers:
 *
 *   staff    carries a valid signed x-staff-session for this venue (the
 *            override prompts inside signed-in pages);
 *   device   carries the PIN-device cookie this route set the last time a
 *            correct PIN was entered on that browser;
 *   unknown  neither. Quick-PIN on a browser that has never signed anyone in,
 *            and every remote guesser.
 *
 * Failures are counted in Postgres (fn_rate_limit_hit) per caller class:
 *   - unknown callers share ONE budget per venue across all source addresses,
 *     in three tiers that escalate: more than 6 in 10 minutes locks 15
 *     minutes, more than 15 in an hour locks 2 hours, more than 30 in a day
 *     locks 24 hours. Sustained guessing drops from about 5,000 PINs a day
 *     (25 per 7 minutes) to about 30 (measured in staffPinGuessing.test.js);
 *   - a device or a staff session has its own budget, so a room's own typos
 *     never draw on the venue budget and an outsider cannot lock the room's
 *     working terminals out by guessing.
 * A limiter that cannot answer refuses (503) every caller except a verified
 * staff session: "could not count" is never "allowed". A wrong PIN and an
 * unknown venue get the same answer.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import {
  DEFAULT_PERMISSIONS, signStaffSession, sessionVenueName, STAFF_SESSION_TTLS, verifyStaffSession,
  signPinDeviceToken, verifyPinDeviceToken, PIN_DEVICE_TTL_SECONDS,
} from '../../../src/lib/commander/auth';
import { OVERRIDE_TTL_MS } from '../../../src/lib/commander/staffOverride';
import { logAction, AuditActions } from '../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('staff/verify-pin');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Rate limiting lives in Postgres (commander_rate_limits, via fn_rate_limit_hit),
// NOT in process memory. The previous in-memory Map gave every Vercel lambda
// instance its own counter and reset on each deploy, so a burst spread across
// instances was never throttled: 14 consecutive wrong-PIN attempts reached
// production with zero lockouts. A shared counter closes that brute-force path.
const MAX_PER_MINUTE = 5;
const WINDOW_MINUTES = 1;
const LOCKOUT_MINUTES = 5;

const VENUE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function getKey(req, venueId) {
  const fwd = req.headers['x-forwarded-for'];
  const ip = fwd ? fwd.split(',')[0].trim() : req.socket?.remoteAddress || '0';
  return `${ip}:${venueId}`;
}

/** { ok: true } | { ok: false, retry, reason } | { unavailable: true } */
async function checkRate(key) {
  let data, error;
  try {
    ({ data, error } = await getSupabase().rpc('fn_rate_limit_hit', {
      p_identifier: key,
      p_endpoint: 'staff/verify-pin',
      p_max_requests: MAX_PER_MINUTE,
      p_window_minutes: WINDOW_MINUTES,
      p_lockout_minutes: LOCKOUT_MINUTES,
    }));
  } catch (e) {
    error = e;
  }
  if (error || !data || typeof data.allowed !== 'boolean') {
    console.error('[verify-pin] rate limiter unavailable:', error?.message || error || 'no answer');
    return { unavailable: true };
  }
  if (data.allowed === false) {
    return { ok: false, retry: data.retry_after || 60, reason: data.reason || 'RATE_LIMITED' };
  }
  return { ok: true };
}

// Venue-scoped FAILURE budget for callers this route cannot place. Per-IP
// limiting alone does not stop a distributed attack: a rotating pool of source
// addresses gives each its own counter. The venue being guessed cannot be
// rotated. Only FAILURES count. The tiers escalate: each is its own counter
// row (endpoint suffix), every unknown failure increments all three, and an
// attempt is refused while any one of them is locked.
export const VENUE_FAILURE_TIERS = Object.freeze([
  { endpoint: 'staff/verify-pin:fail', max: 6, windowMinutes: 10, lockoutMinutes: 15 },
  { endpoint: 'staff/verify-pin:fail:hour', max: 15, windowMinutes: 60, lockoutMinutes: 120 },
  { endpoint: 'staff/verify-pin:fail:day', max: 30, windowMinutes: 1440, lockoutMinutes: 1440 },
]);
// A caller this route can place (enrolled device, signed staff session) draws
// on its own budget instead.
export const KNOWN_CALLER_TIERS = Object.freeze([
  { endpoint: 'staff/verify-pin:known-fail', max: 8, windowMinutes: 10, lockoutMinutes: 10 },
  { endpoint: 'staff/verify-pin:known-fail:day', max: 60, windowMinutes: 1440, lockoutMinutes: 720 },
]);

function budgetFor(caller, venueId) {
  if (caller.kind === 'unknown') {
    return { identifier: `venue:${venueId}`, type: 'venue', tiers: VENUE_FAILURE_TIERS, code: 'VENUE_LOCKED_OUT' };
  }
  return { identifier: `${caller.kind}:${caller.id}:${venueId}`, type: 'ip', tiers: KNOWN_CALLER_TIERS, code: 'LOCKED_OUT' };
}

/** Seconds this budget is still locked (0 = open), or null when it cannot be read. */
async function lockoutSeconds(budget) {
  try {
    const results = await Promise.all(budget.tiers.map((tier) => getSupabase().rpc('fn_rate_limit_blocked', {
      p_identifier: budget.identifier,
      p_endpoint: tier.endpoint,
      p_identifier_type: budget.type,
    })));
    let worst = 0;
    for (const { data, error } of results) {
      if (error) {
        console.error('[verify-pin] lockout check unavailable:', error.message || error);
        return null;
      }
      const n = Number(data);
      if (!Number.isFinite(n)) return null;
      worst = Math.max(worst, n);
    }
    return worst;
  } catch (e) {
    console.error('[verify-pin] lockout check unavailable:', e?.message || e);
    return null;
  }
}

/** Count one failure on every tier. Returns false when any tier could not be written. */
async function recordFailure(budget, venueId) {
  try {
    const results = await Promise.all(budget.tiers.map((tier) => getSupabase().rpc('fn_rate_limit_hit', {
      p_identifier: budget.identifier,
      p_endpoint: tier.endpoint,
      p_max_requests: tier.max,
      p_window_minutes: tier.windowMinutes,
      p_lockout_minutes: tier.lockoutMinutes,
      p_identifier_type: budget.type,
    })));
    let counted = true;
    results.forEach(({ data, error }, i) => {
      if (error) {
        counted = false;
        console.error('[verify-pin] failure counter unavailable:', error.message || error);
      } else if (data && data.allowed === false && data.reason === 'RATE_LIMITED') {
        // The attempt that crossed the line. One line per lock, at error level.
        console.error(`[verify-pin] PIN LOGIN LOCKED: venue ${venueId} budget ${budget.identifier} tier ${budget.tiers[i].endpoint} for ${budget.tiers[i].lockoutMinutes} minutes after ${budget.tiers[i].max} failed attempts`);
      }
    });
    return counted;
  } catch (e) {
    console.error('[verify-pin] failure counter unavailable:', e?.message || e);
    return false;
  }
}

function pinDeviceCookieName(venueId) {
  return `cmd_pin_dev_${venueId}`;
}

function readCookie(req, name) {
  if (req.cookies && typeof req.cookies[name] === 'string') return req.cookies[name];
  const raw = req.headers?.cookie;
  if (typeof raw !== 'string') return null;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

/** Which failure budget this attempt draws on. Never a credential. */
async function classifyCaller(req, venueId) {
  if (req.headers['x-staff-session']) {
    try {
      const { staff } = await verifyStaffSession(req);
      if (staff && String(staff.venue_id) === String(venueId)) {
        return { kind: 'staff', id: String(staff.id || staff.user_id) };
      }
    } catch (e) {
      console.warn('[verify-pin] staff session check failed:', e?.message || e);
    }
  }
  const deviceId = verifyPinDeviceToken(venueId, readCookie(req, pinDeviceCookieName(venueId)));
  if (deviceId) return { kind: 'device', id: deviceId };
  return { kind: 'unknown' };
}

function setPinDeviceCookie(req, res, venueId, caller) {
  const token = signPinDeviceToken(venueId, caller.kind === 'device' ? caller.id : undefined);
  if (!token) return;
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${pinDeviceCookieName(venueId)}=${token}; Path=/; Max-Age=${PIN_DEVICE_TTL_SECONDS}; HttpOnly; SameSite=Lax${secure}`);
}

function waitText(seconds) {
  if (seconds >= 7200) return `${Math.ceil(seconds / 3600)} Hours`;
  if (seconds >= 120) return `${Math.ceil(seconds / 60)} Minutes`;
  return `${seconds} Seconds`;
}

const INVALID_ANSWER = { success: true, data: { valid: false, staff: null, permissions: null } };

function limiterDown(res) {
  res.setHeader('Retry-After', 30);
  return res.status(503).json({
    success: false,
    error: { code: 'LIMITER_UNAVAILABLE', message: 'PIN Sign-In Is Temporarily Unavailable. Try Again Shortly, Or Sign In With Your Email.' },
  });
}

/**
 * A PIN session is valid for PIN_SESSION_TTL_MS after its session_ts. An
 * override session is dated so that window closes OVERRIDE_TTL_MS from now.
 */
export function overrideSessionFields(now = Date.now()) {
  return {
    session_ts: now - STAFF_SESSION_TTLS.PIN_SESSION_TTL_MS + OVERRIDE_TTL_MS,
    override: true,
  };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }

    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { venue_id, pin_code } = body;
      // 'override': a manager PIN typed at a lower-role terminal to open one
      // page. The session it returns is signed to expire OVERRIDE_TTL_MS from
      // now (session_ts is inside the HMAC, so it cannot be extended).
      const isOverride = body.purpose === 'override';
      if (!venue_id || !pin_code) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Venue ID And PIN Code Are Required' } });
      }

      // A venue id is a short token. Anything else cannot name a room and
      // gets the same answer as a wrong PIN, without creating counter rows.
      if (!VENUE_ID_RE.test(String(venue_id)) || String(pin_code).length > 32) {
        return res.status(200).json(INVALID_ANSWER);
      }

      const caller = await classifyCaller(req, String(venue_id));
      const budget = budgetFor(caller, String(venue_id));

      const key = getKey(req, venue_id);
      const rl = await checkRate(key);
      if (rl.unavailable) {
        if (caller.kind !== 'staff') return limiterDown(res);
      } else if (!rl.ok) {
        res.setHeader('Retry-After', rl.retry);
        return res.status(429).json({
          success: false,
          error: { code: rl.reason, message: `Too Many Attempts. Try Again In ${rl.retry}s.` }
        });
      }

      // Failure-budget gate. Peek only - this check never increments.
      const locked = await lockoutSeconds(budget);
      if (locked === null) {
        if (caller.kind !== 'staff') return limiterDown(res);
      } else if (locked > 0) {
        res.setHeader('Retry-After', locked);
        return res.status(429).json({
          success: false,
          error: {
            code: budget.code,
            message: `Too Many Failed PIN Attempts. Try Again In ${waitText(locked)}, Or Sign In With Your Email.`,
          }
        });
      }

      // 2026-08-07 security fix: this compared the PLAINTEXT `pin_code` column.
      // PINs are now bcrypt-hashed into commander_staff.pin_hash (a BEFORE
      // INSERT/UPDATE trigger keeps future writes hashed). fn_verify_staff_pin
      // matches the hash and falls back to the legacy plaintext column for any
      // row not yet hashed, so no staff member can be locked out mid-migration.
      const { data: staffId, error: rpcError } = await getSupabase()
        .rpc('fn_verify_staff_pin', { p_venue_id: String(venue_id), p_pin: String(pin_code) });

      let staff = null;
      let error = rpcError;

      if (!rpcError && staffId) {
        const { data: staffRow, error: rowError } = await getSupabase()
          .from('commander_staff')
          .select('id, venue_id, role, is_active, display_name, permissions, profiles ( id, display_name, avatar_url )')
          .eq('id', staffId)
          .eq('is_active', true)
          .maybeSingle();
        staff = staffRow || null;
        error = rowError;
      }

      if (error || !staff) {
        const counted = await recordFailure(budget, String(venue_id));
        // A failure that could not be counted is a free guess: refuse rather
        // than answer, for everyone except a verified staff session.
        if (!counted && caller.kind !== 'staff') return limiterDown(res);
        return res.status(200).json(INVALID_ANSWER);
      }

      // A correct PIN on this browser: enrol it (or renew its enrolment), so
      // its later typos draw on its own budget, not the venue's.
      setPinDeviceCookie(req, res, String(staff.venue_id), caller);

      const permissions = { ...DEFAULT_PERMISSIONS[staff.role], ...(staff.permissions || {}) };
      const name = staff.profiles?.display_name || staff.display_name || staff.role.charAt(0).toUpperCase() + staff.role.slice(1);

      const [venueRes, subRes] = await Promise.all([
        getSupabase()
          .from('poker_venues')
          .select('id, name, commander_tier, timezone, state')
          .eq('id', staff.venue_id)
          .maybeSingle(),
        getSupabase()
          .from('commander_subscriptions')
          .select('tier, status')
          .eq('venue_id', staff.venue_id)
          .in('status', ['active', 'trialing'])
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);
      const venue = (!venueRes.error && venueRes.data)
        ? venueRes.data
        : { id: staff.venue_id, name: 'My Venue' };
      const tier = (!subRes.error && subRes.data?.tier)
        || venue?.commander_tier
        || 'club';

      // Audit log
      await logAction(AuditActions.AUTH_PIN_VERIFY, {
        venueId: venue_id,
        staffId: staff.id,
        targetId: staff.id,
        targetType: 'commander_staff',
        targetName: name,
        req
      });

      return res.status(200).json({
        success: true,
        data: {
          valid: true,
          // 2026-07-25 audit fix: staff sessions are now HMAC-signed
          // server-side. verifyStaffSession rejects any x-staff-session
          // without a valid `sig`, so forged headers no longer authenticate.
          staff: signStaffSession({
            id: staff.id,
            role: staff.role,
            venue_id: staff.venue_id,
            user_id: staff.profiles?.id || null,
            display_name: name,
            avatar_url: staff.profiles?.avatar_url || null,
            auth_type: 'pin',
            pin_verified: true,
            venue_name: sessionVenueName(venueRes.error ? null : venueRes.data),
            ...(isOverride ? overrideSessionFields() : {}),
          }),
          permissions,
          venue,
          tier,
        }
      });
    } catch (error) {
      console.warn('Commander verify PIN error:', error);
      return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' } });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
