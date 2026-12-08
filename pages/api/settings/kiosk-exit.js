/**
 * Kiosk Exit PIN check - POST /api/commander/settings/kiosk-exit  { pin }
 *
 * A kiosk locked with ?lock=1 used to unlock with ?lock=0 and no PIN, so the
 * Kiosk Exit PIN in Settings protected nothing (wave-2 QA D-8). The kiosk now
 * asks this route before it unlocks. The PIN is compared on the server and is
 * never returned. Any staff session of the room may ask (the kiosk runs on a
 * floor or desk session); attempts are rate limited.
 *
 * Answers { success: true, data: { unlocked: true, required: bool } } or 401.
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('settings/kiosk-exit');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** Constant-time PIN comparison (pure, for tests). */
export function kioskPinMatches(stored, given) {
  const a = Buffer.from(String(stored || ''));
  const b = Buffer.from(String(given || ''));
  if (!a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.auth)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const { data: row, error } = await getSupabase()
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', staff.venue_id)
      .maybeSingle();
    if (error) {
      return res.status(500).json({ success: false, error: 'Failed To Load Kiosk Settings' });
    }
    const stored = row?.desk_customization?.tc_config?.kiosk_exit_pin || '';
    if (!stored) {
      return res.status(200).json({ success: true, data: { unlocked: true, required: false } });
    }
    const pin = String(req.body?.pin || '').trim();
    if (!kioskPinMatches(stored, pin)) {
      return res.status(401).json({ success: false, error: 'Incorrect Kiosk Exit PIN' });
    }
    await recordStaffAction({
      staff, req, category: 'kiosk', action: 'unlock',
      targetType: 'commander_venue_settings', targetId: staff.venue_id, targetName: 'Kiosk',
      message: 'Kiosk Unlocked With Exit PIN',
    });
    return res.status(200).json({ success: true, data: { unlocked: true, required: true } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[kiosk-exit] report failed'); }
    console.warn('[kiosk-exit]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
