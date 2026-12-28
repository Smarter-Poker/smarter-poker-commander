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
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { extractCommanderApiKey, verifyCommanderApiKey, verifyStaffSession } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { fireServerVenuePulse } from '../../../src/lib/commander/venueRealtimePulse';

const MIN_STREAM_DELAY_MINUTES = 15;
const DEFAULT_STREAM_DELAY_MINUTES = 15;
const MAX_STREAM_DELAY_MINUTES = 120;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CARD_RE = /^(?:10|[2-9TJQKA])[cdhs]$/i;

function verifySha256HexTimingSafe(storedHex, candidateSecret) {
  if (typeof storedHex !== 'string' || !/^[0-9a-f]{64}$/i.test(storedHex.trim())) return false;
  if (typeof candidateSecret !== 'string' || !candidateSecret.trim()) return false;
  const expectedBuf = Buffer.from(storedHex.trim().toLowerCase(), 'hex');
  const actualBuf = crypto.createHash('sha256').update(candidateSecret.trim(), 'utf8').digest();
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/rfid-hand-ingest');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function normalizeRfidSeats(rawInput) {
  if (!Array.isArray(rawInput)) {
    return rawInput && typeof rawInput === 'object' ? rawInput : [];
  }
  return rawInput.slice(0, 10).map((s) => {
    if (!s || typeof s !== 'object') return s;
    const { name: rawName, seat: rawSeat, ...rest } = s;
    const num = Number(s.seat_number ?? rawSeat);
    const seatNumber = Number.isFinite(num) && num > 0 ? Math.trunc(num) : null;
    const candidateName = s.player_name ?? rawName ?? null;
    const playerName = candidateName !== null && candidateName !== undefined && String(candidateName).trim() !== ''
      ? String(candidateName).trim()
      : null;
    return {
      ...rest,
      seat_number: seatNumber,
      player_name: playerName,
    };
  });
}

