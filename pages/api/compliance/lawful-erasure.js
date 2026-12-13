/**
 * Lawful Erasure & Signed Audit Tombstone API
 * POST /api/commander/compliance/lawful-erasure
 *
 * Redacts personal identifying information (PII) on a `commander_members` row
 * in response to a verified lawful erasure request (CCPA, GDPR, court order,
 * statutory request, or regulatory directive) while preserving financial and
 * operational referential integrity (member_id, balances, audit links).
 *
 * Writes a signed `lawful_erasure_tombstone` record to `commander_audit_logs`
 * via `log_audit_event()` (with safe sanitized-IP insert fallback) so the
 * audit witness verifier (`src/lib/commander/auditWitness.js`) can distinguish
 * lawful redaction from hash-chain tampering.
 *
 * Auth: OWNER ONLY (`guardStaff` + `denyUnlessRole(['owner'])` + live `owner_pin`
 * verification via `openPinGate` / `verifyPin`), venue-scoped (`denyCrossVenue`),
 * rate-limited (`LIMITS.write`), `private, no-store`.
 */
import { createHash, createHmac } from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, verifyPin } from '../../../src/lib/commander/auth';
import { openPinGate, sendPinRefusal } from '../../../src/lib/commander/pinGuessBudget';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { resolveWitnessSigningSecret } from '../../../src/lib/commander/auditWitness';
import { sanitizeIpAddress } from '../../../src/lib/commander/exportPermissions';
import { isMemberIdObjectPathForVenue, removeMemberIdImages } from '../../../src/lib/commander/memberIdStorage';

