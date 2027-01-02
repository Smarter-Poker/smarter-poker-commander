/**
 * Single Tournament API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 3
 * GET /api/commander/tournaments/[id] - Get tournament details
 * PUT /api/commander/tournaments/[id] - Update tournament
 * DELETE /api/commander/tournaments/[id] - Cancel tournament
 */
import { withChipsIssued } from '../../../src/lib/commander/chipsIssued';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyTournamentToLeagues } from '../../../src/lib/commander/leagueStandings';
import { releaseEventTables } from '../../../src/lib/commander/releaseEventTables';
import { guardWriteStaff, verifyStaffSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { logAction } from '../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { structureRejection, normalizeStructure } from '../../../src/lib/commander/structureValidation';
// One copy of the payload shape rules. This file and its twin each carried a
// byte-identical private version, imported by nothing and free to drift - so a
// rule tightened on create would simply not apply on update.
import { validateTournamentPayload } from '../../../src/lib/commander/tournamentPayload';
import { hasTournamentShotClockSettings, tournamentShotClockSettingsPatch, tournamentShotClockTransitionError } from '../../../src/lib/commander/tournamentShotClock';
import { publishTournamentCoverage } from '../../../src/lib/commander/tournamentCoverage';
import { isEntrantRedacted } from '../../../src/lib/commander/tournamentMediaFeed';
import { denyNonDirector } from '../../../src/lib/commander/tournamentRoles';
import { validateSettingsPatch, applyTournamentSettingsPatch } from '../../../src/lib/commander/tournamentSettingsPatch';
import { fetchTournamentToolSwitches } from '../../../src/lib/commander/tournamentToolSwitches';
import { hasRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { isPreStart, refundTournamentMoney } from '../../../src/lib/commander/tournamentRefunds';

const ACTIVE_TOURNAMENT_STATUSES = ['running', 'paused', 'final_table'];
const CANCEL_PRE_START_ROLES = [...MANAGER_ROLES, 'dualrate'];
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isPublicTournamentRow, isClubJaqkSampleVenueId } from '../../../src/lib/commander/publicVisibility';
import {
  JAQK_SANDBOX_DRY_RUN_MESSAGE,
  isClubJaqkProtectedDemoMutation,
} from '../../../src/lib/commander/clubJaqkDemo24x7';

async function shouldSimulateJaqkTournamentClose(supabase, venueId, currentStatus) {
  const { data: liveRows, error: liveErr } = await supabase
    .from('commander_tournaments')
    .select('id, status')
    .eq('venue_id', venueId)
    .in('status', ['running', 'paused', 'final_table', 'registration', 'scheduled'])
    .limit(30);
  if (liveErr) {
    console.warn('[tournaments/id] demo running tournaments check warning:', liveErr.message || liveErr);
    return true;
  }
  const rows = Array.isArray(liveRows) ? liveRows : [];
  const runningCount = rows.filter((r) => ['running', 'paused', 'final_table'].includes(r.status)).length;
  const registeringCount = rows.filter((r) => ['registration', 'scheduled'].includes(r.status)).length;
  if (['running', 'paused', 'final_table'].includes(currentStatus)) {
    return runningCount <= 2;
  }
  if (['registration', 'scheduled'].includes(currentStatus)) {
    return registeringCount <= 1 || runningCount < 2;
  }
  return false;
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Privacy-safe public alias - "First L." from a stored full name, else "Player".
function publicAlias(name) {
  const n = (name || '').trim();
  if (!n) return 'Player';
  const parts = n.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0];
  const lastInitial = parts[parts.length - 1][0];
  return `${parts[0]} ${lastInitial.toUpperCase()}.`;
}

// Shared structure validation - rejects obviously invalid tournament payloads
// before they persist. `partial` mode only checks the fields actually provided.
// Auth: GET is PUBLIC (live clock page); writes require STAFF_WRITE.
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const _g = await guardWriteStaff(req, res); if (!_g) return;

    const { id } = req.query;

    if (!id) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' } });
    }

    if (req.method === 'GET') {
      return getTournament(req, res, id);
    }

    // PATCH is how the frontend sends status changes
    if (req.method === 'PATCH' || req.method === 'PUT') {
      // 2026-12-07 QA sweep: a dealer or cashier session could rewrite buy-in,
      // structure and payouts here. See src/lib/commander/tournamentRoles.js.
      if (denyNonDirector(res, _g)) return;
      return updateTournament(req, res, id, _g);
    }

    if (req.method === 'DELETE') {
      return cancelTournament(req, res, id, _g);
    }

    res.setHeader('Allow', ['GET', 'PUT', 'PATCH', 'DELETE']);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function getTournament(req, res, id) {
  try {
    const { data: storedTournament, error } = await getSupabase()
      .from('commander_tournaments')
      .select(`
        *,
        poker_venues (id, name, address, city, state, timezone, is_active, is_suppressed, canonical_venue_id),
        commander_tournament_entries (
          id,
          player_id,
          player_name,
          metadata, notes,
          status,
          current_chips,
          rebuy_count,
          addon_taken,
          finish_position,
          payout_amount,
          profiles (id, display_name, avatar_url)
        )
      `)
      .eq('id', id)
      .maybeSingle();

    if (error) throw error;
    const [tournament] = await withChipsIssued(getSupabase(), [storedTournament]);

    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    // The live clock page is PUBLIC. Only a signed staff session for THIS venue
    // sees raw player identities; everyone else gets a sanitized payload.
    const staffCheck = await verifyStaffSession(req);
    const isVenueStaff = !!(staffCheck && staffCheck.staff &&
      String(staffCheck.staff.venue_id) === String(tournament.venue_id));

    const isPublicForCaller = isClubJaqkSampleVenueId(tournament.venue_id)
      ? isPublicTournamentRow(tournament, { allowClubJaqkSampleVenue: true })
      : isPublicTournamentRow(tournament);
    if (!isVenueStaff && !isPublicForCaller) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    if (isVenueStaff) {
      res.setHeader('Cache-Control', 'private, no-store');
      const toolSwitches = await fetchTournamentToolSwitches(getSupabase(), tournament.venue_id);
      return res.status(200).json({ success: true, data: { tournament, tool_switches: toolSwitches } });
    }

    // Sanitized public payload - strip created_by and reduce entries to a
    // privacy-safe alias with chip/finish summary (no player_id / full name).
    const publicEntries = (tournament.commander_tournament_entries || []).map(e => {
      const prof = e.profiles || {};
      return {
        id: e.id,
        alias: isEntrantRedacted(e) ? 'Anonymous Player' : publicAlias(prof.display_name || e.player_name),
        avatar_url: isEntrantRedacted(e) ? null : prof.avatar_url || null,
        status: e.status,
        current_chips: e.current_chips,
        rebuy_count: e.rebuy_count,
        addon_taken: e.addon_taken,
        finish_position: e.finish_position,
        payout_amount: e.payout_amount
      };
    });

    // ALLOWLIST, not a blacklist.
    //
    // This used to be `const { created_by, commander_tournament_entries,
    // ...publicTournament } = tournament` over a `select('*')`, which shipped
    // every other column on the row to an unauthenticated caller. That
    // included:
    //   day_end_chip_counts - bag-and-tag writes { player_name, chips,
    //                         table_number, seat_number } per player, so this
    //                         was full names against exact overnight stacks;
    //   final_payouts       - negotiated deal amounts, carrying entry_id and
    //                         player_id per eliminate.js;
    //   settings            - clock_state and the room's internal config.
    //
    // A blacklist over `*` fails open by construction: every column added to
    // commander_tournaments in future would publish itself. index.js already
    // solved this with a PUBLIC_COLUMNS allowlist; this is the same field set,
    // so the two public surfaces cannot disagree.
    const PUBLIC_TOURNAMENT_FIELDS = [
      'id', 'venue_id', 'name', 'description', 'tournament_type', 'variant',
      'buyin_amount', 'buyin_fee', 'starting_chips', 'scheduled_start',
      'registration_opens', 'late_registration_levels', 'late_reg_open',
      'min_entries', 'max_entries', 'guaranteed_pool', 'actual_prizepool',
      'paying_places', 'payout_structure', 'blind_structure', 'break_schedule',
      'allows_rebuys', 'rebuy_amount', 'rebuy_chips', 'max_rebuys', 'rebuy_end_level',
      'allows_addon', 'addon_amount', 'addon_chips', 'addon_at_break', 'bounty_amount',
      'status', 'current_level', 'current_entries', 'players_remaining',
      'total_chips_in_play', 'average_stack', 'tables_remaining', 'hands_played',
      'actual_start', 'ended_at', 'series_id', 'leaderboard_id',
      'is_multi_day', 'total_days', 'current_day', 'flight_label', 'resume_time'
    ];
    const publicTournament = {};
    for (const k of PUBLIC_TOURNAMENT_FIELDS) {
      if (k in tournament) publicTournament[k] = tournament[k];
    }
    publicTournament.poker_venues = tournament.poker_venues || null;

    return res.status(200).json({
      success: true,
      // tool_switches: which Wave 3 tools the room switched off (no PII), so the
      // TV clock and public page hide them too.
      data: { tournament: { ...publicTournament, entries: publicEntries }, tool_switches: await fetchTournamentToolSwitches(getSupabase(), tournament.venue_id) }
    });
  } catch (error) {
    console.warn('Get tournament error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function updateTournament(req, res, id, staff) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    // staff is already validated by guardWriteStaff at the handler level
    if (!staff || staff === true) {
      return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } });
    }
    if (denyNonDirector(res, staff)) return;

    // Get tournament to verify it exists (settings is needed below so a
    // client-sent settings blob cannot clobber the live clock state)
    const { data: existing, error: fetchError } = await getSupabase()
      .from('commander_tournaments')
      .select('venue_id, tournament_type, status, actual_start, max_entries, settings, updated_at')
      .eq('id', id)
      .maybeSingle();

    if (fetchError || !existing) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    // Verify staff belongs to this venue (fail closed on missing/mismatched venue_id)
    if (denyCrossVenue(res, staff, existing)) return;

    if (
      (req.body?.status === 'cancelled' || req.body?.status === 'completed')
      && !['completed', 'cancelled'].includes(existing.status)
      && isClubJaqkProtectedDemoMutation(req, staff, existing.venue_id)
      && (await shouldSimulateJaqkTournamentClose(getSupabase(), existing.venue_id, existing.status))
    ) {
      return res.status(200).json({
        success: true,
        data: {
          dry_run: true,
          demo_protected: true,
          tournament: { ...existing, id, status: req.body.status },
          message: JAQK_SANDBOX_DRY_RUN_MESSAGE,
        },
      });
    }

    // Targeted settings save (2026-12-14): { settings_patch: { key: value } } changes only
    // those keys, compare-and-set on updated_at, so it can never erase another save.
    if (req.body && req.body.settings_patch !== undefined) {
      const otherFields = Object.keys(req.body).filter((k) => k !== 'settings_patch');
      if (otherFields.length > 0) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Send Settings Patch On Its Own' } });
      }
      const { patch, error: patchErr } = validateSettingsPatch(req.body.settings_patch);
      if (patchErr) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: patchErr } });
      }
      const result = await applyTournamentSettingsPatch(getSupabase(), { tournamentId: id, venueId: existing.venue_id, patch });
      if (result.notFound) {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      }
      if (result.conflict) {
        return res.status(409).json({ success: false, error: { code: 'SETTINGS_CHANGED', message: 'The Tournament Kept Changing. Nothing Was Saved, Please Try Again' } });
      }
      if (result.error?.code === 'SHOT_CLOCK_LOCKED') {
        return res.status(409).json({ success: false, error: { code: result.error.code, message: result.error.message } });
      }
      if (result.error) throw result.error;
      await logAction({ action: 'update_tournament_settings', category: 'tournament' }, {
        venueId: existing.venue_id,
        staffId: staff.id,
        targetId: id,
        targetType: 'commander_tournaments',
        targetName: 'Tournament Settings',
        changes: { settings_patch: patch },
        req,
      });
      return res.status(200).json({ success: true, data: { id, settings: result.settings, updated_at: result.updated_at } });
    }

    // Validate buyin_amount and buyin_fee allow $0 freerolls but reject negative numbers
    if (req.body.buyin_amount !== undefined && req.body.buyin_amount !== null) {
      const b = Number(req.body.buyin_amount);
      if (!Number.isFinite(b) || b < 0) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Buy-In Amount Must Be Zero Or Greater' } });
      }
    }
    if (req.body.buyin_fee !== undefined && req.body.buyin_fee !== null) {
      const f = Number(req.body.buyin_fee);
      if (!Number.isFinite(f) || f < 0) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'House Fee Must Be Zero Or Greater' } });
      }
    }

    // Reject obviously invalid structures before persisting. Only provided
    // fields are checked; the entries cap falls back to the stored max_entries.
    const structErr = validateTournamentPayload(
      { ...req.body, max_entries: (req.body.max_entries !== undefined ? req.body.max_entries : existing.max_entries) },
      { partial: true }
    );
    if (structErr) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: structErr } });
    }

    // Deep structure gate. Only runs when a structure is actually being sent,
    // so a status-only PATCH on an event with a legacy structure is untouched,
    // but nobody can SAVE blinds that go down, a 0-minute level, an ante above
    // the big blind, or a break on row one.
    const blindRejection = structureRejection(req.body.blind_structure);
    if (blindRejection) {
      return res.status(400).json({ success: false, error: blindRejection });
    }

    // Guard privileged lifecycle & financial overrides on PUT/PATCH so generic
    // updates cannot bypass DELETE's role/completed-event checks or let low-privilege
    // staff rewrite final payouts or actual prize pools.
    const isCancelling = req.body.status === 'cancelled';

    if (isCancelling) {
      if (existing.status === 'completed') {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Cannot Cancel A Completed Tournament' }
        });
      }
      const isActiveEvent = ACTIVE_TOURNAMENT_STATUSES.includes(existing.status);
      const requiredRoles = isActiveEvent ? MANAGER_ROLES : CANCEL_PRE_START_ROLES;
      if (!hasRole(staff, requiredRoles)) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: isActiveEvent
              ? 'Only Owners And Managers Can Cancel An Active Tournament'
              : 'Only Owners, Managers, And Dual Rate Staff Can Cancel Tournaments'
          }
        });
      }
    }

    if (existing.status === 'completed' && req.body.status !== undefined && req.body.status !== 'completed') {
      if (!hasRole(staff, MANAGER_ROLES)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Only Owners And Managers Can Change A Completed Tournament Status' }
        });
      }
    }

    if ((req.body.final_payouts !== undefined || req.body.actual_prizepool !== undefined) &&
        !hasRole(staff, MANAGER_ROLES)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Only Owners And Managers Can Override Final Payouts Or Actual Prize Pool' }
      });
    }

    // 2026-08-20 audit fix: this spread the WHOLE request body into the UPDATE
    // and only removed four keys. The TD screen round-trips the tournament
    // object, which carries embedded relations (poker_venues,
    // commander_tournament_entries) and read-only aggregates - PostgREST rejects
    // any unknown column, so a plain "save" 500'd. Allowlist the real,
    // editable columns instead.
    const EDITABLE_COLUMNS = [
      'name', 'description', 'tournament_type', 'variant',
      'buyin_amount', 'buyin_fee', 'starting_chips',
      'scheduled_start', 'registration_opens', 'late_registration_levels', 'late_reg_open',
      'min_entries', 'max_entries', 'guaranteed_pool',
      'blind_structure', 'break_schedule', 'payout_structure', 'paying_places',
      'allows_rebuys', 'rebuy_amount', 'rebuy_chips', 'max_rebuys', 'rebuy_end_level',
      'allows_addon', 'addon_amount', 'addon_chips', 'addon_at_break',
      'bounty_amount', 'broadcast_to_smarter', 'series_id', 'leaderboard_id',
      'settings', 'status', 'current_level', 'actual_start', 'ended_at',
      'actual_prizepool', 'final_payouts',
      'is_multi_day', 'total_days', 'current_day', 'flight_label', 'resume_time',
      'day_end_chip_counts', 'parent_tournament_id', 'engine_id',
    ];

    const updates = { updated_at: new Date().toISOString() };
    for (const key of EDITABLE_COLUMNS) {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    }

    if (isCancelling && !updates.ended_at) {
      updates.ended_at = new Date().toISOString();
    }

    // Persist the canonical key shape. A client sending the legacy
    // { small, big } rows used to store a structure no screen could read.
    if (updates.blind_structure !== undefined) {
      updates.blind_structure = normalizeStructure(updates.blind_structure);
    }

    if (Object.keys(updates).length === 1) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'No Editable Fields Were Provided' } });
    }

    // Clock state lives at settings.clock_state and is written atomically by
    // the clock endpoints. A whole-settings update from this generic route
    // must never clobber the live clock, so the stored clock_state is carried
    // over into any client-sent settings blob.
    if (updates.settings !== undefined) {
      const shotClockError = tournamentShotClockTransitionError(existing, updates.settings);
      if (shotClockError) {
        return res.status(409).json({ success: false, error: { code: shotClockError.code, message: shotClockError.message } });
      }
      if (updates.settings && typeof updates.settings === 'object' && !Array.isArray(updates.settings)) {
        updates.settings = tournamentShotClockSettingsPatch(existing.settings, updates.settings);
      }
      const storedClockState = (existing.settings || {}).clock_state;
      if (updates.settings && typeof updates.settings === 'object' && storedClockState !== undefined) {
        updates.settings = { ...updates.settings, clock_state: storedClockState };
      }
    }

    // This appearance setting has its own audited settings_patch. A general
    // settings form left open on another tablet must not revert a later pick.
    const mysterySettingsWrite = existing.tournament_type === 'mystery_bounty' && updates.settings !== undefined;
    if (mysterySettingsWrite) {
      if (!updates.settings || typeof updates.settings !== 'object' || Array.isArray(updates.settings)) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Settings Must Be An Object' } });
      }
      if (existing.settings?.mystery_chest_theme != null) {
        updates.settings.mystery_chest_theme = existing.settings.mystery_chest_theme;
      } else {
        delete updates.settings.mystery_chest_theme;
      }
    }
    const checkRevision = mysterySettingsWrite || hasTournamentShotClockSettings(updates.settings);
    let write = getSupabase()
      .from('commander_tournaments')
      .update(updates)
      .eq('id', id);
    // Starting the event must win over a stale attempt to opt it into a shot
    // clock. The caller reloads a conflicting form instead of overwriting it.
    if (checkRevision) write = existing.updated_at == null
      ? write.is('updated_at', null)
      : write.eq('updated_at', existing.updated_at);
    const { data: tournament, error } = await write
      .select()
      .maybeSingle();

    if (error) throw error;
    if (checkRevision && !tournament) {
      return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'The Tournament Changed. Reload Its Settings And Try Again' } });
    }

    if (updates.broadcast_to_smarter === true && tournament?.status !== 'cancelled') {
      try {
        const { error: venueFlagErr } = await getSupabase()
          .from('poker_venues')
          .update({ has_tournaments: true })
          .eq('id', existing.venue_id)
          .neq('has_tournaments', true);
        if (venueFlagErr) {
          console.warn('[tournaments/[id]] has_tournaments sync warning:', venueFlagErr.message || venueFlagErr);
        }
      } catch (venueFlagErr) {
        console.warn('[tournaments/[id]] has_tournaments sync warning:', venueFlagErr?.message || venueFlagErr);
      }
    }

    // Audit log (guard: .maybeSingle() can return null even without error)
    await logAction({ action: isCancelling ? 'cancel_tournament' : 'update_tournament', category: 'tournament' }, {
      venueId: existing.venue_id,
      staffId: staff.id,
      targetId: id,
      targetType: 'commander_tournaments',
      targetName: tournament?.name || 'Tournament',
      changes: updates,
      req
    });

    // 2026-12-07 wave 2: a cancel sent as PUT { status: 'cancelled' } (the
    // generic save) skipped the refund the DELETE route does, so the drawer
    // kept counting every buy-in of an event that never ran. Same rule here:
    // cancelled before play, every buy-in is voided and the entries cancelled.
    let refund = null;
    if (isCancelling && tournament?.status === 'cancelled' && isPreStart(existing.status)) {
      try {
        refund = await refundTournamentMoney(getSupabase(), {
          tournamentId: id,
          venueId: existing.venue_id,
          staffId: staff.id,
          reason: 'Tournament Cancelled Before Start'
        });
        const { error: entErr } = await getSupabase()
          .from('commander_tournament_entries')
          .update({ status: 'cancelled', cancelled_at: new Date().toISOString(), notes: 'Tournament cancelled, buy-in refunded' })
          .eq('tournament_id', id)
          .in('status', ['registered', 'alternate', 'seated']);
        if (entErr) console.error('[tournaments/[id]] PUT cancel: entry update failed', entErr.message || entErr);
      } catch (refundErr) {
        console.error('[tournaments/[id]] PUT cancel: refund failed', refundErr?.message || refundErr);
        refund = { error: 'Refund Not Recorded. Void The Buy-Ins From The Cashier Screen.' };
      }
    }

    // Wave 2: an event that ends here (completed or cancelled) gives its tables back.
    if (['completed', 'cancelled'].includes(tournament?.status) && !['completed', 'cancelled'].includes(existing.status)) {
      try {
        await releaseEventTables(getSupabase(), { tournamentId: id, venueId: existing.venue_id });
      } catch (relErr) {
        console.error('[tournaments/[id]] releasing tables failed', relErr?.message || relErr);
      }
    }

    // B-28 (2026-12-07): an event closed from the settings/TD "End" control
    // counts toward the room's active leagues, same as one played out to a
    // winner. Idempotent; a failure never undoes the save.
    if (tournament?.status === 'completed' && existing.status !== 'completed') {
      try {
        await applyTournamentToLeagues(getSupabase(), id);
      } catch (leagueErr) {
        console.error('[tournaments/[id]] league standings update failed', leagueErr?.message || leagueErr);
      }
    }

    const coverage = tournament?.status === 'completed' && (existing.status !== 'completed' || updates.actual_prizepool !== undefined)
      ? await publishTournamentCoverage(getSupabase(), id, existing.venue_id)
      : null;
    const responseBody = { success: true, data: { tournament, ...(coverage ? { coverage } : {}), ...(refund ? { refund } : {}) } };
    return res.status(200).json(responseBody);
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('Update tournament error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function cancelTournament(req, res, id, staff) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    // staff is already validated by guardWriteStaff at the handler level
    if (!staff || staff === true) {
      return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } });
    }

    // Only owners/managers/admins/dualrate can cancel pre-start; active events require manager role
    if (!hasRole(staff, CANCEL_PRE_START_ROLES)) {
      return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Only Owners, Managers, And Dual Rate Staff Can Cancel Tournaments' } });
    }

    // Get tournament
    const { data: existing, error: fetchError } = await getSupabase()
      .from('commander_tournaments')
      .select('venue_id, status')
      .eq('id', id)
      .maybeSingle();

    if (fetchError || !existing) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }

    // Verify staff belongs to this venue (fail closed on missing/mismatched venue_id)
    if (denyCrossVenue(res, staff, existing)) return;

    if (isClubJaqkProtectedDemoMutation(req, staff, existing.venue_id)) {
      return res.status(403).json({
        success: false,
        demo_protected: true,
        error: 'Canonical Club JAQK Sample Tournaments Cannot Be Deleted In Shared 24/7 Demo Mode.',
      });
    }

    if (existing.status === 'completed') {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Cannot Cancel A Completed Tournament' } });
    }

    if (ACTIVE_TOURNAMENT_STATUSES.includes(existing.status) && !hasRole(staff, MANAGER_ROLES)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Only Owners And Managers Can Cancel An Active Tournament' }
      });
    }

    const { data: tournament, error } = await getSupabase()
      .from('commander_tournaments')
      .update({
        status: 'cancelled',
        ended_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      })
      .eq('id', id)
      .select()
      .maybeSingle();

    if (error) throw error;

    // 2026-12-07 QA sweep (money): a cancel before play refunds every buy-in.
    // See src/lib/commander/tournamentRefunds.js.
    let refund = null;
    if (isPreStart(existing.status)) {
      try {
        refund = await refundTournamentMoney(getSupabase(), {
          tournamentId: id,
          venueId: existing.venue_id,
          staffId: staff.id,
          reason: 'Tournament Cancelled Before Start'
        });
        const { error: entErr } = await getSupabase()
          .from('commander_tournament_entries')
          .update({ status: 'cancelled', cancelled_at: new Date().toISOString(), notes: 'Tournament cancelled, buy-in refunded' })
          .eq('tournament_id', id)
          .in('status', ['registered', 'alternate', 'seated']);
        if (entErr) console.error('[tournaments/[id]] cancel: entry update failed', entErr.message || entErr);
      } catch (refundErr) {
        console.error('[tournaments/[id]] cancel: refund failed', refundErr?.message || refundErr);
        refund = { error: 'Refund Not Recorded. Void The Buy-Ins From The Cashier Screen.' };
      }
    }

    // Wave 2: a cancelled event gives its tables back.
    try {
      await releaseEventTables(getSupabase(), { tournamentId: id, venueId: existing.venue_id });
    } catch (relErr) {
      console.error('[tournaments/[id]] cancel: releasing tables failed', relErr?.message || relErr);
    }

    // Audit log (guard: .maybeSingle() can return null even without error)
    await logAction({ action: 'cancel_tournament', category: 'tournament' }, {
      venueId: existing.venue_id,
      staffId: staff.id,
      targetId: id,
      targetType: 'commander_tournaments',
      targetName: tournament?.name || 'Tournament',
      req
    });

    return res.status(200).json({ success: true, data: { tournament, refund, message: 'Tournament Cancelled' } });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Cancel tournament error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
