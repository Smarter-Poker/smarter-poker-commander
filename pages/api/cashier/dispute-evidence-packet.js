// @ts-check
/**
 * 1-Click Chargeback & Patron Dispute Defense Evidence Packet API (P3-21)
 * GET /api/commander/cashier/dispute-evidence-packet?venue_id=...&transaction_id=...
 *
 * Assembles an HMAC-SHA256 signed, tamper-evident dispute defense packet containing:
 *   1. Cage transaction ledger record (`commander_cash_transactions`)
 *   2. Linked patron AAMVA ID verification proof (strictly redacting raw `id_number`,
 *      `encrypted_tin` / `tin_ciphertext_v1`, physical `address`, and storage paths)
 *   3. Tablet e-signature SHA-256 digest (`commander_tax_events` / signed waiver proof)
 *   4. Dual-custody & cage audit log chain records (`commander_audit_logs`)
 *   5. `T - 30s` NVR surveillance camera bookmark deep-link (`surveillanceBookmark.js`)
 *   6. Canonical `packet_sha256` + HMAC-SHA256 `packet_signature` (`resolveWitnessSigningSecret`)
 *
 * Rule 0: Zero em-dashes, zero en-dashes, zero emojis.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { memberTagOf } from '../../../src/lib/commander/cashMemberTag';
import { resolveWitnessSigningSecret } from '../../../src/lib/commander/auditWitness';
import { buildDisputeSurveillanceBookmark } from '../../../src/lib/commander/surveillanceBookmark';

export const DISPUTE_PACKET_SCHEMA = 'commander.dispute_evidence_packet.v1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENSITIVE_AUDIT_KEYS = new Set([
  'id_number',
  'tin',
  'ssn',
  'ein',
  'encrypted_tin',
  'tin_ciphertext_v1',
  'tin_hmac_sha256',
  'address',
  'id_front_storage_path',
  'id_back_storage_path',
  'waiver_signature_storage_path',
]);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/dispute-evidence-packet');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function canonicalize(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((v) => canonicalize(v));
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

function scrubAuditMetadata(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return {};
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    if (SENSITIVE_AUDIT_KEYS.has(String(k).toLowerCase())) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = scrubAuditMetadata(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function signDisputeEvidencePacket(corePayload, signingSecret) {
  const secret = typeof signingSecret === 'string' ? signingSecret.trim() : '';
  if (!secret) {
    const err = /** @type {Error & { code?: string }} */ (new Error('Dispute Evidence Packet Signing Secret Is Unavailable'));
    err.code = 'SIGNING_SECRET_UNAVAILABLE';
    throw err;
  }
  const canonicalJson = JSON.stringify(canonicalize(corePayload));
  const packetSha256 = crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
  const packetSignature = crypto.createHmac('sha256', secret).update(packetSha256, 'utf8').digest('hex');
  return {
    ...corePayload,
    packet_sha256: packetSha256,
    signature_algorithm: 'HMAC-SHA256',
    packet_signature: packetSignature,
  };
}

