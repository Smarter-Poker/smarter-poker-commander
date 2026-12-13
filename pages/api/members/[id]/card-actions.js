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
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { hasRole, MANAGER_ROLES } from '../../../../src/lib/commander/roleGuard';
import { memberRowFor } from '../../../../src/lib/commander/memberPrivacy';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { logAudit } from '../../../../src/lib/commander/audit';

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
  const suffix = crypto.randomBytes(4).toString('hex').toUpperCase();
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

    const memberId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
    if (!memberId) {
      return res.status(400).json({ success: false, error: 'Member ID Is Required' });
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

    if (fetchErr || !member) {
      return res.status(404).json({ success: false, error: 'Member Not Found' });
    }

    if (denyCrossVenue(res, staff, member, 'Member')) return;

    const nowIso = new Date().toISOString();

    if (action === 'record_print') {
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
            venue_id: member.venue_id,
            staff_id: staff.id || null,
            actor_name: staff.display_name || staff.name || staff.role || 'Staff',
            action: 'member_card_printed',
            action_category: 'member',
            target_type: 'member',
            target_id: member.id,
            target_name: `${member.first_name || ''} ${member.last_name || ''}`.trim() || member.member_number || 'Member',
            changes: { copies: safeCopies, theme: String(theme || '').slice(0, 20), format: String(format || '').slice(0, 20), method: String(method || '').slice(0, 32) },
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
        venue_id: member.venue_id,
        staff_id: staff.id || null,
        actor_name: staff.display_name || staff.name || staff.role || 'Staff',
        action: 'member_card_printed',
        action_category: 'member',
        target_type: 'member',
        target_id: member.id,
        target_name: `${member.first_name || ''} ${member.last_name || ''}`.trim() || member.member_number || 'Member',
        changes: {
          copies: safeCopies,
          card_print_count: nextCount,
          card_version: Number(updated?.card_version) || 1,
          theme: String(theme || '').slice(0, 20),
          format: String(format || '').slice(0, 20),
          method: String(method || '').slice(0, 32),
        },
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

    // action === 'rotate_qr' (Manager / Owner only)
    if (!hasRole(staff, MANAGER_ROLES)) {
      return res.status(403).json({
        success: false,
        code: 'MANAGER_REQUIRED',
        error: 'Manager Or Owner Permission Is Required To Replace A Lost Card',
      });
    }

    const oldQr = String(member.qr_code || '').trim();
    const existingPrev = Array.isArray(member.previous_qr_codes) ? member.previous_qr_codes : [];
    const nextPrev = oldQr && !existingPrev.includes(oldQr)
      ? [...existingPrev, oldQr].slice(-25)
      : existingPrev;

    let newQr = generateVenueScopedQrCode(member.venue_id);
    if (newQr === oldQr || nextPrev.includes(newQr)) {
      newQr = generateVenueScopedQrCode(member.venue_id);
    }

    const nextVersion = Math.max(1, Number(member.card_version) || 1) + 1;
    const cleanReason = String(reason || 'Lost or damaged physical card').trim().slice(0, 200);

    let { data: rotated, error: rotErr } = await sb
      .from('commander_members')
      .update({
        qr_code: newQr,
        previous_qr_codes: nextPrev,
        card_version: nextVersion,
        updated_at: nowIso,
      })
      .eq('id', member.id)
      .eq('venue_id', member.venue_id)
      .select('*')
      .maybeSingle();

    if (rotErr && String(rotErr.code || '') === '42703') {
      const retry = await sb
        .from('commander_members')
        .update({ qr_code: newQr, updated_at: nowIso })
        .eq('id', member.id)
        .eq('venue_id', member.venue_id)
        .select('*')
        .maybeSingle();
      rotated = retry.data;
      rotErr = retry.error;
    }

    if (rotErr) {
      noteWrite({ error: rotErr }, 'members/card-actions:rotate_qr');
      return res.status(500).json({ success: false, error: 'Failed To Rotate Member QR Code' });
    }
    noteWrite({ data: rotated, error: null }, 'members/card-actions:rotate_qr');

    await logAudit({
      venue_id: member.venue_id,
      staff_id: staff.id || null,
      actor_name: staff.display_name || staff.name || staff.role || 'Manager',
      action: 'member_card_rotated',
      action_category: 'member',
      target_type: 'member',
      target_id: member.id,
      target_name: `${member.first_name || ''} ${member.last_name || ''}`.trim() || member.member_number || 'Member',
      changes: {
        previous_qr_code: oldQr || null,
        new_qr_code: newQr,
        card_version: nextVersion,
        reason: cleanReason,
      },
    }).catch(() => {});

    return res.status(200).json({
      success: true,
      data: {
        member: memberRowFor(staff, rotated),
        rotated_from: oldQr || null,
        new_qr_code: newQr,
        card_version: nextVersion,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[pages/api/members/[id]/card-actions.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
