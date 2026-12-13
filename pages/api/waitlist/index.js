/**
 * Commander Waitlist API - GET/POST /api/commander/waitlist
 * Lists active venue waitlist entries or adds a player to one or more waitlists
 * Reference: API_REFERENCE.md - Waitlist section
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { captureException } from '../../../src/lib/commander/errorMonitoring';
import { guardStaff, signWaitlistSelfToken } from '../../../src/lib/commander/auth';
import { guardStaffOrTvRead, shortDisplayName } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';
import { logAction, AuditActions } from '../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { resolveEffectiveMemberPerks } from '../../../src/lib/commander/rewardTierEvents';
import { withCalledTables } from '../../../src/lib/commander/waitlistCalledTables';
import { activeDeskWaitlist } from '../../../src/lib/commander/activeDeskWaitlist';
import { withCallDelivery } from '../../../src/lib/commander/waitlistCallDelivery';
import { expireSeatCalls } from '../../../src/lib/commander/waitlistTimeout';
import { deadlineElapsed } from '../../../src/lib/commander/waitlistDeadline';
import { expireRemoteHolds, withHoldExpiry } from '../../../src/lib/commander/remoteHold';
import { cashWaitlistProjection } from '../../../src/lib/commander/cashWaitlist';
import { readCashWaitlistContext, cashGameAdmission } from '../../../src/lib/commander/cashWaitlistAdmission';
import { resolveMemberUserId } from '../../../src/lib/commander/resolveMemberUserId';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/index');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

import { estimateWaitMinutes, venueMinutesPerPosition, withLiveWaits } from '../../../src/lib/commander/waitEstimate';
import { waitlistCapacity, WAITLIST_FULL_MESSAGE } from '../../../src/lib/commander/venueSettings';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
const ALLOWED_SIGNUP_METHODS = new Set([
  'walk_in', 'call_in', 'phone', 'app', 'web', 'staff', 'kiosk', 'table_change'
]);

function normalizeStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

function cleanStakesDisplay(stakes) {
  return String(stakes || '').trim();
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // Staff auth is required on writes; paired room TVs may read sanitized active waitlist on GET.
    const _authResult = req.method === 'GET'
      ? await guardStaffOrTvRead(req, res, getSupabase)
      : await guardStaff(req, res);
    if (!_authResult) return;

    // ── GET: Return all active waitlist entries for the venue ──────────────
    if (req.method === 'GET') {
      try {
        const requestedVenueId = req.query.venue_id ?? _authResult.venue_id;
        if (!requestedVenueId) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Venue ID Is Required' }
          });
        }

        if (denyCrossVenue(res, _authResult, { venue_id: requestedVenueId }, 'Waitlist')) return;
        const venue_id = _authResult.venue_id;

        // Call-in / phone / web arrival holds expire on read (QA wave 2 A24):
        // the desk and TV refresh this list, so no scheduler is needed.
        await expireSeatCalls(getSupabase(), venue_id);
        const { holdMinutes } = await expireRemoteHolds(getSupabase(), venue_id);

        const includeNoShow = !_authResult.isTvDevice && (req.query.include_no_show === 'true' || req.query.include_no_show === '1');
        // Waitlist History (Table Captain "history restore"): names removed,
        // passed or timed out in the last 24 hours, newest first, so the desk
        // can put a name back with its original place and wait time.
        const historyOnly = !_authResult.isTvDevice && (req.query.history === 'true' || req.query.history === '1');
        const statuses = historyOnly
          ? ['removed', 'passed']
          : (includeNoShow ? ['waiting', 'called', 'passed'] : ['waiting', 'called']);

        let listQuery = getSupabase()
          .from('commander_waitlist')
          .select('*')
          .eq('venue_id', venue_id)
          .in('status', statuses);
        if (historyOnly) {
          listQuery = listQuery
            .gte('created_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
            .order('created_at', { ascending: false });
        } else {
          listQuery = listQuery
            .order('position', { ascending: true })
            .order('created_at', { ascending: true });
        }
        const fetchAllActive = !historyOnly && !includeNoShow && req.query.include_all_active === '1';
        const { data, error } = fetchAllActive
          ? await activeDeskWaitlist(getSupabase(), venue_id)
          : await listQuery.limit(200);

        if (error) {
          console.warn('Commander waitlist GET error:', error);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Internal Server Error' }
          });
        }

        const cashContext = await readCashWaitlistContext(getSupabase(),venue_id);
        const cashRows = cashWaitlistProjection({...cashContext,waitlist:data || []}).waitlist;
        const activeRows = cashRows.filter(row => !deadlineElapsed(row));
        const rows = historyOnly ? cashRows : await withLiveWaits(getSupabase(), venue_id, activeRows);
        const visibleRows = !historyOnly && req.query.include_call_tables === '1'
          ? await withCalledTables(getSupabase(), venue_id, rows)
          : rows;
        const enrichedRows = !historyOnly && !_authResult.isTvDevice && req.query.include_call_delivery === '1'
          ? await withCallDelivery(getSupabase(), venue_id, visibleRows) : visibleRows;
        const payloadRows = withHoldExpiry(enrichedRows, holdMinutes).map((row) => {
          if (!_authResult.isTvDevice) return row;
          const { player_phone: _pp, phone: _ph, email: _em, notes: _nt, ...safeRow } = row;
          return { ...safeRow, player_name: shortDisplayName(row.player_name) };
        });
        let closedGameKeys;
        if (fetchAllActive && !_authResult.isTvDevice && req.query.include_closed_games === '1') {
          // The venue catalog outlives a closed list. Read all keys in stable order.
          closedGameKeys = [];
          const pageSize = 200;
          for (let offset = 0; ; offset += pageSize) {
            const closed = await getSupabase().from('commander_waitlist_closed_games')
              .select('game_key').eq('venue_id', venue_id).order('game_key').range(offset, offset + pageSize - 1);
            if (closed.error) throw closed.error;
            closedGameKeys.push(...closed.data.map(row => row.game_key));
            if (closed.data.length < pageSize) break;
          }
        }
        let deskGameTypes;
        if (fetchAllActive && !_authResult.isTvDevice) {
          const settings = await getSupabase().from('commander_venue_settings')
            .select('game_types:desk_customization->gameTypes').eq('venue_id', venue_id).maybeSingle();
          if (settings.error) throw settings.error;
          deskGameTypes = Array.isArray(settings.data?.game_types) ? settings.data.game_types : [];
        }
        return res.status(200).json({ success: true, data: payloadRows, hold_minutes: holdMinutes,
          cash_games: cashContext.games, game_types: deskGameTypes, closed_game_keys: closedGameKeys });
      } catch (error) {
        captureException(error, { action: 'waitlist_get', endpoint: '/api/commander/waitlist' });
        return res.status(500).json({
          success: false,
          error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
        });
      }
    }

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    // 2026-12-10 route audit (CMD-F): adding a name stopped at a staff
    // session. Senders: the waitlist desk and the kiosk (Manage Waitlist
    // roles) and the seat drawer on Tables and a table's screen (Manage Games).
    if (denyUnlessAnyPermission(res, _authResult, WAITLIST_FLOOR_KEYS, 'Adding To The Waitlist')) return;

    try {
      const {
        venue_id: bodyVenueId,
        game_type: rawGameType,
        stakes: rawStakes,
        player_id,
        member_id,
        player_name,
        player_phone,
        notes: rawNotes,
        signup_method: rawSignupMethod = 'app'
      } = req.body || {};

      const venue_id = bodyVenueId ?? _authResult.venue_id;
      const game_type = String(rawGameType || '').trim().toLowerCase();
      const stakes = cleanStakesDisplay(rawStakes);
      const signup_method = ALLOWED_SIGNUP_METHODS.has(String(rawSignupMethod || '').toLowerCase())
        ? String(rawSignupMethod).toLowerCase()
        : 'staff';
      const notes = typeof rawNotes === 'string' && rawNotes.trim() ? rawNotes.trim().slice(0, 500) : null;

      if (!venue_id || !game_type || !stakes) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Venue ID, Game Type, And Stakes Are Required'
          }
        });
      }

      if (!player_id && !member_id && !String(player_name || '').trim()) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Player Name Or Player ID Is Required'
          }
        });
      }

      if (denyCrossVenue(res, _authResult, { venue_id }, 'Waitlist')) return;

      // Verify venue exists and has Commander enabled
      const { data: venue, error: venueError } = await getSupabase()
        .from('poker_venues')
        .select('id, commander_enabled, name, auto_text_enabled')
        .eq('id', venue_id)
        .maybeSingle();

      if (venueError || !venue) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Venue Not Found' }
        });
      }

      if (!venue.commander_enabled) {
        return res.status(400).json({
          success: false,
          error: { code: 'VENUE_NOT_COMMANDER', message: 'Venue Is Not Using Commander' }
        });
      }

      const cashContext = await readCashWaitlistContext(getSupabase(),venue_id);
      const admission = cashGameAdmission(cashContext,game_type,stakes,req.body?.game_id);
      if(req.body?.tournament_id || !admission.allowed) {
        return res.status(409).json({success:false,error:{code:'CASH_GAME_REQUIRED',message:'Only Cash Games Can Join This Waiting List'}});
      }

      // Automatically propagate commander_members.user_id to player_id when a club member
      // is added by member_id or unambiguous venue roster match (only non-null UUIDs to
      // respect the profiles(id) FK).
      const resolvedMember = await resolveMemberUserId(getSupabase(), {
        venueId: venue_id,
        memberId: member_id || null,
        playerId: player_id || null,
        playerName: player_name || null,
        playerPhone: player_phone || null,
      });
      const effectivePlayerId = resolvedMember.playerId || null;
      const effectivePlayerName = String(player_name || '').trim()
        || (resolvedMember.member
          ? `${resolvedMember.member.first_name || ''} ${resolvedMember.member.last_name || ''}`.trim()
          : '');
      const effectivePlayerPhone = String(player_phone || '').trim()
        || (resolvedMember.member?.phone ? String(resolvedMember.member.phone).trim() : '');

      if (!effectivePlayerId && !effectivePlayerName) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Player Name Or Player ID Is Required'
          }
        });
      }

      const normTargetStakes = normalizeStakes(stakes);

      const clientId = req.body?.client_entry_id;
      if (clientId != null && (typeof clientId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(clientId))) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid Signup Request ID' } });
      }
      // The client keeps one UUID per selected game across transport retries.
      async function replyToReplay() {
        if (!clientId) return false;
        const { data: prior, error } = await getSupabase().from('commander_waitlist')
          .select('*').eq('id', clientId).eq('venue_id', venue_id).maybeSingle();
        if (error) throw error;
        if (!prior) return false;
        if (prior.game_type !== game_type || normalizeStakes(prior.stakes) !== normTargetStakes ||
            String(prior.player_id || '') !== String(effectivePlayerId || '') ||
            String(prior.player_name || '') !== effectivePlayerName ||
            String(prior.player_phone || '') !== effectivePlayerPhone) {
          res.status(409).json({ success: false, error: { code: 'REQUEST_CONFLICT', message: 'Signup Request Details Changed' } });
        } else {
          res.status(200).json({ success: true, data: { entry: prior, position: prior.position, replayed: true,
            status_token: signWaitlistSelfToken(prior.id), estimated_wait: prior.estimated_wait_minutes,
            sms_alerts: venue.auto_text_enabled !== false && String(prior.player_phone || '').replace(/\D/g, '').length >= 10 } });
        }
        return true;
      }
      if (await replyToReplay()) return;

      // Check if player already on this waitlist (if player_id provided or resolved) using normalized stakes
      if (effectivePlayerId) {
        const { data: existingRows, error: existingErr } = await getSupabase()
          .from('commander_waitlist')
          .select('id, stakes')
          .eq('venue_id', venue_id)
          .ilike('game_type', game_type)
          .eq('player_id', effectivePlayerId)
          .in('status', ['waiting', 'called']);

        if (existingErr) {
          console.warn('Commander waitlist duplicate lookup error:', existingErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Waitlist Status' }
          });
        }

        const existing = (existingRows || []).find(r => normalizeStakes(r.stakes) === normTargetStakes);
        if (existing) {
          if (clientId && String(existing.id) === clientId && await replyToReplay()) return;
          return res.status(400).json({
            success: false,
            error: { code: 'ALREADY_ON_WAITLIST', message: 'Player Already On This Waitlist' }
          });
        }

        // RESPONSIBLE GAMING: Check for active venue or network self-exclusions (single .or() - never chained!)
        const { data: exclusions, error: exclusionErr } = await getSupabase()
          .from('commander_self_exclusions')
          .select('id, exclusion_type, expires_at')
          .eq('player_id', effectivePlayerId)
          .is('lifted_at', null)
          .or(`venue_id.eq.${venue_id},scope.eq.network`)
          .limit(20);

        if (exclusionErr) {
          console.warn('Commander self-exclusion lookup error:', exclusionErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Player Eligibility' }
          });
        }

        const nowMs = Date.now();
        const exclusion = (exclusions || []).find(
          ex => !ex.expires_at || new Date(ex.expires_at).getTime() > nowMs
        );

        if (exclusion) {
          return res.status(403).json({
            success: false,
            error: {
              code: 'SELF_EXCLUDED',
              message: 'You Have An Active Self-Exclusion And Cannot Join At This Time.',
              exclusion_type: exclusion.exclusion_type,
              expires_at: exclusion.expires_at
            }
          });
        }
      }

      // The room's "Max Waitlist Size" setting (wave-2 QA D-8).
      const cap = await waitlistCapacity(getSupabase(), venue_id);
      if (cap.full) {
        if (await replyToReplay()) return;
        return res.status(409).json({
          success: false,
          error: { code: 'WAITLIST_FULL', message: `${WAITLIST_FULL_MESSAGE} (${cap.max} Names)` },
        });
      }

      // Check whether this member qualifies for Priority Waitlist (Earned Rewards tier or active unexpired paid plan).
      // resolveMemberUserId returns member: null when player_id is supplied directly, so resolve commander_members here too.
      let priorityWaitlist = false;
      let prioritySource = null;
      let memberForPerks = resolvedMember?.member || null;
      const memberUuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!memberForPerks?.id && (member_id || effectivePlayerId)) {
        try {
          if (typeof member_id === 'string' && memberUuidRe.test(member_id.trim())) {
            const { data: mRow, error: mByIdErr } = await getSupabase()
              .from('commander_members')
              .select('id, venue_id, membership_tier, membership_status, membership_active, membership_expires, notes')
              .eq('id', member_id.trim())
              .eq('venue_id', venue_id)
              .maybeSingle();
            if (mByIdErr) {
              console.warn('[waitlist] member_id perks lookup warning:', mByIdErr.message || mByIdErr);
            } else if (mRow?.id) {
              memberForPerks = mRow;
            }
          }
          if (!memberForPerks?.id && typeof effectivePlayerId === 'string' && memberUuidRe.test(effectivePlayerId.trim())) {
            const { data: mRow, error: mByUserErr } = await getSupabase()
              .from('commander_members')
              .select('id, venue_id, membership_tier, membership_status, membership_active, membership_expires, notes')
              .eq('venue_id', venue_id)
              .eq('user_id', effectivePlayerId.trim())
              .limit(1)
              .maybeSingle();
            if (mByUserErr) {
              console.warn('[waitlist] user_id perks lookup warning:', mByUserErr.message || mByUserErr);
            } else if (mRow?.id) {
              memberForPerks = mRow;
            }
          }
        } catch { /* non-fatal: fall back to standard FIFO */ }
      }
      if (memberForPerks?.id) {
        try {
          const perks = await resolveEffectiveMemberPerks(getSupabase(), {
            venueId: venue_id,
            memberId: memberForPerks.id,
            member: memberForPerks,
          });
          if (perks.priority_waitlist === true) {
            priorityWaitlist = true;
            prioritySource = perks.sources.priority_waitlist;
          }
        } catch { /* non-fatal: fall back to standard FIFO */ }
      }

      // Compute next position using normalized stakes so "$1/$3" and "1/3" never collide
      let position = 1;
      let rowsToShiftDown = [];
      try {
        const { data: existingList, error: listErr } = await getSupabase()
          .from('commander_waitlist')
          .select('id, position, stakes, status, notes')
          .eq('venue_id', venue_id)
          .ilike('game_type', game_type)
          .in('status', ['waiting', 'called']);
        let normNextPos = 1;
        if (listErr) {
          console.warn('Waitlist position scan warning:', listErr?.message || listErr);
        } else {
          const sameGame = (existingList || [])
            .filter((r) => normalizeStakes(r.stakes) === normTargetStakes)
            .sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0));
          if (sameGame.length > 0) {
            normNextPos = Math.max(...sameGame.map((r) => Number(r.position) || 0)) + 1;
            if (priorityWaitlist) {
              const firstRegular = sameGame.find(
                (r) => r.status === 'waiting' && !String(r.notes || '').includes('[PRIORITY]')
              );
              if (firstRegular && Number.isFinite(Number(firstRegular.position))) {
                normNextPos = Number(firstRegular.position);
                rowsToShiftDown = sameGame
                  .filter((r) => r.status === 'waiting' && Number(r.position) >= normNextPos && r.id)
                  .sort((a, b) => Number(b.position) - Number(a.position));
              }
            }
          }
        }
        position = normNextPos;
      } catch { position = 1; }

      const estimated_wait_minutes = estimateWaitMinutes(
        position,
        await venueMinutesPerPosition(getSupabase(), venue_id, { gameType: game_type })
      );

      // Reuse the verified cash game, never the first same-stakes tournament.
      // Strip any caller-supplied [PRIORITY] token so non-priority entries cannot spoof queue priority.
      const activeGame = admission.activeGame;
      const sanitizedNotes = typeof notes === 'string'
        ? notes.replace(/\[PRIORITY\]/gi, '').replace(/\s{2,}/g, ' ').trim()
        : notes;
      const finalNotes = priorityWaitlist
        ? (sanitizedNotes ? `[PRIORITY] ${sanitizedNotes}` : '[PRIORITY]')
        : (sanitizedNotes || null);

      const insertPayload = {
        ...(clientId ? { id: clientId } : {}),
        venue_id,
        game_id: activeGame?.id || null,
        game_type,
        stakes,
        player_id: effectivePlayerId || null,
        player_name: effectivePlayerName || null,
        player_phone: effectivePlayerPhone || null,
        position,
        signup_method,
        status: 'waiting',
        estimated_wait_minutes
      };
      if (finalNotes) insertPayload.notes = finalNotes;

      let { data: entry, error: insertError } = await getSupabase()
        .from('commander_waitlist')
        .insert(insertPayload)
        .select()
        .maybeSingle();

      // Defensive fallback if DB has a CHECK constraint on signup_method (Postgres 23514)
      if (insertError && insertError.code === '23514' && signup_method !== 'staff') {
        const taggedNote = finalNotes
          ? `[SOURCE:${signup_method}] ${finalNotes}`
          : `[SOURCE:${signup_method}]`;
        const fallbackResult = await getSupabase()
          .from('commander_waitlist')
          .insert({
            ...insertPayload,
            signup_method: 'staff',
            notes: taggedNote
          })
          .select()
          .maybeSingle();
        entry = fallbackResult.data;
        insertError = fallbackResult.error;
      }

      if (insertError?.code === 'PWL04') return res.status(409).json({ success: false, error: { code: 'WAITLIST_GAME_CLOSED', message: 'This Waitlist Is Closed.' } });
      if (insertError?.code === '23505' && await replyToReplay()) return;
      if (insertError || !entry) {
        console.warn('Commander waitlist insert error:', insertError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Join Waitlist' }
        });
      }

      // Shift displaced waiting rows ONLY after insert succeeds so failed/rejected
      // inserts never leave orphaned gaps and 'called' players are never moved.
      if (rowsToShiftDown.length > 0) {
        for (const row of rowsToShiftDown) {
          if (String(row.id) === String(entry.id)) continue;
          const { error: shiftErr } = await getSupabase()
            .from('commander_waitlist')
            .update({ position: (Number(row.position) || 0) + 1 })
            .eq('id', row.id)
            .eq('venue_id', venue_id)
            .eq('status', 'waiting');
          if (shiftErr) {
            console.warn('[waitlist] priority shift warning:', shiftErr.message || shiftErr);
          }
        }
      }

      // Award XP for joining waitlist (5 XP) - non-blocking
      if (effectivePlayerId) {
        try {
          const XP_FOR_WAITLIST_JOIN = 5;
          const { data: existingSession, error: sessErr } = await getSupabase()
            .from('commander_player_sessions')
            .select('id, metadata')
            .eq('venue_id', venue_id)
            .eq('player_id', effectivePlayerId)
            .is('check_out_at', null)
            .maybeSingle();

          if (sessErr) {
            console.warn('Waitlist XP session lookup warning:', sessErr?.message || sessErr);
          } else if (existingSession) {
            const currentMetadata = existingSession.metadata || {};
            const { error: updSessErr } = await getSupabase()
              .from('commander_player_sessions')
              .update({
                metadata: {
                  ...currentMetadata,
                  xp_earned: (currentMetadata.xp_earned || 0) + XP_FOR_WAITLIST_JOIN
                }
              })
              .eq('id', existingSession.id);
            if (updSessErr) console.warn('Waitlist XP session update warning:', updSessErr?.message || updSessErr);
          } else {
            const { error: insSessErr } = await getSupabase()
              .from('commander_player_sessions')
              .insert({
                venue_id,
                player_id: effectivePlayerId,
                check_in_at: new Date().toISOString(),
                metadata: { xp_earned: XP_FOR_WAITLIST_JOIN }
              });
            if (insSessErr) console.warn('Waitlist XP session insert warning:', insSessErr?.message || insSessErr);
          }
        } catch { /* XP tracking non-critical */ }
      }

      // Audit log if staff added them
      if (_authResult && _authResult.id) {
        try {
          await logAction(AuditActions.WAITLIST_JOIN, {
            venueId: venue_id,
            staffId: _authResult.id,
            targetId: entry.id,
            targetType: 'commander_waitlist',
            targetName: effectivePlayerName || 'Player',
            metadata: { game_type, stakes, signup_method },
            req
          });
        } catch { /* audit non-blocking */ }
      }

      return res.status(201).json({
        success: true,
        data: {
          entry,
          // Capability for this entry's own status link (kiosk QR, printed ticket).
          status_token: entry?.id ? signWaitlistSelfToken(entry.id) : null,
          position,
          estimated_wait: estimated_wait_minutes,
          // Whether this player will get a text when called: the room texts
          // players and a usable phone is on file (QA wave 2 A20: the kiosk
          // promised SMS alerts in a room with texting off).
          sms_alerts: venue.auto_text_enabled !== false
            && String(effectivePlayerPhone || '').replace(/\D/g, '').length >= 10,
          ...(priorityWaitlist ? { priority_waitlist: true, priority_source: prioritySource } : {}),
        }
      });
    } catch (error) {
      captureException(error, { action: 'waitlist_join', endpoint: '/api/commander/waitlist', venue_id: req.body?.venue_id });
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
      });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' } });
  }
}
