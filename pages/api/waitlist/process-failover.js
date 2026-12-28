/**
 * Unacknowledged WebPush -> 45-Second Twilio SMS Failover Processor (#24)
 * POST /api/commander/waitlist/process-failover
 *
 * Authenticates EITHER:
 *   1. Internal cron Bearer (`CRON_SECRET`, verified via `crypto.timingSafeEqual`), OR
 *   2. Verified Staff session (`WAITLIST_ROLES`, scoped to `staff.venue_id`).
 *
 * Scans `commander_waitlist` rows where:
 *   `status = 'called'`
 *   AND `webpush_ack_at IS NULL`
 *   AND `sms_failover_sent_at IS NULL`
 *   AND `sms_failover_due_at <= now()`
 *
 * Respects `commander_sms_opt_outs` (`opted_out = true`) and carrier suppression,
 * atomically claims each due row via `sms_failover_sent_at = now()`, and fires
 * the Twilio SMS failover via `recordSeatSms`.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, signWaitlistSelfToken } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, WAITLIST_ROLES } from '../../../src/lib/commander/roleGuard';
import { recordSeatSms } from '../../../src/lib/commander/waitlistCallDelivery';
import { readRoomGameCatalog, roomGameTitle } from '../../../src/lib/commander/roomGameNames';
import { loadVenueSettings } from '../../../src/lib/commander/venueSettings';
import { planSeatCallNotifications } from '../../../src/lib/commander/seatCallNotify';
import { callWindowMinutes } from '../../../src/lib/commander/waitlistDeadline';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/process-failover');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function verifyCronBearer(req) {
  const configured = String(process.env.CRON_SECRET || '').trim();
  if (!configured) return false;

  const authHeader = String(req.headers?.authorization || '').trim();
  const cronHeader = String(req.headers?.['x-cron-secret'] || '').trim();
  const candidate = authHeader.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length).trim()
    : cronHeader;

  if (!candidate) return false;
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(configured, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizePhoneDigits10(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) return digits;
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits.length > 10 ? digits.slice(-10) : '';
}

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

    const isCron = verifyCronBearer(req);
    let staff = null;

    if (!isCron) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
      staff = await guardStaff(req, res);
      if (!staff) return;
      if (denyUnlessRole(res, staff, WAITLIST_ROLES, 'Processing Waitlist SMS Failover')) return;
    }

    const rawVenueId = req.body?.venue_id ?? req.query?.venue_id ?? (staff ? staff.venue_id : null);
    if (staff && rawVenueId !== null && rawVenueId !== undefined && rawVenueId !== '') {
      if (denyCrossVenue(res, staff, { venue_id: rawVenueId }, 'Waitlist SMS Failover')) return;
    }

    const rawWaitlistId = req.body?.waitlist_id ?? req.query?.waitlist_id ?? null;
    const waitlistId = rawWaitlistId !== null && rawWaitlistId !== undefined && String(rawWaitlistId).trim() !== ''
      ? String(rawWaitlistId).trim()
      : null;
    if (waitlistId && !UUID_RE.test(waitlistId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'waitlist_id Must Be A Valid UUID' },
      });
    }
    const forceManual = Boolean(waitlistId && req.body?.force_manual === true);

    const supabase = getSupabase();
    const nowIso = new Date().toISOString();

    let dueQuery = supabase
      .from('commander_waitlist')
      .select('*')
      .eq('status', 'called')
      .is('webpush_ack_at', null)
      .is('sms_failover_sent_at', null);

    if (waitlistId) {
      dueQuery = dueQuery.eq('id', waitlistId);
    }
    if (!forceManual) {
      dueQuery = dueQuery
        .lte('sms_failover_due_at', nowIso)
        .order('sms_failover_due_at', { ascending: true });
    }
    dueQuery = dueQuery.limit(waitlistId ? 1 : 100);

    if (rawVenueId !== null && rawVenueId !== undefined && String(rawVenueId).trim() !== '') {
      dueQuery = dueQuery.eq('venue_id', Number(rawVenueId));
    }

    const { data: candidates, error: listErr } = await dueQuery;
    if (listErr) {
      console.warn('[waitlist/process-failover] query failed:', listErr.message || listErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Query Pending SMS Failovers' },
      });
    }

    const dueRows = (Array.isArray(candidates) ? candidates : []).filter((r) => {
      if (!r) return false;
      if (staff && String(r.venue_id) !== String(staff.venue_id)) return false;
      if (forceManual && String(r.id) === waitlistId) return true;
      return Boolean(r.sms_failover_due_at && Date.parse(String(r.sms_failover_due_at)) <= Date.parse(nowIso));
    });

    if (dueRows.length === 0) {
      return res.status(200).json({
        success: true,
        data: {
          scanned: 0,
          sent: 0,
          suppressed_opt_out: 0,
          no_phone: 0,
          results: [],
        },
      });
    }

    // Preload opt-outs for all candidate 10-digit phone numbers in one batch
    const digits10List = Array.from(
      new Set(dueRows.map((r) => normalizePhoneDigits10(r.player_phone)).filter(Boolean))
    );
    const optedOutDigits = new Set();
    if (digits10List.length > 0) {
      const { data: optOutRows, error: optErr } = await supabase
        .from('commander_sms_opt_outs')
        .select('phone_digits10, opted_out')
        .in('phone_digits10', digits10List);
      if (!optErr && Array.isArray(optOutRows)) {
        for (const o of optOutRows) {
          if (o?.opted_out === true && o.phone_digits10) {
            optedOutDigits.add(String(o.phone_digits10));
          }
        }
      }
    }

    const venueCache = new Map();
    const getVenueMeta = async (venueId) => {
      const key = String(venueId);
      if (venueCache.has(key)) return venueCache.get(key);
      const [{ data: venue, error: venueErr }, settings, catalog] = await Promise.all([
        supabase.from('poker_venues').select('id, name, auto_text_enabled').eq('id', venueId).maybeSingle(),
        loadVenueSettings(venueId, supabase).catch(() => ({})),
        readRoomGameCatalog(supabase, venueId).catch(() => []),
      ]);
      if (venueErr) console.warn('[waitlist/process-failover] venue lookup warning:', venueErr.message);
      const meta = {
        venueName: venue?.name || 'Your Poker Room',
        autoText: !venue || venue.auto_text_enabled !== false,
        settings: settings || {},
        catalog: catalog || [],
      };
      venueCache.set(key, meta);
      return meta;
    };

    let sentCount = 0;
    let suppressedOptOutCount = 0;
    let noPhoneCount = 0;
    const results = [];

    for (const row of dueRows) {
      // Atomic CAS claim so concurrent cron/staff sweeps never double-send Twilio SMS
      const { data: claimed, error: claimErr } = await supabase
        .from('commander_waitlist')
        .update({ sms_failover_sent_at: nowIso })
        .eq('id', row.id)
        .eq('venue_id', row.venue_id)
        .eq('status', 'called')
        .is('webpush_ack_at', null)
        .is('sms_failover_sent_at', null)
        .select()
        .maybeSingle();

      if (claimErr || !claimed) {
        continue;
      }

      if (!row.player_phone) {
        noPhoneCount += 1;
        results.push({ waitlist_id: row.id, outcome: 'no_phone' });
        continue;
      }

      const d10 = normalizePhoneDigits10(row.player_phone);
      if (d10 && optedOutDigits.has(d10)) {
        suppressedOptOutCount += 1;
        results.push({ waitlist_id: row.id, outcome: 'suppressed_opt_out' });
        continue;
      }

      const venueMeta = await getVenueMeta(row.venue_id);
      const timeoutMinutes = callWindowMinutes(row, Number(venueMeta.settings?.call_timeout_minutes) || 5);
      const gameLabel = roomGameTitle(venueMeta.catalog, row.game_type, row.stakes);
      // Pass last_called_at: null to planSeatCallNotifications because the initial
      // WebPush-first seat call deferred SMS rather than sending one, so the room's
      // 2-minute recall SMS cooldown must not suppress the 45-second failover SMS.
      const plan = planSeatCallNotifications({
        settings: venueMeta.settings,
        entry: { ...row, last_called_at: null },
        venueName: venueMeta.venueName,
        timeoutMinutes,
      });

      let statusLinkSuffix = '';
      try {
        const selfToken = signWaitlistSelfToken(row.id);
        if (selfToken) {
          statusLinkSuffix = ` Status: https://commander.smarter.poker/commander/waitlist/status/${encodeURIComponent(String(row.id))}?k=${encodeURIComponent(selfToken)}`;
        }
      } catch { /* non-fatal in test mocks */ }

      const smsOutcome = await recordSeatSms(supabase, claimed, {
        message: `${plan.smsBody} (${gameLabel})${statusLinkSuffix}`,
        enabled: Boolean(plan.sendSms && venueMeta.autoText),
      });

      if (smsOutcome === 'sent') sentCount += 1;
      else if (smsOutcome === 'suppressed') suppressedOptOutCount += 1;
      results.push({ waitlist_id: row.id, outcome: smsOutcome });
    }

    return res.status(200).json({
      success: true,
      data: {
        scanned: dueRows.length,
        sent: sentCount,
        suppressed_opt_out: suppressedOptOutCount,
        no_phone: noPhoneCount,
        results,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* non-fatal */ }
    console.warn('[waitlist/process-failover] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
