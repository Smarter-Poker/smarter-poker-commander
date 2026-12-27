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
import { resolveStaffByQrScan } from '../../../src/lib/commander/staffQrResolver';
import { isGuestDealerPassToken, verifyGuestDealerPass } from '../../../src/lib/commander/guestDealerPass';
import {
  assertCardMatchesVenue,
  escapeIlikeExact,
  parseScanPayload,
} from '../../../src/lib/commander/memberQrLookup';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { trustedClientAddress } from '../../../src/lib/trustedClientAddress';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { redactErrorForLog } from '../../../src/lib/commander/logRedaction';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  VENUE_FAILURE_TIERS, KNOWN_CALLER_TIERS, pinBudgetFor, pinLockoutSeconds, recordPinFailureDetailed, pinWaitText,
} from '../../../src/lib/commander/pinGuessBudget';
import { isEnterableStaffPin, STAFF_PIN_SET_MESSAGE } from '../../../src/lib/commander/staffPinRules';
import { sendVenuePush } from '../../../src/lib/commander/venuePush';
import {
  findStaffByDuressPin,
  verifyDuressPinHash,
  dispatchSilentDuressAlert,
} from '../../../src/lib/commander/duressPin';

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

// NAT-safe limits for enrolled terminals and signed staff sessions so a room
// of 20 tablets sharing one venue Wi-Fi IP never trips each other's burst limit.
const KNOWN_TERMINAL_MAX_PER_MINUTE = 15;
const KNOWN_TERMINAL_LOCKOUT_MINUTES = 5;
const KNOWN_IP_CEILING_MAX_PER_MINUTE = 60;
const KNOWN_IP_CEILING_LOCKOUT_MINUTES = 2;

const VENUE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

// The caller's address comes from trustedClientAddress (x-real-ip, else
// the RIGHTMOST X-Forwarded-For hop). Until 2026-12-20 this file kept its own
// copy that read the LEFTMOST value, which the caller writes, so a guesser
// got a fresh per-address burst counter with every request.

