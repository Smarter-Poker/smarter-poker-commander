/**
 * Player Self-Check-In API
 * POST /api/checkin/self  { code }
 *
 * WHO MAY ASK FOR WHAT (2026-12-08, security wave F3.5). This route used to
 * accept a bare member number or phone number as the credential and answered
 * with the member's balances and a signed capability for each of their
 * waitlist spots. Member numbers and phone numbers are not secrets.
 *
 *   floor caller  - a staff session or a paired device credential (a kiosk in
 *                   the room): may look a member of ITS OWN room up by card QR,
 *                   member number or phone; full answer.
 *   the member    - a signed-in Smarter.Poker session whose account is the
 *                   member's linked account, presenting the card QR: full answer.
 *   card QR only  - the secret printed on the member's card (CMD-<room>-<code>),
 *                   no sign-in: the status view only. Never balances, never
 *                   waitlist entry ids or capabilities.
 *   anything else - refused (401). A member number or phone number from a
 *                   caller with no credential is not looked up at all.
 *
 * Wrong card codes are counted per room in the shared limiter
 * (fn_rate_limit_hit), and that check fails CLOSED: if the limiter cannot be
 * read, the no-sign-in path is refused.
 */
import { recordMemberVisit } from '../../../src/lib/commander/recordMemberVisit';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, rateLimit, provenCallerKey, LIMITS } from '../../../src/lib/apiRateLimit';
import { countedCaller } from '../../../src/lib/requestPace/sharedAddressRoom.mjs';
import { CHECKIN_LIMIT, CHECKIN_ROOM_LIMIT } from '../../../src/lib/requestPace/publicRoomBudget.mjs';
import { fireServerVenuePulse } from '../../../src/lib/commander/venueRealtimePulse';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { signWaitlistSelfToken, getUser } from '../../../src/lib/commander/auth';
import { mintMobilePassToken, isMobilePassTokenFormat, parseMobilePassTokenUnverified, verifyMobilePassToken } from '../../../src/lib/commander/mobilePassToken';
import { resolveFloorCaller } from '../../../src/lib/commander/deviceCredential';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  parseScanPayload,
  escapeIlikeExact,
  lookupVenueMemberByScan,
  checkMemberScanEligibility,
} from '../../../src/lib/commander/memberQrLookup';
import { readMemberPlayRewards } from '../../../src/lib/commander/sisterClubs';
import { syncTierAndAlert } from '../../../src/lib/commander/hostAlerts';
import { checkRgSuppression, stripRewardsEncouragement } from '../../../src/lib/commander/rgSuppression';
import { requiresWaiverResign } from '../../../src/lib/commander/waiverVersionGate';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('checkin/self');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// How long before a repeat scan counts as a NEW check-in (the page polls every
// 30s - without this window every poll would inflate visit counts).
const CHECKIN_DEDUP_MS = 6 * 60 * 60 * 1000; // 6 hours

// The card secret every member row is created with: CMD-<room id>-<code>
// (members/index.js, members/import.js, kiosk/member-signup.js).
const CARD_QR = /^CMD-(\d{1,10})-([A-Za-z0-9]{6,64})$/i;

// Wrong card codes, counted per room across every instance (the same limiter
// and call shape staff/verify-pin.js uses for its per-room failure throttle).
const MISS_ENDPOINT = 'checkin/self:fail';
const MISS_MAX = 30;
const MISS_WINDOW_MINUTES = 5;
const MISS_LOCKOUT_MINUTES = 5;

/** Seconds the room's no-sign-in check-in is locked for, or null when that cannot be read. */
async function cardLockoutSeconds(venueId) {
  try {
    const { data, error } = await getSupabase().rpc('fn_rate_limit_blocked', {
      p_identifier: `venue:${venueId}`,
      p_endpoint: MISS_ENDPOINT,
      p_identifier_type: 'venue',
    });
    if (error) return null;
    const seconds = Number(data);
    return Number.isFinite(seconds) ? Math.max(0, seconds) : null;
  } catch {
    return null;
  }
}

