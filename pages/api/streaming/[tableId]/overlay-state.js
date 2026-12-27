/**
 * Zero-Install 1920x1080 OBS / vMix Transparent RFID Stream Overlay State API
 * Phase 3 Wave 2 - Item #14
 *
 * GET /api/commander/streaming/[tableId]/overlay-state
 *
 * Authenticates EITHER:
 *  1. Signed staff supervisor session (`verifyStaffSession` + `SUPERVISOR_ROLES` + `denyCrossVenue`), OR
 *  2. Constant-time read-only `overlay_key` HMAC derived from `commander_venue_settings.rfid_ingest_key_hash`
 *     so OBS Studio / vMix Browser Sources can render without exposing any write credential.
 *
 * CRITICAL SECURITY INVARIANT:
 * Calls `buildDelaySafeOverlayState` to enforce `rfid_delay_minutes`. Whenever
 * `nowMs - Date.parse(hand.recorded_at) < delayMinutes * 60000`, `hole_cards_embargoed: true`
 * and ALL unshown hole cards are stripped to `['??', '??']` server-side before leaving this route.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { verifyStaffSession } from '../../../../src/lib/commander/auth';
import { SUPERVISOR_ROLES, denyUnlessRole } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { withChipsIssued } from '../../../../src/lib/commander/chipsIssued';
import {
  DEFAULT_OVERLAY_DELAY_MINUTES,
  buildDelaySafeOverlayState,
  deriveStreamOverlayKey,
  verifyStreamOverlayKey,
} from '../../../../src/lib/commander/streamOverlayEmbargo';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('streaming/[tableId]/overlay-state');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const tableParam = typeof req.query?.tableId === 'string' ? req.query.tableId.trim() : '';
    if (!tableParam) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Table Identifier Is Required' },
      });
    }

    const sb = getSupabase();
    const isNumericTable = /^\d+$/.test(tableParam);
    const requestedVenueId = Number(req.query?.venue_id || 0);

    let tableQuery = sb
      .from('commander_tables')
      .select('id, venue_id, table_number, table_name, game_type, stakes, max_seats, mode, tournament_id, status');

    if (isNumericTable) {
      if (!Number.isInteger(requestedVenueId) || requestedVenueId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'venue_id Is Required When Addressing By table_number' },
        });
      }
      tableQuery = tableQuery.eq('venue_id', requestedVenueId).eq('table_number', Number(tableParam));
    } else {
      tableQuery = tableQuery.eq('id', tableParam);
    }

    const { data: tableRow, error: tableErr } = await tableQuery.maybeSingle();
    if (tableErr) throw tableErr;
    if (!tableRow) {
      return res.status(404).json({
        success: false,
        error: { code: 'TABLE_NOT_FOUND', message: 'Table Not Found' },
      });
    }

    const venueId = Number(tableRow.venue_id);
    const { data: settingsRow, error: settingsErr } = await sb
      .from('commander_venue_settings')
      .select('venue_id, rfid_ingest_key_hash, rfid_delay_minutes')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (settingsErr) throw settingsErr;

    // Authenticate via OBS overlay_key OR signed staff session
    const candidateOverlayKey = typeof req.query?.overlay_key === 'string'
      ? req.query.overlay_key.trim()
      : typeof req.headers?.['x-overlay-key'] === 'string'
        ? req.headers['x-overlay-key'].trim()
        : '';

    let authorizedStaff = null;
    let isOverlayKeyAuth = false;

    if (
      candidateOverlayKey
      && settingsRow?.rfid_ingest_key_hash
      && verifyStreamOverlayKey({
        rfidIngestKeyHash: settingsRow.rfid_ingest_key_hash,
        venueId,
        candidateOverlayKey,
      })
    ) {
      isOverlayKeyAuth = true;
    } else {
      const staffAuth = await verifyStaffSession(req);
      if (staffAuth?.error || !staffAuth?.staff) {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Valid Staff Session Or Signed OBS overlay_key Is Required' },
        });
      }
      authorizedStaff = staffAuth.staff;
      if (denyUnlessRole(res, authorizedStaff, SUPERVISOR_ROLES, 'RFID Stream Overlay Feed')) return;
      if (denyCrossVenue(res, authorizedStaff, { venue_id: venueId }, 'RFID Stream Overlay Feed')) return;
    }

    const venueDelay = Number.isFinite(Number(settingsRow?.rfid_delay_minutes))
      ? Math.max(0, Number(settingsRow.rfid_delay_minutes))
      : DEFAULT_OVERLAY_DELAY_MINUTES;

    // Load stream row override delay (never allowed below venue rfid_delay_minutes floor!)
    const { data: streamRow, error: streamErr } = await sb
      .from('commander_streams')
      .select('id, status, delay_minutes, overlay_config')
      .eq('venue_id', venueId)
      .eq('table_id', tableRow.id)
      .maybeSingle();
    if (streamErr) throw streamErr;

    const streamDelay = Number.isFinite(Number(streamRow?.delay_minutes))
      ? Number(streamRow.delay_minutes)
      : venueDelay;
    const effectiveDelayMinutes = Math.max(venueDelay, streamDelay);

    const nowMs = Date.now();
    const delayCutoffIso = new Date(nowMs - effectiveDelayMinutes * 60_000).toISOString();

    // Fetch latest delayed-eligible hand first; if none has cleared the delay yet,
    // fetch the newest captured hand so `buildDelaySafeOverlayState` returns its
    // embargoed masked representation (`hole_cards_embargoed: true`, `['??', '??']`).
    const [clearedHandsRes, latestHandsRes] = await Promise.all([
      sb
        .from('commander_hand_history')
        .select('id, hand_number, board, pot_size, player_cards, winners, rfid_captured, created_at')
        .eq('venue_id', venueId)
        .eq('table_id', tableRow.id)
        .eq('rfid_captured', true)
        .lte('created_at', delayCutoffIso)
        .order('created_at', { ascending: false })
        .limit(1),
      sb
        .from('commander_hand_history')
        .select('id, hand_number, board, pot_size, player_cards, winners, rfid_captured, created_at')
        .eq('venue_id', venueId)
        .eq('table_id', tableRow.id)
        .eq('rfid_captured', true)
        .order('created_at', { ascending: false })
        .limit(1),
    ]);

    if (clearedHandsRes.error) throw clearedHandsRes.error;
    if (latestHandsRes.error) throw latestHandsRes.error;

    const selectedHand =
      (Array.isArray(clearedHandsRes.data) && clearedHandsRes.data[0])
      || (Array.isArray(latestHandsRes.data) && latestHandsRes.data[0])
      || null;

    let clockSummary = null;
    if (tableRow.tournament_id) {
      const { data: rawTourney, error: tourneyErr } = await sb
        .from('commander_tournaments')
        .select('id, name, status, starting_chips, rebuy_chips, addon_chips, current_entries, current_level, level_time_remaining, players_remaining, total_chips_in_play, average_stack, blind_structure, updated_at')
        .eq('id', tableRow.tournament_id)
        .maybeSingle();
      if (!tourneyErr && rawTourney) {
        const [tourney] = await withChipsIssued(sb, [rawTourney]);
        const structure = Array.isArray(tourney.blind_structure) ? tourney.blind_structure : [];
        const lvl = structure[Number(tourney.current_level) || 0] || null;
        clockSummary = {
          tournament_id: tourney.id,
          tournament_name: tourney.name,
          current_level: (Number(tourney.current_level) || 0) + 1,
          level_time_remaining: tourney.level_time_remaining ?? null,
          small_blind: lvl?.small_blind ?? null,
          big_blind: lvl?.big_blind ?? null,
          ante: lvl?.ante ?? null,
          players_remaining: tourney.players_remaining ?? null,
          average_stack: tourney.average_stack ?? null,
        };
      }
    }

    const overlayState = buildDelaySafeOverlayState({
      hand: selectedHand
        ? {
            ...selectedHand,
            recorded_at: selectedHand.player_cards?.ingested_at || selectedHand.created_at,
          }
        : null,
      table: tableRow,
      clock: clockSummary,
      delayMinutes: effectiveDelayMinutes,
      nowMs,
    });

    // Only authenticated staff supervisors receive the derived read-only OBS URL key
    const obsOverlayKey =
      !isOverlayKeyAuth && authorizedStaff && settingsRow?.rfid_ingest_key_hash
        ? deriveStreamOverlayKey(settingsRow.rfid_ingest_key_hash, venueId)
        : undefined;

    return res.status(200).json({
      success: true,
      data: {
        ...overlayState,
        stream_status: streamRow?.status || 'offline',
        ...(obsOverlayKey ? { obs_overlay_key: obsOverlayKey } : {}),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/streaming/[tableId]/overlay-state] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
