/**
 * Two-Way SMS Freeroll RSVP Reply Webhook
 * POST /api/commander/freerolls/sms-reply
 *
 * Inbound Twilio SMS webhook allowing qualified freeroll players to reply:
 *  - YES / Y / CONFIRM / IN          -> confirm RSVP (`rsvp_status = 'confirmed'`)
 *  - NO / N / DECLINE / OUT / DROP   -> decline RSVP + auto-promote top waiting alternate
 *  - DEFER / NEXT / POSTPONE         -> defer seat to venue's next upcoming freeroll via RPC
 *  - STOP / UNSUBSCRIBE              -> compliant opt-out confirmation without mutating seats
 *
 * Auth: PUBLIC Twilio HMAC-SHA1 X-Twilio-Signature validated via crypto.timingSafeEqual
 * (fail-closed 403 when TWILIO_AUTH_TOKEN is set and signature is missing/invalid),
 * or authenticated staff/test bearer via guardStaff when no Twilio signature is sent.
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { normalizePhoneDigits, buildTwimlResponse } from '../../../src/lib/commander/smsReplyParser';
import { parseFreerollSmsReply } from '../../../src/lib/commander/freerollPhase5Engine';
import { normalizeFreerollSettings } from '../../../src/lib/commander/freerollTemplates';
import {
  createSignedRsvpToken,
  buildRsvpDeepLink,
  deliverFreerollNotifications,
  formatSmsPhoneE164,
} from '../../../src/lib/commander/freerollDelivery';
import { getExcludedPlayerIdsForVenue } from '../../../src/lib/commander/selfExclusionGuard';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/sms-reply');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function verifyTwilioRequestSignature(authToken, receivedSig, candidateUrls, params) {
  if (!authToken || !receivedSig) return false;
  const sortedKeys = Object.keys(params || {}).sort();
  const paramString = sortedKeys.reduce((acc, key) => acc + key + String(params[key] ?? ''), '');
  const receivedBuf = Buffer.from(String(receivedSig), 'utf8');

  for (const url of candidateUrls) {
    const expectedSig = crypto
      .createHmac('sha1', authToken)
      .update(Buffer.from(url + paramString, 'utf8'))
      .digest('base64');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (expectedBuf.length === receivedBuf.length && crypto.timingSafeEqual(expectedBuf, receivedBuf)) {
      return true;
    }
  }
  return false;
}

function wantsTwiml(req, params) {
  const ct = String(req.headers?.['content-type'] || '').toLowerCase();
  const accept = String(req.headers?.accept || '').toLowerCase();
  return (
    ct.includes('application/x-www-form-urlencoded') ||
    accept.includes('xml') ||
    Boolean(params?.AccountSid || params?.MessageSid || params?.SmsSid)
  );
}

function sendReply(res, useTwiml, statusCode, replyText, jsonData = {}) {
  if (useTwiml) {
    res.setHeader('Content-Type', 'text/xml; charset=utf-8');
    return res.status(statusCode).send(buildTwimlResponse(replyText));
  }
  return res.status(statusCode).json({
    success: statusCode >= 200 && statusCode < 300,
    data: {
      reply: replyText,
      ...jsonData,
    },
    message: replyText,
  });
}

/**
 * Saves the choice and returns whether it now holds. The player is told only
 * what this returns: until 2026-12-23 every write failed (it sent an
 * updated_at column the table never had), the failure was logged, and the
 * reply said "Opted Out" to people who still received texts.
 */
async function persistSmsOptStatus(supabase, e164, isActive) {
  const { data, error } = await supabase
    .from('newsletter_subscribers')
    .upsert(
      { email: `sms:${e164}`, is_active: isActive, unsubscribed_at: isActive ? null : new Date().toISOString() },
      { onConflict: 'email' }
    )
    .select('is_active');
  if (error) {
    console.error('[freerolls/sms-reply] SMS choice was not saved:', error.message || error);
    return false;
  }
  // The database drops the row, without an error, for a number that is
  // suppressed platform-wide: it gets no texts, so STOP holds and START does not.
  if (!data?.length) return !isActive;
  return data[0].is_active === isActive;
}

