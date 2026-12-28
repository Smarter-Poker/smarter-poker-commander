/**
 * Player Authenticated WebPush / Seat-Call Seen Receipt API (P6-16)
 * POST /api/waitlist/ack-call
 * (Also reachable via /api/commander/waitlist/ack-call through World Hub's proxy)
 *
 * Authenticates the player's Supabase Bearer JWT (`supabase.auth.getUser(token)`),
 * enforces strict row ownership (`commander_waitlist.player_id === user.id`),
 * and idempotently stamps `webpush_ack_at` (preserving the original timestamp if
 * already set) while clearing `sms_failover_due_at` so redundant 45-second Twilio
 * SMS failover costs are suppressed and the Brush Desk `Push Seen` badge lights up.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/ack-call');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function extractBearerToken(req) {
  const raw = req.headers?.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (typeof header !== 'string') return '';
  const trimmed = header.trim();
  if (!/^Bearer\s+/i.test(trimmed)) return '';
  return trimmed.replace(/^Bearer\s+/i, '').trim();
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Bearer Authentication Token Required' },
      });
    }

    const sb = getSupabase();
    const { data: authData, error: authErr } = await sb.auth.getUser(token);
    const user = authData?.user;
    if (authErr || !user?.id) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Invalid Or Expired Authentication Token' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const waitlistId = String(body.waitlist_id ?? body.entry_id ?? '').trim();
    const rawVenueId = body.venue_id;
    const venueId = rawVenueId !== undefined && rawVenueId !== null && String(rawVenueId).trim() !== ''
      ? Number(rawVenueId)
      : null;

    if (!waitlistId && (!Number.isInteger(venueId) || venueId <= 0)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Provide waitlist_id Or A Valid venue_id' },
      });
    }

    let targetRow = null;

    if (waitlistId) {
      const { data: row, error: fetchErr } = await sb
        .from('commander_waitlist')
        .select('id, venue_id, player_id, status, webpush_ack_at, sms_failover_due_at')
        .eq('id', waitlistId)
        .maybeSingle();

      if (fetchErr) {
        console.warn('[waitlist/ack-call] lookup error:', fetchErr.message || fetchErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Waitlist Entry' },
        });
      }
      if (!row) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' },
        });
      }
      if (!row.player_id || String(row.player_id) !== String(user.id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'You Can Only Acknowledge Your Own Waitlist Seat Call' },
        });
      }
      if (venueId !== null && Number.isFinite(venueId) && Number(row.venue_id) !== venueId) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Waitlist Entry Belongs To A Different Venue' },
        });
      }
      targetRow = row;
    } else {
      const { data: calledRows, error: calledErr } = await sb
        .from('commander_waitlist')
        .select('id, venue_id, player_id, status, webpush_ack_at, sms_failover_due_at, last_called_at')
        .eq('venue_id', venueId)
        .eq('player_id', user.id)
        .eq('status', 'called')
        .order('last_called_at', { ascending: false })
        .limit(5);

      if (calledErr) {
        console.warn('[waitlist/ack-call] venue called lookup error:', calledErr.message || calledErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Active Seat Call' },
        });
      }
      const list = Array.isArray(calledRows) ? calledRows : [];
      if (list.length === 0) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'No Active Called Waitlist Entry Found At This Venue' },
        });
      }
      // Prefer an unacknowledged called entry if multiple games were called
      targetRow = list.find((r) => !r.webpush_ack_at) || list[0];
    }

    // Strict ownership double-check before any write
    if (!targetRow.player_id || String(targetRow.player_id) !== String(user.id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Can Only Acknowledge Your Own Waitlist Seat Call' },
      });
    }

    // Idempotent fast-return: preserve the original webpush_ack_at timestamp if already set
    if (targetRow.webpush_ack_at) {
      return res.status(200).json({
        success: true,
        data: {
          id: targetRow.id,
          webpush_ack_at: targetRow.webpush_ack_at,
          already_acknowledged: true,
        },
      });
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await sb
      .from('commander_waitlist')
      .update({
        webpush_ack_at: nowIso,
        sms_failover_due_at: null,
      })
      .eq('id', targetRow.id)
      .eq('player_id', user.id)
      .is('webpush_ack_at', null)
      .select('id, venue_id, status, webpush_ack_at')
      .maybeSingle();

    if (updErr) {
      console.warn('[waitlist/ack-call] update error:', updErr.message || updErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Record Seat Call Receipt' },
      });
    }

    if (!updated) {
      // Concurrent request stamped webpush_ack_at between select and CAS update: read back original timestamp
      const { data: reread, error: rereadErr } = await sb
        .from('commander_waitlist')
        .select('id, webpush_ack_at')
        .eq('id', targetRow.id)
        .eq('player_id', user.id)
        .maybeSingle();

      if (rereadErr) {
        console.warn('[waitlist/ack-call] reread error:', rereadErr.message || rereadErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Confirm Seat Call Receipt' },
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          id: targetRow.id,
          webpush_ack_at: reread?.webpush_ack_at || nowIso,
          already_acknowledged: true,
        },
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        id: updated.id,
        webpush_ack_at: updated.webpush_ack_at,
        already_acknowledged: false,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[waitlist/ack-call] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
