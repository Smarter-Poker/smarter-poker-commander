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
  JAQK_OUTREACH_COOKIE_NAME,
  JAQK_OUTREACH_TOKEN_RE,
  normalizeProspectContactEmail,
  normalizeProspectCallbackPhone,
  resolveJaqkDemoSurfaceKey,
  recordJaqkOutreachDemoEngagement,
  requestJaqkCustomRoomMirror,
  invalidateClubJaqkWarmLaunchCache,
  ensureClubJaqkDemoAccount,
  runClubJaqk24x7FloorHeartbeat,
} from '../../../src/lib/commander/clubJaqkDemo24x7';

export const OWNER_PROPOSAL_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const OWNER_PROPOSAL_OUTREACH_TOKEN_RE = /^ao_[0-9a-f]{16,64}$/i;
export const OWNER_PROPOSAL_TOKEN_RE = OWNER_PROPOSAL_OUTREACH_TOKEN_RE;
const DEFAULT_WORLD_HUB_ORIGIN = 'https://smarter.poker';

function sanitizeProposalText(rawValue, maxLen) {
  if (typeof rawValue !== 'string') return null;
  const cleaned = rawValue
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned ? cleaned.slice(0, maxLen) : null;
}

export function validateOwnerProposalEmail(rawEmail) {
  if (typeof rawEmail !== 'string') return null;
  const trimmed = rawEmail.trim().toLowerCase();
  if (!trimmed || trimmed.length > 254) return null;
  if (/[<>\u0000-\u001F\u007F]/.test(trimmed)) return null;
  if (isClubJaqkDemoEmail(trimmed) || trimmed === 'daniel@bekavactrading.com') return null;
  if (!OWNER_PROPOSAL_EMAIL_RE.test(trimmed)) return null;
  return trimmed;
}

export function extractOwnerProposalOutreachToken(rawOutreachToken, req = null, cookieHeader = null) {
  const trimmedBody =
    typeof rawOutreachToken === 'string' ? rawOutreachToken.trim() : '';
  if (trimmedBody) {
    return OWNER_PROPOSAL_OUTREACH_TOKEN_RE.test(trimmedBody) ? trimmedBody : null;
  }

  const rawCookie =
    typeof cookieHeader === 'string'
      ? cookieHeader
      : typeof req?.headers?.cookie === 'string'
        ? req.headers.cookie
        : Array.isArray(req?.headers?.cookie)
          ? req.headers.cookie.join('; ')
          : '';
  if (!rawCookie) return null;

  const cookieName = JAQK_OUTREACH_COOKIE_NAME || 'sp_jaqk_outreach';
  for (const segment of rawCookie.split(';')) {
    const eqIdx = segment.indexOf('=');
    if (eqIdx === -1) continue;
    const name = segment.slice(0, eqIdx).trim();
    if (name !== cookieName) continue;
    const rawValue = segment.slice(eqIdx + 1).trim();
    if (!rawValue) continue;
    let decoded = rawValue;
    try {
      decoded = decodeURIComponent(rawValue).replace(/^"|"$/g, '').trim();
    } catch {
      continue;
    }
    if (OWNER_PROPOSAL_OUTREACH_TOKEN_RE.test(decoded)) {
      return decoded;
    }
  }
  return null;
}

/**
 * Bridges a 1-click `"Send Owner Proposal"` action from Club JAQK (`venue_id = 1996`)
 * to World Hub's canonical `POST /api/growth/capture`
 * (`action: 'send_commander_owner_proposal'`) endpoint with a bounded 3500ms
 * timeout and strict PII scrubbing (`recipientEmail` is never echoed back).
 */
