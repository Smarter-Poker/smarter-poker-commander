/**
 * POST /api/admin/pin-setup
 *
 * One-time PIN setup for a commander admin. Calls the
 * set_commander_admin_pin RPC which upserts the salted+hashed PIN
 * into commander_admin_pins keyed by auth.uid().
 *
 * Security hardening (Wave 5E):
 *  - IP rate limited via LIMITS.auth
 *  - Only verified Platform Super-Admins or active Venue Owners may enroll
 *    an Admin PIN (regular venue managers/floor/brush/dealers are blocked with 403).
 *
 * Body: { pin: string }
 * Returns: 200 on success, 401/403/400 on auth/validation errors
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';

export const runtime = 'nodejs';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseAllowlist(raw) {
  return new Set(
    String(raw || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

function isPlatformSuperAdminFromUser(user) {
  if (!user) return false;
  const emailAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_EMAILS || process.env.PLATFORM_ADMIN_EMAILS
  );
  const idAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_IDS || process.env.PLATFORM_ADMIN_IDS
  );
  if (user.email && emailAllowlist.has(user.email.toLowerCase())) return true;
  if (user.id && idAllowlist.has(String(user.id).toLowerCase())) return true;
  const appMeta = user.app_metadata || {};
  if (
    appMeta.role === 'super_admin' ||
    appMeta.is_platform_admin === true ||
    appMeta.platform_admin === true
  ) {
    return true;
  }
  return false;
}

async function resolveAdminEligibility(supabase, user) {
  if (isPlatformSuperAdminFromUser(user)) {
    return { eligible: true, isPlatformAdmin: true };
  }

  // Platform admin role explicitly granted in commander_staff
  const { data: adminStaff } = await supabase
    .from('commander_staff')
    .select('id, role')
    .or(`user_id.eq.${user.id},linked_user_id.eq.${user.id}`)
    .eq('role', 'admin')
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();

  if (adminStaff) {
    return { eligible: true, isPlatformAdmin: true };
  }

  // Active venue owner (either via commander_staff owner row or active subscription owner_id).
  // Regular venue managers are NOT allowed to enroll an Admin PIN.
  const { data: ownerStaff } = await supabase
    .from('commander_staff')
    .select('id, role')
    .or(`user_id.eq.${user.id},linked_user_id.eq.${user.id}`)
    .eq('role', 'owner')
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();

  if (ownerStaff) {
    return { eligible: true, isPlatformAdmin: false };
  }

  const { data: sub } = await supabase
    .from('commander_subscriptions')
    .select('id')
    .eq('owner_id', user.id)
    .in('status', ['active', 'trialing'])
    .limit(1)
    .maybeSingle();

  if (sub) {
    return { eligible: true, isPlatformAdmin: false };
  }

  return { eligible: false, isPlatformAdmin: false };
}

async function sha256Hex(input) {
  const enc = new TextEncoder();
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(input)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  if (!applyRateLimit(req, res, LIMITS.auth)) return;

  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authorization Required' });
  }
  const token = authHeader.slice(7).trim();

  const supabase = getSupabase();
  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  const user = authData?.user;
  if (authError || !user) {
    return res.status(401).json({ error: 'Invalid Token' });
  }

  const { pin } = req.body || {};
  if (typeof pin !== 'string' || pin.length < 4 || pin.length > 12) {
    return res.status(400).json({ error: 'PIN Must Be 4-12 Characters' });
  }

  const { eligible, isPlatformAdmin } = await resolveAdminEligibility(supabase, user);
  if (!eligible) {
    return res.status(403).json({ error: 'Owner Or Platform Admin Role Required' });
  }

  const pinHash = await sha256Hex(`${user.id}:${pin}`);

  const { error: rpcErr } = await supabase
    .rpc('set_commander_admin_pin', { p_user_id: user.id, p_pin_hash: pinHash });

  if (rpcErr) {
    console.warn('[pin-setup] RPC error:', rpcErr.message);
    return res.status(500).json({ error: 'PIN Setup Failed' });
  }

  return res.status(200).json({ ok: true, is_platform_admin: isPlatformAdmin });
}
