/**
 * Platform Admin Leads API
 * GET   /api/commander/admin/leads - List platform sales/onboarding leads + global unfiltered stats
 * PATCH /api/commander/admin/leads - Update lead status / notes
 *
 * Wave 5E security hardening:
 *  - Strictly restricted to verified Platform Super-Admins (regular venue
 *    owners/managers receive 403 Platform Admin Access Required).
 *  - Computes unfiltered global status counts before applying ?status= filter.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager, getUser } from '../../../src/lib/commander/auth';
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

const ALLOWED_STATUSES = new Set([
  'new',
  'contacted',
  'demo_scheduled',
  'demo_completed',
  'negotiating',
  'signed',
  'setup',
  'live',
  'declined',
  'lost',
]);

function parseAllowlist(raw) {
  return new Set(
    String(raw || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

async function isPlatformSuperAdmin(supabase, req, res, staff) {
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

  if (userId) {
    const { data: adminRow } = await supabase
      .from('commander_staff')
      .select('id')
      .or(`user_id.eq.${userId},linked_user_id.eq.${userId}`)
      .eq('role', 'admin')
      .eq('is_active', true)
      .limit(1)
      .maybeSingle();
    if (adminRow) return true;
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
    const isSuperAdmin = await isPlatformSuperAdmin(supabase, req, res, staff);
    if (!isSuperAdmin) {
      return res.status(403).json({ success: false, error: 'Platform Admin Access Required' });
    }

    if (req.method === 'GET') {
      const { status } = req.query;

      const [onboardingRes, landingRes] = await Promise.all([
        supabase.from('commander_onboarding_leads').select('*').order('created_at', { ascending: false }),
        supabase.from('commander_leads').select('*').order('created_at', { ascending: false }),
      ]);

      if (onboardingRes.error && landingRes.error) {
        return res.status(500).json({ success: false, error: 'Failed To Load Leads' });
      }
      if (onboardingRes.error) console.warn('[Admin Leads] onboarding query error:', onboardingRes.error.message);
      if (landingRes.error) console.warn('[Admin Leads] landing query error:', landingRes.error.message);

      const allLeads = [
        ...(onboardingRes.data || []).map((l) => ({ ...l, source: 'onboarding' })),
        ...(landingRes.data || []).map((l) => ({ ...l, original_source: l.source, source: 'landing' })),
      ].sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));

      // Compute unfiltered global KPI/tab counts BEFORE applying status filter
      const stats = {};
      for (const lead of allLeads) {
        const s = lead.status || 'new';
        stats[s] = (stats[s] || 0) + 1;
      }

      const filteredLeads =
        status && status !== 'all'
          ? allLeads.filter((l) => (l.status || 'new') === status)
          : allLeads;

      return res.status(200).json({
        success: true,
        data: {
          leads: filteredLeads,
          stats,
          total: allLeads.length,
        },
      });
    }

    if (req.method === 'PATCH') {
      const { id, status, notes, source } = req.body || {};
      if (!id) {
        return res.status(400).json({ success: false, error: 'Lead ID Required' });
      }
      if (status && !ALLOWED_STATUSES.has(status)) {
        return res.status(400).json({ success: false, error: 'Invalid Lead Status' });
      }

      const table = source === 'landing' ? 'commander_leads' : 'commander_onboarding_leads';
      const updates = {};
      if (status) updates.status = status;
      if (notes !== undefined) updates.notes = String(notes ?? '').slice(0, 4000);
      if (Object.keys(updates).length === 0) {
        return res.status(400).json({ success: false, error: 'No Updates Provided' });
      }

      const { data, error } = await supabase
        .from(table)
        .update(updates)
        .eq('id', id)
        .select()
        .maybeSingle();

      if (error || !data) {
        return res.status(404).json({ success: false, error: 'Lead Not Found' });
      }
      return res.status(200).json({
        success: true,
        data: { lead: { ...data, source: source === 'landing' ? 'landing' : 'onboarding' } },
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
