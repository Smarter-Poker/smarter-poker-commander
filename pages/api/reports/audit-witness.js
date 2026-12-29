// @ts-check
/**
 * Cryptographic Daily Audit Chain Witness API (Round 4 - Item #9)
 * GET /api/commander/reports/audit-witness?venue_id=X&startDate=YYYY-MM-DD&endDate=YYYY-MM-DD&download=1
 *
 * Reads the venue's daily `commander_audit_chain_anchors` rows, computes a
 * deterministic SHA-256 Merkle root and sequential chain digest, signs the
 * receipt with HMAC-SHA256 using the server signing secret (failing closed
 * with 503 if no signing secret is configured), verifies the signature, and
 * returns a verifiable JSON witness receipt.
 *
 * Auth: manager/owner session (`guardManager` + `assertExportPermission`),
 * own venue only, private no-store, audit logged.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  buildAuditChainWitness,
  verifyAuditChainWitness,
  resolveWitnessSigningSecret,
  readVenueAuditAnchors,
} from '../../../src/lib/commander/auditWitness';
import { denyExportPermission, logExportAudit } from '../../../src/lib/commander/exportPermissions';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/audit-witness');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function firstParam(val) {
  if (Array.isArray(val)) return val[0] ? String(val[0]).trim() : '';
  return val ? String(val).trim() : '';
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

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyExportPermission(res, staff, 'audit_witness', 'Audit Chain Witness Export')) return;

    const venueId = Number(firstParam(req.query?.venue_id) || staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Audit Chain Witness')) return;

    const signingSecret = resolveWitnessSigningSecret();
    if (!signingSecret) {
      return res.status(503).json({
        success: false,
        error: {
          code: 'WITNESS_SECRET_UNAVAILABLE',
          message: 'Audit Witness Signing Secret Is Not Configured',
        },
      });
    }

    const rawStart = firstParam(req.query?.startDate);
    const rawEnd = firstParam(req.query?.endDate);
    if (rawStart && !isDateKey(rawStart)) {
      return res.status(400).json({
        success: false,
        error: { code: 'BAD_DATE', message: 'Start Date Must Be YYYY-MM-DD' },
      });
    }
    if (rawEnd && !isDateKey(rawEnd)) {
      return res.status(400).json({
        success: false,
        error: { code: 'BAD_DATE', message: 'End Date Must Be YYYY-MM-DD' },
      });
    }
    if (rawStart && rawEnd && rawStart > rawEnd) {
      return res.status(400).json({
        success: false,
        error: { code: 'BAD_DATE_RANGE', message: 'Start Date Must Be On Or Before End Date' },
      });
    }

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);

    const { rows: anchors, truncated } = await readVenueAuditAnchors(supabase, venueId, {
      startDate: rawStart || null,
      endDate: rawEnd || null,
    });

    const witness = buildAuditChainWitness({
      venueId,
      anchors,
      signingSecret,
    });
    const verification = verifyAuditChainWitness(witness, signingSecret);

    const download = firstParam(req.query?.download).toLowerCase();
    const isAttachment = download === '1' || download === 'true';

    await logExportAudit(supabase, {
      venueId,
      staff,
      exportType: 'audit_witness',
      format: isAttachment ? 'json-attachment' : 'json',
      dateFrom: rawStart || witness.first_anchor_date || todayKey,
      dateTo: rawEnd || witness.last_anchor_date || todayKey,
      rowCount: anchors.length,
      action: 'export_audit_witness',
      targetType: 'audit_chain_witness',
      targetId: String(venueId),
      metadata: {
        merkle_root: witness.merkle_root,
        payload_sha256: witness.payload_sha256,
        verified: verification.valid,
      },
      req,
    });

    res.setHeader('X-Audit-Witness-SHA256', witness.payload_sha256);
    res.setHeader('X-Audit-Witness-Merkle', witness.merkle_root);
    res.setHeader('X-Audit-Witness-Verified', verification.valid ? 'true' : 'false');
    res.setHeader(
      'Access-Control-Expose-Headers',
      'X-Audit-Witness-SHA256, X-Audit-Witness-Merkle, X-Audit-Witness-Verified'
    );

    if (isAttachment) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="audit-chain-witness-venue-${venueId}-${todayKey}.json"`
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
    }

    return res.status(200).json({
      success: true,
      data: {
        witness,
        verification,
        anchors_truncated: truncated,
        business_today: todayKey,
      },
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch { /* non-fatal */ }
    console.warn('[API Error /reports/audit-witness]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Audit Witness Unavailable' },
      });
    }
  }
}
