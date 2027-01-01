/**
 * Tournament Entries API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 3
 * GET /api/commander/tournaments/[id]/entries - List entries
 * POST /api/commander/tournaments/[id]/entries - Register player
 * DELETE /api/commander/tournaments/[id]/entries - Unregister player
 */
import { isInProgress, registrationRefusal } from '../../../../src/lib/commander/registrationWindow';
import { evaluateLateRegWindow } from '../../../../src/lib/commander/tournamentLateRegGuard';
import { displayPlayLevelNumber } from '../../../../src/lib/parseBlindStructure';
import { createClient } from '../../../../src/lib/supabaseServerClient';
// 2026-07-25 audit fix: POST and DELETE support both staff sessions (PIN & owner)
// and authenticated players (self-registration / self-unregister); GET redacts PII
// for non-staff callers and enforces denyCrossVenue for staff callers.
import { verifyStaffSession, getUser, guardCageSecondFactor } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { claimOpenSeat } from '../../../../src/lib/commander/tournamentSeating';
import { alternatesWaiting, joinAlternatesIfFloorFull, readAlternates } from '../../../../src/lib/commander/alternateQueue';
import { seatConflictResponse, isUniqueViolation, conflictError } from '../../../../src/lib/commander/dbErrors';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { businessDayStartISO } from '../../../../src/lib/commander/businessDate';
import { isPublicTournamentRow, isClubJaqkSampleVenueId } from '../../../../src/lib/commander/publicVisibility';
import { fetchVenueBusinessContext } from '../../../../src/lib/commander/venueTimeZone';
import { checkPlayerSelfExclusion, EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../../src/lib/commander/selfExclusionGuard';
import { isPreStart, readEntryRefund, sumRows, voidCageRows, UNREGISTER_REFUND_REASON } from '../../../../src/lib/commander/tournamentRefunds';
import { transactionDayIsClosed } from '../../../../src/lib/commander/closedDayGuard';
import { logAction } from '../../../../src/lib/commander/audit';
import { resolveAuditActor } from '../../../../src/lib/commander/auditActor';
import { releaseVoucher } from '../../../../src/lib/commander/crossVenueVouchers';
import { notifySeatTables } from '../../../../src/lib/commander/seatTableSync';
import { broadcastTableSync } from '../../../../src/lib/commander/tableTabletAuth';
import { resolveApprovingStaff, refuseWithoutDualCustody } from '../../../../src/lib/commander/dualCustody';
import { LIVE_ENTRY_STATUSES } from '../../../../src/lib/commander/tournamentEntryStatus';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { resolveMemberTournamentDiscount } from '../../../../src/lib/commander/tournamentDiscount';
import { denyUnlessRole, hasRole, CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import { isEntrantRedacted } from '../../../../src/lib/commander/tournamentMediaFeed';
import { publicAlias } from '../../../../src/lib/commander/publicAlias';
import { readAllPages, sortRows } from '../../../../src/lib/commander/pagedRead';
import { isLiveEntryIdentityConflict } from '../../../../src/lib/commander/liveEntryIdentity';
import { awardTournamentEntryComp, voidTournamentEntryComp } from '../../../../src/lib/commander/compRateEarning';


// 2026-12-10 route audit (CMD-B). Staff who cancel a registration before the
// start also void the player's buy-in in the cage ledger (the refund below).
// That answered any staff session, a dealer's or brush's included, and any
// signed-in account linked to a staff row of any role, so a buy-in of any
// size could be voided with no cage or floor role involved. Registration is
// run from the Tournament Director pages and the cage, so those are the
// roles that may cancel somebody else's entry.
const UNREGISTER_ROLES = CASHIER_VIEW_ROLES;
const ENTRY_REGISTER_ROLES = [...CASHIER_VIEW_ROLES, 'td'];

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]/entries');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: any active staff session for THIS venue (guardStaff + denyCrossVenue).
// NOT role-gated. This header used to claim "requires manager or owner
// role"; neither guardStaff nor guardWriteStaff performs any role check,
// so every role in commander_staff - including dealer and brush - passes.
// Stated accurately rather than aspirationally: a comment that overstates
// the guard is worse than none, because the next reader trusts it.
// Whether the cash-taking routes SHOULD be manager-only is a product
// decision, not a bug fix - see .agent/audits/.
export default async function handler(req, res) {
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    res.setHeader('Cache-Control', 'private, no-store');

    const { id: tournamentId } = req.query;

    if (!tournamentId) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' } });
    }

    if (req.method === 'GET') {
      return listEntries(req, res, tournamentId);
    }

    if (req.method === 'POST') {
      // 2026-07-25 audit fix: staff session OR authenticated user (self-registration only).
      // Identity is derived from the verified session, never from the request body.
      const sessionResult = await verifyStaffSession(req);
      if (!sessionResult.error && sessionResult.staff) {
        if (denyUnlessRole(res, sessionResult.staff, ENTRY_REGISTER_ROLES, 'Registering Tournament Players')) return;
        return registerPlayer(req, res, tournamentId, { staff: sessionResult.staff });
      }
      const user = await getUser(req, res);
      if (!user) {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
        });
      }
      const requestedPlayerId = req.body?.player_id;
      if (requestedPlayerId && String(requestedPlayerId) !== String(user.id)) {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Only Staff Can Register Other Players' }
        });
      }
      return registerPlayer(req, res, tournamentId, { user });
    }

    if (req.method === 'DELETE') {
      // Support BOTH signed staff sessions (PIN terminal & owner login) AND
      // authenticated players self-unregistering their own entry.
      const sessionResult = await verifyStaffSession(req);
      if (!sessionResult.error && sessionResult.staff) {
        return unregisterPlayer(req, res, tournamentId, { staff: sessionResult.staff });
      }
      const user = await getUser(req, res);
      if (!user) {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
        });
      }
      return unregisterPlayer(req, res, tournamentId, { user });
    }

    res.setHeader('Allow', ['GET', 'POST', 'DELETE']);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function listEntries(req, res, tournamentId) {
  try {
    const { status, check_my_entry } = req.query;

    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('id, venue_id, broadcast_to_smarter, settings, poker_venues (id, is_active, is_suppressed, canonical_venue_id)')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    // Fail-closed venue check for staff callers: Venue A staff cannot read Venue B's entries.
    const staffResult = await verifyStaffSession(req);
    const isStaff = !staffResult.error && Boolean(staffResult.staff);
    if (isStaff) {
      if (denyCrossVenue(res, staffResult.staff, tournament)) return;
    } else if (!(isClubJaqkSampleVenueId(tournament.venue_id) ? isPublicTournamentRow(tournament, { allowClubJaqkSampleVenue: true }) : isPublicTournamentRow(tournament))) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    const { rows: rawEntries } = await readAllPages(
      () => {
        let query = getSupabase()
          .from('commander_tournament_entries')
          .select(`
            *,
            profiles (id, display_name, avatar_url)
          `).neq('commander_unlisted', true)
          .eq('tournament_id', tournamentId);
        // 2026-08-20 fix: callers pass ?status=all to mean "no status filter"
        if (status && status !== 'all') {
          query = query.eq('status', status);
        }
        return query;
      },
      { maxRows: 50000 }
    );

    let entries = sortRows(rawEntries, [['registered_at', 'asc']]);
    if (!isStaff) {
      // Public/unauthenticated allowlist: strip player_phone, player_id,
      // cashier_staff_id, payment_method, total_invested, notes, metadata.
      entries = entries.map(e => {
        const prof = e.profiles || {};
        const alias = publicAlias(e.player_name || prof.display_name);
        const anonymous = isEntrantRedacted(e);
        const publicName = anonymous ? 'Anonymous Player' : alias;
        return {
          id: e.id,
          tournament_id: e.tournament_id,
          alias: publicName,
          player_name: publicName,
          avatar_url: anonymous ? null : prof.avatar_url || null,
          status: e.status,
          table_number: e.table_number ?? null,
          seat_number: e.seat_number ?? null,
          current_chips: e.current_chips ?? 0,
          rebuy_count: e.rebuy_count ?? 0,
          addon_taken: Boolean(e.addon_taken),
          finish_position: e.finish_position ?? null,
          payout_amount: e.payout_amount ?? null,
        };
      });
    }

    const payload = { entries };

    // 2026-07-25 audit fix: ?check_my_entry=true returns the authenticated user's own entry
    if (check_my_entry === 'true') {
      payload.my_entry = null;
      const user = await getUser(req, res);
      if (user) {
        const { data: myEntry, error: myEntryErr } = await getSupabase()
          .from('commander_tournament_entries')
          .select('*').neq('commander_unlisted', true)
          .eq('tournament_id', tournamentId)
          .eq('player_id', user.id)
          .neq('status', 'cancelled')
          .order('registered_at', { ascending: false, nullsFirst: false })
          .limit(1)
          .maybeSingle();
        if (myEntryErr) {
          console.error('[entries.js] my_entry lookup error:', myEntryErr.message || myEntryErr);
        }
        payload.my_entry = myEntry || null;
      }
    }

    const responseBody = { success: true, data: payload };
    return res.status(200).json(responseBody);
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('List entries error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function registerPlayer(req, res, tournamentId, auth = {}) {
  try {
    // 2026-07-25 audit fix: identity comes from the handler-verified session
    // (staff session or Bearer user), never re-derived from the request body.
    const userId = auth.user?.id || null;
    const isStaffCaller = Boolean(auth.staff);

    const {
      player_id,
      player_name,
      player_phone,
      registration_method = 'app',
      table_number,
      seat_number
    } = req.body || {};

    // Get tournament details
    const { data: tournament, error: tournamentError } = await getSupabase()
      .from('commander_tournaments')
      .select('*, poker_venues (id, is_active, is_suppressed, canonical_venue_id)')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tournamentError || !tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    // Venue scope, STAFF CALLERS ONLY. This route also serves player
    // self-registration (auth.user with no staff row), and a player has no
    // venue to compare - their eligibility is decided by the checks below,
    // not by which room they are standing in. A STAFF session, though, must
    // not reach another room's event. See src/lib/commander/venueScope.js.
    if (auth.staff) {
      if (denyCrossVenue(res, auth.staff, tournament)) return;
    } else if (!(isClubJaqkSampleVenueId(tournament.venue_id) ? isPublicTournamentRow(tournament, { allowClubJaqkSampleVenue: true }) : isPublicTournamentRow(tournament))) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    const isManagerOverride = Boolean(
      isStaffCaller &&
      hasRole(auth.staff, ['owner', 'manager', 'admin', 'gm', 'td']) &&
      req.body?.manager_override === true
    );
    const lateRegCheck = evaluateLateRegWindow({
      currentLevel: displayPlayLevelNumber(tournament.blind_structure, tournament.current_level),
      lateRegEndLevel: tournament.late_registration_levels,
      status: tournament.status,
      secondsRemainingInLevel:
        tournament.clock_state?.remaining_seconds ??
        tournament.settings?.clock_state?.remaining_seconds ??
        null,
    });
    if (lateRegCheck.is_locked && !isManagerOverride) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'LATE_REG_CLOSED',
          message: 'Late Registration Is Locked For This Tournament',
          reason: lateRegCheck.reason,
        },
      });
    }

    const refusal = registrationRefusal(tournament);
    if (refusal && !isManagerOverride) return res.status(400).json({ success: false, error: refusal });
    const isInProgressStatus = isInProgress(tournament);

    // Check physical capacity (only count people taking up a chair).
    // 2026-08-20: a full field no longer hard-rejects. The player joins the
    // alternates list instead (matching the staff register route). Pass
    // as_alternate: false to keep the old hard-reject behavior.
    let registerAsAlternate = false;
    if (tournament.max_entries) {
      const { count, error: countErr } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id', { count: 'exact', head: true })
        .eq('tournament_id', tournamentId)
        // Field size against max_entries, same rule as register.js: a 'bagged'
        // player still holds an entry in the event and must count.
        .in('status', LIVE_ENTRY_STATUSES);

      if (countErr) {
        console.error('[entries.js] Capacity count error:', countErr.message || countErr);
        return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
      }

      if (count >= tournament.max_entries) {
        if (req.body?.as_alternate === false) {
          return res.status(400).json({ success: false, error: { code: 'TOURNAMENT_FULL', message: 'Tournament Is Full' } });
        }
        registerAsAlternate = true;
      }
    }
    // Anyone already waiting is ahead of a new buy-in, even if a chair just opened.
    if (!registerAsAlternate && (await readAlternates(getSupabase(), tournamentId)).length > 0) {
      if (req.body?.as_alternate === false) {
        return res.status(400).json({ success: false, error: { code: 'TOURNAMENT_FULL', message: 'Alternates Are Waiting For Seats' } });
      }
      registerAsAlternate = true;
    }

    // 2026-07-25 audit fix: staff callers may register anyone; Bearer users only themselves
    const effectivePlayerId = player_id || userId;
    if (!isStaffCaller && effectivePlayerId !== userId) {
      return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Only Staff Can Register Other Players' } });
    }

    // 2026-08-20 responsible-gaming parity: the staff register route checked
    // self-exclusions and daily spending limits, but this self-registration
    // path did not, so a self-excluded player could register from the hub.
    // 2026-12-12 (R6-2): use checkPlayerSelfExclusion (avoiding broken PostgREST
    // `.gt.now()` syntax) and fail closed (503) if either exclusion or spending
    // limit verification is unavailable.
    const requestedMemberId = isStaffCaller ? (req.body?.member_id || null) : null;
    if (effectivePlayerId || requestedMemberId || player_phone) {
      const [exclusionVerdict, limitsResult] = await Promise.all([
        checkPlayerSelfExclusion(getSupabase(), {
          venueId: tournament.venue_id,
          playerId: effectivePlayerId || null,
          memberId: requestedMemberId,
          playerPhone: player_phone || null,
        }),
        effectivePlayerId
          ? getSupabase()
              .from('commander_spending_limits')
              .select('daily_limit')
              .eq('player_id', effectivePlayerId)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null })
      ]);
      if (exclusionVerdict.excluded) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'SELF_EXCLUDED',
            message: 'You Have An Active Self-Exclusion And Cannot Register At This Time.',
            exclusion_type: exclusionVerdict.exclusion_type,
            expires_at: exclusionVerdict.expires_at
          }
        });
      }
      if (exclusionVerdict.unavailable || limitsResult?.error) {
        console.error('[entries.js] responsible gaming check unavailable', {
          tournamentId,
          player_id: effectivePlayerId,
          exclusionUnavailable: Boolean(exclusionVerdict.unavailable),
          limitsError: limitsResult?.error?.message || null,
        });
        return res.status(503).json({
          success: false,
          error: {
            code: 'EXCLUSION_CHECK_UNAVAILABLE',
            message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
          }
        });
      }
      const dailyLimit = limitsResult?.data?.daily_limit;
      if (dailyLimit && effectivePlayerId) {
        // Responsible gaming: "today" is the venue's business day honoring
        // both the venue's timezone and configured rollover hour.
        const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), tournament.venue_id);
        const today = businessDayStartISO(new Date(), timeZone, rolloverHour);
        const { data: todayEntries, error: todayEntriesErr } = await getSupabase()
          .from('commander_tournament_entries')
          .select('total_invested')
          .eq('player_id', effectivePlayerId)
          .gte('registered_at', today)
          .neq('status', 'cancelled');
        if (todayEntriesErr) {
          console.error('[entries.js] Daily spend lookup error:', todayEntriesErr.message || todayEntriesErr);
          return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
        }
        const todaySpend = (todayEntries || []).reduce((sum, e) => sum + (e.total_invested || 0), 0);
        const newCharge = (tournament.buyin_amount || 0) + (tournament.buyin_fee || 0);
        if (todaySpend + newCharge > dailyLimit) {
          return res.status(403).json({
            success: false,
            error: {
              code: 'LIMIT_EXCEEDED',
              message: `Registration Would Exceed Your Daily Limit Of $${dailyLimit}`,
              current_spend: todaySpend,
              limit: dailyLimit
            }
          });
        }
      }
    }

    // Check for existing registration
    if (effectivePlayerId) {
      const { data: existing, error: existingErr } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id, status')
        .eq('tournament_id', tournamentId)
        .eq('player_id', effectivePlayerId)
        .not('status', 'in', '("eliminated","cancelled")')
        .maybeSingle();

      if (existingErr) {
        console.error('[entries.js] Existing registration check error:', existingErr.message || existingErr);
        return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
      }

      if (existing) {
        return res.status(400).json({ success: false, error: { code: 'ALREADY_REGISTERED', message: 'Player Is Already Registered' } });
      }
    }

    // 2026-08-20: seat parameters are honored only for staff callers. A
    // self-registering player could previously assign themselves any seat.
    const buyinTotal = Math.max(0, (Number(tournament.buyin_amount) || 0) + (Number(tournament.buyin_fee) || 0));
    const rawReceiptTxId = isStaffCaller
      ? String(req.body?.cash_transaction_id || req.body?.payment_transaction_id || '').trim()
      : '';
    let verifiedCashTx = null;
    if (buyinTotal > 0 && rawReceiptTxId) {
      const { data: txRow, error: txErr } = await getSupabase()
        .from('commander_cash_transactions')
        .select('id, amount, payment_method, processed_by, voided_at')
        .eq('id', rawReceiptTxId)
        .eq('venue_id', tournament.venue_id)
        .eq('tournament_id', tournamentId)
        .maybeSingle();
      if (txErr) {
        console.error('[entries.js] Payment receipt verification failed:', txErr.message || txErr);
        return res.status(503).json({
          success: false,
          error: { code: 'PAYMENT_CHECK_UNAVAILABLE', message: 'Could Not Verify Cashier Payment Receipt' }
        });
      }
      if (!txRow || txRow.voided_at || !(Number(txRow.amount) > 0)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_PAYMENT_RECEIPT', message: 'Valid Non-Voided Cashier Payment Receipt Required' }
        });
      }
      verifiedCashTx = txRow;
    }

    const isDirectCageOrExecutiveStaff = Boolean(
      isStaffCaller && hasRole(auth.staff, ['owner', 'manager', 'admin', 'gm', 'cashier'])
    );
    const isUnpaidEntry = buyinTotal > 0 && !verifiedCashTx && !isDirectCageOrExecutiveStaff;
    const assignedTable = isStaffCaller && !isUnpaidEntry ? table_number : null;
    const assignedSeat = isStaffCaller && !isUnpaidEntry ? seat_number : null;

    // 'active' means a dealer checked the player, so nobody starts there. A chair
    // makes them 'seated'. Any entry with buy-in + fee > 0 and no verified cage
    // payment receipt stays 'registered' (unpaid) with no chair and no chips
    // until paid at the cage (isUnpaidSelfRegistration), and never mints comps.
    const initialStatus = registerAsAlternate
      ? 'alternate'
      : (isInProgressStatus && assignedTable && assignedSeat ? 'seated' : 'registered');
    const unpaidLateSignUp = isUnpaidEntry && isInProgressStatus;

    // Phase 6: Apply active paid-plan tournament house-fee discount (NEVER reduces buyin_amount / prize pool).
    // Security: only staff callers may supply an explicit member_id; self-registering players always resolve via their own playerId.
    const feeDiscount = await resolveMemberTournamentDiscount(getSupabase(), {
      venueId: tournament.venue_id,
      playerId: effectivePlayerId,
      memberId: isStaffCaller ? (req.body?.member_id || null) : null,
      buyinFee: tournament.buyin_fee,
    });

    const nowIso = new Date().toISOString();
    const entryMetadata = isUnpaidEntry
      ? {
          self_registered_at: nowIso,
          payment_status: 'unpaid',
          cage_payment_pending: true,
          ...(isStaffCaller && auth.staff?.id ? { pre_registered_by_staff_id: auth.staff.id } : {}),
        }
      : (!isStaffCaller ? { self_registered_at: nowIso } : undefined);

    const { data: entry, error } = await getSupabase()
      .from('commander_tournament_entries')
      .insert({
        tournament_id: tournamentId,
        player_id: effectivePlayerId,
        player_name: player_name || null,
        player_phone: player_phone || null,
        registration_method,
        table_number: assignedTable,
        seat_number: assignedSeat,
        status: initialStatus,
        current_chips: registerAsAlternate || unpaidLateSignUp || isUnpaidEntry ? 0 : tournament.starting_chips,
        ...(verifiedCashTx ? {
          payment_method: verifiedCashTx.payment_method || null,
          cashier_staff_id: verifiedCashTx.processed_by || null,
        } : {}),
        ...(feeDiscount.applied_tournament_discount_pct > 0 ? {
          applied_tournament_discount_pct: feeDiscount.applied_tournament_discount_pct,
          applied_tournament_discount_amount: feeDiscount.applied_tournament_discount_amount,
        } : {}),
        ...(entryMetadata ? { metadata: entryMetadata } : {}),
      })
      .select(`
        *,
        profiles (id, display_name, avatar_url)
      `)
      .maybeSingle();

    // A staff caller can name table_number / seat_number on this insert. With
    // uq_commander_entries_live_seat in place that chair may already be held,
    // and the insert is now rejected with 23505 instead of double-booking it.
    if (error) {
      // Another request registered this player between the check above and
      // this insert; the database kept one live entry.
      if (isLiveEntryIdentityConflict(error)) {
        return res.status(400).json({ success: false, error: { code: 'ALREADY_REGISTERED', message: 'Player Is Already Registered' } });
      }
      if (seatConflictResponse(res, error, {
        tableNumber: assignedTable,
        seatNumber: assignedSeat,
        playerName: player_name,
        action: 'Registration'
      })) return;
      throw error;
    }

    // 2026-08-20: seat for a late registrant the staff entered. When the
    // tournament is running and no seat was given, take an open seat on the
    // least-occupied table (matching the staff register route).
    let seatAssignment = null;
    if (isStaffCaller && !isUnpaidEntry && !registerAsAlternate && isInProgressStatus && entry && !entry.table_number) {
      try {
        // Atomic claim so two entries are never handed the same seat.
        const seat = await claimOpenSeat(getSupabase(), tournamentId, entry.id, 'registered');
        if (seat) {
          seatAssignment = seat;
          const { data: seatedEntry, error: seatedEntryErr } = await getSupabase()
            .from('commander_tournament_entries')
            .select()
            .eq('id', entry.id)
            .maybeSingle();
          if (seatedEntryErr) {
            console.error('[entries.js] Seated entry lookup error:', seatedEntryErr.message || seatedEntryErr);
          } else if (seatedEntry) {
            entry.status = seatedEntry.status;
            entry.table_number = seatedEntry.table_number;
            entry.seat_number = seatedEntry.seat_number;
          }
        } else if (await joinAlternatesIfFloorFull(getSupabase(), tournament, entry)) {
          registerAsAlternate = true;
          entry.status = 'alternate';
        }
      } catch (seatErr) {
        console.warn('[entries.js] Auto-seat failed (entry stays registered):', seatErr.message);
      }
    }

    // --- Tournament Comp Rate Award (Staff-Confirmed Or Paid Entries Only; Member-Scoped For Self-Reg) ---
    // Non-staff callers can never steer comps to an arbitrary member_id, and unpaid
    // self-service app registrations do not mint comp dollars before payment/confirmation.
    // Note: Do NOT inspect entry.total_invested here -- Postgres trigger
    // entry_investment_trigger unconditionally populates total_invested on insert.
    let compAwarded = 0;
    const entryPaidOrConfirmed = !isUnpaidEntry && (
      buyinTotal <= 0
        ? isStaffCaller
        : Boolean(verifiedCashTx || isDirectCageOrExecutiveStaff || entry?.payment_method || entry?.cashier_staff_id)
    );
    if (entry?.id && entryPaidOrConfirmed) {
      try {
        const compRes = await awardTournamentEntryComp(getSupabase(), {
          tournament,
          entry,
          memberId: isStaffCaller ? (req.body?.member_id || null) : null,
          playerId: effectivePlayerId,
          processedBy: auth.staff?.id || null,
          authorizedBy: auth.staff?.display_name || 'Auto-Comp',
          scopeByMember: !isStaffCaller,
        });
        if (compRes && compRes.awarded > 0) compAwarded = compRes.awarded;
      } catch (compErr) {
        console.warn('[entries.js] Tournament comp award skipped:', compErr?.message || compErr);
      }
    }

    notifySeatTables({
      venueId: tournament.venue_id,
      tournamentId,
      tables: [entry?.table_number],
      reason: 'entry_registered',
    });

    return res.status(201).json({
      success: true,
      data: {
        entry,
        is_alternate: registerAsAlternate || undefined,
        seat_assignment: seatAssignment || undefined,
        comp_awarded: compAwarded > 0 ? compAwarded : undefined,
        message: registerAsAlternate
          ? 'Field Is Full. You Are On The Alternates List And Will Be Seated As Seats Open.'
          : seatAssignment
            ? `Registered And Seated At Table ${seatAssignment.table_number}, Seat ${seatAssignment.seat_number}.`
            : unpaidLateSignUp
              ? 'Registered. Pay At The Cage To Get Your Seat.'
              : 'Registered.'
      }
    });
  } catch (error) {
    console.warn('Register player error:', error);
    if (isUniqueViolation(error)) {
      return res.status(409).json({ success: false, error: conflictError(error, { action: 'Registration' }) });
    }
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

// Entries a cancellation may end: still in the event, or waiting for a seat.
// A busted, paid or winning entry is a result, not a registration.
const CANCELLABLE_ENTRY_STATUSES = [...LIVE_ENTRY_STATUSES, 'alternate'];

/**
 * Cancel one registration. The only unregister: DELETE here, and the staff
 * DELETE in register.js, which names the player instead of the entry.
 *
 * Before the start a staff cancellation hands the buy-in back. Order matters
 * (2026-12-18): the cage rows are voided FIRST and the entry is cancelled
 * LAST, and every step can be repeated, so a request that stops half way is
 * finished by pressing the button again. It used to cancel first and only log
 * a failed void: the money stayed in the drawer totals, and a retry found the
 * entry already cancelled and refunded nothing.
 *
 * `keep_buy_in: true` cancels without touching the cage (money from a closed
 * day, or a buy-in recorded without its entry); the answer says so.
 */
export async function unregisterPlayer(req, res, tournamentId, auth = {}) {
  try {
    const entry_id = req.body?.entry_id || req.query?.entry_id;
    const keepBuyIn = req.body?.keep_buy_in === true;
    const staffReason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 120) : '';

    if (!entry_id) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Entry ID Required' } });
    }

    // Get entry
    const { data: entry, error: entryError } = await getSupabase()
      .from('commander_tournament_entries')
      .select('*, commander_tournaments(venue_id, status)')
      .eq('id', entry_id)
      .eq('tournament_id', tournamentId)
      .maybeSingle();

    if (entryError || !entry) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Entry Not Found' } });
    }

    const tournament = entry.commander_tournaments;
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    let isAuthorizedStaff = false;
    let linkedStaff = null;
    if (auth.staff) {
      // PIN terminal or owner staff session: fail-closed venue scope
      if (denyCrossVenue(res, auth.staff, tournament)) return;
      if (denyUnlessRole(res, auth.staff, UNREGISTER_ROLES, 'Cancelling A Registration')) return;
      isAuthorizedStaff = true;
    } else if (auth.user) {
      // Authenticated player (or JWT-only staff): check if active staff at this venue (user_id OR linked_user_id)
      const { data: staffRow, error: staffRowErr } = await getSupabase()
        .from('commander_staff')
        .select('id, role')
        .eq('venue_id', tournament.venue_id)
        .or(`linked_user_id.eq.${auth.user.id},user_id.eq.${auth.user.id}`)
        .eq('is_active', true)
        .limit(1)
        .maybeSingle();

      if (staffRowErr) {
        console.error('[entries.js] Staff auth lookup error:', staffRowErr.message || staffRowErr);
        return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
      }

      // A dealer's or brush's own account is a player here: it may cancel its
      // own entry before the start, like anyone, and nothing is refunded.
      isAuthorizedStaff = Boolean(staffRow) && hasRole(staffRow, UNREGISTER_ROLES);
      if (isAuthorizedStaff) linkedStaff = { ...staffRow, venue_id: tournament.venue_id };

      if (!isAuthorizedStaff) {
        if (!entry.player_id || String(entry.player_id) !== String(auth.user.id)) {
          return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Access Denied' } });
        }
        if (!['scheduled', 'registration', 'registering'].includes(tournament.status)) {
          return res.status(400).json({ success: false, error: { code: 'TOURNAMENT_STARTED', message: 'Cannot Unregister After Tournament Has Started' } });
        }
      }
    } else {
      return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' } });
    }

    if (entry.status !== 'cancelled' && !CANCELLABLE_ENTRY_STATUSES.includes(entry.status)) {
      return res.status(409).json({
        success: false,
        error: { code: 'ENTRY_NOT_LIVE', message: 'This Entry Already Has A Result. Only A Live Registration Can Be Cancelled' }
      });
    }

    // 2026-12-10 (lane CMD-C). A staff unregister before the start voids the
    // player's buy-in in the cage ledger. That is a cage void, so the room's
    // Dual Custody Threshold and the closed-day rule apply to it exactly as
    // they do on the cashier route. Judged BEFORE anything is written, so a
    // refused request changes nothing. A ledger that cannot be read refuses.
    let refundVoidedBy = auth.staff?.id || linkedStaff?.id || null;
    let refund = null;
    const handsMoneyBack = isAuthorizedStaff && isPreStart(tournament.status) && !keepBuyIn;
    if (handsMoneyBack && entry.status !== 'cancelled') {
      const approving = await resolveApprovingStaff(req, auth.staff || linkedStaff);
      if (approving.error) {
        return res.status(approving.error.status).json({
          success: false,
          error: { code: 'INVALID_OVERRIDE', message: approving.error.message }
        });
      }
      let money;
      try {
        money = await readEntryRefund(getSupabase(), { tournamentId, venueId: tournament.venue_id, entry });
      } catch (rowsErr) {
        console.error('[entries.js] unregister refund lookup failed', rowsErr?.message || rowsErr);
        return res.status(503).json({
          success: false,
          error: { code: 'REFUND_CHECK_UNAVAILABLE', message: 'Could Not Read The Buy-In To Refund, Try Again' }
        });
      }
      if (money.live.length === 0 && money.returned.length === 0 && money.unlinked.length > 0) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'REFUND_NOT_LINKED',
            message: 'A Buy-In Under This Name Does Not Say Which Entry It Paid For. Void It On The Transaction List If It Is This Player\'s, Then Cancel Without A Refund'
          }
        });
      }
      for (const row of money.live) {
        if (row.created_at && await transactionDayIsClosed(getSupabase(), tournament.venue_id, row.created_at)) {
          return res.status(409).json({
            success: false,
            error: {
              code: 'DAY_CLOSED',
              message: 'This Buy-In Belongs To A Closed Business Day. Reopen That Day With The Owner PIN, Or Cancel Without A Refund And Record The Payout Today'
            }
          });
        }
      }
      const refusal = {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
      };
      if (await refuseWithoutDualCustody(getSupabase(), refusal, {
        venueId: tournament.venue_id, amount: sumRows(money.live), actorStaff: approving.staff, what: 'Refunding A Buy-In'
      })) {
        return res.status(refusal.statusCode).json({
          success: false,
          error: {
            code: refusal.body?.code || 'MANAGER_APPROVAL_REQUIRED',
            message: refusal.body?.error || 'Manager Approval Required'
          }
        });
      }
      // The room's second-factor policy for cage money (lane X3), as on the
      // cashier void: OFF unless the owner turned it on; unreadable refuses.
      if (money.live.length > 0 && !(await guardCageSecondFactor(req, res, auth.staff || linkedStaff))) return;
      if (approving.staff && approving.staff.id) refundVoidedBy = approving.staff.id;

      const voided = await voidCageRows(getSupabase(), {
        rows: money.live,
        venueId: tournament.venue_id,
        staffId: refundVoidedBy,
        reason: staffReason ? `${UNREGISTER_REFUND_REASON}: ${staffReason}` : UNREGISTER_REFUND_REASON,
      });
      refund = {
        voided_count: voided.voided_count + money.returned.length,
        refunded_amount: sumRows([...money.live, ...money.returned]),
      };
    }

    // 2026-08-20: soft cancel instead of hard delete. A deleted row orphaned
    // the entry's cash-transaction history and audit trail. The status filter
    // keeps a result recorded a moment ago from being overwritten.
    const { data: cancelledRows, error } = await getSupabase()
      .from('commander_tournament_entries')
      .update({ status: 'cancelled', cancelled_at: new Date().toISOString(), notes: staffReason ? `Registration cancelled: ${staffReason}` : 'Registration cancelled' })
      .eq('id', entry_id)
      .in('status', CANCELLABLE_ENTRY_STATUSES)
      .select('id');

    if (error) throw error;
    const cancelledNow = Array.isArray(cancelledRows) && cancelledRows.length > 0;
    if (!cancelledNow && entry.status !== 'cancelled') {
      return res.status(409).json({
        success: false,
        error: { code: 'ENTRY_CHANGED', message: 'This Entry Just Changed On Another Screen. Refresh And Check It' }
      });
    }
    if (!cancelledNow) {
      return res.status(200).json({
        success: true,
        message: 'Registration Was Already Cancelled',
        data: { message: 'Registration Was Already Cancelled', already_cancelled: true, refund: null },
        refund: null,
      });
    }

    // Cancelled before the start with the buy-in handed back: a seat voucher is
    // handed back the same way, so the player can use it again.
    const seatVoucher = entry.metadata?.cross_venue_settlement?.voucher_code;
    if (seatVoucher && isPreStart(tournament.status) && !keepBuyIn) {
      await releaseVoucher(getSupabase(), { tournament: { id: tournamentId, venue_id: tournament.venue_id }, voucherCode: seatVoucher, entryId: entry.id });
    }

    // Reverse any tournament entry comp awarded for this cancelled entry so
    // repeated register -> cancel -> register cycles cannot farm comps.
    try {
      await voidTournamentEntryComp(getSupabase(), {
        tournamentId,
        venueId: tournament.venue_id,
        entry,
        playerId: entry.player_id || null,
        processedBy: refundVoidedBy,
        authorizedBy: auth.staff?.display_name || linkedStaff?.display_name || 'Auto-Comp',
        reason: 'Tournament Registration Cancelled',
      });
    } catch (compVoidErr) {
      console.warn('[entries.js] Tournament comp reversal skipped:', compVoidErr?.message || compVoidErr);
    }

    // A cancellation opens a place. The Tournament Director fills it from the
    // alternates list (owner ruling 2026-12-23); nobody moves up by themselves.
    const waiting = entry.status !== 'alternate' && auth.staff
      ? await alternatesWaiting(getSupabase(), tournamentId)
      : undefined;

    const staffActor = auth.staff || linkedStaff;
    if (staffActor) {
      const auditActor = await resolveAuditActor(getSupabase(), staffActor);
      await logAction({ action: 'unregister_player', category: 'tournament' }, {
        venueId: tournament.venue_id,
        staffId: auditActor.staffId,
        userId: auditActor.userId,
        actorType: auditActor.actorType,
        targetId: entry.id,
        targetType: 'commander_tournament_entries',
        metadata: {
          tournament_id: tournamentId, player_name: entry.player_name || null, reason: staffReason || null,
          refunded_amount: refund?.refunded_amount || 0, buy_in_kept: keepBuyIn, approved_by: refundVoidedBy,
        },
        req
      });
    }

    const vacatedTable = Number(entry.table_number);
    if (Number.isInteger(vacatedTable) && vacatedTable > 0) {
      broadcastTableSync({ venueId: tournament.venue_id, tournamentId, tableNumber: vacatedTable, reason: 'cage_unregister' });
    }

    return res.status(200).json({
      success: true,
      message: 'Player Unregistered',
      refund,
      data: { message: 'Registration Cancelled', refund, buy_in_kept: keepBuyIn, alternates_waiting: waiting },
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Unregister player error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