async function recordCardMiss(venueId) {
  try {
    const { error } = await getSupabase().rpc('fn_rate_limit_hit', {
      p_identifier: `venue:${venueId}`,
      p_endpoint: MISS_ENDPOINT,
      p_max_requests: MISS_MAX,
      p_window_minutes: MISS_WINDOW_MINUTES,
      p_lockout_minutes: MISS_LOCKOUT_MINUTES,
      p_identifier_type: 'venue',
    });
    if (error) console.warn('[api/checkin/self] miss counter unavailable:', error.message || error);
  } catch (e) {
    console.warn('[api/checkin/self] miss counter unavailable:', e?.message || e);
  }
}

const NOT_FOUND = { success: false, error: 'Member Not Found. QR Code Not Recognized.' };

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    // Rate limit (src/lib/requestPace/publicRoomBudget.mjs): a proven caller
    // (the room's kiosk or staff, the member's own sign-in) at one page's
    // allowance, counted by who it is; anyone else by address at a room of
    // members on the house Wi-Fi. A limiter that throws refuses the request
    // rather than letting it through.
    let allowed = false;
    try {
      const counted = countedCaller(req, { limit: CHECKIN_LIMIT, roomLimit: CHECKIN_ROOM_LIMIT }, provenCallerKey(req));
      allowed = applyRateLimit(counted.request, res, counted.limit || LIMITS.WRITE, rateLimit);
    } catch (rlErr) {
      console.warn('[api/checkin/self] rate limiter failed:', rlErr?.message || rlErr);
      allowed = false;
    }
    if (!allowed) {
      if (!res.headersSent) {
        return res.status(429).json({ success: false, error: 'Too Many Requests' });
      }
      return;
    }

    const { code } = req.body || {};
    if (!code || typeof code !== 'string') {
      return res.status(400).json({ success: false, error: 'Code Is Required' });
    }

    // Accept the raw code or a full check-in URL containing the code.
    const lookupCode = parseScanPayload(code);

    // Strict allowlist validation — eliminates PostgREST filter injection
    if (!lookupCode || lookupCode.length > 128 || !/^[A-Za-z0-9._@+\-\s()]+$/.test(lookupCode)) {
      return res.status(400).json({ success: false, error: 'Invalid Check-In Code Format' });
    }

    // Who is asking. A refused device credential is told so.
    const caller = await resolveFloorCaller(req, getSupabase());
    if (caller.kind === 'error') {
      return res.status(caller.error.status).json({ success: false, error: caller.error });
    }
    const floorVenueId = caller.kind === 'staff' || caller.kind === 'device' ? caller.venue_id : null;
    const isFloorCaller = floorVenueId !== null && floorVenueId !== undefined && floorVenueId !== '';

    // Parameterized sequential equality lookups (ZERO .or() template interpolation)
    let member = null;
    const cardMatch = CARD_QR.exec(lookupCode);
    const isMobilePass = isMobilePassTokenFormat(lookupCode);

    if (isFloorCaller) {
      // A kiosk or staff terminal in the room: rotating mobile pass, card QR, member number
      // or phone, and only ever a member of that room (exact hit first, then case-insensitive
      // fallback; always 404 when absent — zero cross-room oracle).
      if (isMobilePass) {
        const mobileLookup = await lookupVenueMemberByScan(getSupabase(), {
          venueId: floorVenueId,
          rawInput: lookupCode,
          allowPhone: false,
          detectOtherClubQr: false,
        });
        if (!mobileLookup.ok) {
          if (mobileLookup.status === 403 && mobileLookup.code === 'CARD_REVOKED') {
            return res.status(403).json({ success: false, code: 'CARD_REVOKED', error: mobileLookup.error });
          }
          if (mobileLookup.status === 403 && mobileLookup.code === 'MOBILE_PASS_EXPIRED') {
            return res.status(403).json({ success: false, code: 'MOBILE_PASS_EXPIRED', error: mobileLookup.error });
          }
          if (mobileLookup.status === 503) {
            return res.status(503).json({ success: false, code: mobileLookup.code, error: mobileLookup.error });
          }
          return res.status(404).json(NOT_FOUND);
        }
        member = mobileLookup.member;
      } else {
        const exactPattern = escapeIlikeExact(lookupCode);
        const lookups = [
          ['qr_code', lookupCode, 'eq'],
          ['qr_code', exactPattern, 'ilike'],
          ['member_number', lookupCode, 'eq'],
          ['member_number', exactPattern, 'ilike'],
        ];
        const digits = lookupCode.replace(/\D/g, '');
        if (digits.length >= 10 && digits.length <= 15) lookups.push(['phone', digits, 'eq']);
        for (const [column, value, op] of lookups) {
          let q = getSupabase()
            .from('commander_members')
            .select('*')
            .eq('venue_id', floorVenueId);
          q = op === 'ilike' ? q.ilike(column, value) : q.eq(column, value);
          const { data: rows, error: lookupErr } = await q.limit(1);
          if (lookupErr) throw lookupErr;
          member = rows?.[0] || null;
          if (member) break;
        }
        if (!member && !lookupCode.includes('*') && lookupCode.length >= 6) {
          try {
            const vSet = new Set([lookupCode, lookupCode.toUpperCase(), lookupCode.toLowerCase()]);
            const mPref = /^(CMD-\d+-|STAFF-)([A-Za-z0-9-]+)$/i.exec(lookupCode);
            if (mPref) {
              vSet.add(`${mPref[1].toUpperCase()}${mPref[2].toLowerCase()}`);
              vSet.add(`${mPref[1].toUpperCase()}${mPref[2].toUpperCase()}`);
            }
            const prevQ = getSupabase().from('commander_members').select('id').eq('venue_id', floorVenueId);
            if (typeof prevQ?.overlaps === 'function') {
              const { data: prevRows, error: prevErr } = await prevQ.overlaps('previous_qr_codes', [...vSet]).limit(1);
              if (prevErr && String(prevErr.code || '') !== '42703') console.warn('[api/checkin/self] previous_qr_codes check warning:', prevErr.message || prevErr);
              if (prevRows?.length > 0) {
                return res.status(403).json({
                  success: false,
                  code: 'CARD_REVOKED',
                  error: 'This Card Was Replaced. Please Use Your Replacement Card Or See The Front Desk.',
                });
              }
            }
          } catch { /* non-fatal */ }
          const { data: revRows, error: revErr } = await getSupabase()
            .from('commander_members')
            .select('id, first_name, last_name')
            .eq('venue_id', floorVenueId)
            .ilike('notes', `%[REVOKED_QR:${exactPattern}]%`)
            .limit(1);
          if (revErr) console.warn('[api/checkin/self] revoked-card check warning:', revErr.message || revErr);
          if (revRows?.length > 0) {
            return res.status(403).json({
              success: false,
              code: 'CARD_REVOKED',
              error: 'This Card Was Replaced. Please Use Your Replacement Card Or See The Front Desk.',
            });
          }
        }
        if (!member) return res.status(404).json(NOT_FOUND);
      }
    } else {
      // No floor credential: only the card secret (or valid rotating CMDV2 mobile pass) is
      // a credential. A member number or a phone number is not looked up at all.
      if (!cardMatch && !isMobilePass) {
        return res.status(401).json({
          success: false,
          error: { code: 'CREDENTIAL_REQUIRED', message: 'Scan The QR Code On Your Member Card, Or Check In At The Kiosk' },
        });
      }
      const parsedMobile = isMobilePass ? parseMobilePassTokenUnverified(lookupCode) : null;
      if (isMobilePass && !parsedMobile.ok) {
        return res.status(parsedMobile.status).json({
          success: false,
          code: parsedMobile.code,
          error: parsedMobile.error,
        });
      }
      const cardVenueId = isMobilePass ? parsedMobile.venueId : cardMatch[1];
      const locked = await cardLockoutSeconds(cardVenueId);
      if (locked === null) {
        // Could not tell whether this room is being guessed at: refuse.
        return res.status(503).json({
          success: false,
          error: { code: 'CHECKIN_UNAVAILABLE', message: 'Check-In Is Temporarily Unavailable - Please See The Front Desk' },
        });
      }
      if (locked > 0) {
        res.setHeader('Retry-After', String(Math.ceil(locked)));
        return res.status(429).json({ success: false, error: 'Too Many Requests' });
      }
      if (isMobilePass) {
        const mobileLookup = await lookupVenueMemberByScan(getSupabase(), {
          venueId: cardVenueId,
          rawInput: lookupCode,
          allowPhone: false,
          detectOtherClubQr: false,
        });
        if (!mobileLookup.ok) {
          if (mobileLookup.code !== 'CARD_REVOKED') {
            await recordCardMiss(cardVenueId);
          }
          if (mobileLookup.status === 403 || mobileLookup.status === 503) {
            return res.status(mobileLookup.status).json({
              success: false,
              code: mobileLookup.code,
              error: mobileLookup.error,
            });
          }
          return res.status(404).json(NOT_FOUND);
        }
        member = mobileLookup.member;
      } else {
        const { data: byQr, error: qrErr } = await getSupabase()
          .from('commander_members')
          .select('*')
          .eq('qr_code', lookupCode)
          .eq('venue_id', cardVenueId)
          .limit(1);
        if (qrErr) throw qrErr;
        member = byQr?.[0] || null;
        if (!member) {
          const { data: byQrCi, error: qrCiErr } = await getSupabase()
            .from('commander_members')
            .select('*')
            .ilike('qr_code', escapeIlikeExact(lookupCode))
            .eq('venue_id', cardVenueId)
            .limit(1);
          if (qrCiErr) throw qrCiErr;
          member = byQrCi?.[0] || null;
        }
        if (!member) {
          try {
            const vSet = new Set([lookupCode, lookupCode.toUpperCase(), lookupCode.toLowerCase()]);
            const mPref = /^(CMD-\d+-|STAFF-)([A-Za-z0-9-]+)$/i.exec(lookupCode);
            if (mPref) {
              vSet.add(`${mPref[1].toUpperCase()}${mPref[2].toLowerCase()}`);
              vSet.add(`${mPref[1].toUpperCase()}${mPref[2].toUpperCase()}`);
            }
            const prevQ = getSupabase().from('commander_members').select('id').eq('venue_id', cardVenueId);
            if (typeof prevQ?.overlaps === 'function') {
              const { data: prevRows, error: prevErr } = await prevQ.overlaps('previous_qr_codes', [...vSet]).limit(1);
              if (prevErr && String(prevErr.code || '') !== '42703') console.warn('[api/checkin/self] previous_qr_codes check warning:', prevErr.message || prevErr);
              if (prevRows?.length > 0) {
                return res.status(403).json({
                  success: false,
                  code: 'CARD_REVOKED',
                  error: 'This Card Was Replaced. Please Use Your Replacement Card Or See The Front Desk.',
                });
              }
            }
          } catch { /* non-fatal */ }
          const { data: revRows, error: revErr } = await getSupabase()
            .from('commander_members')
            .select('id')
            .eq('venue_id', cardVenueId)
            .ilike('notes', `%[REVOKED_QR:${escapeIlikeExact(lookupCode)}]%`)
            .limit(1);
          if (revErr) console.warn('[api/checkin/self] revoked-card check warning:', revErr.message || revErr);
          if (revRows?.length > 0) {
            return res.status(403).json({
              success: false,
              code: 'CARD_REVOKED',
              error: 'This Card Was Replaced. Please Use Your Replacement Card Or See The Front Desk.',
            });
          }
          await recordCardMiss(cardVenueId);
          return res.status(404).json(NOT_FOUND);
        }
      }
    }

    // The member's own signed-in account, when one is presented and linked.
    let isOwnAccount = false;
    if (!isFloorCaller && member.user_id) {
      const auth = req.headers.authorization || req.headers.Authorization;
      if (typeof auth === 'string' && /^Bearer\s+\S/i.test(auth)) {
        const user = await getUser(req, res);
        isOwnAccount = !!(user && user.id && String(user.id) === String(member.user_id));
      }
    }
    const fullAccess = isFloorCaller || isOwnAccount;

    // Block members carrying an active Stripe dispute/refund payment hold
    if (member.payment_hold === true) {
      return res.status(403).json({
        success: false,
        code: 'PAYMENT_HOLD_ACTIVE',
        error: 'Membership Has An Active Payment Hold. Please See The Front Desk.',
      });
    }

    // Fail-closed compliance gate: banned, suspended, pending kiosk payment, note-tag & DB self-exclusion
    const elig = await checkMemberScanEligibility(getSupabase(), {
      member,
      venueId: member.venue_id,
    });
    if (!elig.ok && elig.status === 503) {
      return res.status(503).json({
        success: false,
        code: elig.code || 'EXCLUSION_CHECK_UNAVAILABLE',
        error: elig.error,
      });
    }
    const isComplianceBlocked = !elig.ok && elig.status === 403;

    // Membership status (same rules as dealer/scan.js + fail-closed self-exclusion / pending payment)
    const membershipActive =
      !isComplianceBlocked &&
      member.membership_status !== 'suspended' &&
      member.membership_status !== 'banned' &&
      member.membership_status !== 'self_excluded' &&
      member.membership_status !== 'expired' &&
      member.membership_status !== 'inactive';
    const isExpiredByDate = member.membership_expires &&
      new Date(member.membership_expires) < new Date();

    // Check venue waiver version requirement before recording check-in
    let requiredWaiverVersion = null;
    let clubBylawsText = null;
    let waiverRequired = false;
    if (member.venue_id) {
      try {
        const { data: vsRow, error: vsErr } = await getSupabase()
          .from('commander_venue_settings')
          .select('required_waiver_version, club_bylaws_text')
          .eq('venue_id', member.venue_id)
          .maybeSingle();
        if (!vsErr && vsRow) {
          requiredWaiverVersion = vsRow.required_waiver_version || null;
          clubBylawsText = vsRow.club_bylaws_text || null;
          waiverRequired = requiresWaiverResign(
            requiredWaiverVersion,
            member.signed_waiver_version || member.waiver_version || null,
          );
        }
      } catch { /* non-fatal if mock omits commander_venue_settings */ }
    }

    // Record the check-in (mirrors the staff flow in members/checkin.js),
    // deduped so the page's 30s polling doesn't inflate visit counts.
    const now = new Date().toISOString();
    const lastVisitMs = member.last_visit ? new Date(member.last_visit).getTime() : 0;
    const isRestricted =
      isComplianceBlocked ||
      waiverRequired ||
      member.membership_status === 'banned' ||
      member.membership_status === 'suspended' ||
      member.membership_status === 'self_excluded';
    if (!isRestricted && (!lastVisitMs || (Date.now() - lastVisitMs) > CHECKIN_DEDUP_MS)) {
      const recorded = await recordMemberVisit(getSupabase(), member, now, { selfCheckin: true });
      if (recorded) {
        member = recorded;
        if (member.venue_id) {
          fireServerVenuePulse(member.venue_id, ['members', 'waitlist']);
        }
        try {
          const { error: checkinLogErr } = await getSupabase().from('commander_checkins').insert({
            member_id: member.id,
            venue_id: member.venue_id,
            checked_in_at: now,
          });
          if (checkinLogErr) console.warn('[api/checkin/self] check-in log warning:', checkinLogErr.message || checkinLogErr);
        } catch (e) {
          console.warn('[App] Handled promise rejection:', e?.message || e);
        }
      }
    }

    // Already seated? Include active, paused, and meal_break sessions; return session_id
    // so client countdown ticks reliably and subtract paused time from elapsed seconds.
    const { data: existingSessions, error: sessionError } = await getSupabase()
      .from('commander_table_sessions')
      .select('id, table_number, seat_number, status, started_at, time_allocated_minutes, time_added_minutes, paused_at, total_paused_minutes')
      .eq('venue_id', member.venue_id)
      .eq('member_id', member.id)
      .in('status', ['active', 'paused', 'meal_break'])
      .limit(1);

    if (sessionError) {
      console.error('[api/checkin/self] commander_table_sessions read failed', {
        member_id: member.id, code: sessionError.code,
        message: sessionError.message, details: sessionError.details,
      });
      throw sessionError;
    }

    const seatedRow = existingSessions?.[0] || null;
    const nowMs = Date.now();
    const alreadySeated = seatedRow ? (() => {
      const totalAllocatedSeconds = ((seatedRow.time_allocated_minutes || 0) + (seatedRow.time_added_minutes || 0)) * 60;
      const pausedSeconds = (seatedRow.total_paused_minutes || 0) * 60
        + (seatedRow.paused_at ? Math.max(0, Math.floor((nowMs - new Date(seatedRow.paused_at).getTime()) / 1000)) : 0);
      const elapsedSeconds = Math.max(0, Math.floor((nowMs - new Date(seatedRow.started_at).getTime()) / 1000) - pausedSeconds);
      return {
        session_id: seatedRow.id,
        table_number: seatedRow.table_number,
        seat_number: seatedRow.seat_number,
        status: seatedRow.status || 'active',
        paused_at: seatedRow.paused_at || null,
        total_paused_minutes: seatedRow.total_paused_minutes || 0,
        time_remaining: Math.max(0, totalAllocatedSeconds - elapsedSeconds),
      };
    })() : null;

    // Venue name (public info)
    let venue = null;
    if (member.venue_id) {
      const { data: venueRow, error: venueErr } = await getSupabase()
        .from('poker_venues')
        .select('id, name')
        .eq('id', member.venue_id)
        .maybeSingle();
      if (venueErr) console.error('[api/checkin/self] venue lookup error:', venueErr.message || venueErr);
      venue = venueRow || { id: member.venue_id, name: null };
    }

    // Active games at the venue (public board info)
    let activeGames = [];
    if (member.venue_id) {
      const { data: games, error: gamesErr } = await getSupabase()
        .from('commander_games')
        .select('id, game_type, stakes, status, current_players, max_players')
        .eq('venue_id', member.venue_id)
        .in('status', ['waiting', 'running'])
        .order('created_at', { ascending: true });
      if (gamesErr) console.error('[api/checkin/self] active games lookup error:', gamesErr.message || gamesErr);
      activeGames = games || [];
    }

    // Active waitlist entries for this member (match by player_id or exact full name at this venue)
    let waitlistEntries = [];
    if (member.venue_id) {
      try {
        const { data: venueWl, error: wlQueryErr } = await getSupabase()
          .from('commander_waitlist')
          .select('id, game_type, stakes, status, player_id, player_name, checked_in_at, estimated_wait_minutes, created_at')
          .eq('venue_id', member.venue_id)
          .in('status', ['waiting', 'called'])
          .order('created_at', { ascending: true })
          .limit(300);
        if (wlQueryErr) console.error('[api/checkin/self] waitlist query error:', wlQueryErr.message || wlQueryErr);
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim().toLowerCase();
        const mine = (venueWl || []).filter(w =>
          (member.user_id && w.player_id && String(w.player_id) === String(member.user_id))
          || (fullName && (w.player_name || '').trim().toLowerCase() === fullName)
        );
        waitlistEntries = mine.map(w => {
          const linkedToAccount = !!(member.user_id && w.player_id && String(w.player_id) === String(member.user_id));
          // The entry id and its capability go only to a caller with full
          // access; an entry matched by name alone gets one only on the floor.
          const mayAct = fullAccess && (linkedToAccount || isFloorCaller);
          return {
          ...(mayAct ? { id: w.id, status_token: signWaitlistSelfToken(w.id) } : {}),
          game_type: w.game_type,
          stakes: w.stakes,
          status: w.status,
          checked_in_at: w.checked_in_at || null,
          estimated_wait_minutes: w.estimated_wait_minutes ?? null,
          };
        });
      } catch (wlErr) {
        console.warn('[api/checkin/self] waitlist lookup warning:', wlErr?.message || wlErr);
      }
    }

    // Minimal, PII-free response: first name only, no member id/number/DOB/etc.
    // Balances and visit history only with full access (see header).
    const data = {
      member: {
        first_name: member.first_name || '',
        membership_tier: member.membership_tier || 'standard',
        membership_status: member.membership_status || 'active',
        ...(fullAccess ? { total_visits: member.total_visits || 0, last_visit: member.last_visit || null } : {}),
      },
      membership_active: membershipActive && !isExpiredByDate,
      already_seated: alreadySeated,
      venue,
      active_games: activeGames,
      waitlist_entries: waitlistEntries,
      limited: !fullAccess,
      waiver_required: waiverRequired,
      required_waiver_version: requiredWaiverVersion,
      ...(waiverRequired ? {
        signed_waiver_version: member.signed_waiver_version || member.waiver_version || null,
        club_bylaws_text: clubBylawsText || '',
      } : {}),
    };
    if (fullAccess) {
      data.time_balance_minutes = member.time_balance_minutes || 0;
      data.comp_balance = Number(member.comp_balance || 0);
      try {
        if (!isRestricted && membershipActive && !isExpiredByDate && member?.id && member?.venue_id) {
          data.mobile_pass_qr = mintMobilePassToken({
            venueId: member.venue_id,
            memberId: member.id,
            cardQrCode: member.qr_code || '',
          });
        }
      } catch { /* non-fatal if signing secret unavailable in isolated test */ }
      try {
        // commander_member_play_rewards with the sister-club minimum applied (sisterClubs.js).
        const { data: rewardRow, error: rewardErr } = await readMemberPlayRewards(getSupabase(), member.venue_id, member.id);
        if (rewardErr) {
          console.warn('[api/checkin/self] play rewards lookup failed:', rewardErr.message || rewardErr);
        } else {
          const earned = Array.isArray(rewardRow) ? rewardRow[0] : rewardRow;
          if (earned && typeof earned === 'object') {
            const recentTierUp = !isRestricted
              ? await syncTierAndAlert(getSupabase(), {
                  venueId: member.venue_id,
                  memberId: member.id,
                  earned,
                })
              : null;
            data.play_rewards = {
              configured: earned.configured !== false,
              enabled: earned.enabled !== false,
              tier: earned.tier || 'Standard',
              tier_label: earned.tier_label || earned.tier || 'Standard',
              tier_perk: earned.tier_perk || '',
              tier_color: earned.tier_color || '#1054AE',
              next_tier: earned.next_tier || null,
              next_tier_label: earned.next_tier_label || null,
              points_to_next: Number(earned.points_to_next || 0),
              hours_to_next: Number(earned.hours_to_next || 0),
              program_name: earned.program_name || 'Earned Venue Rewards',
              points: Number(earned.points || 0),
              hours_played: Number(earned.hours ?? earned.hours_played ?? 0),
              reset_cadence: earned.reset_cadence || 'lifetime',
              promo_multiplier: Number(earned.promo_multiplier || 1),
              promo_multiplier_label: earned.promo_multiplier_label || '',
              ...(recentTierUp ? { recent_tier_up: recentTierUp } : {}),
            };
            // Responsible Gaming (Phase 5): no next-tier nudge, promo banner or
            // tier-up celebration for a member who may not be encouraged. Fails closed.
            const rg = await checkRgSuppression(getSupabase(), { venueId: member.venue_id, memberId: member.id, member });
            if (rg.suppressed) data.play_rewards = stripRewardsEncouragement(data.play_rewards);
          }
        }
      } catch { /* non-fatal: check-in works without rewards summary */ }
    }
    return res.status(200).json({ success: true, data });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[api/checkin/self]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
