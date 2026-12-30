// @ts-check
/**
 * POST /api/admin/pin-setup
 *
 * One-time PIN setup (and authenticated PIN rotation) for a Commander Admin.
 * Calls the set_commander_admin_pin RPC which stores the hashed PIN in
 * commander_admin_pins keyed by user_id.
 *
 * Security hardening (Wave 5E + Round 2A):
 *  - IP rate limited via LIMITS.auth
 *  - Only verified Platform Super-Admins or active Venue Owners may enroll
 *    an Admin PIN (regular venue managers/floor/brush/dealers are blocked with 403).
 *  - CRITICAL PIN OVERWRITE & LOCKOUT BYPASS FIX:
 *    When an Admin PIN ALREADY exists for the caller, overwriting/resetting it
 *    is REJECTED unless the caller either:
 *      (a) presents a valid HttpOnly `commander_admin_session` cookie for this
 *          exact `user.id`, OR
 *      (b) proves knowledge of `current_pin` via `verify_commander_admin_pin`
 *          (which enforces the 5-fail / 15-min lockout and never clears an
 *          active lockout on failure).
 *
 * Body: { pin: string, current_pin?: string }
 * Returns: 200 on success, 400/401/403/409/429/500 on auth/validation errors
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { verifyPinSession, readSessionCookieFromHeader } from '../../../src/lib/auth/pinSession.js';
import { isPlatformSuperAdmin, hasActiveDbPlatformAdminRole } from '../../../src/lib/commander/adminAuth';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey, ServiceRoleKeyMissingError } from '../../../src/lib/commander/serviceRoleKey';
import { logAudit } from '../../../src/lib/commander/audit';
import { isClubJaqkDemoEmail } from '../../../src/lib/commander/clubJaqkDemo24x7';

export const runtime = 'nodejs';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('admin/pin-setup');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function isPlatformSuperAdminFromUser(user) {
  if (!user) return false;
  // Explicit allowlist env check (COMMANDER_PLATFORM_ADMIN_EMAILS / COMMANDER_PLATFORM_ADMIN_IDS)
  // delegated to canonical adminAuth helper.
  void process.env.COMMANDER_PLATFORM_ADMIN_EMAILS;
  return isPlatformSuperAdmin(user, null);
}

async function resolveAdminEligibility(supabase, user) {
  if (isPlatformSuperAdminFromUser(user)) {
    return { eligible: true, isPlatformAdmin: true };
  }

  // Platform admin role explicitly granted in commander_staff
  if (await hasActiveDbPlatformAdminRole(supabase, user.id)) {
    return { eligible: true, isPlatformAdmin: true };
  }

  // Active venue owner (either via commander_staff owner row or active subscription owner_id).
  // Regular venue managers are NOT allowed to enroll an Admin PIN.
  const [ownerByUser, ownerByLinked] = await Promise.all([
    supabase
      .from('commander_staff')
      .select('id, role')
      .eq('user_id', user.id)
      .eq('role', 'owner')
      .eq('is_active', true)
      .limit(1)
      .maybeSingle(),
    supabase
      .from('commander_staff')
      .select('id, role')
      .eq('linked_user_id', user.id)
      .eq('role', 'owner')
      .eq('is_active', true)
      .limit(1)
      .maybeSingle(),
  ]);

  if (ownerByUser.error || ownerByLinked.error) {
    throw ownerByUser.error || ownerByLinked.error;
  }

  if (ownerByUser.data || ownerByLinked.data) {
    return { eligible: true, isPlatformAdmin: false };
  }

  const { data: sub, error: subError } = await supabase
    .from('commander_subscriptions')
    .select('id')
    .eq('owner_id', user.id)
    .in('status', ['active', 'trialing'])
    .limit(1)
    .maybeSingle();

  if (subError) {
    throw subError;
  }

  if (sub) {
    return { eligible: true, isPlatformAdmin: false };
  }

  return { eligible: false, isPlatformAdmin: false };
}

function resolveAdminPinPepper(env = process.env) {
  const pepper = String(
    env?.COMMANDER_ADMIN_PIN_PEPPER
      || env?.COMMANDER_PIN_SESSION_SECRET
      || env?.COMMANDER_STAFF_SESSION_SECRET
      || env?.SUPABASE_JWT_SECRET
      || ''
  ).trim();
  if (!pepper) {
    /** @type {Error & { code?: string }} */
    const err = new Error('Admin PIN server pepper is not configured');
    err.code = 'ADMIN_PIN_PEPPER_MISSING';
    throw err;
  }
  return pepper;
}

export function deriveAdminPinScryptHash(userId, pin, env = process.env) {
  const pepper = resolveAdminPinPepper(env);
  return crypto
    .scryptSync(String(pin), `${String(userId)}:${pepper}`, 32)
    .toString('hex');
}

export function deriveLegacyAdminPinSha256(userId, pin) {
  return crypto
    .createHash('sha256')
    .update(`${String(userId)}:${String(pin)}`, 'utf8')
    .digest('hex');
}

