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
  normalizeProspectContactEmail,
  resolveJaqkDemoSurfaceKey,
  recordJaqkOutreachDemoEngagement,
  requestJaqkCustomRoomMirror,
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
    const requestCustomMirror = Boolean(req.body?.requestCustomMirror);
    const rawTrackSurface = typeof req.body?.trackSurface === 'string' ? req.body.trackSurface.trim() : '';
    const outreachToken = typeof req.body?.outreachToken === 'string' ? req.body.outreachToken.trim() : '';
    const isSurfaceTrackOnly =
      Boolean(rawTrackSurface) && !forceReset && !requestCustomMirror && !isInternalScheduler;

    if (!isInternalScheduler || requestCustomMirror) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;

      const ip = trustedClientAddress(req);
      const rl = requestCustomMirror
        ? checkMemoryRateLimit(`jaqk-mirror:${ip}`, 10, 60000)
        : isSurfaceTrackOnly
          ? checkMemoryRateLimit(`jaqk-surface:${ip}`, 30, 60000)
          : checkMemoryRateLimit(`jaqk-heartbeat:${ip}`, 6, 60000);
      if (!rl.allowed) {
        return res.status(429).json({
          error: requestCustomMirror
            ? 'Too Many Custom Mirror Requests. Please Wait A Moment And Try Again.'
            : 'Sample Floor Was Just Reset. Please Wait A Moment Before Resetting Again.',
        });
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

    if (requestCustomMirror) {
      const validOutreachToken = JAQK_OUTREACH_TOKEN_RE.test(outreachToken)
        ? outreachToken
        : null;
      const cleanEmail = normalizeProspectContactEmail(req.body?.contactEmail);

      if (!validOutreachToken && !cleanEmail) {
        return res.status(400).json({
          ok: false,
          error: 'Valid Outreach Token Or Work Email Is Required.',
        });
      }

      const mirrorResult = await requestJaqkCustomRoomMirror({
        outreachToken: validOutreachToken,
        organizationName: req.body?.organizationName,
        city: req.body?.city,
        state: req.body?.state,
        venueId: req.body?.venueId,
        venueSlug: req.body?.venueSlug,
        pokerTables: req.body?.pokerTables,
        contactEmail: cleanEmail,
      });

      if (!mirrorResult || mirrorResult.ok !== true) {
        const upstreamStatus =
          mirrorResult?.status && mirrorResult.status >= 400 && mirrorResult.status < 500
            ? 400
            : 502;
        return res.status(upstreamStatus).json({
          ok: false,
          error:
            upstreamStatus === 400
              ? 'Please Provide A Valid Work Email Or Outreach Link To Request Your Custom Room Mirror.'
              : 'Could Not Submit Custom Room Mirror Request. Please Try Again.',
        });
      }

      return res.status(200).json({
        ok: true,
        auth: 'demo-session',
        mirrorRequested: true,
        mode: mirrorResult.mode,
        organizationName: mirrorResult.organizationName || null,
      });
    }

    let trackedSurface = null;
    let demoSurfacesExplored = null;

    if (rawTrackSurface && JAQK_OUTREACH_TOKEN_RE.test(outreachToken)) {
      const surfaceKey = resolveJaqkDemoSurfaceKey(rawTrackSurface, null);
      if (surfaceKey) {
        trackedSurface = surfaceKey;
        const engagement = await recordJaqkOutreachDemoEngagement({
          outreachToken,
          surface: surfaceKey,
        });
        if (Array.isArray(engagement?.surfacesExplored)) {
          demoSurfacesExplored = engagement.surfacesExplored;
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

    const adminSupabase = getSupabase();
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