export async function dispatchJaqkOwnerProposalToHub({
  outreachToken = null,
  organizationName = null,
  city = null,
  state = null,
  pokerTables = null,
  recipientEmail = null,
  isSyntheticProbe = false,
  req = null,
  headers = null,
  cookieHeader = null,
  hubOrigin = process.env.WORLD_HUB_ORIGIN
    || process.env.NEXT_PUBLIC_WORLD_HUB_ORIGIN
    || DEFAULT_WORLD_HUB_ORIGIN,
  fetchImpl = globalThis.fetch,
  timeoutMs = 3500,
} = {}) {
  const cleanRecipientEmail = validateOwnerProposalEmail(recipientEmail);
  if (!cleanRecipientEmail) {
    return {
      proposalSent: false,
      modeledAnnualSavingsDollars: null,
      error: 'Valid Owner Email Required',
    };
  }

  if (typeof fetchImpl !== 'function') {
    return {
      proposalSent: false,
      modeledAnnualSavingsDollars: null,
    };
  }

  const effectiveReq = req || (headers ? { headers } : null);
  const cleanOutreachToken = extractOwnerProposalOutreachToken(
    outreachToken,
    effectiveReq,
    cookieHeader,
  );
  const cleanOrg = sanitizeProposalText(organizationName, 120);
  const cleanCity = sanitizeProposalText(city, 80);
  const rawState = typeof state === 'string' ? state.trim().toUpperCase() : '';
  const cleanState = /^[A-Z]{2}$/.test(rawState) ? rawState : null;

  const hasTablesInput =
    pokerTables !== null && pokerTables !== undefined && String(pokerTables).trim() !== '';
  const parsedTables = hasTablesInput ? Number(pokerTables) : NaN;
  const cleanPokerTables =
    Number.isFinite(parsedTables) && parsedTables >= 1
      ? Math.min(200, Math.max(1, Math.round(parsedTables)))
      : null;

  const cleanOrigin = String(hubOrigin || DEFAULT_WORLD_HUB_ORIGIN).replace(/\/+$/, '');
  const endpoint = `${cleanOrigin}/api/growth/capture`;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    controller && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        action: 'send_commander_owner_proposal',
        outreachToken: cleanOutreachToken,
        organizationName: cleanOrg,
        city: cleanCity,
        state: cleanState,
        pokerTables: cleanPokerTables,
        recipientEmail: cleanRecipientEmail,
        isSyntheticProbe: Boolean(isSyntheticProbe),
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });

    const payload = response ? await response.json().catch(() => null) : null;
    if (!response || !response.ok || !payload || payload.ok === false) {
      return {
        proposalSent: false,
        modeledAnnualSavingsDollars: null,
      };
    }

    const rawSavings =
      payload.modeledAnnualSavingsDollars ?? payload?.roi?.modeledAnnualSavingsDollars;
    const parsedSavings =
      rawSavings !== null && rawSavings !== undefined && rawSavings !== ''
        ? Number(rawSavings)
        : NaN;
    const modeledAnnualSavingsDollars =
      Number.isFinite(parsedSavings) && parsedSavings >= 0
        ? Math.round(parsedSavings)
        : null;

    // Strictly scrub all PII: never echo recipientEmail, prospectEmail, phones, or lead IDs
    return {
      proposalSent: payload.proposalSent !== false,
      modeledAnnualSavingsDollars,
    };
  } catch (err) {
    console.warn('[demo/jaqk-heartbeat] owner proposal bridge warning:', err?.message || err);
    return {
      proposalSent: false,
      modeledAnnualSavingsDollars: null,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Bridges a 1-click 60-Second Whisper Callback (`request_whisper_callback`) or
 * 10-Minute Setup Call Booking (`book_setup_call`) from Club JAQK (`venue_id = 1996`)
 * on `commander.smarter.poker` server-to-server to World Hub's canonical
 * `POST /api/growth/capture` endpoint (avoiding cross-origin browser CORS preflight
 * failures while enforcing demo session auth, `sp_jaqk_outreach` cookie fallback,
 * and strict PII scrubbing).
 */
export async function dispatchJaqkSetupCallToHub({
  mode = 'callback',
  outreachToken = null,
  organizationName = null,
  city = null,
  state = null,
  pokerTables = null,
  phone = null,
  preferredSlot = null,
  preferredWindow = null,
  isSyntheticProbe = false,
  req = null,
  headers = null,
  cookieHeader = null,
  hubOrigin = process.env.WORLD_HUB_ORIGIN
    || process.env.NEXT_PUBLIC_WORLD_HUB_ORIGIN
    || DEFAULT_WORLD_HUB_ORIGIN,
  fetchImpl = globalThis.fetch,
  timeoutMs = 3500,
} = {}) {
  const cleanPhone = normalizeProspectCallbackPhone(phone);
  if (!cleanPhone) {
    return {
      ok: false,
      error: 'Valid Callback Phone Required',
    };
  }

  const isBooking = mode === 'book' || mode === 'book_setup_call';
  const cleanSlot = isBooking
    ? sanitizeProposalText(preferredSlot, 120) || 'today_afternoon'
    : null;
  const cleanWindow = isBooking ? sanitizeProposalText(preferredWindow, 120) : null;

  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      error: 'Could Not Submit Setup Call Request. Please Try Again.',
    };
  }

  const effectiveReq = req || (headers ? { headers } : null);
  const cleanOutreachToken = extractOwnerProposalOutreachToken(
    outreachToken,
    effectiveReq,
    cookieHeader,
  );
  const cleanOrg = sanitizeProposalText(organizationName, 120) || 'Poker Club Prospect';
  const cleanCity = sanitizeProposalText(city, 80);
  const rawState = typeof state === 'string' ? state.trim().toUpperCase() : '';
  const cleanState = /^[A-Z]{2}$/.test(rawState) ? rawState : null;

  const hasTablesInput =
    pokerTables !== null && pokerTables !== undefined && String(pokerTables).trim() !== '';
  const parsedTables = hasTablesInput ? Number(pokerTables) : NaN;
  const cleanPokerTables =
    Number.isFinite(parsedTables) && parsedTables >= 1
      ? Math.min(200, Math.max(1, Math.round(parsedTables)))
      : null;

  const cleanOrigin = String(hubOrigin || DEFAULT_WORLD_HUB_ORIGIN).replace(/\/+$/, '');
  const endpoint = `${cleanOrigin}/api/growth/capture`;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    controller && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        action: isBooking ? 'book_setup_call' : 'request_whisper_callback',
        outreachToken: cleanOutreachToken,
        organizationName: cleanOrg,
        city: cleanCity,
        state: cleanState,
        pokerTables: cleanPokerTables,
        phone: cleanPhone,
        source: 'club_jaqk_sandbox_bar',
        isSyntheticProbe: Boolean(isSyntheticProbe),
        ...(isBooking
          ? {
              preferredSlot: cleanSlot,
              ...(cleanWindow ? { preferredWindow: cleanWindow } : {}),
            }
          : {}),
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });

    const payload = response ? await response.json().catch(() => null) : null;
    if (!response || !response.ok || !payload || payload.ok === false) {
      return {
        ok: false,
        error:
          (typeof payload?.error === 'string' && payload.error.trim().slice(0, 140))
          || 'Could Not Submit Setup Call Request. Please Try Again.',
      };
    }

    // Strictly scrub all PII: never echo phoneE164, phone, emails, or internal lead IDs
    if (isBooking) {
      return {
        ok: true,
        bookingConfirmed: payload.bookingConfirmed !== false,
        preferredSlot:
          sanitizeProposalText(payload.preferredSlot, 120) || cleanSlot,
      };
    }

    return {
      ok: true,
      callbackQueued: payload.callbackQueued !== false,
      bridgeInitiated: Boolean(payload.bridgeInitiated),
    };
  } catch (err) {
    console.warn('[demo/jaqk-heartbeat] setup call bridge warning:', err?.message || err);
    return {
      ok: false,
      error: 'Could Not Submit Setup Call Request. Please Try Again.',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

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

    const fullFactoryReset = Boolean(
      req.body?.fullFactoryReset
      || req.body?.resetFloor
      || req.body?.forceRefresh,
    );
    const forceReset = Boolean(req.body?.forceReset || fullFactoryReset);
    const requestCustomMirror = Boolean(req.body?.requestCustomMirror);
    const sendOwnerProposal = req.body?.sendOwnerProposal === true;
    const requestWhisperCallback =
      req.body?.requestWhisperCallback === true
      || req.body?.action === 'request_whisper_callback';
    const bookSetupCall =
      req.body?.bookSetupCall === true || req.body?.action === 'book_setup_call';
    const isSetupCallRequest = requestWhisperCallback || bookSetupCall;
    const rawTrackSurface =
      typeof req.body?.trackSurface === 'string' && req.body.trackSurface.trim()
        ? req.body.trackSurface.trim()
        : typeof req.body?.surface === 'string' && req.body.surface.trim()
          ? req.body.surface.trim()
          : '';
    const rawBodyOutreachToken =
      typeof req.body?.outreachToken === 'string' ? req.body.outreachToken.trim() : '';
    const outreachToken = rawBodyOutreachToken
      ? rawBodyOutreachToken
      : extractOwnerProposalOutreachToken('', req) || '';
    const isPublicTrialStartedPing =
      req.body?.action === 'record_demo_engagement'
      && resolveJaqkDemoSurfaceKey(rawTrackSurface, null) === 'trial_started'
      && JAQK_OUTREACH_TOKEN_RE.test(outreachToken)
      && !forceReset
      && !requestCustomMirror
      && !sendOwnerProposal
      && !isSetupCallRequest;
    const isSurfaceTrackOnly =
      Boolean(rawTrackSurface)
      && !forceReset
      && !requestCustomMirror
      && !sendOwnerProposal
      && !isSetupCallRequest
      && !isInternalScheduler;

    if (isPublicTrialStartedPing) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
      const ip = trustedClientAddress(req);
      const rl = checkMemoryRateLimit(`jaqk-trial-started:${ip}`, 10, 60000);
      if (!rl.allowed) {
        return res.status(429).json({
          error: 'Too Many Trial Attribution Requests. Please Wait A Moment.',
        });
      }
      await recordJaqkOutreachDemoEngagement({
        outreachToken,
        surface: 'trial_started',
      });
      return res.status(200).json({
        ok: true,
        surface: 'trial_started',
      });
    }

    if (!isInternalScheduler || requestCustomMirror || sendOwnerProposal || isSetupCallRequest) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;

      const ip = trustedClientAddress(req);
      const rl = sendOwnerProposal
        ? checkMemoryRateLimit(`jaqk-proposal:${ip}`, 10, 60000)
        : isSetupCallRequest
          ? checkMemoryRateLimit(`jaqk-setup-call:${ip}`, 10, 60000)
          : requestCustomMirror
            ? checkMemoryRateLimit(`jaqk-mirror:${ip}`, 10, 60000)
            : isSurfaceTrackOnly
              ? checkMemoryRateLimit(`jaqk-surface:${ip}`, 30, 60000)
              : checkMemoryRateLimit(`jaqk-heartbeat:${ip}`, 6, 60000);
      if (!rl.allowed) {
        return res.status(429).json({
          error: sendOwnerProposal
            ? 'Too Many Owner Proposal Requests. Please Wait A Moment And Try Again.'
            : isSetupCallRequest
              ? 'Too Many Setup Call Requests. Please Wait A Moment And Try Again.'
              : requestCustomMirror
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

    if (isSetupCallRequest) {
      const rawPhone =
        req.body?.phone ?? req.body?.prospectPhone ?? req.body?.phoneE164;
      const cleanPhone = normalizeProspectCallbackPhone(rawPhone);
      if (!cleanPhone) {
        return res.status(400).json({ ok: false, error: 'Valid Callback Phone Required' });
      }

      const setupCallRes = await dispatchJaqkSetupCallToHub({
        mode: bookSetupCall ? 'book' : 'callback',
        outreachToken,
        organizationName: req.body?.organizationName,
        city: req.body?.city,
        state: req.body?.state,
        pokerTables: req.body?.pokerTables,
        phone: cleanPhone,
        preferredSlot: req.body?.preferredSlot,
        preferredWindow: req.body?.preferredWindow,
        isSyntheticProbe: Boolean(req.body?.isSyntheticProbe),
        req,
      });

      if (!setupCallRes?.ok) {
        return res.status(502).json({
          ok: false,
          error: setupCallRes?.error || 'Could Not Submit Setup Call Request. Please Try Again.',
        });
      }

      return res.status(200).json({
        ok: true,
        auth: 'demo-session',
        ...(bookSetupCall
          ? {
              bookingConfirmed: Boolean(setupCallRes.bookingConfirmed),
              preferredSlot: setupCallRes.preferredSlot || null,
            }
          : {
              callbackQueued: Boolean(setupCallRes.callbackQueued),
              bridgeInitiated: Boolean(setupCallRes.bridgeInitiated),
            }),
      });
    }

    if (sendOwnerProposal) {
      const rawOwnerEmail = req.body?.ownerEmail ?? req.body?.recipientEmail;
      const cleanOwnerEmail = validateOwnerProposalEmail(rawOwnerEmail);
      if (!cleanOwnerEmail) {
        return res.status(400).json({ error: 'Valid Owner Email Required' });
      }

      const proposalRes = await dispatchJaqkOwnerProposalToHub({
        outreachToken,
        organizationName: req.body?.organizationName,
        city: req.body?.city,
        state: req.body?.state,
        pokerTables: req.body?.pokerTables,
        recipientEmail: cleanOwnerEmail,
        isSyntheticProbe: Boolean(req.body?.isSyntheticProbe),
        req,
      });

      return res.status(200).json({
        ok: true,
        proposalSent: Boolean(proposalRes?.proposalSent),
        modeledAnnualSavingsDollars: proposalRes?.modeledAnnualSavingsDollars ?? null,
      });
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

    if (rawTrackSurface) {
      const surfaceKey = resolveJaqkDemoSurfaceKey(rawTrackSurface, null);
      if (surfaceKey) {
        trackedSurface = surfaceKey;
        if (JAQK_OUTREACH_TOKEN_RE.test(outreachToken)) {
          const engagement = await recordJaqkOutreachDemoEngagement({
            outreachToken,
            surface: surfaceKey,
          });
          if (Array.isArray(engagement?.surfacesExplored)) {
            demoSurfacesExplored = engagement.surfacesExplored;
          }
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
    const floor = await runClubJaqk24x7FloorHeartbeat(adminSupabase, {
      forceReset,
      fullFactoryReset,
    });
    if (forceReset || fullFactoryReset || floor?.dailyFactoryResetPerformed) {
      invalidateClubJaqkWarmLaunchCache();
    }

    return res.status(200).json({
      ok: true,
      auth: isInternalScheduler ? 'internal-scheduler' : 'demo-session',
      forceReset,
      fullFactoryReset: Boolean(floor?.dailyFactoryResetPerformed || fullFactoryReset),
      resetEpoch: floor?.resetEpochToken || floor?.resetEpoch || 1,
      lastDailyResetCtDate: floor?.lastDailyResetCtDate || null,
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
