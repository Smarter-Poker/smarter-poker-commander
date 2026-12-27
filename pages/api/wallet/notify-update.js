/**
 * Staff Wallet Live Update Dispatcher API (Phase 3 - Item #2)
 * POST /api/commander/wallet/notify-update
 *
 * Marks a member's registered Apple Wallet (`commander_wallet_pass_registrations`)
 * and Google Wallet passes updated and dispatches configured APNs / Google Wallet
 * patch webhooks (or records `last_pushed_at` for queued PassKit poll sync).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { dispatchWalletPassLiveNotifications } from '../../../src/lib/commander/walletLivePush';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WALLET_NOTIFY_ROLES = Object.freeze([...new Set([...CASHIER_ROLES, 'floor', 'brush'])]);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('wallet/notify-update');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, WALLET_NOTIFY_ROLES, 'Wallet Live Pass Push')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const memberId = String(body.member_id || '').trim();
    if (!UUID_RE.test(memberId)) {
      return res.status(400).json({ success: false, error: 'Valid Member UUID Is Required' });
    }

    const supabase = getSupabase();
    const { data: member, error: memErr } = await supabase
      .from('commander_members')
      .select('id, venue_id, first_name, last_name, member_number, membership_tier, membership_status, comp_balance, time_balance_minutes, card_version')
      .eq('venue_id', venueId)
      .eq('id', memberId)
      .maybeSingle();

    if (memErr) {
      return res.status(500).json({ success: false, error: 'Could Not Load Member Record' });
    }
    if (!member) {
      return res.status(404).json({ success: false, error: 'Member Not Found At Venue' });
    }

    const { data: registrations, error: regErr } = await supabase
      .from('commander_wallet_pass_registrations')
      .select('id, venue_id, member_id, platform, device_library_identifier, pass_type_identifier, serial_number, push_token, last_pushed_at, updated_at')
      .eq('venue_id', venueId)
      .eq('member_id', memberId)
      .limit(50);

    if (regErr) {
      return res.status(500).json({ success: false, error: 'Could Not Query Registered Wallet Devices' });
    }

    const nowIso = new Date().toISOString();

    // Bump member updated_at so PassKit `passesUpdatedSince` and `Last-Modified` advance monotonically
    const { error: touchMemErr } = await supabase
      .from('commander_members')
      .update({ updated_at: nowIso })
      .eq('venue_id', venueId)
      .eq('id', memberId);
    if (touchMemErr) {
      console.warn('[wallet/notify-update] member timestamp touch warning:', touchMemErr.message || touchMemErr);
    }

    const regRows = registrations || [];
    if (regRows.length > 0) {
      const { error: touchRegErr } = await supabase
        .from('commander_wallet_pass_registrations')
        .update({
          last_pushed_at: nowIso,
          updated_at: nowIso,
        })
        .eq('venue_id', venueId)
        .eq('member_id', memberId);

      if (touchRegErr) {
        return res.status(500).json({ success: false, error: 'Could Not Record Wallet Push Timestamp' });
      }
    }

    const pushReason = typeof body.reason === 'string' && body.reason.trim()
      ? body.reason.trim().slice(0, 80)
      : 'manual_staff_push';

    const dispatchSummary = await dispatchWalletPassLiveNotifications({
      registrations: regRows,
      member,
      venueId,
      reason: pushReason,
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        member_id: memberId,
        pushed_at: nowIso,
        ...dispatchSummary,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
