/**
 * POST /api/admin/pin-verify
 *
 * Phase 3.6 - server-side PIN gate. Replaces the legacy client-side
 * verification in src/lib/commander/clientAuth.js.
 *
 * Security hardening (Wave 5E):
 *  - IP rate limited via LIMITS.auth
 *  - Re-verifies active Platform Super-Admin or Venue Owner eligibility on
 *    every verify attempt so deactivated/demoted staff cannot mint a cookie.
 *
 * Body: { pin: string }
 * Returns:
 *   200 + sets HttpOnly cookie on success
 *   401 on mismatch (with fail-counter increment)
 *   403 if account is no longer an active owner/platform admin
 *   429 on lockout (after 5 fails, 15-min cooldown)
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { createPinSession, buildSessionCookie } from '../../../src/lib/auth/pinSession.js';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey, ServiceRoleKeyMissingError } from '../../../src/lib/commander/serviceRoleKey';

export const runtime = 'nodejs';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('admin/pin-verify');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseAllowlist(raw) {
  return new Set(
    String(raw || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

function isPlatformSuperAdminFromUser(user) {
  if (!user) return false;
  const emailAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_EMAILS || process.env.PLATFORM_ADMIN_EMAILS
  );
  const idAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_IDS || process.env.PLATFORM_ADMIN_IDS
  );
  if (user.email && emailAllowlist.has(user.email.toLowerCase())) return true;
  if (user.id && idAllowlist.has(String(user.id).toLowerCase())) return true;
  const appMeta = user.app_metadata || {};
  return Boolean(
    appMeta.role === 'super_admin' ||
    appMeta.is_platform_admin === true ||
    appMeta.platform_admin === true
  );
}

async function resolveAdminEligibility(supabase, user) {
  if (isPlatformSuperAdminFromUser(user)) {
    return { eligible: true, isPlatformAdmin: true };
  }

  const { data: adminStaff, error: adminStaffErr } = await supabase
    .from('commander_staff')
    .select('id, role')
    .or(`user_id.eq.${user.id},linked_user_id.eq.${user.id}`)
    .eq('role', 'admin')
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();

  if (adminStaffErr) throw adminStaffErr;
  if (adminStaff) {
    return { eligible: true, isPlatformAdmin: true };
  }

  const { data: ownerStaff, error: ownerStaffErr } = await supabase
    .from('commander_staff')
    .select('id, role')
    .or(`user_id.eq.${user.id},linked_user_id.eq.${user.id}`)
    .eq('role', 'owner')
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();

  if (ownerStaffErr) throw ownerStaffErr;
  if (ownerStaff) {
    return { eligible: true, isPlatformAdmin: false };
  }

  const { data: sub, error: subErr } = await supabase
    .from('commander_subscriptions')
    .select('id')
    .eq('owner_id', user.id)
    .in('status', ['active', 'trialing'])
    .limit(1)
    .maybeSingle();

  if (subErr) throw subErr;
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
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authorization Required' });
  }
  const token = authHeader.slice(7).trim();

  try {
    const supabase = getSupabase();
    const { data: authData, error: authError } = await supabase.auth.getUser(token);
    const user = authData?.user;
    if (authError || !user) {
      return res.status(401).json({ error: 'Invalid Token' });
    }

    const { pin } = req.body || {};
    if (typeof pin !== 'string' || pin.length < 4 || pin.length > 12) {
      return res.status(400).json({ error: 'PIN Must Be 4-12 Characters' });
    }

    // Re-verify active admin/owner status before checking the PIN or issuing a cookie
    const { eligible, isPlatformAdmin } = await resolveAdminEligibility(supabase, user);
    if (!eligible) {
      return res.status(403).json({ error: 'Owner Or Platform Admin Role Required' });
    }

    const scryptHash = deriveAdminPinScryptHash(user.id, pin);
    const legacyHash = deriveLegacyAdminPinSha256(user.id, pin);

    // Inspect stored hash via service_role so legacy unsalted SHA-256 rows
    // verify and auto-upgrade cleanly without double-incrementing fail_count on wrong PINs.
    let storedPinRow = null;
    try {
      const { data: pinRow, error: pinRowErr } = await supabase
        .from('commander_admin_pins')
        .select('user_id, pin_hash, locked_until')
        .eq('user_id', user.id)
        .maybeSingle();
      if (pinRowErr) {
        console.warn('[pin-verify] commander_admin_pins read warning:', pinRowErr.message || pinRowErr);
      }
      storedPinRow = pinRow || null;
    } catch {
      storedPinRow = null;
    }

    const matchedLegacyRow = Boolean(
      storedPinRow?.pin_hash && timingSafeHexMatch(storedPinRow.pin_hash, legacyHash)
    );
    const primaryHash = matchedLegacyRow ? legacyHash : scryptHash;

    let { data: verified, error: rpcErr } = await supabase
      .rpc('verify_commander_admin_pin', { p_user_id: user.id, p_pin_hash: primaryHash });

    if (rpcErr) {
      console.warn('[pin-verify] RPC error:', rpcErr.message);
      return res.status(500).json({ error: 'Verification Failed' });
    }

    let needsLegacyUpgrade = matchedLegacyRow && Boolean(verified?.valid);

    // Fallback when commander_admin_pins direct read was not populated (e.g. RPC-only test double)
    if (
      !storedPinRow?.pin_hash
      && verified?.pin_set
      && !verified?.locked
      && !verified?.valid
      && scryptHash !== legacyHash
    ) {
      const legacyAttempt = await supabase
        .rpc('verify_commander_admin_pin', { p_user_id: user.id, p_pin_hash: legacyHash });
      if (!legacyAttempt.error && legacyAttempt.data?.valid) {
        verified = legacyAttempt.data;
        needsLegacyUpgrade = true;
      }
    }

    if (!verified?.pin_set) {
      return res.status(409).json({ error: 'No Admin PIN Set For This Account', code: 'PIN_NOT_SET' });
    }
    if (verified?.locked) {
      return res.status(429).json({
        error: 'Too Many Attempts. Try Again In 15 Minutes.',
        code: 'LOCKED',
        retry_after_minutes: 15,
      });
    }
    if (!verified?.valid) {
      return res.status(401).json({ error: 'Incorrect PIN', code: 'PIN_INCORRECT' });
    }

    if (needsLegacyUpgrade) {
      const { error: upgradeErr } = await supabase.rpc('set_commander_admin_pin', {
        p_user_id: user.id,
        p_pin_hash: scryptHash,
      });
      if (upgradeErr) {
        console.warn('[pin-verify] legacy PIN scrypt auto-upgrade warning:', upgradeErr.message);
      }
    }

    try {
      const cookieValue = await createPinSession(user.id);
      res.setHeader('Set-Cookie', buildSessionCookie(cookieValue));
      return res.status(200).json({ ok: true, ttlSec: 30 * 60, is_platform_admin: isPlatformAdmin });
    } catch (err) {
      console.warn('[pin-verify] session create failed:', err.message);
      return res.status(500).json({ error: 'Session Create Failed' });
    }
  } catch (err) {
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
