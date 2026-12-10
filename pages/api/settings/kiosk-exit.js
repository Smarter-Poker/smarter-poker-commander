/**
 * Kiosk Exit PIN check - POST /api/commander/settings/kiosk-exit  { pin }
 *
 * A kiosk locked with ?lock=1 used to unlock with ?lock=0 and no PIN, so the
 * Kiosk Exit PIN in Settings protected nothing (wave-2 QA D-8). The kiosk now
 * asks this route before it unlocks. The PIN is compared on the server and is
 * never returned. Any staff session of the room may ask (the kiosk runs on a
 * floor or desk session); wrong PINs count against that session's durable
 * PIN budget (2026-12-10).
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
import { openPinGate } from '../../../src/lib/commander/pinGuessBudget';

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
    // 2026-12-10 route audit: the only limit here was per server instance, so
    // the person standing at a locked kiosk (it runs on a staff session) could
    // walk every four-digit exit PIN. Wrong PINs now draw on the same durable
    // budget as the staff PIN prompts of this session (pinGuessBudget.js), and
    // a budget that cannot be read or counted refuses.
    const pin = String(req.body?.pin || '').trim();
    // The kiosk first asks with no PIN to learn whether one is set. That is
    // not a guess and is never counted.
    if (!pin) {
      return res.status(401).json({ success: false, error: 'Incorrect Kiosk Exit PIN' });
    }
    const refuse = (r) => {
      if (r.retryAfter) res.setHeader('Retry-After', r.retryAfter);
      return res.status(r.status).json({ success: false, error: r.message, code: r.code });
    };
    const pinGate = await openPinGate(getSupabase(), { staff, venueId: staff.venue_id, tag: 'settings/kiosk-exit' });
    if (pinGate.refusal) return refuse(pinGate.refusal);
    if (!kioskPinMatches(stored, pin)) {
      const down = await pinGate.fail();
      if (down) return refuse(down);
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
