/**
 * Commander Leads API
 * POST /api/commander/leads - Capture lead from landing page
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { checkMemoryRateLimit } from '../../src/lib/commander/rateLimit';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { fieldsError } from '../../src/lib/commander/inputBounds';

// 2026-12-10 (security leftovers): the only limit was in memory (5 a minute
// per address, per server instance) and source / referrer / plan were stored
// at any size. The network limit is now durable (fn_rate_limit_hit, the
// limiter onboarding/request uses) and fails closed.
export const LEADS_NETWORK_LIMIT = Object.freeze({ endpoint: 'leads:network', max: 20, windowMinutes: 60, lockoutMinutes: 60 });
const LEAD_FIELD_RULES = Object.freeze({
  email: { type: 'text', max: 254, required: true, label: 'Email' },
  source: { type: 'text', max: 64 },
  referrer: { type: 'text', max: 500 },
  plan: { type: 'text', max: 40 },
});

/** { ok: true } | { ok: false, retry } | { unavailable: true } */
async function durableLeadLimit(ip) {
  try {
    const { data, error } = await getSupabase().rpc('fn_rate_limit_hit', {
      p_identifier: `network:${ip}`,
      p_endpoint: LEADS_NETWORK_LIMIT.endpoint,
      p_max_requests: LEADS_NETWORK_LIMIT.max,
      p_window_minutes: LEADS_NETWORK_LIMIT.windowMinutes,
      p_lockout_minutes: LEADS_NETWORK_LIMIT.lockoutMinutes,
    });
    if (error || !data || typeof data.allowed !== 'boolean') return { unavailable: true };
    if (data.allowed === false) return { ok: false, retry: Number(data.retry_after) || LEADS_NETWORK_LIMIT.lockoutMinutes * 60 };
    return { ok: true };
  } catch {
    return { unavailable: true };
  }
}
// Note: No auth guard - public lead capture form protected by IP rate limiting.

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leads');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: PUBLIC - marketing lead capture form (durable rate-limited)
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // Rate limit: 5 leads per minute per IP (public endpoint)
    const fwd = req.headers['x-forwarded-for'];
    const ip = fwd ? fwd.split(',')[0].trim() : req.socket?.remoteAddress || '0';
    const rl = checkMemoryRateLimit(`leads:${ip}`, 5, 60000);
    if (!rl.allowed) {
      return res.status(429).json({ success: false, error: 'Too Many Requests' });
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    try {
      const { email, source, referrer, plan } = req.body || {};

      const leadFieldError = fieldsError(req.body, LEAD_FIELD_RULES);
      if (leadFieldError) {
        return res.status(400).json({ success: false, error: leadFieldError });
      }
      const limited = await durableLeadLimit(ip);
      if (limited.unavailable) {
        res.setHeader('Retry-After', 30);
        return res.status(503).json({ success: false, error: 'Lead Capture Is Temporarily Unavailable' });
      }
      if (!limited.ok) {
        res.setHeader('Retry-After', limited.retry);
        return res.status(429).json({ success: false, error: 'Too Many Requests' });
      }

      if (!email || typeof email !== 'string' || !email.trim()) {
        return res.status(400).json({ success: false, error: 'Email Is Required' });
      }

      const normalizedEmail = email.trim().toLowerCase();
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(normalizedEmail)) {
        return res.status(400).json({ success: false, error: 'Invalid Email Format' });
      }

      const supabase = getSupabase();
      const { data: existing, error: lookupError } = await supabase
        .from('commander_leads')
        .select('id, email, visit_count')
        .eq('email', normalizedEmail)
        .maybeSingle();

      if (lookupError && lookupError.code !== '42P01') {
        console.warn('Lead lookup error:', lookupError);
        return res.status(500).json({ success: false, error: 'Failed To Save Lead' });
      }

      if (existing) {
        const { error: updateErr } = await supabase
          .from('commander_leads')
          .update({
            last_activity: new Date().toISOString(),
            visit_count: (existing.visit_count || 0) + 1,
          })
          .eq('id', existing.id);

        if (updateErr) {
          console.warn('Lead update error:', updateErr);
          return res.status(500).json({ success: false, error: 'Failed To Update Lead' });
        }

        return res.status(200).json({
          success: true,
          message: 'Welcome Back!',
          lead_id: existing.id,
        });
      }

      const { data: lead, error } = await supabase
        .from('commander_leads')
        .insert({
          email: normalizedEmail,
          source: source || 'landing_page',
          referrer: referrer || (typeof req.headers.referer === 'string' ? req.headers.referer.slice(0, 500) : null),
          interested_plan: plan || null,
          status: 'new',
          visit_count: 1,
          created_at: new Date().toISOString(),
          last_activity: new Date().toISOString(),
        })
        .select()
        .maybeSingle();

      if (error) {
        if (error.code === '42P01') {
          return res.status(200).json({
            success: true,
            message: 'Thanks For Your Interest!',
          });
        }
        console.warn('Lead capture error:', error);
        return res.status(500).json({
          success: false,
          error: 'Failed To Save Lead. Please Try Again.',
        });
      }

      return res.status(201).json({
        success: true,
        message: 'Thanks For Your Interest!',
        lead_id: lead?.id,
      });
    } catch (error) {
      console.warn('Leads API error:', error);
      return res.status(500).json({
        success: false,
        error: 'Failed To Process Lead Request',
      });
    }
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
