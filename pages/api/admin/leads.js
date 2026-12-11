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
import { resolveAdminScope, isPlatformSuperAdmin } from '../../../src/lib/commander/adminAuth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('admin/leads');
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

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const supabase = getSupabase();
    const scope = await resolveAdminScope(req, res, supabase);
    if (!scope.ok) {
      return res.status(scope.status || 401).json({ success: false, error: scope.error });
    }
    if (!scope.isSuperAdmin && !isPlatformSuperAdmin(scope.user, scope.staff)) {
      return res.status(403).json({ success: false, error: 'Platform Admin Access Required' });
    }

    if (req.method === 'GET') {
      const { status } = req.query;

      const [onboardingRes, landingRes] = await Promise.all([
        supabase.from('commander_onboarding_leads').select('*').order('created_at', { ascending: false }),
        supabase.from('commander_leads').select('*').order('created_at', { ascending: false }),
      ]);

      const partial = Boolean(onboardingRes.error || landingRes.error);
      if (partial) {
        console.warn('[Admin Leads] Incomplete lead sources:', onboardingRes.error?.message, landingRes.error?.message);
      }
      if (onboardingRes.error && landingRes.error) {
        return res.status(500).json({ success: false, error: 'Failed To Load Leads' });
      }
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
          partial,
          stats: partial ? null : stats,
          total: partial ? null : allLeads.length,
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
