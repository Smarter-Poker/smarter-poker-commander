/**
 * PokerGFX / RFID Stream Table Hand Ingest Webhook
 * POST /api/commander/public/rfid-hand-ingest
 *
 * Authenticates via Venue External API Key (`x-commander-api-key` or
 * `Authorization: Bearer cmd_live_*` with `games:write` or `tournaments:write` scope)
 * and persists RFID-captured live stream hands into `commander_hand_history`
 * (`rfid_captured: true`) with a mandatory 15-minute anti-cheating hole-card
 * broadcast embargo (`player_cards.embargo_until`, configurable 15–120 minutes).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { extractCommanderApiKey, verifyCommanderApiKey, verifyStaffSession } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const MIN_STREAM_DELAY_MINUTES = 15;
const MAX_STREAM_DELAY_MINUTES = 120;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CARD_RE = /^(?:10|[2-9TJQKA])[cdhs]$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/rfid-hand-ingest');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function normalizeBoardCards(rawBoard) {
  const list = Array.isArray(rawBoard)
    ? rawBoard
    : typeof rawBoard === 'string'
      ? rawBoard.trim().split(/[\s,]+/)
      : [];
  return list
    .map((c) => String(c || '').trim())
    .filter((c) => CARD_RE.test(c))
    .slice(0, 7);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' },
      });
    }

    // Authenticate via scoped venue API key (`games:write` or `tournaments:write`) or signed staff session
    let authResult;
    if (extractCommanderApiKey(req)) {
      authResult = await verifyCommanderApiKey(req, 'games:write');
      if (authResult.error && authResult.error.code === 'API_KEY_SCOPE_FORBIDDEN') {
        authResult = await verifyCommanderApiKey(req, 'tournaments:write');
      }
    } else {
      authResult = await verifyStaffSession(req);
    }

    if (authResult?.error || !authResult?.staff) {
      const status = authResult?.error?.status || 401;
      return res.status(status).json({
        success: false,
        error: authResult?.error || { code: 'AUTH_REQUIRED', message: 'Valid Commander API Key Or Staff Session Required' },
      });
    }

    const venueId = Number(authResult.staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(403).json({
        success: false,
        error: { code: 'NO_VENUE', message: 'Authorized Identity Is Not Scoped To A Valid Venue' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (body.venue_id !== undefined && body.venue_id !== null && Number(body.venue_id) !== venueId) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Cannot Ingest RFID Hand History For Another Venue' },
      });
    }

    const handNumber = body.hand_number !== undefined && body.hand_number !== null ? parseInt(body.hand_number, 10) : null;
    if (handNumber !== null && (!Number.isInteger(handNumber) || handNumber < 0)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_HAND_NUMBER', message: 'hand_number Must Be A Non-Negative Integer' },
      });
    }

    const tableId = typeof body.table_id === 'string' && UUID_RE.test(body.table_id) ? body.table_id : null;
    const gameId = typeof body.game_id === 'string' && UUID_RE.test(body.game_id) ? body.game_id : null;
    const potSize = Math.max(0, Math.round((Number(body.pot_size ?? body.total_pot ?? 0) || 0) * 100) / 100);
    const board = normalizeBoardCards(body.board || body.board_cards);

    // Enforce minimum 15-minute anti-cheating broadcast delay (never < 15m!)
    const requestedDelayMin = Number(body.delay_minutes);
    const delayMinutes = Number.isFinite(requestedDelayMin)
      ? Math.max(MIN_STREAM_DELAY_MINUTES, Math.min(MAX_STREAM_DELAY_MINUTES, Math.round(requestedDelayMin)))
      : MIN_STREAM_DELAY_MINUTES;
    const nowMs = Date.now();
    const embargoUntil = new Date(nowMs + delayMinutes * 60_000).toISOString();

    const rawSeats = Array.isArray(body.players || body.seats)
      ? (body.players || body.seats).slice(0, 10)
      : body.player_cards && typeof body.player_cards === 'object'
        ? body.player_cards
        : [];
    const actions = Array.isArray(body.actions) ? body.actions.slice(0, 300) : [];
    const winners = Array.isArray(body.winners)
      ? body.winners.slice(0, 10)
      : body.winners && typeof body.winners === 'object'
        ? body.winners
        : null;

    const supabase = getSupabase();

    // Verify table_id belongs to this venue when provided
    if (tableId) {
      const { data: tableRow, error: tableErr } = await supabase
        .from('commander_tables')
        .select('id')
        .eq('id', tableId)
        .eq('venue_id', venueId)
        .maybeSingle();
      if (tableErr) throw tableErr;
      if (!tableRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'TABLE_NOT_FOUND', message: 'Table Not Found At This Venue' },
        });
      }
    }

    const playerCardsEnvelope = {
      source: String(body.source || 'pokergfx_rfid').slice(0, 40),
      embargo_until: embargoUntil,
      delay_minutes: delayMinutes,
      ingested_at: new Date(nowMs).toISOString(),
      seats: rawSeats,
    };

    const { data: inserted, error: insertErr } = await supabase
      .from('commander_hand_history')
      .insert({
        venue_id: venueId,
        table_id: tableId,
        game_id: gameId,
        hand_number: handNumber,
        board,
        pot_size: potSize,
        player_cards: playerCardsEnvelope,
        actions,
        winners,
        rfid_captured: true,
      })
      .select('id, venue_id, table_id, game_id, hand_number, pot_size, rfid_captured, created_at')
      .maybeSingle();

    if (insertErr) throw insertErr;

    return res.status(201).json({
      success: true,
      data: {
        hand: inserted,
        embargo_until: embargoUntil,
        delay_minutes: delayMinutes,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[rfid-hand-ingest] reportApiError failed:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[rfid-hand-ingest] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Ingest RFID Hand History' },
      });
    }
  }
}