export function normalizeRfidActions(rawActions) {
  if (!Array.isArray(rawActions)) return [];
  return rawActions.slice(0, 300).map((a) => {
    if (!a || typeof a !== 'object') return a;
    const { name: _rawName, seat: rawSeat, ...rest } = a;
    const num = Number(a.seat_number ?? rawSeat);
    const seatNumber = Number.isFinite(num) && num > 0 ? Math.trunc(num) : null;
    return {
      ...rest,
      seat_number: seatNumber,
      ...(a.player_name !== undefined || _rawName !== undefined
        ? {
            player_name: (a.player_name ?? _rawName) !== null && (a.player_name ?? _rawName) !== undefined
              ? String(a.player_name ?? _rawName).trim() || null
              : null,
          }
        : {}),
    };
  });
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

    const supabase = getSupabase();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawRfidKey = req.headers?.['x-rfid-ingest-key'];
    const rfidIngestKey = Array.isArray(rawRfidKey) ? rawRfidKey[0] : rawRfidKey;

    let venueId = null;
    let configuredVenueDelayMinutes = null;

    if (typeof rfidIngestKey === 'string' && rfidIngestKey.trim()) {
      const candidateHash = crypto.createHash('sha256').update(rfidIngestKey.trim(), 'utf8').digest('hex');
      const requestedVenueId = Number(body.venue_id ?? req.query?.venue_id ?? 0);
      let settingsRow = null;

      if (Number.isInteger(requestedVenueId) && requestedVenueId > 0) {
        const { data, error } = await supabase
          .from('commander_venue_settings')
          .select('venue_id, rfid_ingest_key_hash, rfid_delay_minutes')
          .eq('venue_id', requestedVenueId)
          .maybeSingle();
        if (error) throw error;
        settingsRow = data;
      } else {
        const { data, error } = await supabase
          .from('commander_venue_settings')
          .select('venue_id, rfid_ingest_key_hash, rfid_delay_minutes')
          .eq('rfid_ingest_key_hash', candidateHash)
          .limit(1)
          .maybeSingle();
        if (error) throw error;
        settingsRow = data;
      }

      if (!settingsRow || !verifySha256HexTimingSafe(settingsRow.rfid_ingest_key_hash, rfidIngestKey)) {
        return res.status(401).json({
          success: false,
          error: { code: 'INVALID_RFID_KEY', message: 'Invalid Or Revoked RFID Ingest Key' },
        });
      }

      venueId = Number(settingsRow.venue_id);
      if (Number.isFinite(Number(settingsRow.rfid_delay_minutes))) {
        configuredVenueDelayMinutes = Number(settingsRow.rfid_delay_minutes);
      }
    } else {
      // Fallback: authenticate via scoped venue API key (`games:write` or `tournaments:write`) or signed staff session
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
          error: authResult?.error || { code: 'AUTH_REQUIRED', message: 'Valid RFID Key, Commander API Key, Or Staff Session Required' },
        });
      }

      venueId = Number(authResult.staff.venue_id);
      if (Number.isInteger(venueId) && venueId > 0) {
        try {
          const { data: vsRow, error: vsErr } = await supabase
            .from('commander_venue_settings')
            .select('rfid_delay_minutes')
            .eq('venue_id', venueId)
            .maybeSingle();
          if (vsErr) console.warn('[rfid-hand-ingest] venue settings warning:', vsErr.message);
          if (vsRow && Number.isFinite(Number(vsRow.rfid_delay_minutes))) {
            configuredVenueDelayMinutes = Number(vsRow.rfid_delay_minutes);
          }
        } catch { /* non-fatal in isolated mocks */ }
      }
    }

    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(403).json({
        success: false,
        error: { code: 'NO_VENUE', message: 'Authorized Identity Is Not Scoped To A Valid Venue' },
      });
    }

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

    // Enforce venue-configured anti-cheating broadcast delay (5–120m, default 15m)
    const venueFloorDelay = configuredVenueDelayMinutes !== null
      ? Math.max(MIN_STREAM_DELAY_MINUTES, Math.min(MAX_STREAM_DELAY_MINUTES, Math.round(configuredVenueDelayMinutes)))
      : DEFAULT_STREAM_DELAY_MINUTES;
    const requestedDelayMin = Number(body.delay_minutes);
    const delayMinutes = Number.isFinite(requestedDelayMin)
      ? Math.max(venueFloorDelay, Math.min(MAX_STREAM_DELAY_MINUTES, Math.round(requestedDelayMin)))
      : venueFloorDelay;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const embargoUntil = new Date(nowMs + delayMinutes * 60_000).toISOString();

    const rawSeatsInput = Array.isArray(body.players || body.seats)
      ? (body.players || body.seats)
      : body.player_cards && typeof body.player_cards === 'object'
        ? (Array.isArray(body.player_cards.seats) ? body.player_cards.seats : body.player_cards)
        : [];
    const rawSeats = normalizeRfidSeats(rawSeatsInput);
    const actions = normalizeRfidActions(body.actions);
    const winners = Array.isArray(body.winners)
      ? body.winners.slice(0, 10)
      : body.winners && typeof body.winners === 'object'
        ? body.winners
        : null;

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

    // P2-11: Server-enforced 15-minute RFID broadcast time-lock buffer
    if (tableId) {
      const bufferHandNumber = handNumber !== null ? handNumber : Date.now();
      const safeDelayMinutes = Math.max(MIN_STREAM_DELAY_MINUTES, delayMinutes);
      const { error: bufferErr } = await supabase
        .from('commander_stream_hand_buffer')
        .upsert(
          {
            venue_id: venueId,
            table_id: tableId,
            hand_number: bufferHandNumber,
            hole_cards: Array.isArray(rawSeats) ? rawSeats : [rawSeats],
            board_cards: board,
            pot_amount: potSize,
            action_summary: actions,
            delay_minutes: safeDelayMinutes,
            hand_completed_at: nowIso,
            release_not_before: embargoUntil,
          },
          { onConflict: 'venue_id,table_id,hand_number' },
        );
      if (bufferErr && String(bufferErr.code || '') !== '42P01') {
        console.warn('[public/rfid-hand-ingest] stream hand buffer warning:', bufferErr.message || bufferErr);
      }
    }

    // Record live RFID table heartbeat timestamp on commander_venue_settings
    try {
      const { error: hbErr } = await supabase
        .from('commander_venue_settings')
        .upsert(
          {
            venue_id: venueId,
            rfid_last_heartbeat_at: nowIso,
          },
          { onConflict: 'venue_id' },
        );
      if (hbErr) console.warn('[public/rfid-hand-ingest] heartbeat warning:', hbErr.message);
    } catch { /* non-fatal in isolated mocks without settings table */ }

    fireServerVenuePulse(venueId, ['tables', 'streaming']);

    return res.status(201).json({
      success: true,
      data: {
        hand: inserted,
        embargo_until: embargoUntil,
        delay_minutes: delayMinutes,
        rfid_last_heartbeat_at: nowIso,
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
