/**
 * Venue Onboarding Request API
 * POST /api/commander/onboarding/request
 * Captures lead information for new venue demo requests
 *
 * Wave 5E fixes:
 *  - HTML-escapes all user inputs interpolated into Resend HTML emails (prevents HTML injection)
 *  - Fixes sales admin notification link to https://commander.smarter.poker/commander/admin/leads
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { checkMemoryRateLimit } from '../../../src/lib/commander/rateLimit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { trustedClientAddress } from '../../../src/lib/trustedClientAddress';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { escapeHtml as sharedEscapeHtml } from '../../../src/lib/commander/reportExport';
import { sendCommanderEmail, emailConfigured } from '../../../src/lib/commander/emailSender';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DEFAULT_JAQK_TESTED_STAKES_SUMMARY,
  JAQK_OUTREACH_TOKEN_RE,
  readOutreachCookieToken,
  recordJaqkOutreachDemoEngagement,
} from '../../../src/lib/commander/clubJaqkDemo24x7';

function escapeHtml(raw) {
  return sharedEscapeHtml(raw);
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('onboarding/request');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Bounds on the public lead form (CMD-H, 2026-12-10). Pure.
const ONBOARDING_TEXT_LIMITS = Object.freeze({
  venueName: 120, contactName: 120, email: 254, phone: 40, city: 80, state: 40,
  currentSystem: 120, notes: 2000, promoCode: 40, tableCount: 20, preferredTheme: 16,
  outreachToken: 80, stakes: 200,
});
export function onboardingFieldError(b) {
  for (const key of ['carrySetup', 'carry_setup']) {
    const cv = b[key];
    if (cv === undefined || cv === null || cv === '') continue;
    if (typeof cv !== 'boolean' && typeof cv !== 'string' && typeof cv !== 'number') {
      return 'Each Field Must Be Text';
    }
    if (String(cv).trim().length > 16) return 'A Field Is Too Long';
  }
  for (const [key, max] of Object.entries(ONBOARDING_TEXT_LIMITS)) {
    const v = b[key];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string' && !(key === 'tableCount' && Number.isFinite(v))) return 'Each Field Must Be Text';
    if (String(v).trim().length > max) return 'A Field Is Too Long';
  }
  return null;
}

export const ONBOARDING_LIMITS = Object.freeze({
  network: { endpoint: 'onboarding/request:network', max: 5, windowMinutes: 60, lockoutMinutes: 60 },
  recipient: { endpoint: 'onboarding/request:recipient', max: 2, windowMinutes: 1440, lockoutMinutes: 1440 },
});

/** { ok: true } | { ok: false, retry } | { unavailable: true } */
async function durableOnboardingLimit(ip, email) {
  const recipientKey = crypto.createHash('sha256').update(`onboarding|${email}`).digest('hex').slice(0, 32);
  try {
    let worst = 0;
    for (const [kind, identifier, limit] of [
      ['network', ip, ONBOARDING_LIMITS.network],
      ['recipient', recipientKey, ONBOARDING_LIMITS.recipient],
    ]) {
      const { data, error } = await getSupabase().rpc('fn_rate_limit_hit', {
        p_identifier: `${kind}:${identifier}`,
        p_endpoint: limit.endpoint,
        p_max_requests: limit.max,
        p_window_minutes: limit.windowMinutes,
        p_lockout_minutes: limit.lockoutMinutes,
      });
      if (error || !data || typeof data.allowed !== 'boolean') return { unavailable: true };
      if (data.allowed === false) worst = Math.max(worst, Number(data.retry_after) || limit.lockoutMinutes * 60);
    }
    return worst > 0 ? { ok: false, retry: worst } : { ok: true };
  } catch {
    return { unavailable: true };
  }
}

