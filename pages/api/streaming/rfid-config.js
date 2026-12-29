/**
 * RFID / PokerGFX Smart-Table Pairing & Broadcast Delay Configuration API (Phase 2 — Item #5)
 * GET  /api/commander/streaming/rfid-config
 * POST /api/commander/streaming/rfid-config
 *
 * Security invariants:
 *  - Strictly gated to `MANAGER_ROLES` (`guardManager` + `denyCrossVenue`).
 *  - Mints/rotates `rfid_live_<randomhex>`, persists ONLY its SHA-256 hex digest
 *    in `commander_venue_settings.rfid_ingest_key_hash` alongside `rfid_delay_minutes`
 *    (clamped/validated 15 to 60 minutes), and never echoes the hash or stored secret back.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { hasRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { clearVenueSettingsCache } from '../../../src/lib/commander/venueSettings';

export const MIN_RFID_DELAY_MINUTES = 15;
export const MAX_RFID_DELAY_MINUTES = 60;
export const DEFAULT_RFID_DELAY_MINUTES = 15;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('streaming/rfid-config');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function resolveWebhookUrl(req) {
  const configuredOrigin = String(process.env.COMMANDER_PUBLIC_ORIGIN || '').trim().replace(/\/+$/, '');
  if (configuredOrigin) return `${configuredOrigin}/api/commander/public/rfid-hand-ingest`;
  const proto = String(req?.headers?.['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || 'commander.smarter.poker')
    .split(',')[0]
    .trim();
  return `${proto}://${host}/api/commander/public/rfid-hand-ingest`;
}

export function validateRfidDelayMinutes(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: null };
  }
  if (typeof raw === 'boolean') {
    return {
      ok: false,
      error: `RFID Broadcast Delay Must Be An Integer Between ${MIN_RFID_DELAY_MINUTES} And ${MAX_RFID_DELAY_MINUTES} Minutes`,
    };
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < MIN_RFID_DELAY_MINUTES || num > MAX_RFID_DELAY_MINUTES) {
    return {
      ok: false,
      error: `RFID Broadcast Delay Must Be Between ${MIN_RFID_DELAY_MINUTES} And ${MAX_RFID_DELAY_MINUTES} Minutes`,
    };
  }
  return { ok: true, value: num };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardManager(req, res);
    if (!staff) return;
    if (!hasRole(staff, MANAGER_ROLES)) {
      return res.status(403).json({ success: false, error: 'Manager Or Owner Role Required' });
    }

    const rawVenueId = req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id;
    const venueId = Number(rawVenueId ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'RFID Smart-Table Config')) return;

    const sb = getSupabase();
    const webhookUrl = resolveWebhookUrl(req);

    const { data: existing, error: readErr } = await sb
      .from('commander_venue_settings')
      .select('venue_id, rfid_ingest_key_hash, rfid_delay_minutes, rfid_last_heartbeat_at')
      .eq('venue_id', venueId)
      .maybeSingle();

    if (readErr) throw readErr;

    const storedDelay = Number.isInteger(Number(existing?.rfid_delay_minutes))
      ? Math.min(MAX_RFID_DELAY_MINUTES, Math.max(MIN_RFID_DELAY_MINUTES, Number(existing.rfid_delay_minutes)))
      : DEFAULT_RFID_DELAY_MINUTES;

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          has_ingest_key: Boolean(existing?.rfid_ingest_key_hash),
          rfid_delay_minutes: storedDelay,
          rfid_last_heartbeat_at: existing?.rfid_last_heartbeat_at || null,
          webhook_url: webhookUrl,
        },
      });
    }

    // POST: mint/rotate token and/or update rfid_delay_minutes
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();
    const shouldRotate =
      action === 'rotate_key'
      || action === 'mint_key'
      || body.rotate === true
      || (!action && body.rfid_delay_minutes === undefined);

    const delayCheck = validateRfidDelayMinutes(body.rfid_delay_minutes);
    if (!delayCheck.ok) {
      return res.status(400).json({ success: false, error: delayCheck.error });
    }
    const nextDelay = delayCheck.value ?? storedDelay;

    const nowIso = new Date().toISOString();
    let mintedKey = null;
    const upsertPayload = {
      venue_id: venueId,
      rfid_delay_minutes: nextDelay,
      updated_at: nowIso,
      updated_by: staff.id || null,
    };

    if (shouldRotate) {
      mintedKey = `rfid_live_${crypto.randomBytes(24).toString('hex')}`;
      upsertPayload.rfid_ingest_key_hash = crypto.createHash('sha256').update(mintedKey, 'utf8').digest('hex');
    }

    const { data: saved, error: saveErr } = await sb
      .from('commander_venue_settings')
      .upsert(upsertPayload, { onConflict: 'venue_id' })
      .select('venue_id, rfid_ingest_key_hash, rfid_delay_minutes, rfid_last_heartbeat_at')
      .maybeSingle();

    if (saveErr) throw saveErr;
    clearVenueSettingsCache(venueId);

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        ...(mintedKey ? { ingest_key: mintedKey } : {}),
        has_ingest_key: Boolean(saved?.rfid_ingest_key_hash || mintedKey || existing?.rfid_ingest_key_hash),
        rfid_delay_minutes: Number(saved?.rfid_delay_minutes ?? nextDelay),
        rfid_last_heartbeat_at: saved?.rfid_last_heartbeat_at ?? existing?.rfid_last_heartbeat_at ?? null,
        webhook_url: webhookUrl,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch { /* ignore */ }
    console.warn('[api/streaming/rfid-config] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