export function verifyDisputeEvidencePacket(packet, signingSecret) {
  const secret = typeof signingSecret === 'string' ? signingSecret.trim() : '';
  if (!secret || !packet || typeof packet !== 'object') return false;
  if (typeof packet.packet_sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(packet.packet_sha256)) return false;
  if (typeof packet.packet_signature !== 'string' || !/^[0-9a-f]{64}$/i.test(packet.packet_signature)) return false;

  const core = { ...packet };
  delete core.packet_sha256;
  delete core.signature_algorithm;
  delete core.packet_signature;

  const expectedSha = crypto.createHash('sha256').update(JSON.stringify(canonicalize(core)), 'utf8').digest('hex');
  if (expectedSha !== packet.packet_sha256.toLowerCase()) return false;

  const expectedSig = crypto.createHmac('sha256', secret).update(expectedSha, 'utf8').digest('hex');
  const a = Buffer.from(expectedSig, 'hex');
  const b = Buffer.from(packet.packet_signature.toLowerCase(), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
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
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Dispute Defense Evidence Packet')) return;

    const rawVenueId = req.query?.venue_id ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Dispute Defense Evidence Packet')) return;

    const transactionId = String(req.query?.transaction_id || '').trim();
    if (!transactionId || !UUID_RE.test(transactionId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_TRANSACTION_ID', message: 'Valid Transaction UUID Is Required' },
      });
    }

    const signingSecret = resolveWitnessSigningSecret();
    if (!signingSecret) {
      return res.status(503).json({
        success: false,
        error: { code: 'SIGNING_SECRET_UNAVAILABLE', message: 'Dispute Evidence Packet Signing Key Is Unavailable' },
      });
    }

    const sb = getSupabase();
    const { data: txRow, error: txErr } = await sb
      .from('commander_cash_transactions')
      .select('id, venue_id, session_id, table_number, seat_number, type, amount, chip_count, payment_method, created_at, processed_by, voided_at, voided_by, void_reason, notes')
      .eq('id', transactionId)
      .maybeSingle();

    if (txErr) throw txErr;
    if (!txRow) {
      return res.status(404).json({
        success: false,
        error: { code: 'TRANSACTION_NOT_FOUND', message: 'Cash Transaction Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, txRow, 'Dispute Transaction')) return;
    if (String(txRow.venue_id) !== String(venueId)) {
      return res.status(403).json({
        success: false,
        error: { code: 'CROSS_VENUE_FORBIDDEN', message: 'Transaction Belongs To A Different Venue' },
      });
    }

    // Resolve linked member ID via verified [MEMBER:<uuid>] tag or table session
    let linkedMemberId = memberTagOf(txRow.notes) || null;
    if (!linkedMemberId && txRow.session_id) {
      const { data: sessRow, error: sessErr } = await sb
        .from('commander_table_sessions')
        .select('id, venue_id, member_id, table_number, seat_number')
        .eq('id', txRow.session_id)
        .eq('venue_id', venueId)
        .maybeSingle();
      if (!sessErr && sessRow?.member_id) {
        linkedMemberId = String(sessRow.member_id);
      }
    }

    const [
      memberRes,
      taxRes,
      auditRes,
      settingsRes,
      bookmarksRes,
    ] = await Promise.all([
      linkedMemberId
        ? sb
            .from('commander_members')
            .select('id, venue_id, member_number, membership_tier, membership_status, id_type, id_state, id_expiry, id_images_captured_at, waiver_signed_at, waiver_version, signed_waiver_at, signed_waiver_version')
            .eq('id', linkedMemberId)
            .eq('venue_id', venueId)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      linkedMemberId
        ? sb
            .from('commander_tax_events')
            .select('id, event_date, event_type, signature_sha256, signed_at, player_acknowledged, acknowledged_at, dual_custody_staff_id, created_at')
            .eq('venue_id', venueId)
            .eq('member_id', linkedMemberId)
            .order('created_at', { ascending: false })
            .limit(10)
        : Promise.resolve({ data: [], error: null }),
      sb
        .from('commander_audit_logs')
        .select('id, action, action_category, actor_type, staff_id, target_type, target_id, status, metadata, chain_seq, prev_hash, entry_hash, created_at')
        .eq('venue_id', venueId)
        .eq('target_id', String(txRow.id))
        .order('created_at', { ascending: true })
        .limit(50),
      sb
        .from('commander_venue_settings')
        .select('venue_id, nvr_camera_map')
        .eq('venue_id', venueId)
        .maybeSingle(),
      sb
        .from('commander_surveillance_bookmarks')
        .select('id, camera_channel, cage_window, table_number, event_type, event_utc, severity, vms_provider, clip_jump_url, reference_id')
        .eq('venue_id', venueId)
        .eq('reference_id', String(txRow.id))
        .limit(10),
    ]);

    if (memberRes.error) throw memberRes.error;
    if (auditRes.error) throw auditRes.error;

    const memberRow = memberRes.data || null;
    const waiverSignedAt = memberRow?.waiver_signed_at || memberRow?.signed_waiver_at || null;
    const waiverVersion = memberRow?.waiver_version || memberRow?.signed_waiver_version || null;

    const patronVerification = memberRow
      ? {
          member_id: memberRow.id,
          member_number: memberRow.member_number || null,
          membership_tier: memberRow.membership_tier || null,
          membership_status: memberRow.membership_status || null,
          id_type: memberRow.id_type || null,
          id_state: memberRow.id_state || null,
          id_expiry: memberRow.id_expiry || null,
          id_verified: Boolean(memberRow.id_type && (memberRow.id_expiry || memberRow.id_images_captured_at)),
          id_scan_captured_at: memberRow.id_images_captured_at || null,
          waiver_signed_at: waiverSignedAt,
          waiver_version: waiverVersion,
          pii_redacted: true,
          redacted_fields: [
            'id_number',
            'encrypted_tin',
            'address',
            'id_front_storage_path',
            'id_back_storage_path',
            'waiver_signature_storage_path',
          ],
        }
      : {
          member_id: null,
          member_number: null,
          id_type: null,
          id_state: null,
          id_expiry: null,
          id_verified: false,
          waiver_signed_at: null,
          pii_redacted: true,
          redacted_fields: [
            'id_number',
            'encrypted_tin',
            'address',
            'id_front_storage_path',
            'id_back_storage_path',
            'waiver_signature_storage_path',
          ],
        };

    const taxRows = Array.isArray(taxRes?.data) ? taxRes.data : [];
    const signedTaxRow = taxRows.find((r) => typeof r?.signature_sha256 === 'string' && r.signature_sha256.trim()) || null;
    const waiverDigest = waiverSignedAt && memberRow?.id
      ? crypto
          .createHash('sha256')
          .update(`waiver-attestation|${venueId}|${memberRow.id}|${waiverSignedAt}|${waiverVersion || 'v1'}`, 'utf8')
          .digest('hex')
      : null;

    const eSignatureProof = {
      has_signature_digest: Boolean(signedTaxRow?.signature_sha256 || waiverDigest),
      tablet_signature_sha256: signedTaxRow?.signature_sha256 || waiverDigest || null,
      signature_source: signedTaxRow?.signature_sha256
        ? 'tax_compliance_tablet'
        : (waiverDigest ? 'club_membership_waiver_attestation' : null),
      signed_at: signedTaxRow?.signed_at || signedTaxRow?.acknowledged_at || waiverSignedAt || null,
      player_acknowledged: Boolean(signedTaxRow?.player_acknowledged || waiverSignedAt),
    };

    const auditTrail = (Array.isArray(auditRes.data) ? auditRes.data : []).map((a) => ({
      id: a.id,
      action: a.action,
      action_category: a.action_category || null,
      actor_type: a.actor_type || null,
      staff_id: a.staff_id || null,
      target_type: a.target_type || null,
      target_id: a.target_id || null,
      status: a.status || 'success',
      chain_seq: a.chain_seq ?? null,
      prev_hash: a.prev_hash || null,
      entry_hash: a.entry_hash || null,
      dual_custody_approver_id: a.metadata?.dual_custody_approver_id || signedTaxRow?.dual_custody_staff_id || null,
      metadata: scrubAuditMetadata(a.metadata),
      created_at: a.created_at || null,
    }));

    const surveillanceBookmark = buildDisputeSurveillanceBookmark({
      nvrCameraMap: settingsRes?.data?.nvr_camera_map || {},
      tableNumber: txRow.table_number,
      cageWindow: 'main',
      eventUtc: txRow.created_at,
      preRollSeconds: 30,
      postRollSeconds: 60,
      recordedBookmarks: Array.isArray(bookmarksRes?.data) ? bookmarksRes.data : [],
    });

    const corePacket = {
      schema: DISPUTE_PACKET_SCHEMA,
      generated_at: new Date().toISOString(),
      venue_id: venueId,
      generated_by_staff_id: staff.id ? String(staff.id) : null,
      transaction: {
        id: txRow.id,
        type: txRow.type,
        amount: Number(txRow.amount) || 0,
        chip_count: txRow.chip_count != null ? Number(txRow.chip_count) : null,
        payment_method: txRow.payment_method || 'cash',
        table_number: txRow.table_number ?? null,
        seat_number: txRow.seat_number ?? null,
        created_at: txRow.created_at,
        processed_by: txRow.processed_by || null,
        voided_at: txRow.voided_at || null,
        voided_by: txRow.voided_by || null,
        void_reason: txRow.void_reason || null,
      },
      patron_verification: patronVerification,
      esignature_proof: eSignatureProof,
      audit_trail: auditTrail,
      surveillance_bookmark: surveillanceBookmark,
    };

    const signedPacket = signDisputeEvidencePacket(corePacket, signingSecret);

    return res.status(200).json({
      success: true,
      data: signedPacket,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[cashier/dispute-evidence-packet] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