/** { ok: true } | { ok: false, retry, reason } | { unavailable: true } */
async function checkRateBucket({ identifier, identifierType = 'ip', maxRequests, windowMinutes = WINDOW_MINUTES, lockoutMinutes }) {
  let data, error;
  try {
    ({ data, error } = await getSupabase().rpc('fn_rate_limit_hit', {
      p_identifier: identifier,
      p_identifier_type: identifierType,
      p_endpoint: 'staff/verify-pin',
      p_max_requests: maxRequests,
      p_window_minutes: windowMinutes,
      p_lockout_minutes: lockoutMinutes,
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

async function checkCallerBurstRate(req, venueId, caller) {
  const ip = trustedClientAddress(req);
  const vid = String(venueId);
  if (caller && (caller.kind === 'device' || caller.kind === 'staff')) {
    const termKey = `term:${caller.kind}:${caller.id}:${vid}`;
    const termCheck = await checkRateBucket({
      identifier: termKey,
      identifierType: 'ip',
      maxRequests: KNOWN_TERMINAL_MAX_PER_MINUTE,
      windowMinutes: WINDOW_MINUTES,
      lockoutMinutes: KNOWN_TERMINAL_LOCKOUT_MINUTES,
    });
    if (termCheck.unavailable || !termCheck.ok) return termCheck;

    return checkRateBucket({
      identifier: `${ip}:known:${vid}`,
      identifierType: 'ip',
      maxRequests: KNOWN_IP_CEILING_MAX_PER_MINUTE,
      windowMinutes: WINDOW_MINUTES,
      lockoutMinutes: KNOWN_IP_CEILING_LOCKOUT_MINUTES,
    });
  }

  return checkRateBucket({
    identifier: `${ip}:${vid}`,
    identifierType: 'ip',
    maxRequests: MAX_PER_MINUTE,
    windowMinutes: WINDOW_MINUTES,
    lockoutMinutes: LOCKOUT_MINUTES,
  });
}

// The failure budgets (venue-wide for callers this route cannot place, a
// separate one per enrolled device or signed staff session) live in
// src/lib/commander/pinGuessBudget.js since 2026-12-08, because every other
// route that checks a staff PIN now draws on the same budget.
export { VENUE_FAILURE_TIERS, KNOWN_CALLER_TIERS };

const budgetFor = pinBudgetFor;
const lockoutSeconds = (budget) => pinLockoutSeconds(getSupabase(), budget, 'verify-pin');
const recordFailure = (budget, venueId) => recordPinFailureDetailed(getSupabase(), budget, venueId, 'verify-pin');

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
  const existingDeviceId = verifyPinDeviceToken(venueId, readCookie(req, pinDeviceCookieName(venueId)));
  // Preserve an already-enrolled browser's device cookie when a signed-in staff
  // session verifies an override PIN instead of rotating the device token ID.
  if (caller.kind === 'staff' && existingDeviceId) return;
  const reuseId = caller.kind === 'device' ? caller.id : existingDeviceId || undefined;
  const token = signPinDeviceToken(venueId, reuseId);
  if (!token) return;
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${pinDeviceCookieName(venueId)}=${token}; Path=/; Max-Age=${PIN_DEVICE_TTL_SECONDS}; HttpOnly; SameSite=Lax${secure}`);
}

const waitText = pinWaitText;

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
      const { venue_id, pin_code, qr_code } = body;
      // 'override': a manager PIN (or supervisor badge QR from an active staff session)
      // used at a lower-role terminal to authorize one action/page. The session it
      // returns is signed to expire OVERRIDE_TTL_MS from now.
      const isOverride = body.purpose === 'override' || body.purpose === 'unlock_tablet';
      const isDeskTest = body.purpose === 'desk_test';
      const hasBadgeQr = Boolean(qr_code && typeof qr_code === 'string' && qr_code.trim());
      if (!venue_id || (!pin_code && !hasBadgeQr)) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Venue ID And PIN Code Are Required' } });
      }

      // A venue id is a short token. Anything else cannot name a room and
      // gets the same answer as a wrong PIN, without creating counter rows.
      if (!VENUE_ID_RE.test(String(venue_id))) {
        return res.status(200).json(INVALID_ANSWER);
      }

      const hasPinInput = pin_code !== undefined && pin_code !== null && String(pin_code).trim() !== '';
      const cleanPin = hasPinInput ? String(pin_code).trim() : '';
      if ((!hasBadgeQr && !cleanPin) || (cleanPin && !isEnterableStaffPin(cleanPin))) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: STAFF_PIN_SET_MESSAGE },
        });
      }

      const caller = await classifyCaller(req, String(venue_id));
      // Desk Badge / Card Verifier (read-only, manager/staff session required, never mints a session)
      if (isDeskTest && hasBadgeQr) {
        if (caller.kind !== 'staff') {
          return res.status(403).json({
            success: false,
            error: { code: 'STAFF_SESSION_REQUIRED', message: 'Staff Session Required To Test Badges' },
          });
        }
        if (isGuestDealerPassToken(qr_code)) {
          const verifiedGuest = verifyGuestDealerPass(qr_code, String(venue_id));
          if (!verifiedGuest.ok) {
            return res.status(200).json({
              success: true,
              data: {
                valid: false,
                ready_for_tablets: false,
                code: verifiedGuest.code,
                error: verifiedGuest.error,
              },
            });
          }
          return res.status(200).json({
            success: true,
            data: {
              valid: true,
              ready_for_tablets: true,
              matched_via: 'guest_dealer_pass',
              linked_member_number: null,
              guest_series_pass: {
                series_name: verifiedGuest.pass.seriesName,
                expires_at: verifiedGuest.pass.expiresAt,
              },
              staff: {
                id: null,
                display_name: verifiedGuest.pass.dealerName,
                role: 'dealer',
                is_active: true,
              },
            },
          });
        }
        const resolved = await resolveStaffByQrScan(getSupabase(), {
          venueId: String(venue_id),
          rawInput: qr_code,
          allowLegacyEmployeeMember: true,
          allowMemberNumber: false,
        });
        if (resolved.ok && resolved.staff) {
          let linkedMemberNumber = resolved.member?.member_number || null;
          if (!linkedMemberNumber && (resolved.staff.member_id || resolved.staff.linked_user_id || resolved.staff.user_id)) {
            const { data: memRows, error: memErr } = await getSupabase()
              .from('commander_members')
              .select('id, user_id, member_number')
              .eq('venue_id', String(venue_id))
              .limit(250);
            if (!memErr && Array.isArray(memRows)) {
              const uid = resolved.staff.linked_user_id || resolved.staff.user_id || null;
              const match = memRows.find((m) => (
                (resolved.staff.member_id && String(m.id) === String(resolved.staff.member_id))
                || (uid && m.user_id && String(m.user_id) === String(uid))
              ));
              linkedMemberNumber = match?.member_number || null;
            }
          }
          return res.status(200).json({
            success: true,
            data: {
              valid: true,
              ready_for_tablets: resolved.staff.is_active !== false,
              matched_via: resolved.matchedVia || 'staff_qr',
              linked_member_number: linkedMemberNumber,
              staff: {
                id: resolved.staff.id,
                display_name: resolved.staff.display_name,
                role: resolved.staff.role,
                is_active: resolved.staff.is_active !== false,
              },
            },
          });
        }
        // Check if this STAFF- badge belongs to a different venue
        const cleanBadge = parseScanPayload(qr_code);
        let crossVenueName = null;
        if (cleanBadge && /^STAFF-/i.test(cleanBadge)) {
          const { data: otherRow, error: otherErr } = await getSupabase()
            .from('commander_staff')
            .select('venue_id, poker_venues ( name )')
            .ilike('qr_code', escapeIlikeExact(cleanBadge))
            .neq('venue_id', String(venue_id))
            .limit(1)
            .maybeSingle();
          if (!otherErr && otherRow) {
            crossVenueName = otherRow.poker_venues?.name || `Venue #${otherRow.venue_id}`;
          }
        }
        return res.status(200).json({
          success: true,
          data: {
            valid: false,
            ready_for_tablets: false,
            cross_venue_name: crossVenueName,
            code: crossVenueName ? 'CROSS_VENUE_BADGE' : (resolved.code || 'NOT_RECOGNIZED'),
            error: crossVenueName
              ? `This Badge Is Registered To ${crossVenueName}, Not This Room`
              : (resolved.error || 'Card Or Badge Not Recognized As Active Staff'),
          },
        });
      }
      // Fail-closed: Supervisor Badge QR override is ONLY allowed from an already
      // authenticated staff terminal requesting a short-lived override session.
      if (hasBadgeQr && (!isOverride || caller.kind !== 'staff')) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'STAFF_SESSION_REQUIRED',
            message: 'Supervisor Badge QR Override Requires An Active Staff Terminal Session',
          },
        });
      }
      const budget = budgetFor(caller, String(venue_id));

      const rl = await checkCallerBurstRate(req, venue_id, caller);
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

      let staff = null;
      let dbError = null;
      let duressTriggered = false;

      if (hasBadgeQr) {
        const cleanBadge = parseScanPayload(qr_code);
        if (!cleanBadge || cleanBadge.length > 128 || assertCardMatchesVenue(cleanBadge, venue_id)) {
          return res.status(200).json(INVALID_ANSWER);
        }
        const badgeSelect = 'id, venue_id, role, is_active, display_name, permissions, duress_pin_hash, member_id, user_id, linked_user_id, profiles ( id, display_name, avatar_url )';
        const badgePattern = escapeIlikeExact(cleanBadge);
        const { data: badgeStaff, error: badgeErr } = await getSupabase()
          .from('commander_staff')
          .select(badgeSelect)
          .eq('venue_id', String(venue_id))
          .ilike('qr_code', badgePattern)
          .eq('is_active', true)
          .maybeSingle();
        staff = badgeStaff || null;
        dbError = badgeErr || null;

        if (!staff && !dbError) {
          try {
            const resolved = await resolveStaffByQrScan(getSupabase(), {
              venueId: String(venue_id),
              rawInput: qr_code,
              select: badgeSelect,
              allowLegacyEmployeeMember: false,
              allowMemberNumber: false,
              notStaffError: 'Invalid Badge Or Employee Card',
            });
            if (resolved.status === 503) {
              dbError = new Error(resolved.error || 'Database lookup failed');
            } else {
              staff = resolved.ok ? (resolved.staff || null) : null;
            }
          } catch (resolverErr) {
            dbError = resolverErr;
          }
        }

        // C-01: Never mint an owner/manager/admin session (even for unlock_tablet) or
        // any override session from a badge scan unless pin_code is provided and verified
        // against that exact staff member.
        if (!dbError && body.purpose === 'override' && !cleanPin) {
          return res.status(403).json({
            success: false,
            error: {
              code: 'PIN_REQUIRED_FOR_OVERRIDE',
              message: 'Supervisor PIN Code Is Required Along With Badge Scan For Override Sessions',
            },
          });
        }
        if (staff && !dbError) {
          const resolvedRole = String(staff.role || '').trim().toLowerCase();
          const requiresPinForBadge =
            body.purpose === 'override'
            || resolvedRole === 'owner'
            || resolvedRole === 'manager'
            || resolvedRole === 'admin';
          if (requiresPinForBadge && !cleanPin) {
            return res.status(403).json({
              success: false,
              error: {
                code: 'PIN_REQUIRED_FOR_ELEVATED_ROLE',
                message: 'PIN Code Verification Is Required For Owner Or Manager Badge Scans',
              },
            });
          }
          if (cleanPin) {
            const { data: verifiedStaffId, error: pinVerifyErr } = await getSupabase()
              .rpc('fn_verify_staff_pin', { p_venue_id: String(venue_id), p_pin: cleanPin });
            if (pinVerifyErr) {
              dbError = pinVerifyErr;
            } else if (!verifiedStaffId || String(verifiedStaffId) !== String(staff.id)) {
              if (staff.duress_pin_hash && verifyDuressPinHash(cleanPin, staff.duress_pin_hash)) {
                duressTriggered = true;
              } else {
                staff = null;
              }
            }
          }
          if (staff && Object.prototype.hasOwnProperty.call(staff, 'duress_pin_hash')) {
            const { duress_pin_hash: _dropDuress, ...cleanBadgeStaff } = staff;
            staff = cleanBadgeStaff;
          }
        }
      } else {
        // 2026-08-07 security fix: this compared the PLAINTEXT `pin_code` column.
        // PINs are now bcrypt-hashed into commander_staff.pin_hash (a BEFORE
        // INSERT/UPDATE trigger keeps future writes hashed). fn_verify_staff_pin
        // matches the hash and falls back to the legacy plaintext column for any
        // row not yet hashed, so no staff member can be locked out mid-migration.
        const { data: staffId, error: rpcError } = await getSupabase()
          .rpc('fn_verify_staff_pin', { p_venue_id: String(venue_id), p_pin: cleanPin });

        dbError = rpcError || null;

        if (!rpcError && staffId) {
          const { data: staffRow, error: rowError } = await getSupabase()
            .from('commander_staff')
            .select('id, venue_id, role, is_active, display_name, permissions, duress_pin_hash, profiles ( id, display_name, avatar_url )')
            .eq('id', staffId)
            .eq('is_active', true)
            .maybeSingle();
          if (staffRow) {
            const { duress_pin_hash: _dropPrimaryDuress, ...cleanPrimaryStaff } = staffRow;
            staff = cleanPrimaryStaff;
          } else {
            staff = null;
          }
          dbError = rowError || null;
        }

        // P2-08: Silent Duress / Panic PIN check when primary PIN did not match
        if (!dbError && !staff && cleanPin) {
          const duressLookup = await findStaffByDuressPin(getSupabase(), {
            venueId: String(venue_id),
            candidatePin: cleanPin,
          });
          if (duressLookup.staff) {
            staff = duressLookup.staff;
            duressTriggered = true;
          }
        }
      }

      if (dbError) {
        console.warn('[verify-pin] database lookup error:', redactErrorForLog(dbError));
        res.setHeader('Retry-After', 15);
        return res.status(503).json({
          success: false,
          error: {
            code: 'DATABASE_ERROR',
            message: 'PIN Verification Is Temporarily Unavailable. Try Again Shortly.',
          },
        });
      }

      if (!staff) {
        const failureResult = await recordFailure(budget, String(venue_id));
        // A failure that could not be counted is a free guess: refuse rather
        // than answer, for everyone except a verified staff session.
        if (!failureResult.counted && caller.kind !== 'staff') return limiterDown(res);

        // Escalation alert: when a failed attempt trips a Tier 2/3 lockout
        // (or any lockout >= 5 minutes), write an immutable security audit log
        // and nudge subscribed manager screens ('staff') to refresh PinLockoutBanner.
        if (
          failureResult.triggeredTiers.length > 0
          && (failureResult.maxBlockedSeconds >= 300 || failureResult.maxTier >= 2)
        ) {
          try {
            await logAction(
              { action: 'pin_lockout_triggered', category: 'security' },
              {
                venueId: venue_id,
                staffId: caller?.kind === 'staff' ? caller.id : null,
                targetType: 'commander_rate_limits',
                targetId: `venue:${venue_id}`,
                targetName: caller.kind === 'unknown'
                  ? 'Venue-Wide PIN Lockout'
                  : (caller.kind === 'device' ? 'Enrolled Terminal' : 'Staff Session'),
                metadata: {
                  caller_kind: caller.kind,
                  tier: failureResult.maxTier,
                  blocked_seconds: failureResult.maxBlockedSeconds,
                  endpoints: failureResult.triggeredTiers.map((t) => t.endpoint),
                },
                req,
              },
            );
          } catch (auditErr) {
            console.warn('[verify-pin] lockout audit log error:', auditErr?.message || auditErr);
          }
          const sbUrl = String(process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '');
          const skipTestNetworkPush = Boolean(process.env.VITEST)
            && !sendVenuePush?.mock
            && /example\.(supabase\.co|invalid)/i.test(sbUrl);
          if (!skipTestNetworkPush) {
            try {
              await sendVenuePush(Number(venue_id) || venue_id, ['staff']);
            } catch { /* best-effort realtime nudge */ }
          }
        }

        return res.status(200).json(INVALID_ANSWER);
      }

      // A correct PIN on this browser: enrol it (or renew its enrolment), so
      // its later typos draw on its own budget, not the venue's.
      setPinDeviceCookie(req, res, String(staff.venue_id), caller);

      const permissions = { ...DEFAULT_PERMISSIONS[staff.role], ...(staff.permissions || {}) };
      const name = staff.profiles?.display_name || staff.display_name || staff.role.charAt(0).toUpperCase() + staff.role.slice(1);

      const [venueRes, subRes, settingsRes] = await Promise.all([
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
        // PostgrestFilterBuilder is a PromiseLike (only .then(), never .catch()).
        getSupabase()
          .from('commander_venue_settings')
          .select('security_gate_enabled')
          .eq('venue_id', staff.venue_id)
          .maybeSingle()
          .then((r) => r, () => ({ data: null, error: null })),
      ]);
      const venue = (!venueRes.error && venueRes.data)
        ? venueRes.data
        : { id: staff.venue_id, name: 'My Venue' };
      const tier = (!subRes.error && subRes.data?.tier)
        || venue?.commander_tier
        || 'club';
      const securityGateEnabled = !settingsRes?.error && typeof settingsRes?.data?.security_gate_enabled === 'boolean'
        ? settingsRes.data.security_gate_enabled
        : undefined;

      if (duressTriggered) {
        let nvrCameraMap = null;
        try {
          const { data: nvrRow, error: nvrErr } = await getSupabase()
            .from('commander_venue_settings')
            .select('nvr_camera_map')
            .eq('venue_id', staff.venue_id)
            .maybeSingle();
          if (!nvrErr && nvrRow?.nvr_camera_map) nvrCameraMap = nvrRow.nvr_camera_map;
        } catch { /* best-effort NVR map lookup */ }
        await dispatchSilentDuressAlert({
          supabase: getSupabase(),
          venueId: staff.venue_id,
          staff,
          surface: body.surface || (isOverride ? 'override_prompt' : 'cashier'),
          stationId: body.station_id || null,
          ipAddress: trustedClientAddress(req),
          nvrCameraMap,
        });
      }

      // Audit log
      await logAction(AuditActions.AUTH_PIN_VERIFY, {
        venueId: venue_id,
        staffId: staff.id,
        targetId: staff.id,
        targetType: 'commander_staff',
        targetName: name,
        metadata: {
          auth_method: hasBadgeQr ? 'badge_qr' : 'pin',
          is_override: Boolean(isOverride),
          requested_by_staff_id: caller?.kind === 'staff' ? caller.id : null,
        },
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
            auth_type: hasBadgeQr ? 'badge_qr' : 'pin',
            pin_verified: true,
            venue_name: sessionVenueName(venueRes.error ? null : venueRes.data),
            ...(isOverride ? overrideSessionFields() : {}),
            ...(isOverride ? { receipt_auth: hasBadgeQr ? 'badge_override' : 'pin_override' } : {}),
          }),
          permissions,
          venue,
          tier,
          ...(typeof securityGateEnabled === 'boolean' ? { security_gate_enabled: securityGateEnabled } : {}),
        }
      });
    } catch (error) {
      console.warn('Commander verify PIN error:', redactErrorForLog(error));
      return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' } });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
