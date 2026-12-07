/**
 * The weekly owner email: one plain summary of a room's last full week
 * (Monday through Sunday, in the room's own time zone), sent to the room's
 * owners on Monday morning. Pure functions here; the route that gathers the
 * numbers and sends is pages/api/internal/weekly-owner-report.js.
 */
import { addDaysToKey, startOfWeekKey, formatDateKey } from './businessDate';

export const WEEKLY_EMAIL_ACTION = 'weekly_owner_email';
export const OWNER_EMAIL_SETTING = 'owner_email_reports_enabled';

const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/** The last full Monday-to-Sunday week before `todayKey`, and the one before it. */
export function lastFullWeek(todayKey) {
  const thisMonday = startOfWeekKey(todayKey, 1);
  const end = addDaysToKey(thisMonday, -1);
  const start = addDaysToKey(thisMonday, -7);
  return { start, end, prevStart: addDaysToKey(start, -7), prevEnd: addDaysToKey(start, -1) };
}

/** A room with nothing at all in the week gets no email. */
export function weekHasActivity(m) {
  if (!m) return false;
  return (Number(m.total_players) || 0) > 0
    || (Number(m.table_hours) || 0) > 0
    || (Number(m.tournaments_run) || 0) > 0
    || (Number(m.revenue) || 0) > 0;
}

/** Owner emails for a room: active owner rows plus any extra addresses saved in settings. */
export function collectOwnerEmails(ownerRows = [], authEmailsById = {}, extra = []) {
  const out = [];
  const seen = new Set();
  const push = (v) => {
    const e = String(v || '').trim().toLowerCase();
    if (!e || !EMAIL_RE.test(e) || seen.has(e)) return;
    seen.add(e);
    out.push(e);
  };
  for (const row of ownerRows) {
    push(row?.email);
    push(authEmailsById[row?.linked_user_id]);
    push(authEmailsById[row?.user_id]);
  }
  for (const e of Array.isArray(extra) ? extra : []) push(typeof e === 'string' ? e : e?.email);
  return out.slice(0, 10);
}

/** Read a room's owner emails (staff rows, their sign-in emails, saved extras). */
export async function fetchOwnerEmails(sb, venueId, extra) {
  const { data: owners, error } = await sb
    .from('commander_staff')
    .select('id, email, linked_user_id, user_id')
    .eq('venue_id', venueId)
    .eq('role', 'owner')
    .eq('is_active', true)
    .limit(10);
  if (error) throw error;
  const authEmails = {};
  for (const row of owners || []) {
    for (const uid of [row.linked_user_id, row.user_id]) {
      if (!uid || authEmails[uid] !== undefined) continue;
      try {
        const { data } = await sb.auth.admin.getUserById(uid);
        authEmails[uid] = data?.user?.email || null;
      } catch {
        authEmails[uid] = null;
      }
    }
  }
  return collectOwnerEmails(owners || [], authEmails, extra);
}

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function usd(n) {
  const v = Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
  return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function change(cur, prev) {
  const c = Number(cur) || 0;
  const p = Number(prev) || 0;
  if (p === 0 && c === 0) return 'Same As The Week Before';
  if (p === 0) return 'Nothing The Week Before';
  const pct = Math.round(((c - p) / p) * 100);
  if (pct === 0) return 'Same As The Week Before';
  return `${pct > 0 ? 'Up' : 'Down'} ${Math.abs(pct)}% From The Week Before`;
}

/**
 * Build the subject, HTML and text for one room's week.
 * @param {{venueName: string, week: {start: string, end: string}, current: object, prev: object}} input
 */
export function buildWeeklyOwnerEmail({ venueName, week, current, prev }) {
  const name = String(venueName || 'Your Poker Room').slice(0, 80);
  const range = `${formatDateKey(week.start, { month: 'short', day: 'numeric' })} - ${formatDateKey(week.end)}`;
  const rb = current.revenue_breakdown || {};
  const rows = [
    ['House Revenue', usd(current.revenue), change(current.revenue, prev?.revenue)],
    ['Players', String(current.total_players || 0), change(current.total_players, prev?.total_players)],
    ['Table Hours', String(current.table_hours || 0), change(current.table_hours, prev?.table_hours)],
    ['Tournaments Run', String(current.tournaments_run || 0), change(current.tournaments_run, prev?.tournaments_run)],
  ];
  const detail = [
    ['Time Charges', usd(rb.time_revenue)],
    ['Memberships', usd(rb.membership_revenue)],
    ['Tournament Fees', usd(rb.tournament_fees)],
    ['Tournament Prize Pools (Paid To Players)', usd(rb.tournament_prize_pools)],
    ['Cash Game Players', String(current.cash_players || 0)],
    ['Tournament Entries', String(current.tournament_entries || 0)],
  ];
  const subject = `${name}: Your Week (${range})`;
  const td = 'padding:10px 12px;border-bottom:1px solid #E5E7EB;font-size:15px;color:#1F2937';
  const html = `
<div style="font-family:Inter,-apple-system,Segoe UI,sans-serif;max-width:600px;margin:0 auto;background:#FFFFFF">
  <div style="background:#1981EC;padding:20px 24px">
    <div style="color:#FFFFFF;font-size:13px;letter-spacing:.04em">CLUB COMMANDER</div>
    <div style="color:#FFFFFF;font-size:22px;font-weight:700;margin-top:4px">${esc(name)}</div>
    <div style="color:#DBEAFE;font-size:14px;margin-top:2px">Week Of ${esc(range)}</div>
  </div>
  <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse">
    ${rows.map(([k, v, c]) => `<tr><td style="${td}">${esc(k)}</td><td style="${td};font-weight:700;text-align:right">${esc(v)}</td><td style="${td};color:#6B7280;font-size:13px;text-align:right">${esc(c)}</td></tr>`).join('')}
  </table>
  <div style="padding:18px 24px 6px;font-size:13px;color:#6B7280;letter-spacing:.04em">THE DETAIL</div>
  <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse">
    ${detail.map(([k, v]) => `<tr><td style="${td}">${esc(k)}</td><td style="${td};text-align:right">${esc(v)}</td></tr>`).join('')}
  </table>
  <div style="padding:20px 24px">
    <a href="https://commander.smarter.poker/commander/reports" style="display:inline-block;background:#1981EC;color:#FFFFFF;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:600;font-size:15px">Open Full Reports</a>
  </div>
  <div style="padding:0 24px 24px;font-size:12px;color:#9CA3AF;line-height:1.5">
    House revenue is time charges, memberships and tournament fees. Chips bought and prize pools are player money and are not counted as revenue.<br/>
    This report is sent to room owners every Monday. A manager can turn it off in Settings, under Notifications, with the Owner Email Reports switch.
  </div>
</div>`.trim();
  const text = [
    `${name} - Week Of ${range}`,
    '',
    ...rows.map(([k, v, c]) => `${k}: ${v} (${c})`),
    '',
    ...detail.map(([k, v]) => `${k}: ${v}`),
    '',
    'Full reports: https://commander.smarter.poker/commander/reports',
    'A manager can turn this report off in Settings, under Notifications.',
  ].join('\n');
  return { subject, html, text };
}
