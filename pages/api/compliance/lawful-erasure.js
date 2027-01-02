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
import { buildPhoneLookupVariants } from '../../../src/lib/commander/selfExclusionGuard';
import { isClubJaqkProtectedDemoMutation } from '../../../src/lib/commander/clubJaqkDemo24x7';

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
  'id_exception_approved_at',
  'photo_url',
  'qr_code',
  'previous_qr_codes',
  'notes',
]);
const MIN_REASON_LENGTH = 10;
const MAX_REASON_LENGTH = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

    const {
      venue_id,
      member_id,
      legal_basis,
      reason,
      owner_pin,
    } = req.body || {};

    if (isClubJaqkProtectedDemoMutation(req, staff, Number(venue_id ?? staff.venue_id))) {
      return res.status(403).json({
        success: false,
        code: 'DEMO_PROTECTED',
        demo_protected: true,
        error: {
          code: 'DEMO_PROTECTED',
          message: 'Lawful Erasure Cannot Be Executed On Shared 24/7 Sample Sandbox Records.',
        },
      });
    }

    if (denyUnlessRole(res, staff, LAWFUL_ERASURE_ROLES, 'Lawful Erasure')) return;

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
    if (!memberId || !UUID_RE.test(memberId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Member UUID Is Required' },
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

    let { data: member, error: memberErr } = await supabase
      .from('commander_members')
      .select('id, venue_id, user_id, member_number, first_name, last_name, email, phone, address, date_of_birth, id_type, id_number, id_state, id_expiry, id_front_storage_path, id_back_storage_path, id_images_captured_at, waiver_signed_at, waiver_version, waiver_signer_name, waiver_signature_storage_path, id_exception_reason, id_exception_approved_by, id_exception_approved_at, photo_url, qr_code, previous_qr_codes, notes, membership_status, membership_active')
      .eq('id', memberId)
      .maybeSingle();

    if (memberErr && String(memberErr.code || '') === '42703') {
      const retryMember = await supabase
        .from('commander_members')
        .select('id, venue_id, member_number, first_name, last_name, email, phone, address, date_of_birth, id_type, id_number, id_state, id_expiry, id_front_storage_path, id_back_storage_path, id_images_captured_at, photo_url, qr_code, notes, membership_status, membership_active')
        .eq('id', memberId)
        .maybeSingle();
      member = retryMember.data;
      memberErr = retryMember.error;
    }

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
      if (Array.isArray(val)) return val.length > 0;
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
      const phoneVariants = buildPhoneLookupVariants(prefillPhone);
      if (phoneVariants.length > 0) {
        let prefillPhoneQuery = supabase
          .from('commander_member_prefills')
          .delete()
          .eq('venue_id', venueId);
        prefillPhoneQuery = phoneVariants.length > 1 && typeof prefillPhoneQuery.in === 'function'
          ? prefillPhoneQuery.in('phone', phoneVariants)
          : prefillPhoneQuery.eq('phone', phoneVariants[0]);
        const { error: prefillPhoneErr } = await prefillPhoneQuery;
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
    }

    // Purge/redact ALL commander_member_invites rows for (venue_id, member_id)
    // BEFORE redacting commander_members and writing the tombstone so invite PII
    // (email, token_hash) can never linger behind a 409 ALREADY_ERASED tombstone.
    let purgedInviteCount = 0;
    const { data: inviteRows, error: inviteFetchErr } = await supabase
      .from('commander_member_invites')
      .select('id, created_at')
      .eq('venue_id', venueId)
      .eq('member_id', member.id);

    if (inviteFetchErr) {
      console.error('[compliance/lawful-erasure] Member invites lookup failed:', {
        venue_id: venueId,
        member_id: member.id,
        error: inviteFetchErr.message || inviteFetchErr,
      });
      return res.status(500).json({
        success: false,
        error: {
          code: 'INVITE_ERASURE_FAILED',
          message: 'Could Not Erase Member Invite Records; No Tombstone Was Written',
        },
      });
    }

    if (Array.isArray(inviteRows) && inviteRows.length > 0) {
      const { error: inviteDelErr } = await supabase
        .from('commander_member_invites')
        .delete()
        .eq('venue_id', venueId)
        .eq('member_id', member.id);

      if (inviteDelErr) {
        if (String(inviteDelErr.code || '') === '42501') {
          // Pre-DELETE-grant fallback: redact every matching invite row in-place
          // while satisfying NOT NULL, UNIQUE(token_hash), 64-hex hash length, and
          // expires_at > created_at constraints.
          const nowMs = Date.parse(nowIso);
          for (const row of inviteRows) {
            const createdMs = row?.created_at ? Date.parse(row.created_at) : NaN;
            const safeExpiresAt = Number.isFinite(createdMs) && nowMs <= createdMs
              ? new Date(createdMs + 1000).toISOString()
              : nowIso;
            const redactedTokenHash = createHash('sha256')
              .update(`erased:${venueId}:${member.id}:${row.id}:${nowIso}`, 'utf8')
              .digest('hex');
            const { error: inviteUpdErr } = await supabase
              .from('commander_member_invites')
              .update({
                email: 'redacted@erased.invalid',
                token_hash: redactedTokenHash,
                expires_at: safeExpiresAt,
                claimed_at: nowIso,
                claimed_by_user_id: null,
                invited_by_staff_id: null,
              })
              .eq('id', row.id)
              .eq('venue_id', venueId)
              .eq('member_id', member.id);
            if (inviteUpdErr) {
              console.error('[compliance/lawful-erasure] Member invite redaction failed:', {
                venue_id: venueId,
                member_id: member.id,
                invite_id: row.id,
                error: inviteUpdErr.message || inviteUpdErr,
              });
              return res.status(500).json({
                success: false,
                error: {
                  code: 'INVITE_ERASURE_FAILED',
                  message: 'Could Not Erase Member Invite Records; No Tombstone Was Written',
                },
              });
            }
          }
        } else {
          console.error('[compliance/lawful-erasure] Member invite deletion failed:', {
            venue_id: venueId,
            member_id: member.id,
            error: inviteDelErr.message || inviteDelErr,
          });
          return res.status(500).json({
            success: false,
            error: {
              code: 'INVITE_ERASURE_FAILED',
              message: 'Could Not Erase Member Invite Records; No Tombstone Was Written',
            },
          });
        }
      }
      purgedInviteCount = inviteRows.length;
    }

    // Anonymize PII across all 5 commander_league_* tables for this venue's leagues
    // while preserving numeric points, event counts, and financial escrow integrity.
    const memberFullName = [member.first_name, member.last_name].map(s => String(s || '').trim()).filter(Boolean).join(' ');
    if (typeof supabase.rpc === 'function') {
      try {
        const { error: lgRpcErr } = await supabase.rpc('commander_anonymize_league_member', {
          p_venue_id: venueId,
          p_member_id: String(member.id),
          p_user_id: member.user_id ? String(member.user_id) : null,
          p_full_name: memberFullName || null,
        });
        if (lgRpcErr) {
          console.warn('[compliance/lawful-erasure] league anonymize RPC warning:', lgRpcErr.message || lgRpcErr);
        }
      } catch (lgCatch) {
        console.warn('[compliance/lawful-erasure] league anonymize RPC fallback:', lgCatch?.message || lgCatch);
      }
    }

    // Phase 6 GDPR/CCPA secondary-table redaction & suppression BEFORE member
    // redaction and signed tombstone write (fail-closed on DB errors).
    const secondaryRedactions = [
      {
        code: 'HOST_ALERT_ERASURE_FAILED',
        message: 'Could Not Redact Host Alert Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_host_alerts')
          .update({ member_name: 'REDACTED ERASURE' })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'HOLD_ERASURE_FAILED',
        message: 'Could Not End Active Membership Holds; No Tombstone Was Written',
        run: () => supabase
          .from('commander_membership_holds')
          .update({ ended_early_at: nowIso, reason: 'Lawful Erasure' })
          .eq('venue_id', venueId)
          .eq('member_id', member.id)
          .is('ended_early_at', null),
      },
      {
        code: 'GUEST_PASS_ERASURE_FAILED',
        message: 'Could Not Redact Guest Pass Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_guest_pass_uses')
          .update({ guest_name: 'REDACTED ERASURE' })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'MESSAGE_LOG_ERASURE_FAILED',
        message: 'Could Not Purge Member Message Logs; No Tombstone Was Written',
        run: () => supabase
          .from('commander_member_message_log')
          .delete()
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'GIFT_PASS_ERASURE_FAILED',
        message: 'Could Not Redact Gift Pass Purchaser Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_membership_gift_passes')
          .update({ purchaser_name: 'REDACTED ERASURE' })
          .eq('venue_id', venueId)
          .eq('purchaser_member_id', member.id),
      },
      {
        code: 'GIFT_PASS_RECIPIENT_ERASURE_FAILED',
        message: 'Could Not Redact Gift Pass Recipient Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_membership_gift_passes')
          .update({ recipient_name: 'REDACTED ERASURE' })
          .eq('venue_id', venueId)
          .eq('redeemed_by_member_id', member.id),
      },
      {
        code: 'INTEREST_COMMITMENT_ERASURE_FAILED',
        message: 'Could Not Redact Game Interest Commitment Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_game_interest_commitments')
          .update({ player_name: 'REDACTED ERASURE', player_phone: null })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'WALLET_REGISTRATION_ERASURE_FAILED',
        message: 'Could Not Purge Mobile Wallet Pass Push Registrations; No Tombstone Was Written',
        run: () => supabase
          .from('commander_wallet_pass_registrations')
          .delete()
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'SAFE_LOCKER_ERASURE_FAILED',
        message: 'Could Not Redact Physical Safe-Deposit Locker Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_physical_safe_lockers')
          .update({ member_name: 'REDACTED ERASURE', authorized_deputy_name: null })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'ABANDONED_BAG_ERASURE_FAILED',
        message: 'Could Not Redact Abandoned Chip Bag Custody Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_abandoned_chip_bags')
          .update({ patron_name: 'REDACTED ERASURE' })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'RATHOLE_LOCK_ERASURE_FAILED',
        message: 'Could Not Redact Rathole Re-Entry Lock Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_rathole_locks')
          .update({ player_name: 'REDACTED ERASURE' })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'ABSENT_TIMER_ERASURE_FAILED',
        message: 'Could Not Redact Table Absent Timer Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_table_absent_timers')
          .update({ player_name: 'REDACTED ERASURE' })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'STAKING_SELLER_ERASURE_FAILED',
        message: 'Could Not Redact Tournament Staking Seller Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_tournament_staking_splits')
          .update({ seller_name: 'REDACTED ERASURE' })
          .eq('venue_id', venueId)
          .eq('seller_member_id', member.id),
      },
      {
        code: 'STAKING_BACKER_ERASURE_FAILED',
        message: 'Could Not Redact Tournament Staking Backer Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_tournament_staking_splits')
          .update({ backer_name: 'REDACTED ERASURE', backer_tin_last4: null })
          .eq('venue_id', venueId)
          .eq('backer_member_id', member.id),
      },
      {
        code: 'DINNER_PREORDER_ERASURE_FAILED',
        message: 'Could Not Redact Tournament Dinner Pre-Order Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_dinner_preorders')
          .update({ player_name: 'REDACTED ERASURE', notes: null })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'MUST_MOVE_QUEUE_ERASURE_FAILED',
        message: 'Could Not Redact Must-Move Queue Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_must_move_queue')
          .update({ player_name: 'REDACTED ERASURE' })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'TABLE_TRANSFER_ERASURE_FAILED',
        message: 'Could Not Redact Table Transfer Request Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_table_transfer_requests')
          .update({ player_name: 'REDACTED ERASURE', notes: null })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'EXPRESS_RESERVATION_ERASURE_FAILED',
        message: 'Could Not Redact Tournament Express Reservation Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_tournament_express_reservations')
          .update({ player_name: 'REDACTED ERASURE' })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'CHIP_RUNNER_ERASURE_FAILED',
        message: 'Could Not Redact Chip Runner Ticket Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_chip_runner_tickets')
          .update({ player_name: 'REDACTED ERASURE', notes: null })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'FRONT_MONEY_ACCOUNT_ERASURE_FAILED',
        message: 'Could Not Redact Front-Money Account Notes; No Tombstone Was Written',
        run: () => supabase
          .from('commander_front_money_accounts')
          .update({ notes: null })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'FRONT_MONEY_LEDGER_ERASURE_FAILED',
        message: 'Could Not Redact Front-Money Ledger Notes; No Tombstone Was Written',
        run: () => supabase
          .from('commander_front_money_ledger')
          .update({ notes: null })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
      {
        code: 'UNCLAIMED_ESCROW_ERASURE_FAILED',
        message: 'Could Not Redact Unclaimed Prize Escrow Records; No Tombstone Was Written',
        run: () => supabase
          .from('commander_unclaimed_prize_escrow')
          .update({ player_name: 'REDACTED ERASURE', notes: null })
          .eq('venue_id', venueId)
          .eq('member_id', member.id),
      },
    ];
    for (const step of secondaryRedactions) {
      const stepRes = await step.run();
      if (stepRes?.error) {
        console.error(`[compliance/lawful-erasure] ${step.code}:`, {
          venue_id: venueId,
          member_id: member.id,
          error: stepRes.error.message || stepRes.error,
        });
        return res.status(500).json({
          success: false,
          error: { code: step.code, message: step.message },
        });
      }
    }

    const memberRedactionPatch = {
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
      id_exception_approved_at: null,
      photo_url: null,
      qr_code: null,
      previous_qr_codes: [],
      card_version: Math.max(1, Number(member.card_version) || 1) + 1,
      notes: `[LAWFUL-ERASURE-TOMBSTONE: basis=${normalizedBasis}; sha256=${tombstoneSha256.slice(0, 16)}; at=${nowIso}]`,
      membership_active: false,
      membership_status: 'suspended',
      updated_at: nowIso,
      last_edited_at: nowIso,
      last_edited_by_staff_id: authorizingStaffId,
    };

    let { data: updatedMember, error: redactErr } = await supabase
      .from('commander_members')
      .update(memberRedactionPatch)
      .eq('id', member.id)
      .eq('venue_id', venueId)
      .select('id, venue_id, member_number, membership_status, membership_active, updated_at')
      .maybeSingle();

    if (redactErr && String(redactErr.code || '') === '42703') {
      const {
        previous_qr_codes: _omitPrev,
        card_version: _omitVer,
        waiver_signed_at: _omitWaiverAt,
        waiver_version: _omitWaiverVer,
        waiver_signer_name: _omitWaiverSigner,
        waiver_signature_storage_path: _omitWaiverPath,
        id_exception_reason: _omitExcReason,
        id_exception_approved_by: _omitExcBy,
        id_exception_approved_at: _omitExcAt,
        ...legacyPatch
      } = memberRedactionPatch;
      const retryRedact = await supabase
        .from('commander_members')
        .update(legacyPatch)
        .eq('id', member.id)
        .eq('venue_id', venueId)
        .select('id, venue_id, member_number, membership_status, membership_active, updated_at')
        .maybeSingle();
      updatedMember = retryRedact.data;
      redactErr = retryRedact.error;
    }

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
    // Always use verified commander_staff.id (`authorizingStaffId` from pinStaff.id),
    // never Path-2 JWT session `staff.id` (which is profiles.id and violates FK to commander_staff).
    const staffId = authorizingStaffId;

    const tombstoneMeta = {
      lawful_erasure_tombstone: true,
      tombstone: true,
      erasure_type: 'lawful_erasure_tombstone',
      legal_basis: normalizedBasis,
      erasure_reason: trimmedReason,
      redacted_fields: effectiveRedactedFields,
      purged_invite_count: purgedInviteCount,
      authorized_by_staff_id: authorizingStaffId,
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
          purged_invite_count: purgedInviteCount,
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
