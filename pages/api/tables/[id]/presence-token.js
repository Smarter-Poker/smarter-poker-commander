/**
 * Rotating 5-Minute Table-Presence HMAC Token Endpoint (P3-28)
 * GET /api/commander/tables/[id]/presence-token
 *
 * Accessible ONLY to:
 *  - Authenticated venue staff (`guardStaff` + `denyCrossVenue`), OR
 *  - Verified paired table tablet locked to that exact table (`resolveTableTabletCaller` + `denyWrongDeviceTable`).
 *
 * Mints a 5-minute rotating `TBLPRES1.<venueId>.<tableNumber>.<bucket>.<hmac24>` token
 * so in-seat mobile requests (table transfer, concierge) can prove live physical table
 * presence without relying on static photographable QR stickers.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
} from '../../../../src/lib/commander/tableTabletAuth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { mintTablePresenceToken } from '../../../../src/lib/commander/physicalPresenceCrypto';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tables/[id]/presence-token');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function resolveTablePresenceSecret() {
  const raw = String(
    process.env.COMMANDER_PIN_SESSION_SECRET ||
      process.env.COMMANDER_STAFF_SESSION_SECRET ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      ''
  ).trim();
  if (!raw) return '';
  return raw.length >= 16 ? raw : crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const rawId = String(req.query?.id ?? '').trim();
    if (!rawId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Table ID Or Table Number Is Required' },
      });
    }

    const supabase = getSupabase();
    const caller = await resolveTableTabletCaller(req, res, supabase, {
      allowDevice: true,
      guardStaffImpl: guardStaff,
    });
    if (!caller.ok) return;

    const isNumericTableNumber = /^\d+$/.test(rawId);
    let tableQuery = supabase
      .from('commander_tables')
      .select('id, venue_id, table_number, status');

    if (isNumericTableNumber) {
      const targetVenue = Number(req.query?.venue_id ?? caller.venueId);
      if (!Number.isInteger(targetVenue) || targetVenue <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Is Required For Numeric Table Lookup' },
        });
      }
      tableQuery = tableQuery.eq('venue_id', targetVenue).eq('table_number', Number(rawId));
    } else {
      tableQuery = tableQuery.eq('id', rawId);
    }

    const { data: tableRow, error: tblErr } = await tableQuery.maybeSingle();
    if (tblErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Table' },
      });
    }
    if (!tableRow) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Table Not Found' },
      });
    }

    const scopeActor = caller.access === 'staff' ? caller.staff : { venue_id: caller.venueId };
    if (denyCrossVenue(res, scopeActor, tableRow, 'Table Presence Token')) return;

    if (caller.access === 'device' && denyWrongDeviceTable(res, caller, tableRow.table_number)) {
      return;
    }

    const secret = resolveTablePresenceSecret();
    if (!secret) {
      return res.status(500).json({
        success: false,
        error: { code: 'SECRET_UNAVAILABLE', message: 'Presence Signing Secret Is Not Configured' },
      });
    }

    const minted = mintTablePresenceToken({
      venueId: Number(tableRow.venue_id),
      tableNumber: Number(tableRow.table_number),
      secret,
    });

    return res.status(200).json({
      success: true,
      data: {
        token: minted.token,
        window_index: minted.bucket,
        expires_at: new Date(minted.expiresAtMs).toISOString(),
        venue_id: minted.venueId,
        table_number: minted.tableNumber,
        qr_url: `/commander/player/${minted.tableNumber}?venue_id=${minted.venueId}&presence_token=${encodeURIComponent(minted.token)}`,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_e) {
      console.warn('[App] Handled exception:', _e?.message || _e);
    }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
