/**
 * Public Tournament Satisfaction Pulse & Pass Token Verification API
 *
 * GET  /api/commander/tournaments/[id]/satisfaction-pulse?verify_kind=<payout_pass|voucher|prereg>&code=<token>
 *      Authoritatively verifies deep-linked QR tokens (?payout_pass=, ?voucher=, ?prereg=)
 *      against live DB / HMAC records so public.js never renders "Verified" from spoofed query params (H-10).
 *
 * POST /api/commander/tournaments/[id]/satisfaction-pulse
 *      Rate-limited public 1-tap post-event satisfaction pulse endpoint decoupled from staff clock.js (H-12).
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { applyTournamentSettingsPatch } from '../../../../src/lib/commander/tournamentSettingsPatch';
import { summarizePlayerSatisfactionPulse } from '../../../../src/lib/commander/tournamentOperationsWave6';
import {
  verifyReceiptVerificationToken,
  verifySatelliteVoucherToken,
} from '../../../../src/lib/commander/receiptVerification';
import { trustedClientAddress } from '../../../../src/lib/trustedClientAddress';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/satisfaction-pulse');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const PULSE_SUBMISSION_COOLDOWN_MS = 60 * 1000;
const _recentPulseIpMap = new Map();

function clampRating(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n * 10) / 10;
  if (rounded < 1 || rounded > 5) return null;
  return rounded;
}

async function handleVerifyPublicDeepLink(req, res, tournament) {
  const kind = String(req.query?.verify_kind || '').trim().toLowerCase();
  const code = String(req.query?.code || '').trim();
  if (!['payout_pass', 'voucher', 'prereg'].includes(kind) || !code || code.length > 512) {
    return res.status(400).json({
      success: false,
      data: { verified: false },
      error: { code: 'INVALID_VERIFY_REQUEST', message: 'Valid verify_kind And Code Required' },
    });
  }

  const sb = getSupabase();
  const settings = (tournament.settings && typeof tournament.settings === 'object' && !Array.isArray(tournament.settings))
    ? tournament.settings
    : {};

  if (kind === 'payout_pass') {
    if (code.startsWith('v1.')) {
      const hmac = verifyReceiptVerificationToken(code);
      if (hmac?.valid && String(hmac.payload?.v) === String(tournament.venue_id)) {
        return res.status(200).json({
          success: true,
          data: { verified: true, kind, code },
        });
      }
    }
    const { data: paidEntries, error: peErr } = await sb
      .from('commander_tournament_entries')
      .select('id, payout_amount, status, metadata')
      .eq('tournament_id', tournament.id)
      .neq('status', 'cancelled')
      .gt('payout_amount', 0)
      .limit(500);
    if (!peErr && Array.isArray(paidEntries)) {
      const matched = paidEntries.find((e) => {
        const meta = e?.metadata && typeof e.metadata === 'object' ? e.metadata : {};
        return (
          String(meta.payout_pass_code || '') === code
          || String(meta.express_payout_pass?.pass_code || '') === code
          || (code.startsWith('ITM-') && String(e.id || '') && code.includes(String(e.id).slice(0, 6).toUpperCase()))
        );
      });
      if (matched) {
        return res.status(200).json({
          success: true,
          data: { verified: true, kind, code },
        });
      }
    }
    return res.status(200).json({
      success: true,
      data: { verified: false, kind, code },
    });
  }

  if (kind === 'voucher') {
    if (code.startsWith('SAT1.')) {
      const sig = verifySatelliteVoucherToken(code);
      if (sig?.valid && String(sig.payload?.v) === String(tournament.venue_id)) {
        return res.status(200).json({
          success: true,
          data: { verified: true, kind, code },
        });
      }
    }
    const upper = code.toUpperCase();
    const jsonbTickets = Array.isArray(settings.satellite_tickets) ? settings.satellite_tickets : [];
    if (jsonbTickets.some((t) => String(t?.voucher_code || '').trim().toUpperCase() === upper && t?.status !== 'voided')) {
      return res.status(200).json({
        success: true,
        data: { verified: true, kind, code },
      });
    }
    const { data: dedRow, error: dedErr } = await sb
      .from('commander_satellite_tickets')
      .select('id, status, voucher_code')
      .eq('venue_id', tournament.venue_id)
      .ilike('voucher_code', upper.replace(/[\\%_]/g, (c) => `\\${c}`))
      .neq('status', 'voided')
      .maybeSingle();
    if (!dedErr && dedRow) {
      return res.status(200).json({
        success: true,
        data: { verified: true, kind, code },
      });
    }
    return res.status(200).json({
      success: true,
      data: { verified: false, kind, code },
    });
  }

  // kind === 'prereg'
  const { data: entries, error: entErr } = await sb
    .from('commander_tournament_entries')
    .select('id, status, metadata')
    .eq('tournament_id', tournament.id)
    .neq('status', 'cancelled')
    .limit(1000);
  if (!entErr && Array.isArray(entries)) {
    const matched = entries.find((e) => {
      const meta = e?.metadata && typeof e.metadata === 'object' ? e.metadata : {};
      return (
        String(meta.kiosk_receipt_code || '') === code
        || String(meta.receipt_code || '') === code
        || String(meta.prereg_code || '') === code
        || String(meta.fast_track_token || '') === code
      );
    });
    if (matched) {
      return res.status(200).json({
        success: true,
        data: { verified: true, kind, code },
      });
    }
  }
  const savedPrereg = Array.isArray(settings.prereg_tokens) ? settings.prereg_tokens : [];
  const preregMatched = savedPrereg.some((tok) => String(tok?.token_code || tok || '') === code);
  return res.status(200).json({
    success: true,
    data: { verified: preregMatched, kind, code },
  });
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const tier = req.method === 'GET' ? LIMITS.read : (LIMITS.auth || LIMITS.write);
    if (!applyRateLimit(req, res, tier)) return;

    const tournamentId = typeof req.query?.id === 'string' ? req.query.id.trim() : '';
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' },
      });
    }

    const sb = getSupabase();
    const { data: tournament, error: tErr } = await sb
      .from('commander_tournaments')
      .select('id, venue_id, name, status, broadcast_to_smarter, settings')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr || !tournament || tournament.broadcast_to_smarter === false || tournament.settings?.test_batch != null) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }

    if (req.method === 'GET') {
      return handleVerifyPublicDeepLink(req, res, tournament);
    }

    // Per-IP + tournament cooldown to prevent unauthenticated survey spam
    const clientIp = trustedClientAddress(req) || 'unknown';
    const cooldownKey = `${clientIp}:${tournamentId}`;
    const nowMs = Date.now();
    if (_recentPulseIpMap.size > 2000) _recentPulseIpMap.clear();
    const lastAt = _recentPulseIpMap.get(cooldownKey) || 0;
    if (nowMs - lastAt < PULSE_SUBMISSION_COOLDOWN_MS) {
      res.setHeader('Retry-After', Math.ceil((PULSE_SUBMISSION_COOLDOWN_MS - (nowMs - lastAt)) / 1000));
      return res.status(429).json({
        success: false,
        error: { code: 'RATE_LIMITED', message: 'Please Wait Before Submitting Another Rating' },
      });
    }

    // Also hit Postgres shared rate limiter when available
    try {
      const { data: rlData, error: rlErr } = await sb.rpc('fn_rate_limit_hit', {
        p_identifier: cooldownKey,
        p_identifier_type: 'ip',
        p_endpoint: 'tournaments/satisfaction-pulse',
        p_max_requests: 3,
        p_window_minutes: 10,
        p_lockout_minutes: 15,
      });
      if (!rlErr && rlData && rlData.allowed === false) {
        res.setHeader('Retry-After', rlData.retry_after || 60);
        return res.status(429).json({
          success: false,
          error: { code: 'RATE_LIMITED', message: 'Rating Already Recorded For This Tournament' },
        });
      }
    } catch {
      // Fall back to applyRateLimit + per-instance cooldown if RPC unavailable in stub
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const structureRating = clampRating(body.structure_rating ?? body.rating ?? 5);
    const dealersRating = clampRating(body.dealers_rating ?? body.rating ?? 5);
    const roomRating = clampRating(body.room_rating ?? body.rating ?? 5);
    if (structureRating === null || dealersRating === null || roomRating === null) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Ratings Must Be Numbers Between 1 And 5' },
      });
    }
    const overall = clampRating(body.rating ?? ((structureRating + dealersRating + roomRating) / 3)) || 5;
    const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 300) : '';

    const pulseRecord = {
      id: `pulse_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
      rating: overall,
      structure_rating: structureRating,
      dealers_rating: dealersRating,
      room_rating: roomRating,
      ...(comment ? { comment } : {}),
      created_at: new Date(nowMs).toISOString(),
    };

    let nextResponses = [];
    const patched = await applyTournamentSettingsPatch(sb, {
      tournamentId,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const prev = Array.isArray(fresh.wave6_satisfaction_pulse) ? fresh.wave6_satisfaction_pulse : [];
        nextResponses = [...prev, pulseRecord].slice(-500);
        return { wave6_satisfaction_pulse: nextResponses };
      },
    });

    if (patched.notFound) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }
    if (patched.conflict) {
      return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Please Retry Rating Submission' } });
    }
    if (patched.error) {
      return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Record Rating' } });
    }

    _recentPulseIpMap.set(cooldownKey, nowMs);
    const summary = summarizePlayerSatisfactionPulse({ responses: nextResponses });

    return res.status(200).json({
      success: true,
      data: {
        pulse: pulseRecord,
        satisfaction_pulse: summary,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