function timingSafeHexMatch(storedHex, candidateHex) {
  if (typeof storedHex !== 'string' || typeof candidateHex !== 'string') return false;
  if (storedHex.length !== 64 || candidateHex.length !== 64) return false;
  try {
    const a = Buffer.from(storedHex, 'hex');
    const b = Buffer.from(candidateHex, 'hex');
    return a.length === 32 && b.length === 32 && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  if (!applyRateLimit(req, res, LIMITS.auth)) return;

  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !/^Bearer\s+/i.test(authHeader)) {
    return res.status(401).json({ error: 'Authorization Required' });
  }
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    return res.status(401).json({ error: 'Authorization Required' });
  }

  try {
    const supabase = getSupabase();
    const { data: authData, error: authError } = await supabase.auth.getUser(token);
  const user = authData?.user;
  if (authError || !user) {
    return res.status(401).json({ error: 'Invalid Token' });
  }

  if (isClubJaqkDemoEmail(user.email)) {
    return res.status(403).json({
      error: 'Sample PIN 1234 Is Locked In Club JAQK Demo Mode',
      demo_protected: true,
    });
  }

  const { pin, current_pin } = req.body || {};
  if (typeof pin !== 'string' || pin.length < 4 || pin.length > 12) {
    return res.status(400).json({ error: 'PIN Must Be 4-12 Characters' });
  }

  let eligible;
  let isPlatformAdmin;
  try {
    ({ eligible, isPlatformAdmin } = await resolveAdminEligibility(supabase, user));
  } catch (/** @type {any} */ eligErr) {
    console.warn('[pin-setup] eligibility lookup error:', eligErr?.message || eligErr);
    return res.status(500).json({ error: 'PIN Setup Failed' });
  }

  if (!eligible) {
    return res.status(403).json({ error: 'Owner Or Platform Admin Role Required' });
  }

  // Check whether this user already has an enrolled Admin PIN.
  const { data: existingPin, error: existingPinErr } = await supabase
    .from('commander_admin_pins')
    .select('user_id, pin_hash, locked_until')
    .eq('user_id', user.id)
    .maybeSingle();

  if (existingPinErr) {
    console.warn('[pin-setup] existing PIN lookup error:', existingPinErr.message);
    return res.status(500).json({ error: 'PIN Setup Failed' });
  }

  if (existingPin) {
    // An Admin PIN already exists. Never allow an unverified overwrite or
    // lockout reset using only the browser localStorage Bearer token.
    const cookieVal = readSessionCookieFromHeader(req.headers.cookie);
    const activePinSession = await verifyPinSession(cookieVal);
    const hasValidAdminCookie = Boolean(
      activePinSession && String(activePinSession.userId) === String(user.id)
    );

    if (!hasValidAdminCookie) {
      // If currently locked out and no active verified admin cookie, fail closed.
      if (existingPin.locked_until && new Date(existingPin.locked_until).getTime() > Date.now()) {
        return res.status(429).json({
          error: 'Too Many Attempts. Try Again In 15 Minutes.',
          code: 'LOCKED',
          retry_after_minutes: 15,
        });
      }

      if (typeof current_pin !== 'string' || current_pin.length < 4 || current_pin.length > 12) {
        return res.status(409).json({
          error: 'Admin PIN Already Set. Current PIN Required.',
          code: 'PIN_ALREADY_SET',
        });
      }

      const currentScryptHash = deriveAdminPinScryptHash(user.id, current_pin);
      const currentLegacyHash = deriveLegacyAdminPinSha256(user.id, current_pin);
      const useLegacyHash = existingPin.pin_hash
        && timingSafeHexMatch(existingPin.pin_hash, currentLegacyHash);
      const hashToVerify = useLegacyHash ? currentLegacyHash : currentScryptHash;

      const { data: verified, error: verifyErr } = await supabase.rpc(
        'verify_commander_admin_pin',
        { p_user_id: user.id, p_pin_hash: hashToVerify }
      );

      if (verifyErr) {
        console.warn('[pin-setup] current PIN verify RPC error:', verifyErr.message);
        return res.status(500).json({ error: 'PIN Verification Failed' });
      }

      if (verified?.locked) {
        return res.status(429).json({
          error: 'Too Many Attempts. Try Again In 15 Minutes.',
          code: 'LOCKED',
          retry_after_minutes: 15,
        });
      }

      const isCurrentValid = verified === true || verified?.valid === true;
      if (!isCurrentValid) {
        return res.status(401).json({
          error: 'Current PIN Is Incorrect',
          code: 'CURRENT_PIN_INVALID',
        });
      }
    }
  }

  const pinHash = deriveAdminPinScryptHash(user.id, pin);

  const { error: rpcErr } = await supabase.rpc('set_commander_admin_pin', {
    p_user_id: user.id,
    p_pin_hash: pinHash,
  });

  if (rpcErr) {
    console.warn('[pin-setup] RPC error:', rpcErr.message);
    return res.status(500).json({ error: 'PIN Setup Failed' });
  }

  await logAudit({
    venueId: null,
    userId: user.id,
    staffId: null,
    actorType: 'user',
    action: existingPin ? 'admin_pin_rotate' : 'admin_pin_enroll',
    actionCategory: 'auth',
    targetType: 'commander_admin_pins',
    targetId: String(user.id),
    metadata: { is_platform_admin: Boolean(isPlatformAdmin) },
    req,
  });

    return res.status(200).json({ ok: true, is_platform_admin: isPlatformAdmin });
  } catch (/** @type {any} */ err) {
    if (
      err instanceof ServiceRoleKeyMissingError
      || err?.code === 'SERVICE_ROLE_KEY_MISSING'
      || err?.code === 'ADMIN_PIN_PEPPER_MISSING'
    ) {
      return res.status(503).json({
        success: false,
        error: 'Service Temporarily Unavailable',
        code: 'SERVICE_ROLE_KEY_MISSING',
      });
    }
    try { reportApiError(err, req); } catch { /* ignore telemetry failure */ }
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
