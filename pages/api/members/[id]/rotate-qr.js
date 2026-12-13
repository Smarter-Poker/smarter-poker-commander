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
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { hasRole, CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import { memberRowFor } from '../../../../src/lib/commander/memberPrivacy';
import {
  normalizeHubAvatarUrl,
  resolveEffectiveMemberPhoto,
} from '../../../../src/lib/commander/clubAccountLink';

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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (!hasRole(staff, CASHIER_VIEW_ROLES)) {
      return res.status(403).json({
        success: false,
        error: 'Front Desk, Cashier, Floor, Or Manager Role Required To Replace Member Cards',
      });
    }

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

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const reason = String(body.reason || 'Lost Or Damaged Card Replacement').trim().slice(0, 160);
    const oldQr = existing.qr_code || null;

    // Generate collision-free replacement QR token
    let newQr = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = `CMD-${existing.venue_id}-${crypto.randomBytes(4).toString('hex')}`;
      const { data: dupe, error: dupeErr } = await supabase
        .from('commander_members')
        .select('id')
        .eq('venue_id', existing.venue_id)
        .ilike('qr_code', candidate)
        .maybeSingle();
      if (dupeErr) throw dupeErr;
      if (!dupe && candidate.toLowerCase() !== String(oldQr || '').toLowerCase()) {
        newQr = candidate;
        break;
      }
    }
    if (!newQr) {
      return res.status(500).json({ success: false, error: 'Could Not Allocate Unique Replacement QR Code' });
    }

    const nowIso = new Date().toISOString();
    const updatedNotes = appendRevokedQrTag(existing.notes, oldQr);

    const { data: updated, error: updateErr } = await supabase
      .from('commander_members')
      .update({
        qr_code: newQr,
        notes: updatedNotes,
        updated_at: nowIso,
        last_edited_at: nowIso,
        last_edited_by: staff.display_name || staff.email || 'Staff',
        last_edited_by_staff_id: staff.id || null,
      })
      .eq('id', existing.id)
      .eq('venue_id', existing.venue_id)
      .select('*')
      .maybeSingle();

    if (updateErr) throw updateErr;
    if (!updated) {
      return res.status(409).json({ success: false, error: 'Member Record Could Not Be Updated' });
    }

    const fullName = `${updated.first_name || ''} ${updated.last_name || ''}`.trim() || 'Member';
    try {
      const { error: activityErr } = await supabase.from('commander_activity_log').insert({
        venue_id: existing.venue_id,
        event_type: 'qr_card_revoked',
        message: `Replaced Lost Card For ${fullName}`,
        detail: reason,
        actor_id: staff.id || null,
        actor_name: staff.display_name || staff.email || 'Staff',
        member_id: updated.id,
        metadata: {
          revoked_qr: oldQr,
          new_qr: newQr,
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
    const effectivePhotoUrl = resolveEffectiveMemberPhoto(linkedAvatarUrl, updated.photo_url || null);

    return res.status(200).json({
      success: true,
      data: {
        member: {
          ...memberRowFor(staff, updated),
          effective_photo_url: effectivePhotoUrl,
        },
        revoked_qr: oldQr,
        new_qr: newQr,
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
