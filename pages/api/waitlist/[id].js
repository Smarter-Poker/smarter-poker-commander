import { liveWaitlistPosition } from '../../../src/lib/commander/activeDeskWaitlist';
import { withCalledTables } from '../../../src/lib/commander/waitlistCalledTables';
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';
/**
 * Waitlist Entry API
 * GET /api/commander/waitlist/[id] - Get a single waitlist entry
 * PATCH /api/commander/waitlist/[id] - Update entry fields (check-in, notes, position, status, hold, game/stakes)
 * DELETE /api/commander/waitlist/[id] - Remove player from waitlist (player or staff)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardWriteStaff, verifyStaffSession, getUser, verifyWaitlistSelfToken } from '../../../src/lib/commander/auth';
import { hasRole, denyUnlessRole, WAITLIST_ROLES } from '../../../src/lib/commander/roleGuard';
import { isSameVenue, denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { logAction, AuditActions } from '../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { expireSeatCalls, notifyWaitlistTimeout } from '../../../src/lib/commander/waitlistTimeout';
import { deadlineElapsed, matchWaitlistVersion, waitlistChanged } from '../../../src/lib/commander/waitlistDeadline';
import { estimateWaitMinutes, venueMinutesPerPosition } from '../../../src/lib/commander/waitEstimate';
import { HOLD_EXPIRED_NOTE, expireRemoteHolds, isRemoteHoldOverdue, loadRemoteHoldMinutes, remoteHoldExpiresAt } from '../../../src/lib/commander/remoteHold';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { venueCoordinates } from '../../../src/lib/commander/waitlistArrival';
import { publicAlias } from '../../../src/lib/commander/publicAlias';
import { readRoomGameCatalog, roomGameTitle } from '../../../src/lib/commander/roomGameNames';
import { resolveAnonKey, SUPABASE_URL_FALLBACK } from '../../../src/lib/supabaseKeys';
import { readCashWaitlistContext } from '../../../src/lib/commander/cashWaitlistAdmission';
import { GAME_IN_PLAY_MESSAGE, isNameLockRefusal, planEntryGameChange } from '../../../src/lib/commander/waitlistNameLock';
import { floorErrorMessage } from '../../../src/lib/commander/floorErrorMessage';
import {
  computeWaitlistEta,
  normalizeEtaGameType,
  normalizeEtaStakes,
} from '../../../src/lib/commander/waitlistEtaEngine';
import {
  JAQK_SANDBOX_DRY_RUN_MESSAGE,
  isClubJaqkProtectedDemoMutation,
} from '../../../src/lib/commander/clubJaqkDemo24x7';

async function shouldSimulateJaqkWaitlistRemoval(supabase, venueId, entryStatus) {
  const { data: activeRows, error: activeErr } = await supabase
    .from('commander_waitlist')
    .select('id, status')
    .eq('venue_id', venueId)
    .in('status', ['waiting', 'called'])
    .limit(40);
  if (activeErr) {
    console.warn('[waitlist/id] demo waitlist count warning:', activeErr.message || activeErr);
    return true;
  }
  const rows = Array.isArray(activeRows) ? activeRows : [];
  const calledCount = rows.filter((r) => r.status === 'called').length;
  if (entryStatus === 'called' && calledCount <= 2) return true;
  return rows.length <= 15;
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/[id]');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_PATCH_STATUSES = new Set(['waiting', 'called', 'no_show', 'cancelled']);

// commander_waitlist_status_check only admits waiting/called/seated/passed/removed.
// The desk's call-timeout sweep and its No-Show button send 'no_show', and
// 'cancelled' is accepted here too; written as-is both were refused by the
// database (HTTP 500 on every desk load, the expired player hidden on the desk
// but still shown as called on every TV and public feed). Store them as the
// statuses the table accepts: waitlist-metrics already counts 'passed' as a
// no-show and 'removed' as a removal.
export const WAITLIST_STATUS_STORAGE = Object.freeze({ no_show: 'passed', cancelled: 'removed' });
export function storedWaitlistStatus(status) {
  const s = String(status || '').toLowerCase();
  return WAITLIST_STATUS_STORAGE[s] || s;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Waitlist Entry ID Required' }
      });
    }

    // ── GET: Return a single waitlist entry ───────────────────────
    if (req.method === 'GET') {
      try {
        const { data, error } = await getSupabase()
          .from('commander_waitlist')
          .select('*')
          .eq('id', id)
          .maybeSingle();

        if (error || !data) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' }
          });
        }

        const sessionResult = await verifyStaffSession(req);
        const staff = sessionResult.error ? null : sessionResult.staff;
        const isVenueStaff = !!(staff && isSameVenue(staff, data));

        let isOwnEntry = false;
        if (!isVenueStaff && data.player_id) {
          const user = await getUser(req, res);
          isOwnEntry = !!(user && String(user.id) === String(data.player_id));
        }

        // Arrival hold for call-in / phone / web sign-ups, expired on read
        // (QA wave 2 A24) so the player's status page agrees with the desk.
        // 2026-12-08 (wave 2): the sweep writes to every overdue entry of the
        // room, and this GET answers anyone who has an entry id. Only the
        // room's own staff or the entry's own signed-in holder now cause the
        // write; any other reader gets the same status computed, unwritten.
        if (data.status === 'waiting' && !data.checked_in_at && data.venue_id) {
          if (isVenueStaff || isOwnEntry) {
            const { expiredIds, holdMinutes } = await expireRemoteHolds(getSupabase(), data.venue_id);
            if (expiredIds.some((x) => String(x) === String(data.id))) {
              data.status = 'passed';
              data.hold_expired = true;
            } else {
              data.hold_expires_at = remoteHoldExpiresAt(data, holdMinutes);
            }
          } else {
            let holdMinutes;
            try {
              holdMinutes = await loadRemoteHoldMinutes(getSupabase(), data.venue_id);
            } catch {
              holdMinutes = undefined; // the default hold length applies
            }
            if (isRemoteHoldOverdue(data, holdMinutes)) {
              data.status = 'passed';
              data.hold_expired = true;
            } else {
              data.hold_expires_at = remoteHoldExpiresAt(data, holdMinutes);
            }
          }
        }

        if (data.status === 'called' && deadlineElapsed(data)) {
          if (isVenueStaff || isOwnEntry) {
            const changed = await expireSeatCalls(getSupabase(), data.venue_id, { entryId: data.id });
            if (!changed.length) {
              // A concurrent recall, extension, seat or second reader won.
              const fresh = await getSupabase().from('commander_waitlist').select('*').eq('id', id).maybeSingle();
              if (fresh.error) throw fresh.error;
              if (!fresh.data) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' } });
              Object.assign(data, fresh.data);
            }
          }
          if (data.status === 'called' && deadlineElapsed(data)) {
            data.status = 'passed';
            data.call_expires_at = null;
          }
        }
        // Place in line among players still waiting for the same game + stakes
        let queuePosition = null;
        if (data.status === 'waiting') {
          try {
            queuePosition = await liveWaitlistPosition(getSupabase(), data);
          } catch (queueErr) {
            console.warn('Waitlist queue position lookup warning:', queueErr?.message || queueErr);
          }
        }

        // The estimate stored on the row was taken at join time (and "On My
        // Way" adds 15 to it), so a player who had moved from #4 to #1 still
        // read "~60 Min". Re-estimate from the live place in line with the
        // same room pace the join used (QA 2026-12-07).
        let liveEstimate = null;
        let etaBand = null;
        if (queuePosition) {
          try {
            const pace = await venueMinutesPerPosition(getSupabase(), data.venue_id, { gameType: data.game_type });
            liveEstimate = estimateWaitMinutes(queuePosition, pace);
          } catch { liveEstimate = null; }

          // Empirical Bayesian Seat-Turnover Confidence-Interval ETA (~X-Y min, Phase 4 - P4-13)
          if (data.venue_id) {
            try {
              const sinceIso = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
              const [gamesRes, sessionsRes] = await Promise.all([
                Promise.resolve(
                  getSupabase()
                    .from('commander_games')
                    .select('id, game_type, stakes, status, current_players, max_players')
                    .eq('venue_id', data.venue_id)
                    .in('status', ['running', 'waiting'])
                    .limit(200),
                ).catch((err) => ({ data: [], error: err })),
                Promise.resolve(
                  getSupabase()
                    .from('commander_table_sessions')
                    .select('id, started_at, ended_at, duration_minutes, status')
                    .eq('venue_id', data.venue_id)
                    .gte('started_at', sinceIso)
                    .limit(300),
                ).catch((err) => ({ data: [], error: err })),
              ]);
              if (gamesRes?.error) {
                console.warn('[waitlist/[id]] games ETA lookup warning:', gamesRes.error.message || gamesRes.error);
              }
              if (sessionsRes?.error) {
                console.warn('[waitlist/[id]] sessions ETA lookup warning:', sessionsRes.error.message || sessionsRes.error);
              }
              const targetCat = normalizeEtaGameType(data.game_type);
              const targetStakes = normalizeEtaStakes(data.stakes);
              let activeTableCount = 0;
              let openSeatsNow = 0;
              for (const g of Array.isArray(gamesRes?.data) ? gamesRes.data : []) {
                if (!g || String(g.status || '').toLowerCase() !== 'running') continue;
                if (normalizeEtaGameType(g.game_type) !== targetCat) continue;
                if (targetStakes && g.stakes && normalizeEtaStakes(g.stakes) !== targetStakes) continue;
                activeTableCount += 1;
                const maxP = Number(g.max_players) || 9;
                const curP = Number(g.current_players) || 0;
                openSeatsNow += Math.max(0, maxP - curP);
              }
              const completedSessions = (Array.isArray(sessionsRes?.data) ? sessionsRes.data : []).filter(
                (s) => s && (Boolean(s.ended_at) || ['ended', 'completed'].includes(String(s.status || '').toLowerCase())),
              );
              etaBand = computeWaitlistEta({
                queuePosition,
                activeTableCount,
                completedSessions,
                gameType: data.game_type || 'NLH',
                stakes: data.stakes || '',
                openSeatsNow,
              });
            } catch {
              etaBand = computeWaitlistEta({
                queuePosition,
                activeTableCount: 1,
                completedSessions: [],
                gameType: data.game_type || 'NLH',
                stakes: data.stakes || '',
              });
            }
          }
        }
        if (liveEstimate !== null) data.estimated_wait_minutes = liveEstimate;

        // Fetch venue call timeout (default 5 min, matching displays/waitlist.js)
        let callTimeoutMinutes = 5;
        if (data.venue_id) {
          try {
            const { data: venueSettings, error: settingsErr } = await getSupabase()
              .from('commander_venue_settings')
              .select('call_timeout_minutes')
              .eq('venue_id', data.venue_id)
              .maybeSingle();
            if (settingsErr) {
              console.warn('Venue call timeout lookup warning:', settingsErr?.message || settingsErr);
            } else {
              const parsedTimeout = Number(venueSettings?.call_timeout_minutes);
              if (Number.isFinite(parsedTimeout) && parsedTimeout > 0) {
                callTimeoutMinutes = parsedTimeout;
              }
            }
          } catch { /* use default 5 */ }
        }

        const rawLinkKey = req.headers?.['x-waitlist-key'];
        const linkKey = typeof rawLinkKey === 'string' ? rawLinkKey.trim() : '';
        const holdsEntryLink = Boolean(linkKey) && verifyWaitlistSelfToken(data.id, linkKey);

        const canCheckInHere = holdsEntryLink && !data.checked_in_at && ['waiting', 'called'].includes(data.status);
        const [venueTimeZone, calls, place] = await Promise.all([
          fetchVenueTimeZone(getSupabase(), data.venue_id),
          (isVenueStaff || isOwnEntry || holdsEntryLink) && data.status === 'called'
            ? withCalledTables(getSupabase(), data.venue_id, [data]) : [],
          canCheckInHere
            ? getSupabase().from('poker_venues').select('id, lat, latitude, lng, longitude').eq('id', data.venue_id).maybeSingle() : null,
        ]);
        const nextStep = { venue_time_zone: venueTimeZone, called_table_number: calls[0]?.called_table_number ?? null,
          // "I'm Here" proves itself by GPS, which needs the room's coordinates.
          // Without them the page sends the player to the desk instead.
          ...(canCheckInHere && !place?.error ? { gps_checkin_available: Boolean(venueCoordinates(place?.data)) } : {}) };
        if (isVenueStaff) {
          return res.status(200).json({
            success: true,
            data: { ...data, ...nextStep, call_timeout: callTimeoutMinutes, eta_band: etaBand },
            queue_position: queuePosition
          });
        }
        if (isOwnEntry) {
          // M-11: Strip internal floor/staff notes from player-facing responses
          const { notes: _staffNotes, ...playerOwnData } = data;
          return res.status(200).json({
            success: true,
            data: { ...playerOwnData, ...nextStep, call_timeout: callTimeoutMinutes, eta_band: etaBand },
            queue_position: queuePosition
          });
        }

        return res.status(200).json({
          success: true,
          data: {
            id: data.id,
            venue_id: data.venue_id,
            // 2026-12-10 route audit (CMD-F): the full name went to anyone
            // holding the entry id. The holder of the entry's own link (the
            // kiosk QR or the text message) still reads it; anyone else gets
            // the alias the public list shows.
            ...nextStep,
            player_name: holdsEntryLink ? data.player_name : publicAlias(data.player_name),
            game_type: data.game_type,
            stakes: data.stakes,
            // The room's own name for the game ("PLO 2/5/10"), as the desk shows it.
            game_title: roomGameTitle(await readRoomGameCatalog(getSupabase(), data.venue_id), data.game_type, data.stakes),
            status: data.status,
            created_at: data.created_at,
            checked_in_at: data.checked_in_at,
            seated_at: data.seated_at,
            last_called_at: data.last_called_at || data.last_called,
            estimated_wait_minutes: data.estimated_wait_minutes,
            eta_band: etaBand,
            call_timeout: callTimeoutMinutes,
            call_expires_at: data.call_expires_at || null,
            arrival_extension_used: Boolean(data.arrival_extension_used),
            hold_expires_at: data.hold_expires_at || null,
            hold_expired: Boolean(data.hold_expired),
            can_self_leave: !data.player_id && ['waiting', 'called'].includes(data.status)
          },
          queue_position: queuePosition
        });
      } catch (err) {
        console.warn('Waitlist entry error:', err);
        return res.status(500).json({
          success: false,
          error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
        });
      }
    }

    // ── DELETE: Remove player from waitlist (staff OR entry owner) ─
    if (req.method === 'DELETE') {
      try {
        const { data: entry, error: fetchErr } = await getSupabase()
          .from('commander_waitlist')
          .select('*')
          .eq('id', id)
          .maybeSingle();

        if (fetchErr || !entry) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' }
          });
        }

        let authorized = false;
        let actingStaffId = null;

        const sessionResult = await verifyStaffSession(req);
        // Only desk roles remove names; a dealer or cashier session used to clear
        // the waitlist through this route (wave-2 QA A14).
        if (sessionResult.staff && isSameVenue(sessionResult.staff, entry) && hasRole(sessionResult.staff, WAITLIST_ROLES)) {
          authorized = true;
          actingStaffId = sessionResult.staff.id;
        }

        // Check player ownership via Bearer token
        if (!authorized) {
          const authHeader = req.headers.authorization;
          if (authHeader && authHeader.startsWith('Bearer ')) {
            const token = authHeader.replace('Bearer ', '').trim();
            let accessToken = token;
            try { const p = JSON.parse(token); if (p.access_token) accessToken = p.access_token; } catch { /* raw JWT */ }

            const supabaseAnon = createClient(
              process.env.NEXT_PUBLIC_SUPABASE_URL || SUPABASE_URL_FALLBACK,
              resolveAnonKey(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY).key
            );
            const { data: authData } = await supabaseAnon.auth.getUser(accessToken);
            const user = authData?.user;
            if (user && entry.player_id && String(user.id) === String(entry.player_id)) {
              authorized = true;
            }
          }
        }

        // Walk-in / kiosk entries (no player_id) leave from their private status
        // link. 2026-12-08 (security wave F3.6): the entry id alone used to be
        // enough here; the caller must hold the capability minted into the
        // holder's own link, as self-action and check-in already require.
        if (!authorized && !entry.player_id && req.body?.self_leave === true && ['waiting', 'called'].includes(entry.status)) {
          const selfKey = typeof req.body?.k === 'string' ? req.body.k.trim() : '';
          if (!verifyWaitlistSelfToken(id, selfKey)) {
            return res.status(403).json({
              success: false,
              error: { code: 'LINK_REQUIRED', message: 'Open Your Waitlist Link From The Kiosk Or Text Message To Do This' }
            });
          }
          authorized = true;
        }

        if (!authorized) {
          return res.status(403).json({
            success: false,
            error: { code: 'FORBIDDEN', message: 'Not Authorized To Remove This Entry' }
          });
        }

        if (
          sessionResult?.staff
          && isClubJaqkProtectedDemoMutation(req, sessionResult.staff, entry.venue_id)
          && (await shouldSimulateJaqkWaitlistRemoval(getSupabase(), entry.venue_id, entry.status))
        ) {
          return res.status(200).json({
            success: true,
            data: {
              dry_run: true,
              demo_protected: true,
              removed: true,
              message: JAQK_SANDBOX_DRY_RUN_MESSAGE,
            },
          });
        }

        // Soft remove: the row stays (status 'removed') so a mistaken removal
        // can be restored with its original place in line and wait time
        // (desk Undo and Waitlist History). Every live list reads only
        // waiting/called rows, and the position trigger renumbers the list
        // exactly as it did for a delete.
        if (!['waiting', 'called'].includes(entry.status)) return waitlistChanged(res);
        const { data: removed, error: delErr } = await matchWaitlistVersion(
          getSupabase().from('commander_waitlist').update({ status: 'removed' })
            .eq('id', id).eq('venue_id', entry.venue_id), entry
        ).select('id').maybeSingle();
        if (delErr) {
          console.warn('Waitlist delete db error:', delErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Remove Entry' }
          });
        }
        if (!removed) return waitlistChanged(res);

        // Log to history (non-blocking)
        try {
          const { error: histErr } = await getSupabase().from('commander_waitlist_history').insert({
            venue_id: entry.venue_id,
            player_id: entry.player_id,
            game_type: entry.game_type,
            stakes: entry.stakes,
            wait_time_minutes: entry.created_at
              ? Math.max(0, Math.round((Date.now() - new Date(entry.created_at).getTime()) / (1000 * 60)))
              : 0,
            was_seated: false,
            signup_method: entry.signup_method
          });
          if (histErr) {
            console.warn('Waitlist history insert warning:', histErr?.message || histErr);
          }
        } catch { /* history logging is non-critical */ }

        if (actingStaffId) {
          try {
            await logAction(AuditActions.WAITLIST_LEAVE, {
              venueId: entry.venue_id,
              staffId: actingStaffId,
              targetId: id,
              targetType: 'commander_waitlist',
              targetName: entry.player_name || 'Player',
              req
            });
          } catch { /* audit non-blocking */ }
        }

        return res.status(200).json({ success: true, data: { removed: true } });
      } catch (err) {
        console.warn('Waitlist delete error:', err);
        return res.status(500).json({
          success: false,
          error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
        });
      }
    }

    // ── PATCH and other write methods: require staff auth ──────────
    const staff = await guardWriteStaff(req, res); if (!staff) return;
    if (denyUnlessRole(res, staff, WAITLIST_ROLES, 'Changing The Waitlist')) return;

    if (req.method === 'PATCH') {
      try {
        const { data: target, error: targetErr } = await getSupabase()
          .from('commander_waitlist')
          .select('id, venue_id, status, notes, checked_in_at, call_expires_at, last_called_at, call_count, hold_expires_at, game_id, game_type, stakes')
          .eq('id', id)
          .maybeSingle();

        if (targetErr) {
          console.warn('Waitlist target lookup error:', targetErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Internal Server Error' }
          });
        }

        if (!target) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' }
          });
        }

        if (denyCrossVenue(res, staff, target, 'Waitlist Entry')) return;

        const body = req.body || {};
        if (
          ['no_show', 'cancelled'].includes(String(body.status || '').toLowerCase())
          && isClubJaqkProtectedDemoMutation(req, staff, target.venue_id)
          && (await shouldSimulateJaqkWaitlistRemoval(getSupabase(), target.venue_id, target.status))
        ) {
          return res.status(200).json({
            success: true,
            data: {
              dry_run: true,
              demo_protected: true,
              message: JAQK_SANDBOX_DRY_RUN_MESSAGE,
            },
          });
        }
        if (target.status === 'seated' || (body.expected_status !== undefined && body.expected_status !== target.status)) {
          return waitlistChanged(res);
        }
        if (body.status === 'no_show' && !['waiting', 'called'].includes(target.status)) return waitlistChanged(res);
        if (body.action === 'extend_call') {
          if (!target.call_expires_at || target.status !== 'called' || deadlineElapsed(target) ||
              Date.parse(target.call_expires_at) !== Date.parse(body.expected_call_expires_at)) return waitlistChanged(res);
          const deadline = new Date(Date.parse(target.call_expires_at) + 5 * 60000).toISOString();
          const { data, error } = await matchWaitlistVersion(getSupabase().from('commander_waitlist')
            .update({ call_expires_at: deadline }).eq('id', id).eq('venue_id', target.venue_id), target).select('*').maybeSingle();
          if (error && error.message !== 'WAITLIST_DEADLINE_ELAPSED') throw error;
          if (!data) return waitlistChanged(res);
          return res.status(200).json({ success: true, data });
        }
        const allowedFields = [
          'checked_in_at', 'notes', 'player_phone', 'game_type', 'stakes',
          'position', 'status'
        ];
        const updates = {};

        for (const key of allowedFields) {
          if (body[key] === undefined) continue;
          if (key === 'game_type') {
            updates[key] = String(body[key] || '').trim().toLowerCase();
          } else if (key === 'stakes') {
            updates[key] = String(body[key] || '').trim();
          } else if (key === 'position') {
            const pos = parseInt(body[key], 10);
            if (!Number.isInteger(pos) || pos < 0) {
              return res.status(400).json({
                success: false,
                error: { code: 'VALIDATION_ERROR', message: 'Position Must Be A Non-Negative Integer' }
              });
            }
            updates[key] = pos;
          } else if (key === 'status') {
            const nextStatus = String(body[key] || '').toLowerCase();
            if (!VALID_PATCH_STATUSES.has(nextStatus)) {
              return res.status(400).json({
                success: false,
                error: { code: 'VALIDATION_ERROR', message: 'Invalid Waitlist Status' }
              });
            }
            if (nextStatus === 'called' && !['waiting', 'called'].includes(target.status)) return waitlistChanged(res);
            updates[key] = storedWaitlistStatus(nextStatus);
          } else {
            updates[key] = body[key];
          }
        }

        if (Object.keys(updates).length === 0) {
          return res.status(400).json({
            success: false,
            error: { code: 'NO_UPDATES', message: 'No Valid Fields To Update' }
          });
        }

        // A list is one game. An entry waiting for a game in play keeps that game's
        // name (renaming only the waiting entries split four lists from their
        // tables on 2026-12-22); any other entry goes with the game in play under
        // its new name, or with none. The database refuses the same writes.
        if (updates.game_type !== undefined || updates.stakes !== undefined) {
          const plan = planEntryGameChange(await readCashWaitlistContext(getSupabase(), target.venue_id), target, updates);
          if (plan.refused) {
            return res.status(409).json({ success: false, error: { code: plan.refused, message: GAME_IN_PLAY_MESSAGE } });
          }
          if (plan.changed && !plan.unguarded) updates.game_id = plan.game_id;
        }

        // Restoring a name whose arrival hold expired (QA wave 2 A24): the
        // desk is vouching for the player, so the restore counts as checked
        // in; otherwise the old join time would expire them again at once.
        if (updates.status === 'waiting' && typeof target.notes === 'string' && target.notes.includes(HOLD_EXPIRED_NOTE)) {
          if (updates.notes === undefined) updates.notes = target.notes.replace(HOLD_EXPIRED_NOTE, '').replace(/\s+/g, ' ').trim() || null;
          if (updates.checked_in_at === undefined && !target.checked_in_at) updates.checked_in_at = new Date().toISOString();
        }

        const { data, error } = await matchWaitlistVersion(getSupabase()
          .from('commander_waitlist')
          .update(updates)
          .eq('id', id).eq('venue_id', target.venue_id), target)
          .select()
          .maybeSingle();

        if (error?.code === 'PWL04') return res.status(409).json({ success: false, error: { code: 'WAITLIST_GAME_CLOSED', message: 'This Waitlist Is Closed.' } });
        if (error?.message === 'WAITLIST_DEADLINE_ELAPSED') return waitlistChanged(res);
        if (isNameLockRefusal(error)) {
          return res.status(409).json({ success: false, error: { code: error.details, message: floorErrorMessage(error.message) } });
        }
        if (error) {
          console.warn('Waitlist update db error:', error);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Update Waitlist Entry' }
          });
        }

        if (!data) return waitlistChanged(res);
        if (staff?.id && data) {
          try {
            await logAction({ action: 'update', category: 'waitlist' }, {
              venueId: data.venue_id,
              staffId: staff.id,
              targetId: id,
              targetType: 'commander_waitlist',
              targetName: data.player_name || 'Player',
              changes: updates,
              req
            });
          } catch { /* audit non-blocking */ }
        }

        // Settings > SMS Timeout Template: a called player marked no-show gets
        // the room's timeout text, if SMS is on (wave-2 QA D-8).
        let timeoutSms = null;
        if (target.status === 'called' && String(body.status || '').toLowerCase() === 'no_show') {
          timeoutSms = await notifyWaitlistTimeout(getSupabase(), data);
        }

        const responseBody = { success: true, data, ...(timeoutSms ? { timeout_sms_sent: Boolean(timeoutSms.success) } : {}) };
        return res.status(200).json(responseBody);
      } catch (err) {
        try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
        console.error('Waitlist patch error:', err);
        return res.status(500).json({
          success: false,
          error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
        });
      }
    }

    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
    });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' } });
  }
}
