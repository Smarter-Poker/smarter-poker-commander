/**
 * Executive End-Of-Day Digest API
 * POST /api/commander/notifications/eod-digest
 *
 * Formats a concise Executive Close-Day Digest (Date, Venue Name, Time Revenue,
 * Memberships, Tournament Fees, Comps, Peak/Active Tables, Cage Net), optionally
 * dispatches SMS via Twilio when configured and recipients exist, and always
 * records an immutable audit trail entry in commander_activity_log.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { sendSMS, isTwilioConfigured } from '../../../src/lib/commander/twilio';
import { normalizePhoneNumber } from '../../../src/lib/commander/notifications';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { sendCommanderEmail, emailConfigured } from '../../../src/lib/commander/emailSender';
import { fetchOwnerEmails, OWNER_EMAIL_SETTING } from '../../../src/lib/commander/weeklyOwnerReport';
import { escapeHtml } from '../../../src/lib/commander/reportExport';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isSmsNumberSuppressed } from '../../../src/lib/commander/smsSafety';
import { checkSmsDestination } from '../../../src/lib/commander/smsSendGuard';

export const EOD_DIGEST_SMS_BUDGET = Object.freeze({
  endpoint: 'notifications/eod-digest:sms:venue',
  max: 10,
  windowMinutes: 60,
  lockoutMinutes: 60,
});

async function checkEodSmsVenueBudget(supabase, venueId) {
  try {
    const { data, error } = await supabase.rpc('fn_rate_limit_hit', {
      p_identifier: `venue:${venueId}`,
      p_endpoint: EOD_DIGEST_SMS_BUDGET.endpoint,
      p_max_requests: EOD_DIGEST_SMS_BUDGET.max,
      p_window_minutes: EOD_DIGEST_SMS_BUDGET.windowMinutes,
      p_lockout_minutes: EOD_DIGEST_SMS_BUDGET.lockoutMinutes,
      p_identifier_type: 'venue',
    });
    if (error || !data || typeof data.allowed !== 'boolean') {
      return { unavailable: true };
    }
    if (data.allowed === false) {
      return { allowed: false, retryAfter: Math.max(1, Number(data.retry_after) || 3600) };
    }
    return { allowed: true };
  } catch {
    return { unavailable: true };
  }
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('notifications/eod-digest');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function formatUsd(value) {
  const n = roundMoney(value);
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function parseRecipientPhones(rawRecipients) {
  const items = [];
  if (Array.isArray(rawRecipients)) {
    for (const entry of rawRecipients) {
      if (typeof entry === 'string') items.push(entry);
      else if (entry && typeof entry === 'object' && typeof entry.phone === 'string') {
        items.push(entry.phone);
      }
    }
  } else if (typeof rawRecipients === 'string') {
    for (const part of rawRecipients.split(/[,;\n]+/)) {
      if (part.trim()) items.push(part.trim());
    }
  }

  const normalized = [];
  const seen = new Set();
  for (const raw of items) {
    const e164 = normalizePhoneNumber(raw);
    if (e164 && !seen.has(e164)) {
      seen.add(e164);
      normalized.push(e164);
    }
    if (normalized.length >= 20) break;
  }
  return normalized;
}

export function formatEodDigestText(summary = {}, meta = {}) {
  const venueName = String(meta.venueName || summary.venue_name || 'Poker Room').trim();
  const businessDate = String(meta.businessDate || summary.date || '').trim();
  const timeRev = roundMoney(summary.time_revenue ?? summary.total_time_sales ?? 0);
  const membershipRev = roundMoney(summary.membership_revenue ?? summary.total_memberships ?? 0);
  const tournamentFees = roundMoney(summary.tournament_fees ?? summary.tournament_revenue ?? 0);
  const compsVal = roundMoney(summary.comps_redeemed ?? summary.comps_awarded ?? 0);
  const tablesVal = Number.isFinite(Number(summary.peak_tables ?? summary.active_tables))
    ? Math.max(0, Math.round(Number(summary.peak_tables ?? summary.active_tables)))
    : 0;
  const totalIn = roundMoney(summary.total_cash_in ?? summary.total_buy_ins ?? 0);
  const totalOut = roundMoney(summary.total_cash_out ?? summary.total_cash_outs ?? 0);
  const cageNet = summary.cage_net !== undefined && summary.cage_net !== null
    ? roundMoney(summary.cage_net)
    : summary.net_drop !== undefined && summary.net_drop !== null
      ? roundMoney(summary.net_drop)
      : roundMoney(totalIn - totalOut);

  return [
    `${venueName} EOD Digest (${businessDate})`,
    `Time Revenue: ${formatUsd(timeRev)} | Memberships: ${formatUsd(membershipRev)} | Tournament Fees: ${formatUsd(tournamentFees)}`,
    `Comps: ${formatUsd(compsVal)} | Tables: ${tablesVal} | Cage Net: ${formatUsd(cageNet)}`,
  ].join('\n');
}

async function aggregateVenueDaySummary(supabase, venueId, businessDate, timeZone, rolloverHour = 0) {
  const range = businessDayRange(businessDate, timeZone, rolloverHour);
  const [cashRead, tablesRes, compsRead, compVoidsRead, tourneysRes] = await Promise.all([
    readAllPages(
      () => supabase
        .from('commander_cash_transactions')
        .select('id, type, amount, payment_method, voided_at, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', range.start)
        .lt('created_at', range.end),
      { maxRows: 50000 }
    ),
    supabase
      .from('commander_tables')
      .select('id, status, mode')
      .eq('venue_id', venueId)
      .limit(250),
    readAllPages(
      () => supabase
        .from('commander_member_comp_log')
        .select('id, type, amount, notes, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', range.start)
        .lt('created_at', range.end),
      { maxRows: 50000 }
    ),
    readAllPages(
      () => supabase
        .from('commander_member_comp_log')
        .select('id, type, notes, created_at')
        .eq('venue_id', venueId)
        .eq('type', 'void')
        .gte('created_at', range.start),
      { maxRows: 50000 }
    ),
    supabase
      .from('commander_tournaments')
      .select('id, buyin_fee, current_entries, created_at')
      .eq('venue_id', venueId)
      .gte('created_at', range.start)
      .lt('created_at', range.end)
      .limit(100),
  ]);

  if (tablesRes?.error) throw tablesRes.error;
  if (tourneysRes?.error) throw tourneysRes.error;

  const cashRows = cashRead.rows || [];
  const activeCash = cashRows.filter(
    (t) => t && !t.voided_at && t.type !== 'void' && t.type !== 'refund'
  );

  let timeRevenue = 0;
  let membershipRevenue = 0;
  let buyInsOnly = 0;
  let totalCashOut = 0;

  for (const tx of activeCash) {
    const amt = parseFloat(tx.amount) || 0;
    if (tx.type === 'time_purchase') timeRevenue += amt;
    else if (tx.type === 'membership') membershipRevenue += amt;
    else if (tx.type === 'buy_in' || tx.type === 'add_on') buyInsOnly += amt;
    else if (tx.type === 'cash_out') totalCashOut += amt;
  }

  timeRevenue = roundMoney(timeRevenue);
  membershipRevenue = roundMoney(membershipRevenue);
  totalCashOut = roundMoney(totalCashOut);
  const totalCashIn = roundMoney(buyInsOnly + timeRevenue + membershipRevenue);
  const cageNet = roundMoney(totalCashIn - totalCashOut);

  const tableRows = Array.isArray(tablesRes?.data) ? tablesRes.data : [];
  const activeTables = tableRows.filter(
    (t) => ['in_use', 'reserved'].includes(t?.status) && t?.mode !== 'inactive'
  ).length;

  const compRows = compsRead.rows || [];
  const voidedCompIds = new Set();
  for (const row of [...compRows, ...(compVoidsRead.rows || [])]) {
    if (!row || row.type !== 'void') continue;
    const match = String(row.notes || '').match(/VOID-REF:([^\s|]+)/);
    if (match && match[1]) voidedCompIds.add(String(match[1]));
  }
  const compsRedeemed = roundMoney(
    compRows
      .filter((c) => c && c.type === 'redeem' && (!c.id || !voidedCompIds.has(String(c.id))))
      .reduce((sum, c) => sum + Math.abs(Number(c.amount) || 0), 0)
  );

  const tourneyRows = Array.isArray(tourneysRes?.data) ? tourneysRes.data : [];
  const tournamentFees = roundMoney(
    tourneyRows.reduce(
      (sum, t) => sum + (Number(t.buyin_fee) || 0) * Math.max(0, Number(t.current_entries) || 0),
      0
    )
  );

  return {
    date: businessDate,
    time_revenue: timeRevenue,
    membership_revenue: membershipRevenue,
    tournament_fees: tournamentFees,
    comps_redeemed: compsRedeemed,
    active_tables: activeTables,
    peak_tables: activeTables,
    total_cash_in: totalCashIn,
    total_cash_out: totalCashOut,
    cage_net: cageNet,
  };
}

// Auth: MANAGER / OWNER / ADMIN (guardManager)
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardManager(req, res);
    if (!staff) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = parseInt(body.venue_id ?? staff.venue_id, 10);
    if (!Number.isInteger(venueId)) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const businessDate = body.date && isDateKey(String(body.date))
      ? String(body.date)
      : businessDateKey(new Date(), timeZone, rolloverHour);

    // Fetch venue name and optional saved digest recipients cleanly
    const [venueRes, settingsRes] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name')
        .eq('id', venueId)
        .maybeSingle(),
      supabase
        .from('commander_venue_settings')
        .select('*')
        .eq('venue_id', venueId)
        .maybeSingle(),
    ]);

    const venueName = venueRes?.data?.name || staff.venue_name || 'Poker Room';
    const settingsRow = settingsRes?.data && typeof settingsRes.data === 'object' ? settingsRes.data : {};
    const savedRecipients =
      settingsRow.eod_digest_recipients ??
      settingsRow.desk_customization?.eod_digest_recipients ??
      [];

    // Use provided summary or aggregate today's business-date totals from DB
    const hasSummary = body.summary && typeof body.summary === 'object' && Object.keys(body.summary).length > 0;
    const effectiveSummary = hasSummary
      ? {
          date: businessDate,
          time_revenue: roundMoney(body.summary.time_revenue ?? body.summary.total_time_sales ?? 0),
          membership_revenue: roundMoney(body.summary.membership_revenue ?? body.summary.total_memberships ?? 0),
          tournament_fees: roundMoney(body.summary.tournament_fees ?? body.summary.tournament_revenue ?? 0),
          comps_redeemed: roundMoney(body.summary.comps_redeemed ?? body.summary.comps_awarded ?? 0),
          peak_tables: Math.max(0, Math.round(Number(body.summary.peak_tables ?? body.summary.active_tables ?? 0) || 0)),
          total_cash_in: roundMoney(body.summary.total_cash_in ?? body.summary.total_buy_ins ?? 0),
          total_cash_out: roundMoney(body.summary.total_cash_out ?? body.summary.total_cash_outs ?? 0),
          cage_net: body.summary.cage_net !== undefined && body.summary.cage_net !== null
            ? roundMoney(body.summary.cage_net)
            : body.summary.net_drop !== undefined && body.summary.net_drop !== null
              ? roundMoney(body.summary.net_drop)
              : roundMoney(
                  (Number(body.summary.total_cash_in ?? body.summary.total_buy_ins ?? 0) || 0) -
                  (Number(body.summary.total_cash_out ?? body.summary.total_cash_outs ?? 0) || 0)
                ),
        }
      : await aggregateVenueDaySummary(supabase, venueId, businessDate, timeZone, rolloverHour);

    const digestText = formatEodDigestText(effectiveSummary, { venueName, businessDate });

    const requestedPhones = parseRecipientPhones(body.recipients);
    const recipientPhones = requestedPhones.length > 0
      ? requestedPhones
      : parseRecipientPhones(savedRecipients);

    let sentCount = 0;
    let skippedCount = 0;
    let channel = 'log_only';

    if (isTwilioConfigured() && recipientPhones.length > 0) {
      // H-36: Enforce durable Postgres fn_rate_limit_hit SMS budget + suppression + destination guard
      const eligiblePhones = [];
      for (const phone of recipientPhones) {
        const dest = checkSmsDestination(phone);
        if (!dest?.ok) {
          skippedCount += 1;
          continue;
        }
        if (await isSmsNumberSuppressed(supabase, phone)) {
          skippedCount += 1;
          continue;
        }
        eligiblePhones.push(phone);
      }

      if (eligiblePhones.length > 0) {
        const budget = await checkEodSmsVenueBudget(supabase, venueId);
        if (budget.unavailable) {
          return res.status(503).json({
            success: false,
            error: 'SMS Rate Limit Check Temporarily Unavailable',
          });
        }
        if (!budget.allowed) {
          res.setHeader('Retry-After', String(budget.retryAfter));
          return res.status(429).json({
            success: false,
            error: 'Hourly EOD Digest SMS Budget Exceeded For This Venue',
          });
        }

        for (const phone of eligiblePhones) {
          const smsRes = await sendSMS(phone, digestText);
          if (smsRes?.success) {
            sentCount += 1;
          }
        }
        if (sentCount > 0) {
          channel = 'sms';
        }
      }
    }

    // Owners also get the digest by email, unless the room switched it off.
    let emailCount = 0;
    const extConfig = settingsRow.desk_customization?.tc_config || {};
    if (emailConfigured() && extConfig[OWNER_EMAIL_SETTING] !== false) {
      try {
        const ownerEmails = await fetchOwnerEmails(supabase, venueId, extConfig.owner_report_emails);
        const lines = digestText.split('\n');
        const html = `<div style="font-family:Inter,-apple-system,Segoe UI,sans-serif;max-width:600px;margin:0 auto">`
          + `<div style="background:#1054AE;padding:18px 22px;color:#FFFFFF;font-size:20px;font-weight:700">${escapeHtml(lines[0] || 'End Of Day Digest')}</div>`
          + `<div style="padding:20px 22px;color:#1F2937;font-size:15px;line-height:1.7">${lines.slice(1).map((l) => escapeHtml(l)).join('<br/>')}</div>`
          + `<div style="padding:0 22px 22px;font-size:12px;color:#9CA3AF">Sent When The Day Was Closed. A manager can turn this off in Settings, under Notifications.</div></div>`;
        for (const to of ownerEmails) {
          const sent = await sendCommanderEmail({ to, subject: lines[0] || 'End Of Day Digest', html, text: digestText });
          if (sent.ok) emailCount += 1;
          else console.warn('[eod-digest] owner email failed:', sent.error);
        }
      } catch (emailErr) {
        console.warn('[eod-digest] owner email warning:', emailErr?.message || emailErr);
      }
    }
    if (emailCount > 0) channel = channel === 'sms' ? 'sms_and_email' : 'email';

    // Always record immutable audit trail in commander_activity_log
    try {
      noteWrite(await supabase.from('commander_activity_log').insert({
        venue_id: venueId,
        event_type: 'eod_digest',
        message: channel === 'log_only'
          ? `Executive EOD Digest (${businessDate}) Logged`
          : `Executive EOD Digest (${businessDate}) Sent To ${sentCount + emailCount} Recipient(s)`,
        detail: digestText.slice(0, 500),
        actor_id: staff.id || staff.user_id || null,
        actor_name: staff.display_name || staff.name || 'Manager',
        metadata: {
          business_date: businessDate,
          channel,
          sent_count: sentCount,
          email_count: emailCount,
          recipient_count: recipientPhones.length,
          summary: effectiveSummary,
        },
      }), 'notifications/eod-digest:commander_activity_log.insert');
    } catch (logErr) {
      console.warn('[eod-digest] activity log insert warning:', logErr?.message || logErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        sent_count: sentCount,
        email_count: emailCount,
        channel,
        digest_text: digestText,
        business_date: businessDate,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[eod-digest] API error:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
