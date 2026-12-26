/**
 * Commander Member Card Lifecycle Actions API
 * POST /api/commander/members/[id]/card-actions
 *
 * Supported actions:
 *   - `record_print`: Any authenticated venue staff. Records `card_printed_at`,
 *     increments `card_print_count` by `copies` (1..5), and logs an audit entry.
 *   - `rotate_qr`: Manager / Owner only. Retires the member's current `qr_code`
 *     into `previous_qr_codes`, issues a fresh cryptographically random
 *     venue-scoped `CMD-<venueId>-<8-HEX>` QR code, increments `card_version`,
 *     and writes an immutable audit log entry so the lost physical card returns
 *     409 CARD_REPLACED if scanned anywhere in the club.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import * as commanderAuth from '../../../../src/lib/commander/auth';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { CASHIER_VIEW_ROLES, denyUnlessRole, hasRole, MANAGER_ROLES } from '../../../../src/lib/commander/roleGuard';
import { memberRowFor } from '../../../../src/lib/commander/memberPrivacy';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { logAudit } from '../../../../src/lib/commander/audit';
import { normalizeAuditCategory } from '../../../../src/lib/commander/auditCategory';
import { UUID_RE, checkMemberScanEligibility } from '../../../../src/lib/commander/memberQrLookup';

const MAX_REVOKED_TAGS = 12;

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

function safeAuditStaffId(staff) {
  const raw = String(staff?.id || '').trim();
  return UUID_RE.test(raw) ? raw : null;
}

function safeAuditUserId(staff) {
  const raw = String(staff?.user_id || '').trim();
  return UUID_RE.test(raw) ? raw : null;
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/card-actions');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function generateVenueScopedQrCode(venueId) {
  const cleanVenue = String(venueId ?? '').replace(/[^A-Za-z0-9]/g, '') || '0';
  const suffix = crypto.randomBytes(8).toString('hex').toUpperCase();
  return `CMD-${cleanVenue}-${suffix}`;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const rawId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
    const memberId = typeof rawId === 'string' ? rawId.trim() : '';
    if (!memberId || !UUID_RE.test(memberId)) {
      return res.status(400).json({ success: false, error: 'Valid Member ID Is Required' });
    }

    const { action, copies = 1, reason = '', theme = '', format = '80mm', method = '' } = req.body || {};
    if (action !== 'record_print' && action !== 'rotate_qr') {
      return res.status(400).json({ success: false, error: 'Unsupported Card Action' });
    }

    const sb = getSupabase();
    const { data: member, error: fetchErr } = await sb
      .from('commander_members')
      .select('*')
      .eq('id', memberId)
      .maybeSingle();

    if (fetchErr) {
      return res.status(500).json({ success: false, error: 'Failed To Load Member Record' });
    }
    if (!member) {
      return res.status(404).json({ success: false, error: 'Member Not Found' });
    }

    if (denyCrossVenue(res, staff, member, 'Member')) return;

    const nowIso = new Date().toISOString();

    if (action === 'record_print') {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Printing Member Cards')) return;
      const safeCopies = Math.max(1, Math.min(5, Math.round(Number(copies) || 1)));
      const nextCount = (Number(member.card_print_count) || 0) + safeCopies;

      const { data: updated, error: updErr } = await sb
        .from('commander_members')
        .update({
          card_printed_at: nowIso,
          card_print_count: nextCount,
          updated_at: nowIso,
        })
        .eq('id', member.id)
        .eq('venue_id', member.venue_id)
        .select('*')
        .maybeSingle();

      if (updErr) {
        // Zero-downtime pre-migration fallback if columns install after nightly freeze
        if (String(updErr.code || '') === '42703') {
          await logAudit({
            venueId: member.venue_id,
            staffId: safeAuditStaffId(staff),
            userId: safeAuditUserId(staff),
            actorType: 'staff',
            action: 'member_card_printed',
            actionCategory: normalizeAuditCategory('member'),
            targetType: 'member',
            targetId: member.id,
            targetName: `${member.first_name || ''} ${member.last_name || ''}`.trim() || member.member_number || 'Member',
            changes: { copies: safeCopies, theme: String(theme || '').slice(0, 20), format: String(format || '').slice(0, 20), method: String(method || '').slice(0, 32) },
            metadata: { category_detail: 'member', actor_name: staff.display_name || staff.name || staff.role || 'Staff' },
            req,
          }).catch(() => {});
          return res.status(200).json({
            success: true,
            data: {
              member: memberRowFor(staff, { ...member, card_printed_at: nowIso, card_print_count: nextCount }),
              card_printed_at: nowIso,
              card_print_count: nextCount,
              card_version: Number(member.card_version) || 1,
            },
          });
        }
        noteWrite({ error: updErr }, 'members/card-actions:record_print');
        return res.status(500).json({ success: false, error: 'Failed To Record Card Print' });
      }
      noteWrite({ data: updated, error: null }, 'members/card-actions:record_print');

      await logAudit({
        venueId: member.venue_id,
        staffId: safeAuditStaffId(staff),
        userId: safeAuditUserId(staff),
        actorType: 'staff',
        action: 'member_card_printed',
        actionCategory: normalizeAuditCategory('member'),
        targetType: 'member',
        targetId: member.id,
        targetName: `${member.first_name || ''} ${member.last_name || ''}`.trim() || member.member_number || 'Member',
        changes: {
          copies: safeCopies,
          card_print_count: nextCount,
          card_version: Number(updated?.card_version) || 1,
          theme: String(theme || '').slice(0, 20),
          format: String(format || '').slice(0, 20),
          method: String(method || '').slice(0, 32),
        },
        metadata: { category_detail: 'member', actor_name: staff.display_name || staff.name || staff.role || 'Staff' },
        req,
      }).catch(() => {});

      return res.status(200).json({
        success: true,
        data: {
          member: memberRowFor(staff, updated),
          card_printed_at: updated.card_printed_at,
          card_print_count: updated.card_print_count,
          card_version: updated.card_version,
        },
      });
    }

    // action === 'rotate_qr' (Manager / Owner only, supporting signed x-staff-override / override_staff_session)
    const actor = await resolveVerifiedActor(req, staff);
    if (actor.error) {
      return res.status(actor.error.status).json({ success: false, error: actor.error.message });
    }
    const actorStaff = actor.staff;

    if (!hasRole(actorStaff, MANAGER_ROLES)) {
      return res.status(403).json({
        success: false,
        code: 'MANAGER_REQUIRED',
        error: 'Manager Or Owner Permission Is Required To Replace A Lost Card',
      });
    }

    if (
      String(member.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:') ||
      (String(member.first_name || '') === 'REDACTED' && String(member.last_name || '') === 'ERASURE')
    ) {
      return res.status(409).json({
        success: false,
        code: 'ALREADY_ERASED',
        error: 'Cannot Rotate Card For An Erased Member Record',
      });
    }
    const elig = await checkMemberScanEligibility(sb, { member, venueId: member.venue_id });
    if (!elig.ok && (elig.status === 503 || elig.code === 'MEMBER_BANNED' || elig.code === 'SELF_EXCLUDED')) {
      return res.status(elig.status).json({
        success: false,
        code: elig.code,
        error: elig.status === 503 ? elig.error : `Cannot Issue Replacement Card: ${elig.error}`,
      });
    }

    const oldQr = String(member.qr_code || '').trim();
    const nextPrev = appendPreviousQrCode(member.previous_qr_codes, oldQr);

    let newQr = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = generateVenueScopedQrCode(member.venue_id);
      if (candidate.toUpperCase() === oldQr.toUpperCase() || nextPrev.includes(candidate.toUpperCase())) continue;
      const { data: dupe, error: dupeErr } = await sb
        .from('commander_members')
        .select('id')
        .eq('venue_id', member.venue_id)
        .ilike('qr_code', candidate)
        .maybeSingle();
      if (dupeErr) {
        return res.status(500).json({ success: false, error: 'Failed To Verify Unique QR Code' });
      }
      if (!dupe) {
        newQr = candidate;
        break;
      }
    }
    if (!newQr) {
      return res.status(500).json({ success: false, error: 'Could Not Allocate Unique Replacement QR Code' });
    }

    const nextVersion = Math.max(1, Number(member.card_version) || 1) + 1;
    const cleanReason = String(reason || 'Lost or damaged physical card').trim().slice(0, 200);
    const updatedNotes = appendRevokedQrTag(member.notes, oldQr || null);

    const runRotateUpdate = async (fields) => {
      let query = sb
        .from('commander_members')
        .update(fields)
        .eq('id', member.id)
        .eq('venue_id', member.venue_id);
      query = oldQr ? query.eq('qr_code', oldQr) : query.is('qr_code', null);
      return query.select('*').maybeSingle();
    };

    let { data: rotated, error: rotErr } = await runRotateUpdate({
      qr_code: newQr,
      previous_qr_codes: nextPrev,
      card_version: nextVersion,
      notes: updatedNotes,
      updated_at: nowIso,
    });

    if (rotErr && String(rotErr.code || '') === '42703') {
      const retry = await runRotateUpdate({
        qr_code: newQr,
        notes: updatedNotes,
        updated_at: nowIso,
      });
      rotated = retry.data;
      rotErr = retry.error;
    }

    if (rotErr) {
      noteWrite({ error: rotErr }, 'members/card-actions:rotate_qr');
      return res.status(500).json({ success: false, error: 'Failed To Rotate Member QR Code' });
    }
    if (!rotated) {
      return res.status(409).json({
        success: false,
        code: 'CONCURRENT_ROTATION',
        error: 'Card Was Already Rotated By Another Terminal. Please Reload And Verify.',
      });
    }
    noteWrite({ data: rotated, error: null }, 'members/card-actions:rotate_qr');

    await logAudit({
      venueId: member.venue_id,
      staffId: safeAuditStaffId(actorStaff),
      userId: safeAuditUserId(actorStaff),
      actorType: 'staff',
      action: 'member_card_rotated',
      actionCategory: normalizeAuditCategory('member'),
      targetType: 'member',
      targetId: member.id,
      targetName: `${member.first_name || ''} ${member.last_name || ''}`.trim() || member.member_number || 'Member',
      changes: {
        previous_qr_code: oldQr || null,
        new_qr_code: newQr,
        card_version: nextVersion,
        reason: cleanReason,
      },
      metadata: { category_detail: 'member', actor_name: staff.display_name || staff.name || staff.role || 'Manager' },
      req,
    }).catch(() => {});

    return res.status(200).json({
      success: true,
      data: {
        member: memberRowFor(staff, rotated),
        rotated_from: oldQr || null,
        revoked_qr: oldQr || null,
        new_qr_code: newQr,
        new_qr: newQr,
        card_version: nextVersion,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[pages/api/members/[id]/card-actions.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
