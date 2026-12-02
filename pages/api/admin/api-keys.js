/**
 * Admin API Keys API
 * GET  /api/commander/admin/api-keys?venue_id=...
 * POST /api/commander/admin/api-keys
 *
 * Wave 5E hardening:
 *  - Strict tenant scoping (venue_id must belong to caller's authorized venues
 *    unless caller is a Platform Super-Admin).
 *  - Supports scoped permissions, rate_limit, and expires_at on key creation.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager, getUser } from '../../../src/lib/commander/auth';
import crypto from 'crypto';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_PERMISSIONS = new Set([
  'waitlist:read',
  'waitlist:write',
  'games:read',
  'games:write',
  'tournaments:read',
  'tournaments:write',
  'members:read',
  'displays:read',
  'reports:read',
]);

function hashApiKey(apiKey) {
  return crypto.createHash('sha256').update(apiKey).digest('hex');
}

function parseAllowlist(raw) {
  return new Set(
    String(raw || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

async function isAuthorizedForVenue(supabase, req, res, staff, venueId) {
  const user = await getUser(req, res).catch(() => null);
  const emailAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_EMAILS || process.env.PLATFORM_ADMIN_EMAILS
  );
  const idAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_IDS || process.env.PLATFORM_ADMIN_IDS
  );
  const userId = user?.id || staff.user_id || staff.linked_user_id || null;
  const appMeta = user?.app_metadata || {};

  if (
    staff.role === 'admin' ||
    (user?.email && emailAllowlist.has(user.email.toLowerCase())) ||
    (userId && idAllowlist.has(String(userId).toLowerCase())) ||
    appMeta.role === 'super_admin' ||
    appMeta.is_platform_admin === true ||
    appMeta.platform_admin === true
  ) {
    return true;
  }

  if (String(staff.venue_id) === String(venueId)) return true;

  if (userId) {
    const [{ data: staffRow }, { data: subRow }] = await Promise.all([
      supabase
        .from('commander_staff')
        .select('id')
        .eq('venue_id', venueId)
        .or(`user_id.eq.${userId},linked_user_id.eq.${userId}`)
        .in('role', ['owner', 'manager', 'admin'])
        .eq('is_active', true)
        .limit(1)
        .maybeSingle(),
      supabase
        .from('commander_subscriptions')
        .select('id')
        .eq('venue_id', venueId)
        .eq('owner_id', userId)
        .in('status', ['active', 'trialing'])
        .limit(1)
        .maybeSingle(),
    ]);
    if (staffRow || subRow) return true;
  }

  return false;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const staff = await guardManager(req, res);
    if (!staff) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const { venue_id } = req.query;
      if (!venue_id) {
        return res.status(400).json({ success: false, error: 'Venue ID Required' });
      }
      const allowed = await isAuthorizedForVenue(supabase, req, res, staff, venue_id);
      if (!allowed) {
        return res.status(403).json({ success: false, error: 'Not Authorized For This Venue' });
      }

      const { data, error } = await supabase
        .from('commander_api_keys')
        .select('id, venue_id, name, key_prefix, permissions, rate_limit, is_active, last_used_at, use_count, created_at, expires_at')
        .eq('venue_id', venue_id)
        .eq('is_active', true)
        .order('created_at', { ascending: false });
      if (error) {
        return res.status(500).json({ success: false, error: 'Failed To Load API Keys' });
      }
      return res.status(200).json({ success: true, data: { keys: data || [] } });
    }

    if (req.method === 'POST') {
      const { venue_id: vid, name, permissions, rate_limit, expires_at } = req.body || {};
      if (!vid) {
        return res.status(400).json({ success: false, error: 'Venue ID Required' });
      }
      const allowed = await isAuthorizedForVenue(supabase, req, res, staff, vid);
      if (!allowed) {
        return res.status(403).json({ success: false, error: 'Not Authorized For This Venue' });
      }

      const safePermissions = Array.isArray(permissions)
        ? permissions.filter((p) => typeof p === 'string' && VALID_PERMISSIONS.has(p))
        : [];
      const safeRateLimit =
        rate_limit !== undefined && rate_limit !== null && rate_limit !== ''
          ? Math.max(10, Math.min(10000, Math.round(Number(rate_limit) || 60)))
          : 60;
      let safeExpiresAt = null;
      if (expires_at) {
        const parsed = new Date(expires_at);
        if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
          return res.status(400).json({ success: false, error: 'Expiry Date Must Be In The Future' });
        }
        safeExpiresAt = parsed.toISOString();
      }

      const apiKey = `cmd_live_${crypto.randomBytes(32).toString('hex')}`;
      const insertRow = {
        venue_id: vid,
        name: String(name || 'API Key').trim().slice(0, 80) || 'API Key',
        key_hash: hashApiKey(apiKey),
        key_prefix: apiKey.slice(0, 12),
        permissions: safePermissions,
        rate_limit: safeRateLimit,
        expires_at: safeExpiresAt,
        is_active: true,
      };

      const { data, error } = await supabase
        .from('commander_api_keys')
        .insert(insertRow)
        .select('id, venue_id, name, key_prefix, permissions, rate_limit, is_active, created_at, expires_at')
        .maybeSingle();

      if (error || !data) {
        return res.status(500).json({ success: false, error: 'Failed To Create API Key' });
      }

      return res.status(200).json({
        success: true,
        data: {
          key: data,
          api_key: apiKey,
          notice: 'Save This Key Now. It Is Shown Only Once And Cannot Be Retrieved Again.',
        },
      });
    }

    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
