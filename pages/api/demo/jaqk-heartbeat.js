/**
 * POST /api/commander/demo/jaqk-heartbeat
 *
 * Autonomous 24/7 floor heartbeat & manual "Reset Sample Floor" endpoint for
 * Club JAQK (`venue_id = 1996`).
 *
 * Authorized callers:
 *   1. World Hub / OpenClaw signed `X-Probe-Ticket` (`verifyProbeTicket`) or
 *      constant-time `Authorization: Bearer ${process.env.CRON_SECRET}`.
 *   2. An authenticated `demo@clubjaqk.com` Bearer JWT or signed staff session
 *      (used by the `"Reset Sample Floor"` action in `ClubJaqkDemoSandboxBar`,
 *      strictly rate-limited per IP to prevent reset spam).
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { getUser, verifyStaffSession } from '../../../src/lib/commander/auth';
import { verifyProbeTicket } from '../../../src/lib/probe/ticket.js';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { checkMemoryRateLimit } from '../../../src/lib/commander/rateLimit';
import { trustedClientAddress } from '../../../src/lib/trustedClientAddress';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  isClubJaqkDemoEmail,
  isClubJaqkDemoStaff,
  JAQK_OUTREACH_TOKEN_RE,
  resolveJaqkDemoSurfaceKey,
  mergeExploredDemoSurfaces,
  ensureClubJaqkDemoAccount,
  runClubJaqk24x7FloorHeartbeat,
} from '../../../src/lib/commander/clubJaqkDemo24x7';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('demo/jaqk-heartbeat');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function bearerCronMatches(req, secret) {
  const header = String(req.headers?.authorization || '');
  const presented = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!presented || !secret) return false;
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(String(secret), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    const ticketSecret = process.env.SUPABASE_JWT_SECRET;
    const cronSecret = process.env.CRON_SECRET;
    const ticketVerdict = verifyProbeTicket(req.headers?.['x-probe-ticket'], ticketSecret);
    const isInternalScheduler = ticketVerdict.ok || bearerCronMatches(req, cronSecret);

    const forceReset = Boolean(req.body?.forceReset);
    const rawTrackSurface = typeof req.body?.trackSurface === 'string' ? req.body.trackSurface.trim() : '';
    const outreachToken = typeof req.body?.outreachToken === 'string' ? req.body.outreachToken.trim() : '';
    const isSurfaceTrackOnly = Boolean(rawTrackSurface) && !forceReset && !isInternalScheduler;

    if (!isInternalScheduler) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;

      const ip = trustedClientAddress(req);
      const rl = isSurfaceTrackOnly
        ? checkMemoryRateLimit(`jaqk-surface:${ip}`, 30, 60000)
        : checkMemoryRateLimit(`jaqk-heartbeat:${ip}`, 6, 60000);
      if (!rl.allowed) {
        return res.status(429).json({ error: 'Sample Floor Was Just Reset. Please Wait A Moment Before Resetting Again.' });
      }

      let authorizedDemoUser = false;
      const user = await getUser(req, res);
      if (user && isClubJaqkDemoEmail(user.email)) {
        authorizedDemoUser = true;
      }

      if (!authorizedDemoUser && req.headers?.['x-staff-session']) {
        const staffRes = await verifyStaffSession(req);
        if (!staffRes.error && isClubJaqkDemoStaff(staffRes.staff, user)) {
          authorizedDemoUser = true;
        }
      }

      if (!authorizedDemoUser) {
        return res.status(401).json({ error: 'Authentication Required' });
      }
    }

    const adminSupabase = getSupabase();
    let trackedSurface = null;
    let demoSurfacesExplored = null;

    if (rawTrackSurface && JAQK_OUTREACH_TOKEN_RE.test(outreachToken)) {
      const surfaceKey = resolveJaqkDemoSurfaceKey(rawTrackSurface, null);
      if (surfaceKey) {
        trackedSurface = surfaceKey;
        try {
          const { data: outreachRow, error: outreachReadErr } = await adminSupabase
            .from('growth_auto_outreach_queue')
            .select('id, demo_launched_at, demo_surfaces_explored')
            .eq('tracking_token', outreachToken)
            .maybeSingle();

          if (outreachReadErr) {
            console.warn('[demo/jaqk-heartbeat] outreach surface lookup warning:', outreachReadErr.message || outreachReadErr);
          } else if (outreachRow) {
            const nowIso = new Date().toISOString();
            const merged = mergeExploredDemoSurfaces(outreachRow.demo_surfaces_explored, surfaceKey, 12);
            demoSurfacesExplored = merged;
            const { error: outreachUpdErr } = await adminSupabase
              .from('growth_auto_outreach_queue')
              .update({
                demo_launched_at: outreachRow.demo_launched_at || nowIso,
                demo_surfaces_explored: merged,
                updated_at: nowIso,
              })
              .eq('id', outreachRow.id);
            if (outreachUpdErr) {
              console.warn('[demo/jaqk-heartbeat] outreach surface update warning:', outreachUpdErr.message || outreachUpdErr);
            }
          }
        } catch (surfaceErr) {
          console.warn('[demo/jaqk-heartbeat] surface tracking error:', surfaceErr?.message || surfaceErr);
        }
      }
    }

    if (isSurfaceTrackOnly) {
      return res.status(200).json({
        ok: true,
        auth: 'demo-session',
        trackedSurface,
        demoSurfacesExplored,
      });
    }

    await ensureClubJaqkDemoAccount(adminSupabase);
    const floor = await runClubJaqk24x7FloorHeartbeat(adminSupabase, { forceReset });

    return res.status(200).json({
      ok: true,
      auth: isInternalScheduler ? 'internal-scheduler' : 'demo-session',
      forceReset,
      ...(trackedSurface ? { trackedSurface, demoSurfacesExplored } : {}),
      floor,
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch {
      /* ignore reporting error */
    }
    console.warn('[demo/jaqk-heartbeat] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ error: 'Internal Server Error' });
    }
  }
}