// Auth: PUBLIC (Twilio HMAC-SHA1 signature or authenticated staff bearer)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const params = req.body && typeof req.body === 'object' ? req.body : {};
    const useTwiml = wantsTwiml(req, params);

    const twilioAuthToken = process.env.TWILIO_AUTH_TOKEN;
    const twilioSignature = req.headers?.['x-twilio-signature'];
    const hasBearerOrStaff = Boolean(req.headers?.authorization || req.headers?.['x-staff-session']);

    let staffGuard = null;
    if (twilioSignature || !hasBearerOrStaff) {
      if (!twilioAuthToken) {
        console.error('[freerolls/sms-reply] TWILIO_AUTH_TOKEN not configured - rejecting webhook');
        return res.status(500).json({
          success: false,
          error: { code: 'WEBHOOK_NOT_CONFIGURED', message: 'Webhook Auth Token Not Configured' },
        });
      }
      if (!twilioSignature || typeof twilioSignature !== 'string') {
        return res.status(403).json({
          success: false,
          error: { code: 'MISSING_SIGNATURE', message: 'Missing Twilio Webhook Signature' },
        });
      }

      const rawProto = req.headers?.['x-forwarded-proto'] || 'https';
      const proto = String(rawProto).split(',')[0].trim() || 'https';
      const rawHost = req.headers?.['x-forwarded-host'] || req.headers?.host || '';
      const host = String(rawHost).split(',')[0].trim();
      if (!host) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_HOST', message: 'Missing Request Host' },
        });
      }

      const reqUrl =
        typeof req.url === 'string' && req.url.startsWith('/')
          ? req.url
          : '/api/commander/freerolls/sms-reply';
      const candidateUrls = Array.from(
        new Set([
          `${proto}://${host}${reqUrl}`,
          `${proto}://${host}/api/commander/freerolls/sms-reply`,
          `${proto}://${host}/api/freerolls/sms-reply`,
        ])
      );

      const valid = verifyTwilioRequestSignature(twilioAuthToken, twilioSignature, candidateUrls, params);
      if (!valid) {
        return res.status(403).json({
          success: false,
          error: { code: 'INVALID_SIGNATURE', message: 'Invalid Twilio Webhook Signature' },
        });
      }
    } else {
      const guard = await guardStaff(req, res);
      if (!guard) return;
      if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Processing Freeroll SMS Replies')) return;
      staffGuard = guard;
    }

    const fromRaw = String(params.From || params.from || params.phone || '').trim();
    const bodyRaw = String(params.Body || params.body || params.message || '').trim();
    const digits = normalizePhoneDigits(fromRaw);

    if (!digits || digits.length < 7) {
      return sendReply(
        res,
        useTwiml,
        400,
        'Valid Sender Phone Number Is Required.',
        { command: 'invalid' }
      );
    }

    // Rate-limit AFTER Twilio signature validation, scoped per sender phone
    // so Twilio webhook bursts from hundreds of players never 429-starve a shared webhook IP.
    if (!applyRateLimit(req, res, { ...LIMITS.write, scope: `:phone:${digits}` })) return;

    const parsed = parseFreerollSmsReply(bodyRaw);

    if (parsed.command === 'stop') {
      const e164 = formatSmsPhoneE164(fromRaw) || (digits.length === 10 ? `+1${digits}` : `+${digits}`);
      if (!(await persistSmsOptStatus(getSupabase(), e164, false))) {
        // Twilio shows the player only a 200 reply.
        return sendReply(
          res,
          useTwiml,
          useTwiml ? 200 : 503,
          'We Could Not Save Your Opt Out. Please Reply STOP Again Or Tell The Front Desk.',
          { command: 'stop', opted_out: false }
        );
      }
      return sendReply(
        res,
        useTwiml,
        200,
        'You Have Been Opted Out Of Free Roll SMS Alerts. Your Current Seat Was Not Changed. Reply START To Re-Subscribe.',
        { command: 'stop', opted_out: true }
      );
    }

    if (parsed.command === 'start') {
      const e164 = formatSmsPhoneE164(fromRaw) || (digits.length === 10 ? `+1${digits}` : `+${digits}`);
      if (!(await persistSmsOptStatus(getSupabase(), e164, true))) {
        return sendReply(
          res,
          useTwiml,
          useTwiml ? 200 : 503,
          'We Could Not Turn Free Roll SMS Alerts Back On. Please See The Front Desk.',
          { command: 'start', resubscribed: false }
        );
      }
      return sendReply(
        res,
        useTwiml,
        200,
        'You Have Been Re-Subscribed To Free Roll SMS Alerts. Reply YES To Confirm, NO To Decline, Or STOP To Opt Out.',
        { command: 'start', opted_out: false, resubscribed: true }
      );
    }

    if (parsed.command === 'unknown') {
      return sendReply(
        res,
        useTwiml,
        200,
        'Reply YES To Confirm Your Free Roll Seat, NO To Decline, DEFER To Move To Next Event, Or STOP To Opt Out.',
        { command: 'unknown' }
      );
    }

    const supabase = getSupabase();

    // 1. Match sender phone to commander_members (last 4 digits match formatted or raw numbers, then exact 10-digit filter)
    let memberQuery = supabase
      .from('commander_members')
      .select('id, venue_id, user_id, first_name, last_name, phone')
      .ilike('phone', `%${digits.slice(-4)}%`);
    if (staffGuard?.venue_id) {
      memberQuery = memberQuery.eq('venue_id', staffGuard.venue_id);
    }
    const { data: memberCandidates, error: memErr } = await memberQuery.limit(200);

    if (memErr) {
      console.error('[freerolls/sms-reply] Member lookup error:', memErr.message || memErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Club Member' },
      });
    }

    const matchedMembers = (memberCandidates || []).filter(
      (m) => m && m.user_id && normalizePhoneDigits(m.phone) === digits
    );

    if (matchedMembers.length === 0) {
      return sendReply(
        res,
        useTwiml,
        200,
        'No Club Member Account Found For This Phone Number.',
        { command: parsed.command, matched: false }
      );
    }

    const playerIds = Array.from(new Set(matchedMembers.map((m) => String(m.user_id))));

    // 2. Find active freeroll qualification for this player
    const { data: qualRows, error: qualErr } = await supabase
      .from('commander_freeroll_qualifications')
      .select('id, freeroll_id, player_id, player_name, is_qualified, is_alternate, rsvp_status, double_qual_count, seat_priority')
      .in('player_id', playerIds)
      .eq('is_qualified', true)
      .limit(50);

    if (qualErr) {
      console.error('[freerolls/sms-reply] Qualification lookup error:', qualErr.message || qualErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Free Roll Qualification' },
      });
    }

    const activeQuals = (qualRows || []).filter((q) => q && q.freeroll_id);
    if (activeQuals.length === 0) {
      return sendReply(
        res,
        useTwiml,
        200,
        'No Active Free Roll Qualification Found For Your Account.',
        { command: parsed.command, matched: false }
      );
    }

    const freerollIds = Array.from(new Set(activeQuals.map((q) => String(q.freeroll_id))));
    let frQuery = supabase
      .from('commander_freerolls')
      .select('id, venue_id, name, status, scheduled_date, settings')
      .in('id', freerollIds)
      .in('status', ['upcoming', 'qualifying', 'closed']);
    if (staffGuard?.venue_id) {
      frQuery = frQuery.eq('venue_id', staffGuard.venue_id);
    }
    const { data: freerollRows, error: frErr } = await frQuery
      .order('scheduled_date', { ascending: true, nullsFirst: false })
      .limit(50);

    if (frErr) {
      console.error('[freerolls/sms-reply] Freeroll lookup error:', frErr.message || frErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Active Free Roll' },
      });
    }

    const freeroll = (freerollRows || [])[0] || null;
    if (!freeroll) {
      return sendReply(
        res,
        useTwiml,
        200,
        'No Upcoming Or Qualifying Free Roll Found For Your Account.',
        { command: parsed.command, matched: false }
      );
    }

    const qual = activeQuals.find((q) => String(q.freeroll_id) === String(freeroll.id));
    if (!qual) {
      return sendReply(
        res,
        useTwiml,
        200,
        'No Active Free Roll Seat Found For This Event.',
        { command: parsed.command, matched: false }
      );
    }

    const nowIso = new Date().toISOString();

    if (parsed.command === 'confirmed') {
      const { error: updErr } = await supabase
        .from('commander_freeroll_qualifications')
        .update({
          rsvp_status: 'confirmed',
          rsvp_at: nowIso,
          updated_at: nowIso,
        })
        .eq('id', qual.id)
        .eq('freeroll_id', freeroll.id);

      if (updErr) {
        console.error('[freerolls/sms-reply] Confirm RSVP update error:', updErr.message || updErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Confirm Free Roll RSVP' },
        });
      }

      return sendReply(
        res,
        useTwiml,
        200,
        `Seat Confirmed For ${freeroll.name}! Your Starting Stack Is Locked In.`,
        {
          command: 'confirmed',
          freeroll_id: freeroll.id,
          qualification_id: qual.id,
          rsvp_status: 'confirmed',
        }
      );
    }

    if (parsed.command === 'declined') {
      const alreadyDeclined = String(qual.rsvp_status || '').toLowerCase() === 'declined';
      let transitionedToDeclined = false;

      if (!alreadyDeclined) {
        const { data: decRows, error: decErr } = await supabase
          .from('commander_freeroll_qualifications')
          .update({
            rsvp_status: 'declined',
            rsvp_at: nowIso,
            updated_at: nowIso,
          })
          .eq('id', qual.id)
          .eq('freeroll_id', freeroll.id)
          .neq('rsvp_status', 'declined')
          .select('id, rsvp_status');

        if (decErr) {
          console.error('[freerolls/sms-reply] Decline RSVP update error:', decErr.message || decErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Decline Free Roll RSVP' },
          });
        }
        transitionedToDeclined = Array.isArray(decRows) && decRows.length > 0;
      }

      // Automatically promote top waiting alternate ONLY on the first transition to declined
      // (idempotent CAS: texting NO multiple times never promotes multiple alternates).
      let promotedAlternate = null;
      let excludedSet = null;
      if (transitionedToDeclined && !qual.is_alternate) {
        try {
          const excludedIds = await getExcludedPlayerIdsForVenue(supabase, freeroll.venue_id);
          excludedSet = new Set((excludedIds || []).map((id) => String(id)));
        } catch (exErr) {
          console.warn('[freerolls/sms-reply] self-exclusion check unavailable during alternate promotion:', exErr?.message || exErr);
        }
      }

      if (transitionedToDeclined && excludedSet && !qual.is_alternate) {
        const { data: altRows, error: altErr } = await supabase
          .from('commander_freeroll_qualifications')
          .select('id, freeroll_id, player_id, player_name, rsvp_status, seat_priority, points_earned, hours_logged')
          .eq('freeroll_id', freeroll.id)
          .eq('is_alternate', true)
          .order('seat_priority', { ascending: true, nullsFirst: false })
          .order('points_earned', { ascending: false, nullsFirst: false })
          .order('hours_logged', { ascending: false, nullsFirst: false })
          .limit(20);

        if (altErr) {
          console.error('[freerolls/sms-reply] Alternate lookup error:', altErr.message || altErr);
        } else {
          const topAlt = (altRows || []).find(
            (a) =>
              a &&
              a.id !== qual.id &&
              !['declined', 'no_show'].includes(String(a.rsvp_status || '').toLowerCase()) &&
              !(a.player_id && excludedSet.has(String(a.player_id)))
          );
          if (topAlt) {
            const { error: promErr } = await supabase
              .from('commander_freeroll_qualifications')
              .update({
                is_alternate: false,
                is_qualified: true,
                qualified_at: nowIso,
                updated_at: nowIso,
              })
              .eq('id', topAlt.id)
              .eq('freeroll_id', freeroll.id)
              .eq('is_alternate', true);

            if (promErr) {
              console.error('[freerolls/sms-reply] Alternate promotion error:', promErr.message || promErr);
            } else {
              promotedAlternate = {
                qualification_id: topAlt.id,
                player_id: topAlt.player_id || null,
                player_name: topAlt.player_name || 'Alternate',
              };
              if (topAlt.player_id) {
                try {
                  const rsvpToken = createSignedRsvpToken({
                    freerollId: freeroll.id,
                    qualificationId: topAlt.id,
                    playerId: topAlt.player_id,
                    venueId: freeroll.venue_id,
                    status: 'confirmed',
                  });
                  const actionUrl = buildRsvpDeepLink(rsvpToken);
                  await deliverFreerollNotifications(
                    supabase,
                    [
                      {
                        venue_id: freeroll.venue_id,
                        player_id: topAlt.player_id,
                        notification_type: 'promotion',
                        channel: 'in_app',
                        title: `Seat Promoted: ${freeroll.name}`,
                        message: `A Seat Opened Up In ${freeroll.name} - You Have Been Promoted From Alternate To Active Seat!`,
                        status: 'sent',
                        sent_at: nowIso,
                        metadata: {
                          kind: 'freeroll_alternate_promoted',
                          requested_type: 'freeroll_alternate_promoted',
                          freeroll_id: freeroll.id,
                          qualification_id: topAlt.id,
                          action_url: actionUrl,
                        },
                      },
                    ],
                    { pushTag: 'freeroll-promoted' }
                  );
                } catch (notifErr) {
                  console.warn('[freerolls/sms-reply] Alternate promotion notification warning:', notifErr?.message || notifErr);
                }
              }
            }
          }
        }
      }

      return sendReply(
        res,
        useTwiml,
        200,
        `Your Seat For ${freeroll.name} Has Been Released. Hope To See You At The Next Event!`,
        {
          command: 'declined',
          freeroll_id: freeroll.id,
          qualification_id: qual.id,
          rsvp_status: 'declined',
          promoted_alternate: promotedAlternate,
        }
      );
    }

    // parsed.command === 'defer'
    const settings = normalizeFreerollSettings(freeroll.settings);
    const deferPolicyEnabled =
      settings.double_qualifier_policy === 'defer_next' ||
      settings.double_qualifier_policy === 'defer_allowed' ||
      settings.registration_rules?.no_show_policy === 'defer_allowed';

    if (!deferPolicyEnabled) {
      return sendReply(
        res,
        useTwiml,
        200,
        `Seat Deferral Is Not Enabled For ${freeroll.name}. Reply YES To Confirm Or NO To Decline.`,
        {
          command: 'defer',
          freeroll_id: freeroll.id,
          qualification_id: qual.id,
          deferred: false,
          reason: 'DEFERRAL_NOT_ALLOWED',
        }
      );
    }

    const { data: nextEvents, error: nextErr } = await supabase
      .from('commander_freerolls')
      .select('id, name, scheduled_date')
      .eq('venue_id', freeroll.venue_id)
      .neq('id', freeroll.id)
      .in('status', ['upcoming', 'qualifying'])
      .order('scheduled_date', { ascending: true, nullsFirst: false })
      .limit(5);

    if (nextErr) {
      console.error('[freerolls/sms-reply] Next freeroll lookup error:', nextErr.message || nextErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Look Up Next Free Roll' },
      });
    }

    const nextFreeroll = (nextEvents || [])[0] || null;
    if (!nextFreeroll) {
      return sendReply(
        res,
        useTwiml,
        200,
        `No Next Upcoming Free Roll Is Scheduled Yet To Defer Your ${freeroll.name} Seat Into.`,
        {
          command: 'defer',
          freeroll_id: freeroll.id,
          qualification_id: qual.id,
          deferred: false,
          reason: 'NO_NEXT_EVENT',
        }
      );
    }

    const { data: rpcStatus, error: rpcErr } = await supabase.rpc('commander_freeroll_defer_or_voucher', {
      p_venue_id: freeroll.venue_id,
      p_freeroll_id: freeroll.id,
      p_qualification_id: qual.id,
      p_mode: 'defer',
      p_target_freeroll_id: nextFreeroll.id,
      p_voucher_amount: 0,
    });

    if (rpcErr) {
      console.error('[freerolls/sms-reply] Defer RPC error:', rpcErr.message || rpcErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Defer Free Roll Seat' },
      });
    }

    if (rpcStatus !== 'ok') {
      return sendReply(
        res,
        useTwiml,
        200,
        `Unable To Defer Your Seat Right Now (${String(rpcStatus || 'unavailable')}). Please Contact The Floor Desk.`,
        {
          command: 'defer',
          freeroll_id: freeroll.id,
          qualification_id: qual.id,
          deferred: false,
          rpc_status: rpcStatus,
        }
      );
    }

    return sendReply(
      res,
      useTwiml,
      200,
      `Your ${freeroll.name} Seat Has Been Deferred To ${nextFreeroll.name}!`,
      {
        command: 'defer',
        freeroll_id: freeroll.id,
        qualification_id: qual.id,
        deferred: true,
        deferred_to_freeroll_id: nextFreeroll.id,
      }
    );
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[freerolls/sms-reply] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

export const config = {
  api: {
    bodyParser: true,
  },
};
