// @ts-check
/**
 * Proactive Encrypted Form W-9 Taxpayer ID Attestation Endpoint (P7-14)
 * POST /api/commander/tax/w9-tin
 *
 * Security Invariants:
 *  - Guarded by `guardStaff` + `W9_TIN_WRITE_ROLES` (`MANAGER_ROLES`, `gm`, `dualrate`, `cashier`)
 *    + `applyRateLimit(req, res, LIMITS.write)` + `denyCrossVenue`.
 *  - Validates 9-digit SSN/ITIN/EIN and encrypts at rest with AES-256-GCM (`v1:`)
 *    and blind-index HMAC-SHA256 via `tinCrypto` into `commander_tax_events`.
 *  - Records immutable audit entry via `logAudit` and sanitizes response so raw TIN,
 *    ciphertext, and HMAC never leave the server.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { CASHIER_ROLES, denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { logAudit } from '../../../src/lib/commander/audit';
import { resolveCalendarTaxYear } from '../../../src/lib/commander/promo1099MiscAggregator';
import {
  TinCryptoError,
  encryptTinV1,
  computeTinHmacSha256,
  extractTinLast4,
  sanitizeTaxEventRecord,
} from '../../../src/lib/commander/tinCrypto';

export const W9_TIN_WRITE_ROLES = Object.freeze([
  ...new Set([...MANAGER_ROLES, ...CASHIER_ROLES, 'gm']),
]);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tax/w9-tin');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - manager / cashier roles scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, W9_TIN_WRITE_ROLES, 'Recording W-9 Taxpayer ID')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'W-9 Taxpayer ID')) return;

    const cleanMemberId = body.member_id ? String(body.member_id).trim() : null;
    const rawPlayerId = body.player_id ? String(body.player_id).trim() : null;
    if (!cleanMemberId && !rawPlayerId) {
      return res.status(400).json({
        success: false,
        error: { code: 'RECIPIENT_REQUIRED', message: 'Member ID Or Player ID Is Required' },
      });
    }

    const rawTin = typeof body.w9_tin === 'string' && body.w9_tin.trim()
      ? body.w9_tin.trim()
      : (typeof body.tin === 'string' ? body.tin.trim() : '');
    if (!rawTin) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_TIN', message: '9-Digit W-9 SSN Or EIN Is Required' },
      });
    }

    let ciphertext;
    let tinHmac;
    let tinLast4;
    try {
      ciphertext = encryptTinV1(rawTin, { venueId: String(venueId) });
      tinHmac = computeTinHmacSha256(rawTin, { venueId: String(venueId) });
      tinLast4 = extractTinLast4(rawTin);
    } catch (err) {
      if (err instanceof TinCryptoError) {
        const status = err.code === 'TIN_KEY_MISSING' ? 503 : 400;
        return res.status(status).json({
          success: false,
          error: { code: err.code, message: err.message },
        });
      }
      throw err;
    }

    const sb = getSupabase();
    let resolvedPlayerId = rawPlayerId;
    let resolvedPlayerName = String(body.player_name || '').trim();

    if (cleanMemberId) {
      const { data: memberRow, error: memErr } = await sb
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name')
        .eq('id', cleanMemberId)
        .maybeSingle();
      if (memErr) throw memErr;
      if (!memberRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'MEMBER_NOT_FOUND', message: 'Member Not Found' },
        });
      }
      if (denyCrossVenue(res, staff, memberRow, 'Member')) return;
      if (!resolvedPlayerId && memberRow.user_id) {
        resolvedPlayerId = String(memberRow.user_id).trim();
      }
      if (!resolvedPlayerName) {
        resolvedPlayerName = `${memberRow.first_name || ''} ${memberRow.last_name || ''}`.trim();
      }
    }

    const safeName = (resolvedPlayerName || 'Member').replace(/[\[\]\r\n]/g, ' ').slice(0, 120);
    const taxYear = resolveCalendarTaxYear(body.year);
    const nowIso = new Date().toISOString();

    const { data: created, error: insertErr } = await sb
      .from('commander_tax_events')
      .insert({
        venue_id: venueId,
        member_id: cleanMemberId,
        player_id: resolvedPlayerId,
        event_type: 'promotion',
        event_date: `${taxYear}-01-01`,
        gross_amount: 0,
        buy_in: 0,
        net_amount: 0,
        withholding_required: false,
        withholding_amount: 0,
        tin_status: 'on_file',
        tin_status_at: nowIso,
        tin_ciphertext_v1: ciphertext,
        tin_hmac_sha256: tinHmac,
        tin_last4: tinLast4,
        w2g_generated: false,
        notes: `[W9_TIN_ATTESTATION] [Player: ${safeName}] Encrypted W-9 On File`,
      })
      .select('id, venue_id, member_id, player_id, event_type, event_date, tin_status, tin_status_at, tin_last4, tin_ciphertext_v1, created_at')
      .maybeSingle();

    if (insertErr || !created) {
      console.error('[api/tax/w9-tin] insert error:', insertErr?.message || insertErr);
      return res.status(503).json({
        success: false,
        error: { code: 'W9_TIN_STORAGE_FAILED', message: 'Could Not Persist Encrypted W-9 Taxpayer ID' },
      });
    }

    await logAudit({
      venueId,
      staffId: staff.id || null,
      userId: staff.user_id || staff.linked_user_id || null,
      actorType: 'staff',
      action: 'w9_tin_recorded',
      actionCategory: 'admin',
      targetType: 'tax_event',
      targetId: String(created.id),
      changes: {
        member_id: cleanMemberId,
        player_id: resolvedPlayerId,
        year: taxYear,
        tin_status: 'on_file',
        tin_last4: tinLast4,
        recorded_by: staff.display_name || staff.name || staff.role || 'Staff',
      },
    }).catch((auditErr) => {
      console.warn('[api/tax/w9-tin] audit log warning:', auditErr?.message || auditErr);
    });

    return res.status(201).json({
      success: true,
      data: {
        tax_event: sanitizeTaxEventRecord(created),
        tin_on_file: true,
        tin_verification_status: 'verified_v1_encrypted',
        tin_last4: tinLast4,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/tax/w9-tin] unexpected error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
