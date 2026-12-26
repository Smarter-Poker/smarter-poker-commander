/**
 * Commander Member QR Scan API
 * POST: Look up a member by QR code, /check-in/<code> URL payload, or member_number.
 * Enforces staff auth, venue_id ownership, and refuses banned/suspended/self-excluded members cleanly.
 */
import { recordMemberVisit } from '../../../src/lib/commander/recordMemberVisit';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { hasRole, CASHIER_VIEW_ROLES, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { memberRowFor } from '../../../src/lib/commander/memberPrivacy';
import { withIdExpired, venueTodayKey } from '../../../src/lib/commander/memberIdExpiry';
import {
  parseScanPayload,
  lookupVenueMemberByScan,
  checkMemberScanEligibility,
} from '../../../src/lib/commander/memberQrLookup';
import {
  emitBlockedScanSecurityAlert,
  evaluateCardSharingAnomaly,
  evaluateScanVelocityLock,
} from '../../../src/lib/commander/blockedScanAlert';
import { isTournamentTicketToken } from '../../../src/lib/commander/tournamentTicketToken';
import { lookupTicketForDesk } from '../../../src/lib/commander/tournamentTicketPlayer';
import { buildMemberDigitalPassUrl } from '../../../src/lib/commander/memberPassToken';
import {
  evaluateAndAwardMemberMilestones,
  attributeFrontDeskWinBackReturn,
} from '../../../src/lib/commander/playerMilestones';

export { parseScanPayload };

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/scan');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _authResult = await guardStaff(req, res);
    if (!_authResult) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const { qr_code, code, venue_id, record_visit = true } = req.body || {};
    const rawScan = qr_code || code || '';
    const token = parseScanPayload(rawScan);

    if (!token) {
      return res.status(400).json({ success: false, error: 'QR Code Is Required' });
    }

    // Strict fail-closed venue ownership: staff cannot scan members of another venue
    const effectiveVenueId = venue_id ?? _authResult.venue_id;
    if (!effectiveVenueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, _authResult, { venue_id: effectiveVenueId }, 'Member')) return;

    // A tournament receipt finds its player only for a screen that asks for one
    // (the tournament desk, the cage's registration, check-in). Receipts are left
    // on tables and thrown away, so everywhere else, comps, cash and the kiosk
    // included, a receipt is never accepted in place of the player card.
    let deskTicket = null;
    if (isTournamentTicketToken(token)) {
      if (req.body?.accept_ticket !== true || req.body?.source === 'kiosk') {
        return res.status(409).json({
          success: false,
          code: 'TICKET_NOT_A_CARD',
          error: 'This Is A Tournament Receipt. Scan The Player Card Here.',
        });
      }
      deskTicket = await lookupTicketForDesk(getSupabase(), { raw: token, venueId: effectiveVenueId });
      if (!deskTicket.ok) {
        return res.status(deskTicket.status).json({ success: false, code: deskTicket.code, error: deskTicket.error });
      }
      if (!deskTicket.member) {
        return res.status(200).json({ success: true, data: { member: null, ticket: deskTicket.ticket } });
      }
    }

    // 1-3. Authoritative case-insensitive, venue-scoped lookup (qr_code -> member_number -> UUID)
    //      plus cross-club card refusal (403 CARD_OTHER_VENUE, zero PII leaked)
    const lookup = deskTicket ? { ok: true, member: deskTicket.member } : await lookupVenueMemberByScan(getSupabase(), {
      venueId: effectiveVenueId,
      rawInput: rawScan,
      allowUuid: true,
      detectOtherClubQr: true,
    });
    if (!lookup.ok) {
      if (lookup.code === 'CARD_REVOKED' || lookup.code === 'CARD_REPLACED') {
        await emitBlockedScanSecurityAlert(getSupabase(), {
          venueId: effectiveVenueId,
          code: lookup.code,
          tableNumber: req.body?.table_number ?? null,
          doorLabel: req.body?.source === 'kiosk' ? 'Player Kiosk' : 'Front Desk Scanner',
        });
      }
      return res.status(lookup.status).json({
        success: false,
        ...(lookup.code ? { code: lookup.code } : {}),
        error: lookup.error,
      });
    }
    const member = lookup.member;
    const overrideGranted = Boolean(
      req.headers?.['x-staff-override']
      || req.body?.manager_override === true
    );
    const doorLabel = req.body?.source === 'kiosk' ? 'Player Kiosk' : 'Front Desk Scanner';
    const stationId = String(req.body?.station_id || req.headers?.['x-station-id'] || doorLabel).trim();

    // 3b. Velocity Anomaly Auto-Lock check (unlocks cleanly with manager override)
    const velocityVerdict = await evaluateScanVelocityLock(getSupabase(), {
      venueId: effectiveVenueId,
      memberId: member.id,
      memberName: [member.first_name, member.last_name].filter(Boolean).join(' ').trim(),
      stationId,
      doorLabel,
      overrideGranted,
    });
    if (velocityVerdict.locked) {
      return res.status(423).json({
        success: false,
        code: velocityVerdict.code,
        requires_manager_override: true,
        retry_after_seconds: velocityVerdict.retryAfterSeconds,
        error: 'Scan Velocity Anomaly Auto-Lock Active — Manager Badge Or PIN Override Required',
      });
    }

    // 4-5. Fail-closed compliance gate: banned, suspended, note-tag & DB self-exclusion
    const elig = await checkMemberScanEligibility(getSupabase(), {
      member,
      venueId: effectiveVenueId,
    });
    if (!elig.ok) {
      if (elig.code === 'MEMBER_BANNED' || elig.code === 'SELF_EXCLUDED') {
        const displayName = [member.first_name, member.last_name].filter(Boolean).join(' ').trim();
        await emitBlockedScanSecurityAlert(getSupabase(), {
          venueId: effectiveVenueId,
          code: elig.code,
          memberName: displayName,
          memberId: member.id,
          tableNumber: req.body?.table_number ?? null,
          doorLabel: req.body?.source === 'kiosk' ? 'Player Kiosk' : 'Front Desk Scanner',
        });
      }
      return res.status(elig.status).json({
        success: false,
        code: elig.code,
        error: elig.error,
        ...(elig.status === 403 ? {
          data: {
            member: memberRowFor(_authResult, member),
            ...(elig.exclusion ? { exclusion: elig.exclusion } : {}),
          },
        } : {}),
      });
    }

    const nowIso = new Date().toISOString();
    let visitedMember = member;
    let milestonesAwarded = [];
    let winbackRedeemed = null;
    let latestCompBalance = member.comp_balance;

    if (record_visit !== false) {
      visitedMember = await recordMemberVisit(getSupabase(), member, nowIso);
      // Rewards depend on the committed visit count.
      try {
        const [milestoneRes, winbackRes] = await Promise.all([
          evaluateAndAwardMemberMilestones(getSupabase(), {
            venueId: effectiveVenueId,
            member: visitedMember,
            now: new Date(nowIso),
            processedBy: _authResult?.id || null,
          }),
          attributeFrontDeskWinBackReturn(getSupabase(), {
            venueId: effectiveVenueId,
            member: visitedMember,
            now: new Date(nowIso),
            source: 'front_desk_scan',
          }),
        ]);
        if (Array.isArray(milestoneRes?.awarded)) {
          milestonesAwarded = milestoneRes.awarded;
          const lastWithBal = [...milestonesAwarded].reverse().find((a) => a.new_comp_balance !== undefined);
          if (lastWithBal) latestCompBalance = lastWithBal.new_comp_balance;
        }
        if (winbackRes?.redeemed_offer) winbackRedeemed = winbackRes.redeemed_offer;
      } catch (rewardErr) {
        console.warn('[members/scan] milestone/winback evaluation warning:', rewardErr?.message || rewardErr);
      }
    }

    // Best-effort active seat lookup (venue-scoped, works for all staff roles including security on floor-calls)
    let activeTableNumber = null;
    let activeSeatNumber = null;
    let activeSeatStatus = null;
    try {
      const { data: activeSess, error: activeSessErr } = await getSupabase()
        .from('commander_table_sessions')
        .select('table_number, seat_number, status')
        .eq('venue_id', effectiveVenueId)
        .eq('member_id', member.id)
        .in('status', ['active', 'paused', 'meal_break'])
        .order('started_at', { ascending: false })
        .limit(1);
      if (activeSessErr) console.warn('[members/scan] active seat lookup warning:', activeSessErr.message || activeSessErr);
      if (activeSess?.[0]?.table_number != null) {
        activeTableNumber = activeSess[0].table_number;
        activeSeatNumber = activeSess[0].seat_number ?? null;
        activeSeatStatus = activeSess[0].status || 'active';
      }
    } catch { /* non-fatal */ }

    let anomalyWarning = null;
    try {
      const hasStationHint = Boolean(
        req.body?.station_id || req.body?.door_label || req.body?.source || req.body?.table_number != null
      );
      if (hasStationHint) {
        anomalyWarning = await evaluateCardSharingAnomaly(getSupabase(), {
          venueId: effectiveVenueId,
          member,
          stationId: req.body?.station_id || '',
          doorLabel: req.body?.door_label || (req.body?.source === 'kiosk' ? 'Player Kiosk' : ''),
          source: req.body?.source || '',
          tableNumber: req.body?.table_number ?? null,
          activeTableNumber,
          activeSeatState: activeSeatStatus || 'active',
        });
      }
    } catch { /* non-fatal */ }

    const maySeeDeskScanExtras = hasRole(_authResult, CASHIER_VIEW_ROLES) || hasRole(_authResult, MANAGER_ROLES);

    let digitalPassUrl = null;
    if (maySeeDeskScanExtras) {
      try {
        digitalPassUrl = buildMemberDigitalPassUrl(member) || null;
      } catch {
        digitalPassUrl = null;
      }
    }

    // Non-fatal rolling 24h Title 31 / MTL pre-transaction early warning for Cage/Desk scans ONLY
    let title31Rolling24h = null;
    if (maySeeDeskScanExtras) {
      try {
        const fullName = [member.first_name, member.last_name].filter(Boolean).join(' ').trim();
        if (fullName) {
          const escapedFullName = fullName.replace(/[\\%_]/g, '\\$&');
          const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
          const { data: txRows, error: txErr } = await getSupabase()
            .from('commander_cash_transactions')
            .select('type, amount, voided_at, player_name, payment_method, notes')
            .eq('venue_id', effectiveVenueId)
            .ilike('player_name', escapedFullName)
            .is('voided_at', null)
            .gte('created_at', since24h)
            .limit(500);
          if (txErr) {
            console.warn('[members/scan] title31 24h lookup warning:', txErr.message || txErr);
          } else if (Array.isArray(txRows) && txRows.length > 0) {
            const CASH_IN_TYPES = new Set(['buy_in', 'buyin', 'add_on', 'addon', 'time_purchase', 'membership']);
            const CASH_OUT_TYPES = new Set(['cash_out', 'cashout', 'payout']);
            let totalIn = 0;
            let totalOut = 0;
            for (const tx of txRows) {
              const pm = String(tx?.payment_method || 'cash').toLowerCase();
              if (pm !== 'cash') continue;
              const notesUpper = String(tx?.notes || '').toUpperCase();
              if (notesUpper.includes('[CHIP FILL]') || notesUpper.includes('[TABLE CREDIT]')) continue;
              const amt = Math.abs(Number(tx?.amount || 0));
              if (!Number.isFinite(amt) || amt <= 0) continue;
              const t = String(tx?.type || '').toLowerCase();
              if (CASH_OUT_TYPES.has(t)) {
                totalOut += amt;
              } else if (CASH_IN_TYPES.has(t)) {
                totalIn += amt;
              }
            }
            const maxSide = Math.max(totalIn, totalOut);
            if (maxSide >= 2000) {
              title31Rolling24h = {
                total_in: Math.round(totalIn * 100) / 100,
                total_out: Math.round(totalOut * 100) / 100,
                max_side: Math.round(maxSide * 100) / 100,
                approaching_mtl: maxSide >= 2000,
                approaching_ctr: maxSide >= 8500,
              };
            }
          }
        }
      } catch { /* non-fatal */ }
    }

    // id_expired by the venue's calendar day (memberIdExpiry.js) so the cage
    // and the door can warn before taking money from an expired ID.
    const scannedPayload = withIdExpired(memberRowFor(_authResult, record_visit !== false
      ? { ...visitedMember, comp_balance: latestCompBalance }
      : member), await venueTodayKey(getSupabase(), effectiveVenueId));
    if (scannedPayload) {
      if (!scannedPayload.effective_photo_url) {
        scannedPayload.effective_photo_url = member.photo_url || member.avatar_url || null;
      }
      if (activeTableNumber != null) {
        scannedPayload.active_table_number = activeTableNumber;
        scannedPayload.active_seat_number = activeSeatNumber;
      }
      if (digitalPassUrl) {
        scannedPayload.digital_pass_url = digitalPassUrl;
      }
      if (anomalyWarning) {
        scannedPayload.anomaly_warning = anomalyWarning;
      }
      if (title31Rolling24h) {
        scannedPayload.title31_rolling_24h = title31Rolling24h;
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        member: scannedPayload,
        ...(deskTicket ? { ticket: deskTicket.ticket } : {}),
        active_table_number: activeTableNumber,
        active_seat_number: activeSeatNumber,
        ...(digitalPassUrl ? { digital_pass_url: digitalPassUrl } : {}),
        ...(anomalyWarning ? { anomaly_warning: anomalyWarning } : {}),
        ...(title31Rolling24h ? { title31_rolling_24h: title31Rolling24h } : {}),
        milestones_awarded: milestonesAwarded,
        winback_redeemed: winbackRedeemed,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[pages/api/commander/members/scan.js]', err);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
