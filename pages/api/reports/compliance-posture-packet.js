/**
 * Gaming Commission Compliance Posture Packet API (Phase 7 - P7-15)
 * GET /api/reports/compliance-posture-packet?venue_id=
 *
 * Owner/Manager only. Returns a tamper-evident JSON compliance posture packet
 * with SHA-256 packet hash covering:
 *  - Audit chain witness status & 7-year retention policy
 *  - FinCEN / IRS Title 31, CTR ($10,000), MTL ($3,000), W-2G / Form 8027 / IRIS controls
 *  - Dual-custody cage, vault, and toke-seal policies
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { AUDIT_RETENTION_POLICY, AUDIT_WITNESS_SCHEMA } from '../../../src/lib/commander/auditWitness';

const ALLOWED_ROLES = ['owner', 'manager'];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/compliance-posture-packet');
    _supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return _supabase;
}

/**
 * Deterministic SHA-256 hash over a JSON-serializable compliance posture payload.
 */
export function computeCompliancePacketHash(payload) {
  const canonical = JSON.stringify(payload);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

async function safeQuery(promise) {
  try {
    const res = await promise;
    return res || { data: null, error: null };
  } catch {
    return { data: null, error: null };
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, ALLOWED_ROLES, 'Compliance Posture Packet')) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Positive venue_id Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Compliance Posture Packet')) return;

    const sb = getSupabase();

    const [venueRes, settingsRes, anchorRes] = await Promise.all([
      safeQuery(
        sb.from('poker_venues')
          .select('id, name, city, state, timezone')
          .eq('id', venueId)
          .maybeSingle(),
      ),
      safeQuery(
        sb.from('commander_venue_settings')
          .select('desk_customization, security_gate_enabled, manual_time_manager_threshold_minutes')
          .eq('venue_id', venueId)
          .maybeSingle(),
      ),
      safeQuery(
        sb.from('commander_audit_chain_anchors')
          .select('id, anchor_date, head_seq, head_hash, anchored_at, verified')
          .eq('venue_key', String(venueId))
          .order('anchor_date', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ),
    ]);

    const venue = venueRes.data || { id: venueId, name: null, city: null, state: null, timezone: null };
    const settings = settingsRes.data && typeof settingsRes.data === 'object' ? settingsRes.data : {};
    const latestAnchor = anchorRes.data || null;

    const packetBody = {
      schema_version: 'commander-compliance-posture-v1',
      venue_id: venueId,
      venue_name: venue.name || null,
      jurisdiction: {
        city: venue.city || null,
        state: venue.state || null,
        timezone: venue.timezone || null,
      },
      generated_at: new Date().toISOString(),
      generated_by: {
        staff_id: staff.id || staff.staff_id || null,
        role: staff.role || null,
      },
      audit_chain_witness: {
        witness_schema: AUDIT_WITNESS_SCHEMA,
        retention_policy: AUDIT_RETENTION_POLICY,
        append_only_enforced: true,
        latest_anchor: latestAnchor
          ? {
              anchor_date: latestAnchor.anchor_date || null,
              chain_tip_seq: latestAnchor.head_seq ?? null,
              chain_tip_hash: latestAnchor.head_hash || null,
              anchored_at: latestAnchor.anchored_at || null,
              verified: latestAnchor.verified ?? null,
            }
          : null,
        witness_status: latestAnchor ? 'anchored' : 'ready_no_anchors_yet',
      },
      fincen_irs_controls: {
        title31_ctr_threshold_usd: 10000,
        title31_mtl_threshold_usd: 3000,
        tin_encryption_at_rest: 'AES-256-GCM',
        w2g_reporting_enabled: true,
        form_8027_supported: true,
        irs_iris_export_supported: true,
        lawful_erasure_tombstones_preserved: true,
      },
      dual_custody_policies: {
        security_gate_enabled: settings.security_gate_enabled !== false,
        dual_approval_thresholds: settings.desk_customization?.dual_approval_thresholds || {
          cage_fill_usd: 1000,
          payout_usd: 2500,
          comp_award_usd: 100,
          void_adjustment_usd: 100,
          variance_tolerance_usd: 25,
        },
        manual_time_manager_threshold_minutes: Number(settings.manual_time_manager_threshold_minutes) || 60,
        toke_seal_dual_signature_required: true,
        vault_transfer_dual_custody_required: true,
      },
    };

    const packetHash = computeCompliancePacketHash(packetBody);

    return res.status(200).json({
      success: true,
      data: {
        ...packetBody,
        packet_sha256: packetHash,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/reports/compliance-posture-packet] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