export const LAWFUL_ERASURE_ROLES = Object.freeze(['owner']);
export const VALID_LEGAL_BASES = Object.freeze([
  'ccpa',
  'gdpr',
  'court_order',
  'statutory_request',
  'regulatory_directive',
]);
export const REDACTED_MEMBER_FIELDS = Object.freeze([
  'first_name',
  'last_name',
  'email',
  'phone',
  'address',
  'date_of_birth',
  'id_type',
  'id_number',
  'id_state',
  'id_expiry',
  'id_front_storage_path',
  'id_back_storage_path',
  'id_images_captured_at',
  'waiver_signed_at',
  'waiver_version',
  'waiver_signer_name',
  'waiver_signature_storage_path',
  'id_exception_reason',
  'id_exception_approved_by',
  'photo_url',
  'qr_code',
  'notes',
]);
const MIN_REASON_LENGTH = 10;
const MAX_REASON_LENGTH = 1000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('compliance/lawful-erasure');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function signTombstonePayload(payload, secret) {
  const canonical = JSON.stringify(payload, Object.keys(payload).sort());
  const tombstoneSha256 = createHash('sha256').update(canonical, 'utf8').digest('hex');
  const tombstoneSignature = createHmac('sha256', secret).update(tombstoneSha256, 'utf8').digest('hex');
  return { tombstoneSha256, tombstoneSignature };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, LAWFUL_ERASURE_ROLES, 'Lawful Erasure')) return;

    const {
      venue_id,
      member_id,
      legal_basis,
      reason,
      owner_pin,
    } = req.body || {};

    const venueId = Number(venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const rawOwnerPin = owner_pin !== undefined && owner_pin !== null ? String(owner_pin).trim() : '';
    if (!rawOwnerPin) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'OWNER_PIN_REQUIRED',
          message: 'Live Owner PIN Verification Is Required For Lawful Erasure',
        },
      });
    }

    const memberId = typeof member_id === 'string' ? member_id.trim() : String(member_id || '').trim();
    if (!memberId || memberId.length > 80) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Member ID Is Required' },
      });
    }

    const normalizedBasis = typeof legal_basis === 'string' ? legal_basis.trim().toLowerCase() : '';
    if (!VALID_LEGAL_BASES.includes(normalizedBasis)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Legal Basis Must Be CCPA, GDPR, Court Order, Statutory Request, Or Regulatory Directive',
        },
      });
    }

    const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
    if (trimmedReason.length < MIN_REASON_LENGTH || trimmedReason.length > MAX_REASON_LENGTH) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Erasure Reason Must Be Between 10 And 1,000 Characters',
        },
      });
    }

    const signingSecret = resolveWitnessSigningSecret();
    if (!signingSecret) {
      return res.status(503).json({
        success: false,
        error: {
          code: 'WITNESS_SECRET_UNAVAILABLE',
          message: 'Tombstone Signing Secret Is Not Configured',
        },
      });
    }

    const supabase = getSupabase();
    const pinGate = await openPinGate(supabase, { staff, venueId, tag: 'compliance/lawful-erasure' });
    if (pinGate.refusal) return sendPinRefusal(res, pinGate.refusal);
    const pinStaff = await verifyPin(venueId, rawOwnerPin);
    if (!pinStaff || String(pinStaff.role || '').toLowerCase() !== 'owner') {
      const down = await pinGate.fail();
      if (down) return sendPinRefusal(res, down);
      return res.status(403).json({
        success: false,
        error: {
          code: 'OWNER_PIN_REQUIRED',
          message: 'Valid Owner PIN Is Required For Lawful Erasure',
        },
      });
    }

    const { data: member, error: memberErr } = await supabase
      .from('commander_members')
      .select('id, venue_id, member_number, first_name, last_name, email, phone, address, date_of_birth, id_type, id_number, id_state, id_expiry, id_front_storage_path, id_back_storage_path, id_images_captured_at, waiver_signed_at, waiver_version, waiver_signer_name, waiver_signature_storage_path, id_exception_reason, id_exception_approved_by, photo_url, qr_code, notes, membership_status, membership_active')
      .eq('id', memberId)
      .maybeSingle();

    if (memberErr) throw memberErr;
    if (!member) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Member Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, member, 'Member')) return;

    const alreadyErased =
      String(member.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:') ||
      (String(member.first_name || '') === 'REDACTED' && String(member.last_name || '') === 'ERASURE');
    if (alreadyErased) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'ALREADY_ERASED',
          message: 'Member PII Has Already Been Lawfully Erased',
        },
      });
    }

    const nowIso = new Date().toISOString();
    const redactedFields = REDACTED_MEMBER_FIELDS.filter((field) => {
      const val = member[field];
      return val !== null && val !== undefined && String(val).trim() !== '';
    });
    const effectiveRedactedFields = redactedFields.length > 0 ? redactedFields : [...REDACTED_MEMBER_FIELDS];

    const authorizingStaffId = pinStaff.id != null ? String(pinStaff.id) : (staff.id != null ? String(staff.id) : null);
    const tombstoneCore = {
      schema: 'commander-lawful-erasure-tombstone-v1',
      venue_id: venueId,
      member_id: String(member.id),
      member_number: member.member_number || null,
      legal_basis: normalizedBasis,
      erasure_reason: trimmedReason,
      redacted_fields: effectiveRedactedFields,
      erased_at: nowIso,
      authorized_by_staff_id: authorizingStaffId,
      authorized_by_role: 'owner',
      pin_verified: true,
    };
    const { tombstoneSha256, tombstoneSignature } = signTombstonePayload(tombstoneCore, signingSecret);

    // Delete private ID images & waiver signature from Storage BEFORE redacting
    // the DB row and signing the tombstone. Storage deletion is idempotent on
    // retry; failing closed here guarantees we never attest erasure while raw
    // ID images or signatures remain orphaned behind a 409 ALREADY_ERASED tombstone.
    const idImagePaths = [
      member.id_front_storage_path,
      member.id_back_storage_path,
      member.waiver_signature_storage_path,
    ].filter((p) => isMemberIdObjectPathForVenue(p, venueId, member.id));
    if (idImagePaths.length > 0 && supabase?.storage && typeof supabase.storage.from === 'function') {
      const rmRes = await removeMemberIdImages(supabase, idImagePaths);
      if (rmRes.error) {
        console.error('[compliance/lawful-erasure] ID image storage removal failed:', {
          venue_id: venueId,
          member_id: member.id,
          error: rmRes.error.message || rmRes.error,
        });
        return res.status(500).json({
          success: false,
          error: {
            code: 'STORAGE_ERASURE_FAILED',
            message: 'Could Not Erase Stored Member ID Images; No Tombstone Was Written',
          },
        });
      }
    }

    // Delete any lobby self-pre-fill records for this member's email/phone
    // BEFORE redacting the DB row and writing the tombstone (fail closed so
    // transient pre-fill PII never survives lawful erasure).
    const prefillEmail = typeof member.email === 'string' ? member.email.trim().toLowerCase() : '';
    const prefillPhone = typeof member.phone === 'string' ? member.phone.trim() : '';
    if (prefillEmail) {
      const { error: prefillEmailErr } = await supabase
        .from('commander_member_prefills')
        .delete()
        .eq('venue_id', venueId)
        .ilike('email', prefillEmail.replace(/[\\%_]/g, '\\$&'));
      if (prefillEmailErr) {
        console.error('[compliance/lawful-erasure] prefill email purge failed:', prefillEmailErr.message || prefillEmailErr);
        return res.status(500).json({
          success: false,
          error: {
            code: 'PREFILL_ERASURE_FAILED',
            message: 'Could Not Erase Member Pre-Fill Records; No Tombstone Was Written',
          },
        });
      }
    }
    if (prefillPhone) {
      const { error: prefillPhoneErr } = await supabase
        .from('commander_member_prefills')
        .delete()
        .eq('venue_id', venueId)
        .eq('phone', prefillPhone);
      if (prefillPhoneErr) {
        console.error('[compliance/lawful-erasure] prefill phone purge failed:', prefillPhoneErr.message || prefillPhoneErr);
        return res.status(500).json({
          success: false,
          error: {
            code: 'PREFILL_ERASURE_FAILED',
            message: 'Could Not Erase Member Pre-Fill Records; No Tombstone Was Written',
          },
        });
      }
    }

    const { data: updatedMember, error: redactErr } = await supabase
      .from('commander_members')
      .update({
        first_name: 'REDACTED',
        last_name: 'ERASURE',
        email: null,
        phone: null,
        address: null,
        date_of_birth: null,
        id_type: null,
        id_number: null,
        id_state: null,
        id_expiry: null,
        id_front_storage_path: null,
        id_back_storage_path: null,
        id_images_captured_at: null,
        waiver_signed_at: null,
        waiver_version: null,
        waiver_signer_name: null,
        waiver_signature_storage_path: null,
        id_exception_reason: null,
        id_exception_approved_by: null,
        photo_url: null,
        qr_code: null,
        notes: `[LAWFUL-ERASURE-TOMBSTONE: basis=${normalizedBasis}; sha256=${tombstoneSha256.slice(0, 16)}; at=${nowIso}]`,
        membership_active: false,
        membership_status: 'suspended',
        updated_at: nowIso,
        last_edited_at: nowIso,
        last_edited_by_staff_id: authorizingStaffId,
      })
      .eq('id', member.id)
      .eq('venue_id', venueId)
      .select('id, venue_id, member_number, membership_status, membership_active, updated_at')
      .maybeSingle();

    if (redactErr) throw redactErr;
    if (!updatedMember) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'ERASURE_UPDATE_FAILED',
          message: 'Member Record Could Not Be Redacted; No Tombstone Was Written',
        },
      });
    }

    const ipAddress = sanitizeIpAddress(
      req?.headers?.['x-forwarded-for'] || req?.socket?.remoteAddress || null
    );
    const userAgent = req?.headers?.['user-agent'] ? String(req.headers['user-agent']).slice(0, 500) : null;
    const requestId = req?.headers?.['x-request-id'] ? String(req.headers['x-request-id']).slice(0, 120) : null;
    const actorName = staff.display_name || staff.name || 'Owner';
    const userId = staff.user_id || staff.linked_user_id || null;
    const staffId = staff.id != null ? String(staff.id) : null;

    const tombstoneMeta = {
      lawful_erasure_tombstone: true,
      tombstone: true,
      erasure_type: 'lawful_erasure_tombstone',
      legal_basis: normalizedBasis,
      erasure_reason: trimmedReason,
      redacted_fields: effectiveRedactedFields,
      member_number: member.member_number || null,
      erased_at: nowIso,
      tombstone_sha256: tombstoneSha256,
      tombstone_signature: tombstoneSignature,
      signature_algorithm: 'HMAC-SHA256',
      actor_name: actorName,
      ...(ipAddress ? { ip_address: ipAddress } : {}),
      ...(userAgent ? { user_agent: userAgent } : {}),
      ...(requestId ? { request_id: requestId } : {}),
    };

    let auditRecordId = null;
    let auditVia = null;
    let rpcErrMessage = null;

    if (typeof supabase.rpc === 'function') {
      try {
        const rpcRes = await supabase.rpc('log_audit_event', {
          p_venue_id: venueId,
          p_user_id: userId,
          p_staff_id: staffId,
          p_actor_type: 'staff',
          p_action: 'lawful_erasure_tombstone',
          p_action_category: 'admin',
          p_target_type: 'member',
          p_target_id: String(member.id),
          p_changes: { redacted_fields: effectiveRedactedFields, legal_basis: normalizedBasis },
          p_metadata: tombstoneMeta,
        });
        if (!rpcRes?.error) {
          auditRecordId = rpcRes?.data ?? null;
          auditVia = 'rpc';
        } else {
          rpcErrMessage = rpcRes.error?.message || String(rpcRes.error);
        }
      } catch (rpcThrown) {
        rpcErrMessage = rpcThrown?.message || String(rpcThrown);
      }
    }

    if (!auditVia) {
      const { data: insertedAudit, error: insertAuditErr } = await supabase
        .from('commander_audit_logs')
        .insert({
          venue_id: venueId,
          user_id: userId,
          staff_id: staffId,
          actor_type: 'staff',
          actor_name: actorName,
          action: 'lawful_erasure_tombstone',
          action_category: 'admin',
          target_type: 'member',
          target_id: String(member.id),
          target_name: member.member_number || String(member.id),
          changes: { redacted_fields: effectiveRedactedFields, legal_basis: normalizedBasis },
          metadata: tombstoneMeta,
          ip_address: ipAddress,
          user_agent: userAgent,
          request_id: requestId,
          status: 'success',
        })
        .select('id')
        .maybeSingle();

      if (insertAuditErr) {
        console.error('[compliance/lawful-erasure] Tombstone audit write failed:', {
          venue_id: venueId,
          member_id: member.id,
          rpc_error: rpcErrMessage,
          insert_error: insertAuditErr.message || insertAuditErr,
        });
        throw insertAuditErr;
      }
      auditRecordId = insertedAudit?.id || null;
      auditVia = 'insert';
    }

    return res.status(200).json({
      success: true,
      data: {
        member: updatedMember,
        tombstone: {
          audit_log_id: auditRecordId,
          audit_via: auditVia,
          action: 'lawful_erasure_tombstone',
          legal_basis: normalizedBasis,
          erasure_reason: trimmedReason,
          redacted_fields: effectiveRedactedFields,
          erased_at: nowIso,
          tombstone_sha256: tombstoneSha256,
          tombstone_signature: tombstoneSignature,
          signature_algorithm: 'HMAC-SHA256',
          signed: true,
        },
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] compliance/lawful-erasure:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Process Lawful Erasure Request' },
      });
    }
  }
}
