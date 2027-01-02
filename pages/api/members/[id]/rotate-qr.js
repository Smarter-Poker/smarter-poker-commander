/**
 * Lost-Card Revocation & QR Rotation API
 * POST /api/commander/members/[id]/rotate-qr
 *
 * Atomically rotates a member's physical QR card token (`CMD-<venue>-<hex>`),
 * records the old token as a tamper-preserved `[REVOKED_QR:<oldQr>]` tag on
 * `commander_members.notes` (so any future scan of the lost card immediately
 * flashes `403 CARD_REVOKED`), and logs an authoritative `qr_card_revoked`
 * activity record.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import * as commanderAuth from '../../../../src/lib/commander/auth';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../../src/lib/commander/roleGuard';
import { memberRowFor } from '../../../../src/lib/commander/memberPrivacy';
import { withIdExpired, venueTodayKey } from '../../../../src/lib/commander/memberIdExpiry';
import {
  normalizeHubAvatarUrl,
  resolveEffectiveMemberPhoto,
} from '../../../../src/lib/commander/clubAccountLink';
import { UUID_RE, checkMemberScanEligibility } from '../../../../src/lib/commander/memberQrLookup';
import { logAudit } from '../../../../src/lib/commander/audit';
import { normalizeAuditCategory } from '../../../../src/lib/commander/auditCategory';
import { isClubJaqkProtectedDemoMutation } from '../../../../src/lib/commander/clubJaqkDemo24x7';

async function resolveVerifiedActor(req, terminalStaff) {
  const rawOverride = req.headers?.['x-staff-override'] || req.body?.override_staff_session;
  if (!rawOverride) return { staff: terminalStaff, overrideUsed: false };
  if (typeof commanderAuth.verifyStaffSession !== 'function') {
    return { error: { status: 403, message: 'Staff Override Verification Unavailable' } };
  }
  const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
  const verified = await commanderAuth.verifyStaffSession({ headers: { 'x-staff-session': serialized } });
  if (!verified?.staff) {
    return { error: { status: 403, message: 'Invalid Or Expired Staff Override Session' } };
  }
  if (
    terminalStaff &&
    terminalStaff !== true &&
    terminalStaff.venue_id !== undefined &&
    terminalStaff.venue_id !== null &&
    String(verified.staff.venue_id) !== String(terminalStaff.venue_id)
  ) {
    return { error: { status: 403, message: 'Override Staff Is Not Authorized For This Venue' } };
  }
  return { staff: verified.staff, overrideUsed: true };
}

const MAX_REVOKED_TAGS = 12;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/rotate-qr');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function appendRevokedQrTag(existingNotes, oldQr) {
  const base = String(existingNotes || '').trim();
  const cleanOld = String(oldQr || '').replace(/[\[\]\s\x00-\x1F]+/g, '').trim();
  if (!cleanOld) return base || null;
  const tag = `[REVOKED_QR:${cleanOld}]`;
  if (base.toLowerCase().includes(tag.toLowerCase())) {
    return base;
  }
  const existingRevoked = base.match(/\[REVOKED_QR:[^\]]+\]/gi) || [];
  let trimmedBase = base;
  if (existingRevoked.length >= MAX_REVOKED_TAGS) {
    // Keep the most recent tags while dropping the oldest revoked entry
    const oldest = existingRevoked[0];
    trimmedBase = trimmedBase.replace(oldest, '').replace(/\s{2,}/g, ' ').trim();
  }
  return trimmedBase ? `${trimmedBase} ${tag}` : tag;
}

function appendPreviousQrCode(existingPrev, oldQr) {
  const list = Array.isArray(existingPrev)
    ? existingPrev.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean)
    : [];
  const norm = String(oldQr || '').trim().toUpperCase();
  if (norm && !list.includes(norm)) {
    list.push(norm);
  }
  return list.slice(-25);
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const terminalStaff = await guardStaff(req, res);
    if (!terminalStaff) return;

    const actor = await resolveVerifiedActor(req, terminalStaff);
    if (actor.error) {
      return res.status(actor.error.status).json({ success: false, error: actor.error.message });
    }
    const staff = actor.staff;

    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Replacing Member Cards')) return;

    const rawId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id || !UUID_RE.test(id)) {
      return res.status(400).json({ success: false, error: 'Valid Member ID Is Required' });
    }

    const supabase = getSupabase();
    const { data: existing, error: fetchErr } = await supabase
      .from('commander_members')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Member Not Found' });
    }
    if (denyCrossVenue(res, staff, existing, 'Member')) return;
    if (isClubJaqkProtectedDemoMutation(req, staff, existing.venue_id)) {
      return res.status(403).json({
        success: false,
        code: 'DEMO_PROTECTED',
        demo_protected: true,
        error: 'Sample Player Card QR Codes Cannot Be Rotated Or Revoked In Shared 24/7 Demo Mode.',
      });
    }

    if (
      String(existing.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:') ||
      (String(existing.first_name || '') === 'REDACTED' && String(existing.last_name || '') === 'ERASURE')
    ) {
      return res.status(409).json({
        success: false,
        code: 'ALREADY_ERASED',
        error: 'Cannot Rotate Card For An Erased Member Record',
      });
    }

    // Refuse re-issuing a replacement card to banned or self-excluded members
    const elig = await checkMemberScanEligibility(supabase, { member: existing, venueId: existing.venue_id });
    if (!elig.ok && (elig.status === 503 || elig.code === 'MEMBER_BANNED' || elig.code === 'SELF_EXCLUDED')) {
      return res.status(elig.status).json({
        success: false,
        code: elig.code,
        error: elig.status === 503
          ? elig.error
          : `Cannot Issue Replacement Card: ${elig.error}`,
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const reason = String(body.reason || 'Lost Or Damaged Card Replacement').trim().slice(0, 160);
    const oldQr = existing.qr_code ? String(existing.qr_code).trim() : null;
    const nextPrev = appendPreviousQrCode(existing.previous_qr_codes, oldQr);
    const nextVersion = Math.max(1, Number(existing.card_version) || 1) + 1;
    const actorStaffId = staff.id && UUID_RE.test(String(staff.id)) ? String(staff.id) : null;

    // Generate collision-free 64-bit (16-hex) replacement QR token
    let newQr = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = `CMD-${existing.venue_id}-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
      const { data: dupe, error: dupeErr } = await supabase
        .from('commander_members')
        .select('id')
        .eq('venue_id', existing.venue_id)
        .ilike('qr_code', candidate)
        .maybeSingle();
      if (dupeErr) throw dupeErr;
      const matchesPrev = nextPrev.some((code) => String(code || '').toLowerCase() === candidate.toLowerCase());
      if (!dupe && !matchesPrev && candidate.toLowerCase() !== String(oldQr || '').toLowerCase()) {
        newQr = candidate;
        break;
      }
    }
    if (!newQr) {
      return res.status(500).json({ success: false, error: 'Could Not Allocate Unique Replacement QR Code' });
    }

    const nowIso = new Date().toISOString();
    const updatedNotes = appendRevokedQrTag(existing.notes, oldQr);

    const baseUpdate = {
      qr_code: newQr,
      notes: updatedNotes,
      updated_at: nowIso,
      last_edited_at: nowIso,
      last_edited_by: staff.display_name || staff.email || 'Staff',
      last_edited_by_staff_id: actorStaffId,
    };

    const runRotateUpdate = async (fields) => {
      let query = supabase
        .from('commander_members')
        .update(fields)
        .eq('id', existing.id)
        .eq('venue_id', existing.venue_id);
      // Optimistic lock on qr_code prevents concurrent card rotations from dropping a revoked QR tag
      query = oldQr ? query.eq('qr_code', oldQr) : query.is('qr_code', null);
      return query.select('*').maybeSingle();
    };

    let { data: updated, error: updateErr } = await runRotateUpdate({
      ...baseUpdate,
      previous_qr_codes: nextPrev,
      card_version: nextVersion,
    });

    if (updateErr && String(updateErr.code || '') === '42703') {
      const retry = await runRotateUpdate(baseUpdate);
      updated = retry.data;
      updateErr = retry.error;
    }

    if (updateErr) throw updateErr;
    if (!updated) {
      return res.status(409).json({
        success: false,
        code: 'CONCURRENT_ROTATION',
        error: 'Card Was Already Rotated By Another Terminal. Please Reload And Verify.',
      });
    }

    const fullName = `${updated.first_name || ''} ${updated.last_name || ''}`.trim() || 'Member';
    try {
      const { error: activityErr } = await supabase.from('commander_activity_log').insert({
        venue_id: existing.venue_id,
        event_type: 'qr_card_revoked',
        message: `Replaced Lost Card For ${fullName}`,
        detail: reason,
        actor_id: actorStaffId,
        actor_name: staff.display_name || staff.email || 'Staff',
        member_id: updated.id,
        metadata: {
          revoked_qr: oldQr,
          new_qr: newQr,
          card_version: updated.card_version ?? nextVersion,
          reason,
        },
      });
      if (activityErr) {
        console.warn('[members/rotate-qr] activity log insert warning:', activityErr.message || activityErr);
      }
    } catch (logErr) {
      console.warn('[members/rotate-qr] activity log insert warning:', logErr?.message || logErr);
    }

    let linkedAvatarUrl = null;
    if (updated.user_id) {
      try {
        const { data: prof, error: profErr } = await supabase
          .from('profiles')
          .select('avatar_url')
          .eq('id', updated.user_id)
          .maybeSingle();
        if (profErr) {
          console.warn('[members/rotate-qr] profile avatar lookup warning:', profErr.message || 'unknown');
        } else {
          linkedAvatarUrl = normalizeHubAvatarUrl(prof?.avatar_url) || null;
        }
      } catch (_profErr) {
        console.warn('[members/rotate-qr] profile avatar lookup warning:', _profErr?.message || 'unknown');
      }
    }
    const effectivePhotoUrl = resolveEffectiveMemberPhoto(linkedAvatarUrl, updated.photo_url || updated.avatar_url || null);
    const safeUpdated = {
      ...withIdExpired(memberRowFor(terminalStaff, updated), await venueTodayKey(supabase, existing.venue_id)),
      effective_photo_url: effectivePhotoUrl,
    };

    try {
      const validStaffUuid = UUID_RE.test(String(staff?.id || '').trim()) ? String(staff.id).trim() : null;
      const validUserUuid = UUID_RE.test(String(staff?.user_id || '').trim()) ? String(staff.user_id).trim() : null;
      await logAudit({
        venueId: existing.venue_id,
        staffId: validStaffUuid,
        userId: validUserUuid,
        actorType: 'staff',
        action: 'member_card_rotated',
        actionCategory: normalizeAuditCategory('member'),
        targetType: 'member',
        targetId: updated.id,
        targetName: fullName,
        changes: {
          previous_qr_code: oldQr,
          new_qr_code: newQr,
          card_version: nextVersion,
          reason,
        },
        metadata: { category_detail: 'member', actor_name: staff.display_name || staff.email || 'Staff' },
        req,
      });
    } catch (auditErr) {
      console.warn('[members/rotate-qr] audit log warning:', auditErr?.message || auditErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        member: safeUpdated,
        revoked_qr: oldQr,
        new_qr: newQr,
        card_version: updated.card_version ?? nextVersion,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.error('[members/rotate-qr] error:', err);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
