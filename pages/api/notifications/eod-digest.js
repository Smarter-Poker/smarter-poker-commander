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
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';
import { sendSMS, isTwilioConfigured } from '../../../src/lib/commander/twilio';
import { normalizePhoneNumber } from '../../../src/lib/commander/notifications';
import { noteWrite } from '../../../src/lib/commander/writeGuard';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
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

async function aggregateVenueDaySummary(supabase, venueId, businessDate, timeZone) {
  const range = businessDayRange(businessDate, timeZone);
  const [cashRes, tablesRes, compsRes, tourneysRes] = await Promise.all([
    supabase
      .from('commander_cash_transactions')
      .select('id, type, amount, payment_method, voided_at, created_at')
      .eq('venue_id', venueId)
      .gte('created_at', range.start)
      .lt('created_at', range.end)
      .limit(2000),
    supabase
      .from('commander_tables')
      .select('id, status, mode')
      .eq('venue_id', venueId)
      .limit(250),
    supabase
      .from('commander_member_comp_log')
      .select('type, amount, created_at')
      .eq('venue_id', venueId)
      .gte('created_at', range.start)
      .lt('created_at', range.end)
      .limit(2000),
    supabase
      .from('commander_tournaments')
      .select('id, buyin_fee, current_entries, created_at')
      .eq('venue_id', venueId)
      .gte('created_at', range.start)
      .lt('created_at', range.end)
      .limit(100),
  ]);

  if (cashRes?.error) {
    console.warn('[eod-digest] cash transactions query warning:', cashRes.error.message || cashRes.error);
  }
  if (tablesRes?.error) {
    console.warn('[eod-digest] tables query warning:', tablesRes.error.message || tablesRes.error);
  }

  const cashRows = Array.isArray(cashRes?.data) ? cashRes.data : [];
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

  const compRows = Array.isArray(compsRes?.data) ? compsRes.data : [];
  const compsRedeemed = roundMoney(
    compRows
      .filter((c) => c && (c.type === 'redeem' || c.type === 'award' || c.type === 'auto_hourly'))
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
    const timeZone = await fetchVenueTimeZone(supabase, venueId);
    const businessDate = body.date && isDateKey(String(body.date))
      ? String(body.date)
      : businessDateKey(new Date(), timeZone);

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
      : await aggregateVenueDaySummary(supabase, venueId, businessDate, timeZone);

    const digestText = formatEodDigestText(effectiveSummary, { venueName, businessDate });

    const requestedPhones = parseRecipientPhones(body.recipients);
    const recipientPhones = requestedPhones.length > 0
      ? requestedPhones
      : parseRecipientPhones(savedRecipients);

    let sentCount = 0;
    let channel = 'log_only';

    if (isTwilioConfigured() && recipientPhones.length > 0) {
      for (const phone of recipientPhones) {
        const smsRes = await sendSMS(phone, digestText);
        if (smsRes?.success) {
          sentCount += 1;
        }
      }
      if (sentCount > 0) {
        channel = 'sms';
      }
    }

    // Always record immutable audit trail in commander_activity_log
    try {
      noteWrite(await supabase.from('commander_activity_log').insert({
        venue_id: venueId,
        event_type: 'eod_digest',
        message: channel === 'sms'
          ? `Executive EOD Digest (${businessDate}) Sent Via SMS To ${sentCount} Recipient(s)`
          : `Executive EOD Digest (${businessDate}) Logged`,
        detail: digestText.slice(0, 500),
        actor_id: staff.id || staff.user_id || null,
        actor_name: staff.display_name || staff.name || 'Manager',
        metadata: {
          business_date: businessDate,
          channel,
          sent_count: sentCount,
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