// Auth: PUBLIC - venue onboarding demo request intake form (rate-limited)
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const ip = trustedClientAddress(req);
    const rl = checkMemoryRateLimit(`onboard:${ip}`, 3, 60000);
    if (!rl.allowed) {
      return res.status(429).json({
        success: false,
        error: { code: 'RATE_LIMITED', message: 'Too Many Requests' },
      });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' },
      });
    }

    const {
      venueName,
      contactName,
      email,
      phone,
      city,
      state,
      tableCount,
      currentSystem,
      notes,
      promoCode,
      preferredTheme,
      carrySetup: rawCarrySetup,
      carry_setup: rawCarrySetupSnake,
      stakes: rawStakes,
      outreachToken: rawBodyOutreachToken,
    } = req.body || {};

    if (!venueName || !contactName || !email || !phone || !city || !state) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Required Fields Missing' },
      });
    }

    const fieldError = onboardingFieldError(req.body || {});
    if (fieldError) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: fieldError } });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(String(email).trim())) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_EMAIL', message: 'Invalid Email Format' },
      });
    }

    // CMD-H 2026-12-10: the form needs no sign-in and mails the address it is
    // given, and its only limit was in memory (per instance, 3 a minute per
    // address). The durable limiter now bounds each network and each
    // destination address; when it cannot answer, nothing is saved or sent.
    const limited = await durableOnboardingLimit(ip, String(email).trim().toLowerCase());
    if (limited.unavailable) {
      res.setHeader('Retry-After', 30);
      return res.status(503).json({
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Onboarding Intake Is Temporarily Unavailable' },
      });
    }
    if (!limited.ok) {
      res.setHeader('Retry-After', limited.retry);
      return res.status(429).json({
        success: false,
        error: { code: 'RATE_LIMITED', message: 'Too Many Requests' },
      });
    }

    const normalizedPreferredTheme = String(preferredTheme || '').trim().toLowerCase() === 'light'
      ? 'light'
      : String(preferredTheme || '').trim().toLowerCase() === 'dark'
        ? 'dark'
        : null;
    const cleanStakes =
      typeof rawStakes === 'string' && rawStakes.trim()
        ? rawStakes.replace(/[\u0000-\u001F\u007F\[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180)
        : '';
    const carrySetupEnabled =
      rawCarrySetup === true
      || rawCarrySetup === '1'
      || rawCarrySetup === 1
      || String(rawCarrySetup || '').trim().toLowerCase() === 'true'
      || rawCarrySetupSnake === true
      || rawCarrySetupSnake === '1'
      || rawCarrySetupSnake === 1
      || String(rawCarrySetupSnake || '').trim().toLowerCase() === 'true'
      || Boolean(cleanStakes);
    const handoffTagLine = carrySetupEnabled
      ? `[CARRY_SETUP:1] [STAKES:${cleanStakes || DEFAULT_JAQK_TESTED_STAKES_SUMMARY}]`
      : '';
    const mergedNotes = [
      notes ? String(notes).trim() : '',
      normalizedPreferredTheme ? `Preferred Theme: ${normalizedPreferredTheme === 'light' ? 'Light Mode' : 'Dark Mode'}` : '',
      handoffTagLine,
    ].filter(Boolean).join('\n') || null;

    try {
      const { data, error } = await getSupabase()
        .from('commander_onboarding_leads')
        .insert({
          venue_name: String(venueName).trim(),
          contact_name: String(contactName).trim(),
          email: String(email).trim().toLowerCase(),
          phone: String(phone).trim(),
          city: String(city).trim(),
          state: String(state).trim().toUpperCase(),
          table_count: tableCount || null,
          current_system: currentSystem || null,
          notes: mergedNotes,
          promo_code: promoCode || null,
          status: 'new',
          source: 'website',
        })
        .select()
        .maybeSingle();

      if (error) {
        console.warn('Onboarding lead insert error:', error);
        if (error.code === '42P01') {
          return res.status(503).json({
            success: false,
            error: { code: 'SERVICE_UNAVAILABLE', message: 'Onboarding Intake Is Temporarily Unavailable' },
          });
        }
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Save Onboarding Request' },
        });
      }

      if (emailConfigured()) {
        const safeVenue = escapeHtml(venueName);
        const safeContact = escapeHtml(contactName);
        const safeEmail = escapeHtml(email);
        const safePhone = escapeHtml(phone);
        const safeCity = escapeHtml(city);
        const safeState = escapeHtml(state);
        const safeTables = escapeHtml(tableCount || 'Not specified');
        const safeSystem = escapeHtml(currentSystem || 'Not specified');
        const safeNotes = escapeHtml(notes || 'None');
        const safePromo = escapeHtml(promoCode || 'None');

        try {
          await sendCommanderEmail({
              to: String(email).trim(),
              subject: 'Welcome to Club Commander - We Received Your Request',
              html: `
                <h2>Thank you for your interest in Club Commander!</h2>
                <p>Hi ${safeContact},</p>
                <p>We received your request for <strong>${safeVenue}</strong> in ${safeCity}, ${safeState}.</p>
                <p>A member of our team will reach out within 1 business day to schedule a demo and discuss how Club Commander can streamline your poker room operations.</p>
                <br/>
                <p>Best regards,</p>
                <p>The Club Commander Team</p>
              `,
            });

          const salesEmail = process.env.SALES_EMAIL || 'sales@smarter.poker';
          await sendCommanderEmail({
              to: salesEmail,
              subject: `New Commander Lead: ${String(venueName).slice(0, 80)} - ${String(city).slice(0, 40)}, ${String(state).slice(0, 10)}`,
              html: `
                <h2>New Venue Onboarding Request</h2>
                <table style="border-collapse: collapse;">
                  <tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Venue</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${safeVenue}</td></tr>
                  <tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Contact</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${safeContact}</td></tr>
                  <tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Email</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${safeEmail}</td></tr>
                  <tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Phone</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${safePhone}</td></tr>
                  <tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Location</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${safeCity}, ${safeState}</td></tr>
                  <tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Tables</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${safeTables}</td></tr>
                  <tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Current System</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${safeSystem}</td></tr>
                  <tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Notes</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${safeNotes}</td></tr>
                  <tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Promo Code</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${safePromo}</td></tr>
                </table>
                <br/>
                <p><a href="https://commander.smarter.poker/commander/admin/leads">View Lead In Commander Admin</a></p>
              `,
            });
        } catch (emailError) {
          console.warn('Failed to send emails:', emailError);
        }
      }

      const trimmedBodyOutreach =
        typeof rawBodyOutreachToken === 'string' ? rawBodyOutreachToken.trim() : '';
      const rawCookieHeader =
        typeof req.headers?.cookie === 'string'
          ? req.headers.cookie
          : Array.isArray(req.headers?.cookie)
            ? req.headers.cookie.join('; ')
            : '';
      const cookieOutreachToken = rawCookieHeader ? readOutreachCookieToken(rawCookieHeader) : '';
      const resolvedOutreachToken =
        trimmedBodyOutreach && JAQK_OUTREACH_TOKEN_RE.test(trimmedBodyOutreach)
          ? trimmedBodyOutreach
          : cookieOutreachToken && JAQK_OUTREACH_TOKEN_RE.test(cookieOutreachToken)
            ? cookieOutreachToken
            : null;
      if (resolvedOutreachToken) {
        await recordJaqkOutreachDemoEngagement({
          outreachToken: resolvedOutreachToken,
          surface: 'trial_started',
          hubOrigin:
            process.env.WORLD_HUB_ORIGIN
            || process.env.NEXT_PUBLIC_WORLD_HUB_ORIGIN
            || 'https://smarter.poker',
        }).catch(() => null);
      }

      return res.status(200).json({
        success: true,
        data: { lead_id: data?.id || null },
      });
    } catch (error) {
      console.warn('Onboarding request error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Submit Request' },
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
