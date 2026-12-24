/**
 * Time Clock API - Staff Clock-In / Clock-Out, Breaks & Manager Corrections
 * GET:   List time clock entries (today + overnight open shifts, or week/pay_period/custom range) + overtime rollup
 * POST:  Clock-In (badge scan, then the same person's 4-Digit PIN), Clock-Out, Start Break,
 *        or End Break (PIN or badge alone)
 * PATCH: Manager Force Clock-Out or Timecard Edit (audit logged)
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { trustedClientAddress } from '../../src/lib/trustedClientAddress';
import { guardStaff, verifyManagerSession } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { openPinGate } from '../../src/lib/commander/pinGuessBudget';
import { logAction, AuditActions } from '../../src/lib/commander/audit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import {
  addDaysToKey,
  businessDateKey,
  businessDayRange,
  isDateKey,
  startOfWeekKey,
} from '../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../src/lib/commander/venueTimeZone';
import { readAllPages } from '../../src/lib/commander/pagedRead';
import { hasRole, CASHIER_VIEW_ROLES } from '../../src/lib/commander/roleGuard';
import { isEnterableStaffPin, STAFF_PIN_ENTRY_MESSAGE } from '../../src/lib/commander/staffPinRules';
import { FORGOTTEN_SHIFT_MESSAGE, insertClockIn, isForgottenShift } from '../../src/lib/commander/staffShift';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import {
  assertCardMatchesVenue,
  escapeIlikeExact,
  parseScanPayload,
  lookupVenueMemberByScan,
} from '../../src/lib/commander/memberQrLookup';
import { resolveActiveStaffForMember } from '../../src/lib/commander/staffQrResolver';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('time-clock');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const DOUBLE_PUNCH_COOLDOWN_MS = 15 * 1000;
const PIN_MAX_PER_MINUTE = 8;
const PIN_WINDOW_MINUTES = 1;
const PIN_LOCKOUT_MINUTES = 5;

const BREAK_START_RE = /\[BREAK_START:([^\]]+)\]/;
const BREAK_MINS_RE = /\[BREAK_MINS:(\d+(?:\.\d+)?)\]/;

export function parseBreakMeta(row) {
  const rawNotes = typeof row?.notes === 'string' ? row.notes : '';
  const startMatch = BREAK_START_RE.exec(rawNotes);
  const minsMatch = BREAK_MINS_RE.exec(rawNotes);

  const breakStart = row?.break_start || (startMatch ? startMatch[1] : null);
  const breakMinutes = Number.isFinite(Number(row?.break_minutes))
    ? Math.max(0, Number(row.break_minutes))
    : (minsMatch ? Math.max(0, Number(minsMatch[1])) : 0);

  const cleanNotes = rawNotes
    .replace(BREAK_START_RE, '')
    .replace(BREAK_MINS_RE, '')
    .trim();

  return {
    on_break: Boolean(breakStart && !row?.clock_out),
    break_start: row?.clock_out ? null : breakStart,
    break_minutes: Math.round(breakMinutes),
    clean_notes: cleanNotes,
  };
}

export function encodeNotesWithBreak(cleanNotes, breakStart, breakMinutes) {
  const parts = [];
  const trimmed = String(cleanNotes || '').trim();
  if (trimmed) parts.push(trimmed);
  const mins = Math.max(0, Math.round(Number(breakMinutes) || 0));
  if (mins > 0) parts.push(`[BREAK_MINS:${mins}]`);
  if (breakStart) parts.push(`[BREAK_START:${breakStart}]`);
  return parts.join(' ').trim() || null;
}

export function computeNetHoursWorked(clockInIso, clockOutIso, breakMinutes = 0) {
  const startMs = new Date(clockInIso).getTime();
  const endMs = new Date(clockOutIso).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return 0;
  const grossMins = (endMs - startMs) / 60000;
  const netMins = Math.max(0, grossMins - Math.max(0, Number(breakMinutes) || 0));
  return Math.round((netMins / 60) * 100) / 100;
}

function isMissingColumnError(err) {
  if (!err) return false;
  const msg = String(err.message || '');
  return err.code === '42703' || err.code === 'PGRST204' || /column .* does not exist/i.test(msg);
}

/**
 * The time clock table has no column that can hold a break (no break_start,
 * break_minutes or notes), so a break punch cannot be stored. It used to throw
 * and answer 500 "Internal Server Error" on every Start Break. Say what is
 * actually wrong instead; the punch itself is untouched.
 */
export const BREAKS_UNAVAILABLE_MESSAGE = 'Breaks Cannot Be Recorded Yet - Clock Out And Back In For An Unpaid Break';
function breaksUnavailable(res) {
  return res.status(501).json({ success: false, error: BREAKS_UNAVAILABLE_MESSAGE, code: 'BREAKS_UNAVAILABLE' });
}

/**
 * Clocking in takes two things from the same person: their badge, then their
 * PIN (owner rule 2026-12-22). A PIN alone used to open a shift, so anyone who
 * knew a PIN could put its owner on the clock from anywhere. Clocking out and
 * breaks still take a PIN or a badge alone.
 */
export const CLOCK_IN_BADGE_REQUIRED_MESSAGE = 'Scan Your Badge First, Then Enter Your PIN To Clock In';
export const CLOCK_IN_PIN_REQUIRED_MESSAGE = 'Enter Your 4-Digit PIN To Clock In';
export const CLOCK_IN_PIN_MISMATCH_MESSAGE = 'That PIN Does Not Match This Badge';

async function safeUpdateEntry(sb, id, venueId, primaryPayload, fallbackPayload) {
  const first = await sb
    .from('commander_time_clock')
    .update(primaryPayload)
    .eq('id', id)
    .eq('venue_id', venueId)
    .select()
    .maybeSingle();

  if (!first.error) return first;
  if (!fallbackPayload || !isMissingColumnError(first.error)) return first;

  const second = await sb
    .from('commander_time_clock')
    .update(fallbackPayload)
    .eq('id', id)
    .eq('venue_id', venueId)
    .select()
    .maybeSingle();

  if (!second.error) return second;
  if (!isMissingColumnError(second.error)) return second;

  // Final minimal fallback without notes if notes column does not exist
  const { notes: _omit, ...minimal } = fallbackPayload;
  if (Object.keys(minimal).length === 0) return second;
  return sb
    .from('commander_time_clock')
    .update(minimal)
    .eq('id', id)
    .eq('venue_id', venueId)
    .select()
    .maybeSingle();
}

function getRateKey(req, venueId) {
  return `${trustedClientAddress(req)}:${venueId}`;
}

async function checkPinRateLimit(req, venueId) {
  try {
    const key = getRateKey(req, venueId);
    const { data, error } = await getSupabase().rpc('fn_rate_limit_hit', {
      p_identifier: key,
      p_endpoint: 'time-clock/pin',
      p_max_requests: PIN_MAX_PER_MINUTE,
      p_window_minutes: PIN_WINDOW_MINUTES,
      p_lockout_minutes: PIN_LOCKOUT_MINUTES,
    });
    if (error) return { ok: true };
    if (data && data.allowed === false) {
      return { ok: false, retry: data.retry_after || 60 };
    }
    return { ok: true };
  } catch {
    return { ok: true };
  }
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const _staff = await guardStaff(req, res);
    if (!_staff) return;

    const _scopeVenueId = req.method === 'GET' ? req.query.venue_id : req.body?.venue_id;
    if (_scopeVenueId && denyCrossVenue(res, _staff, { venue_id: _scopeVenueId }, 'Time Clock')) {
      return;
    }

    if (req.method === 'GET') return handleGet(req, res, _staff);
    if (req.method === 'POST') return handlePost(req, res, _staff);
    if (req.method === 'PATCH') return handlePatch(req, res);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, authStaff) {
  try {
    const { date, start_date, end_date, range = 'today' } = req.query;
    const venue_id = req.query.venue_id || authStaff?.venue_id;
    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }

    // Privileged staff (owner, manager, admin, gm, dualrate, floor, cashier) may view
    // all venue timecards; non-privileged roles (dealer, brush, security) are scoped to
    // their own shifts only so they can use /commander/time-clock without scraping peers.
    const canViewAllStaff = hasRole(authStaff, CASHIER_VIEW_ROLES);
    const selfStaffId = authStaff && authStaff !== true && authStaff.id ? authStaff.id : null;
    if (!canViewAllStaff && !selfStaffId) {
      return res.status(403).json({
        success: false,
        error: 'Time Clock Records Are Not Available For Your Role',
      });
    }

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venue_id);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);

    let startKey = todayKey;
    let endKey = todayKey;
    let includeOvernightOpen = true;

    if (start_date || end_date) {
      if (start_date && !isDateKey(String(start_date))) {
        return res.status(400).json({ success: false, error: 'Start Date Must Be YYYY-MM-DD' });
      }
      if (end_date && !isDateKey(String(end_date))) {
        return res.status(400).json({ success: false, error: 'End Date Must Be YYYY-MM-DD' });
      }
      startKey = String(start_date || end_date);
      endKey = String(end_date || start_date);
      includeOvernightOpen = endKey >= todayKey;
    } else if (range === 'week') {
      startKey = startOfWeekKey(todayKey, 0) || addDaysToKey(todayKey, -6);
      endKey = todayKey;
      includeOvernightOpen = true;
    } else if (range === 'pay_period') {
      startKey = addDaysToKey(todayKey, -13);
      endKey = todayKey;
      includeOvernightOpen = true;
    } else if (date) {
      if (!isDateKey(String(date))) {
        return res.status(400).json({ success: false, error: 'Date Must Be YYYY-MM-DD' });
      }
      startKey = String(date);
      endKey = String(date);
      includeOvernightOpen = startKey === todayKey;
    }

    const startBounds = businessDayRange(startKey, timeZone, rolloverHour);
    const endBounds = businessDayRange(endKey, timeZone, rolloverHour);
    if (!startBounds || !endBounds) {
      return res.status(400).json({ success: false, error: 'Invalid Date Range' });
    }

    const rangeStartIso = startBounds.start;
    // Overtime is weekly, so the week the range opens in is read from its
    // Sunday. Those earlier shifts only fill the 40 hours; they are not listed.
    const weekStartIso = businessDayRange(startOfWeekKey(startKey, 0) || startKey, timeZone, rolloverHour)?.start || rangeStartIso;
    const rangeEndIso = new Date(new Date(endBounds.end).getTime() - 1).toISOString();

    const rangeRead = readAllPages(() => {
      let q = getSupabase()
        .from('commander_time_clock')
        .select('*')
        .eq('venue_id', venue_id)
        .gte('clock_in', weekStartIso)
        .lte('clock_in', rangeEndIso);
      if (!canViewAllStaff) q = q.eq('staff_id', selfStaffId);
      return q;
    }, { maxRows: 50000 });

    // Overnight shift fix (TC-P0-6): always pull open shifts (clock_out IS NULL)
    // when viewing today or a range covering today so staff who clocked in before
    // midnight stay visible as On Shift past midnight.
    const openRead = includeOvernightOpen
      ? readAllPages(() => {
          let q = getSupabase()
            .from('commander_time_clock')
            .select('*')
            .eq('venue_id', venue_id)
            .is('clock_out', null);
          if (!canViewAllStaff) q = q.eq('staff_id', selfStaffId);
          return q;
        }, { maxRows: 50000 })
      : Promise.resolve({ rows: [] });

    const [rangeResult, openResult] = await Promise.all([rangeRead, openRead]);

    const mergedMap = new Map();
    for (const row of openResult.rows || []) {
      mergedMap.set(row.id, row);
    }
    const rangeStartMs = Date.parse(rangeStartIso);
    const earlierThisWeek = (rangeResult.rows || []).filter((row) => Date.parse(row.clock_in) < rangeStartMs);
    for (const row of rangeResult.rows || []) {
      if (Date.parse(row.clock_in) >= rangeStartMs) mergedMap.set(row.id, row);
    }
    const mergedRows = [...mergedMap.values()].sort(
      (a, b) => new Date(b.clock_in).getTime() - new Date(a.clock_in).getTime()
    );

    const staffIds = [...new Set(mergedRows.map((e) => e.staff_id).filter(Boolean))];
    let staffMap = {};
    if (staffIds.length > 0) {
      const STAFF_CHUNK_SIZE = 200;
      for (let i = 0; i < staffIds.length; i += STAFF_CHUNK_SIZE) {
        const chunk = staffIds.slice(i, i + STAFF_CHUNK_SIZE);
        const { data: staffList, error: staffListErr } = await getSupabase()
          .from('commander_staff')
          .select('id, display_name, role, qr_code')
          .eq('venue_id', venue_id)
          .in('id', chunk);
        if (staffListErr) {
          console.error('[time-clock] Staff enrichment error:', staffListErr.message || staffListErr);
          break;
        }
        for (const s of staffList || []) {
          staffMap[s.id] = s;
        }
      }
    }

    const entries = mergedRows.map((row) => {
      const meta = parseBreakMeta(row);
      const clockInDayKey = businessDateKey(new Date(row.clock_in), timeZone, rolloverHour);
      return {
        ...row,
        staff_name: staffMap[row.staff_id]?.display_name || 'Unknown',
        staff_role: staffMap[row.staff_id]?.role || 'unknown',
        on_break: meta.on_break,
        break_start: meta.break_start,
        break_minutes: meta.break_minutes,
        clean_notes: meta.clean_notes,
        is_forgotten: isForgottenShift(row),
        is_overnight: Boolean(!row.clock_out && !isForgottenShift(row) && clockInDayKey && clockInDayKey < todayKey),
      };
    });

    // Per-employee rollup + weekly >40h overtime computation
    const byStaffMap = new Map();

    for (const entry of entries) {
      const sid = String(entry.staff_id);
      if (!byStaffMap.has(sid)) {
        byStaffMap.set(sid, {
          staff_id: entry.staff_id,
          staff_name: entry.staff_name,
          staff_role: entry.staff_role,
          shifts: 0,
          total_hours: 0,
          regular_hours: 0,
          overtime_hours: 0,
          break_minutes: 0,
          on_shift: false,
        });
      }
      const agg = byStaffMap.get(sid);
      agg.shifts += 1;
      agg.break_minutes += entry.break_minutes || 0;
      if (!entry.clock_out && !entry.is_forgotten) agg.on_shift = true;

      const hrs = parseFloat(entry.hours_worked || 0) || 0;
      if (hrs > 0) {
        agg.total_hours += hrs;
      }
    }

    // Regular vs overtime: hours past 40 in a Sunday week, in the order worked.
    // Only the overtime falling on a listed shift is reported.
    const overtimeByStaff = new Map();
    const staffWeekHours = new Map(); // `${staff_id}:${weekStart}` -> hours so far
    const weekShifts = [...entries, ...earlierThisWeek]
      .sort((a, b) => Date.parse(a.clock_in) - Date.parse(b.clock_in));
    for (const shift of weekShifts) {
      const hrs = parseFloat(shift.hours_worked || 0) || 0;
      if (hrs <= 0) continue;
      const sid = String(shift.staff_id);
      const dayK = businessDateKey(new Date(shift.clock_in), timeZone, rolloverHour) || todayKey;
      const wkKey = `${sid}:${startOfWeekKey(dayK, 0) || dayK}`;
      const before = staffWeekHours.get(wkKey) || 0;
      staffWeekHours.set(wkKey, before + hrs);
      if (!mergedMap.has(shift.id)) continue;
      const ot = Math.max(0, before + hrs - 40) - Math.max(0, before - 40);
      overtimeByStaff.set(sid, (overtimeByStaff.get(sid) || 0) + ot);
    }

    let totalHours = 0;
    let totalOvertime = 0;
    const by_staff = [...byStaffMap.values()].map((agg) => {
      const ot = Math.round((overtimeByStaff.get(String(agg.staff_id)) || 0) * 100) / 100;
      const tot = Math.round(agg.total_hours * 100) / 100;
      const reg = Math.round(Math.max(0, tot - ot) * 100) / 100;
      totalHours += tot;
      totalOvertime += ot;
      return {
        ...agg,
        total_hours: tot,
        regular_hours: reg,
        overtime_hours: ot,
      };
    }).sort((a, b) => b.total_hours - a.total_hours);

    const onShift = entries.filter((e) => !e.clock_out && !e.is_forgotten);
    const onBreak = entries.filter((e) => e.on_break && !e.is_forgotten);

    return res.status(200).json({
      success: true,
      data: {
        entries,
        by_staff,
        summary: {
          total_entries: entries.length,
          on_shift: onShift.length,
          on_break: onBreak.length,
          forgotten: entries.filter((e) => e.is_forgotten).length,
          total_hours: Math.round(totalHours * 100) / 100,
          regular_hours: Math.round(Math.max(0, totalHours - totalOvertime) * 100) / 100,
          overtime_hours: Math.round(totalOvertime * 100) / 100,
          start_date: startKey,
          end_date: endKey,
        },
      },
    });
  } catch (err) {
    console.warn('Time clock GET error:', err);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

/**
 * Check a PIN and answer whose it is. Sends the refusal itself and returns
 * null when the PIN is malformed, rate limited, out of guesses or unknown.
 * `expectedStaffId` is the badge holder: a real PIN that belongs to someone
 * else is refused in the same words and spends a guess, so a badge cannot be
 * used to find out whose PIN is whose.
 */
async function verifyPunchPin(req, res, venue_id, pin_code, authStaff, expectedStaffId = null) {
  const sb = getSupabase();
  const cleanPin = String(pin_code).trim();
  if (!isEnterableStaffPin(cleanPin)) {
    res.status(400).json({ success: false, error: STAFF_PIN_ENTRY_MESSAGE });
    return null;
  }

  const rl = await checkPinRateLimit(req, venue_id);
  if (!rl.ok) {
    res.setHeader('Retry-After', rl.retry);
    res.status(429).json({ success: false, error: `Too Many PIN Attempts. Try Again In ${rl.retry}s.` });
    return null;
  }

  // 2026-12-08 (wave 2): the per-address limiter above failed open and only
  // slowed a guesser to 8 PINs a minute, so a signed-in session could walk
  // all 10,000 PINs here and learn every staff member's. Wrong PINs now
  // draw on the session's guess budget (src/lib/commander/pinGuessBudget.js).
  const gate = await openPinGate(sb, { staff: authStaff, venueId: venue_id, tag: 'time-clock' });
  if (gate.refusal) {
    if (gate.refusal.retryAfter) res.setHeader('Retry-After', gate.refusal.retryAfter);
    res.status(gate.refusal.status).json({ success: false, error: gate.refusal.message, code: gate.refusal.code });
    return null;
  }

  const { data: matchedStaffId, error: rpcError } = await sb
    .rpc('fn_verify_staff_pin', { p_venue_id: String(venue_id), p_pin: cleanPin });

  if (rpcError) {
    console.error('[time-clock] PIN check failed:', rpcError.message || rpcError);
    res.status(503).json({ success: false, error: 'PIN Check Is Temporarily Unavailable. Try Again Shortly.' });
    return null;
  }
  const wrongPerson = Boolean(expectedStaffId && matchedStaffId && String(matchedStaffId) !== String(expectedStaffId));
  if (!matchedStaffId || wrongPerson) {
    const down = await gate.fail();
    if (down) {
      res.setHeader('Retry-After', down.retryAfter);
      res.status(down.status).json({ success: false, error: down.message, code: down.code });
      return null;
    }
    res.status(401).json(expectedStaffId
      ? { success: false, code: 'PIN_BADGE_MISMATCH', error: CLOCK_IN_PIN_MISMATCH_MESSAGE }
      : { success: false, error: 'Invalid 4-Digit PIN' });
    return null;
  }
  return matchedStaffId;
}

/**
 * Who is punching. A badge names the person; a PIN sent with it must be that
 * person's own. Returns the staff row with `verified.badge` / `verified.pin`
 * saying which of the two were proven, or null after sending a refusal.
 */
async function resolveStaffForPunch(req, res, venue_id, qr_code, pin_code, authStaff) {
  const sb = getSupabase();

  // Badge and PIN together: the badge says who, the PIN proves it is them.
  if (qr_code && pin_code) {
    const badgeStaff = await resolveStaffByBadge(res, venue_id, qr_code);
    if (!badgeStaff) return null;
    const matched = await verifyPunchPin(req, res, venue_id, pin_code, authStaff, badgeStaff.id);
    if (!matched) return null;
    return { ...badgeStaff, verified: { badge: true, pin: true } };
  }

  // 1. 4-Digit PIN punch (clock out and breaks; never opens a shift alone)
  if (pin_code) {
    const matchedStaffId = await verifyPunchPin(req, res, venue_id, pin_code, authStaff);
    if (!matchedStaffId) return null;

    const { data: staffRow, error: staffRowErr } = await sb
      .from('commander_staff')
      .select('id, display_name, role, venue_id, is_active')
      .eq('id', matchedStaffId)
      .eq('venue_id', venue_id)
      .eq('is_active', true)
      .maybeSingle();

    if (staffRowErr) {
      console.error('[time-clock] PIN staff lookup error:', staffRowErr.message || staffRowErr);
      res.status(500).json({ success: false, error: 'Database Error' });
      return null;
    }

    if (!staffRow) {
      res.status(404).json({ success: false, error: 'No Active Staff Member Found For This PIN' });
      return null;
    }
    return { ...staffRow, verified: { badge: false, pin: true } };
  }

  // 2. Badge punch
  const badgeOnly = await resolveStaffByBadge(res, venue_id, qr_code);
  return badgeOnly ? { ...badgeOnly, verified: { badge: true, pin: false } } : null;
}

/** The staff member a badge or club card belongs to; sends the refusal and returns null otherwise. */
async function resolveStaffByBadge(res, venue_id, qr_code) {
  const sb = getSupabase();

  // QR Code punch (case-insensitive, URL-safe, cross-club fail-closed)
  const cleanQr = parseScanPayload(qr_code);
  if (!cleanQr) {
    res.status(400).json({ success: false, error: 'QR Code Is Required' });
    return null;
  }
  const crossClub = assertCardMatchesVenue(cleanQr, venue_id);
  if (crossClub) {
    res.status(crossClub.status).json({ success: false, code: crossClub.code, error: crossClub.error });
    return null;
  }
  const qrPattern = escapeIlikeExact(cleanQr);
  const { data: staffList, error: staffListErr } = await sb
    .from('commander_staff')
    .select('id, display_name, role, venue_id, is_active')
    .ilike('qr_code', qrPattern)
    .eq('venue_id', venue_id)
    .eq('is_active', true)
    .limit(1);

  if (staffListErr) {
    console.error('[time-clock] QR staff lookup error:', staffListErr.message || staffListErr);
    res.status(500).json({ success: false, error: 'Database Error' });
    return null;
  }

  if (staffList?.[0]) return staffList[0];

  // Fallback: authoritative member lookup (supports CMD-, rotating CMDV2., member_number,
  // CARD_REVOKED, and CARD_OTHER_VENUE cleanly)
  let memberLookup;
  try {
    memberLookup = await lookupVenueMemberByScan(sb, {
      venueId: venue_id,
      rawInput: qr_code,
      detectOtherClubQr: true,
    });
  } catch (memberListErr) {
    console.error('[time-clock] QR member lookup error:', memberListErr?.message || memberListErr);
    res.status(500).json({ success: false, error: 'Database Error' });
    return null;
  }

  if (!memberLookup.ok && (memberLookup.status === 403 || memberLookup.status === 503 || (memberLookup.status === 409 && memberLookup.code === 'CARD_REPLACED'))) {
    res.status(memberLookup.status).json({
      success: false,
      ...(memberLookup.code ? { code: memberLookup.code } : {}),
      error: memberLookup.error,
    });
    return null;
  }

  if (memberLookup.ok && memberLookup.member) {
    const matchedMember = memberLookup.member;
    const mStatus = String(matchedMember.membership_status || '').toLowerCase();
    if (mStatus === 'banned' || mStatus === 'suspended') {
      res.status(403).json({
        success: false,
        code: mStatus === 'banned' ? 'MEMBER_BANNED' : 'MEMBER_SUSPENDED',
        error: 'Employee Account Is Suspended Or Banned',
      });
      return null;
    }
    const memberList = [matchedMember];
    // TC-P0-6: strictly scope member_id lookup to this venue_id
    const { data: linkedStaff, error: linkedStaffErr } = await sb
      .from('commander_staff')
      .select('id, display_name, role, venue_id, is_active')
      .eq('member_id', memberList[0].id)
      .eq('venue_id', venue_id)
      .eq('is_active', true)
      .limit(1);

    if (linkedStaffErr) {
      console.error('[time-clock] Linked staff lookup error:', linkedStaffErr.message || linkedStaffErr);
      res.status(500).json({ success: false, error: 'Database Error' });
      return null;
    }

    if (linkedStaff?.[0]) return linkedStaff[0];

    // Dual player/employee fallback: match active staff at this venue by shared
    // user_id, sibling member row, email, or normalized phone.
    try {
      const linked = await resolveActiveStaffForMember(sb, {
        venueId: venue_id,
        member: matchedMember,
        select: 'id, display_name, role, venue_id, is_active, user_id, member_id, email, phone',
      });
      if (linked.staff) return linked.staff;
    } catch (fallbackErr) {
      console.error('[time-clock] Account-level staff lookup error:', fallbackErr?.message || fallbackErr);
      res.status(500).json({ success: false, error: 'Database Error' });
      return null;
    }
    res.status(404).json({ success: false, error: 'No Active Staff Member Found For This QR Code' });
    return null;
  }

  res.status(404).json({ success: false, error: 'Invalid QR Code Or Staff Not Found' });
  return null;
}

async function handlePost(req, res, authStaff) {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venue_id = body.venue_id || authStaff?.venue_id;
    const { qr_code, pin_code, action = 'auto', force = false } = body;

    if (!venue_id || (!qr_code && !pin_code)) {
      return res.status(400).json({
        success: false,
        error: 'Venue ID And Either PIN Or QR Code Are Required',
      });
    }

    const staff = await resolveStaffForPunch(req, res, venue_id, qr_code, pin_code, authStaff);
    if (!staff) return; // response already sent

    const staffId = staff.id;
    const staffName = staff.display_name || 'Unknown';
    const sb = getSupabase();

    const { data: openShifts, error: openShiftsErr } = await sb
      .from('commander_time_clock')
      .select('*')
      .eq('staff_id', staffId)
      .eq('venue_id', venue_id)
      .is('clock_out', null)
      .order('clock_in', { ascending: false })
      .limit(10);
    if (openShiftsErr) throw openShiftsErr;

    const now = new Date();
    // Closing a forgotten shift with this punch would pay for every hour since.
    const openShift = (openShifts || []).find((row) => !isForgottenShift(row, now.getTime())) || null;
    const forgottenShift = (openShifts || []).some((row) => isForgottenShift(row, now.getTime()));
    const nowIso = now.toISOString();

    // ── Break Start ──
    if (action === 'break_start') {
      if (!openShift) {
        return res.status(400).json({
          success: false,
          error: `${staffName} Must Clock In Before Starting A Break`,
        });
      }
      const meta = parseBreakMeta(openShift);
      if (meta.on_break) {
        return res.status(409).json({
          success: false,
          error: `${staffName} Is Already On Break`,
        });
      }
      const nextNotes = encodeNotesWithBreak(meta.clean_notes, nowIso, meta.break_minutes);
      const { data: updated, error } = await safeUpdateEntry(
        sb,
        openShift.id,
        venue_id,
        { break_start: nowIso, break_minutes: meta.break_minutes, notes: nextNotes },
        { notes: nextNotes }
      );
      if (error && isMissingColumnError(error)) return breaksUnavailable(res);
      if (error) throw error;

      return res.status(200).json({
        success: true,
        data: {
          action: 'break_start',
          staff_name: staffName,
          staff_role: staff.role,
          break_start: nowIso,
          break_minutes: meta.break_minutes,
          entry: updated,
        },
      });
    }

    // ── Break End ──
    if (action === 'break_end') {
      if (!openShift) {
        return res.status(400).json({
          success: false,
          error: `${staffName} Does Not Have An Active Shift`,
        });
      }
      const meta = parseBreakMeta(openShift);
      if (!meta.on_break || !meta.break_start) {
        return res.status(400).json({
          success: false,
          error: `${staffName} Is Not Currently On Break`,
        });
      }
      const breakStartMs = new Date(meta.break_start).getTime();
      const addedMins = Number.isFinite(breakStartMs)
        ? Math.max(1, Math.round((now.getTime() - breakStartMs) / 60000))
        : 0;
      const totalBreakMins = meta.break_minutes + addedMins;
      const nextNotes = encodeNotesWithBreak(meta.clean_notes, null, totalBreakMins);

      const { data: updated, error } = await safeUpdateEntry(
        sb,
        openShift.id,
        venue_id,
        { break_start: null, break_minutes: totalBreakMins, notes: nextNotes },
        { notes: nextNotes }
      );
      if (error && isMissingColumnError(error)) return breaksUnavailable(res);
      if (error) throw error;

      return res.status(200).json({
        success: true,
        data: {
          action: 'break_end',
          staff_name: staffName,
          staff_role: staff.role,
          break_minutes: totalBreakMins,
          break_ended_at: nowIso,
          entry: updated,
        },
      });
    }

    // ── Clock Out (explicit or auto toggle when open shift exists) ──
    if (openShift && (action === 'auto' || action === 'clock_out')) {
      const elapsedMs = now.getTime() - new Date(openShift.clock_in).getTime();
      if (!force && elapsedMs >= 0 && elapsedMs < DOUBLE_PUNCH_COOLDOWN_MS) {
        return res.status(429).json({
          success: false,
          error: `${staffName} Just Clocked In. Wait A Few Seconds Before Clocking Out.`,
        });
      }

      const meta = parseBreakMeta(openShift);
      let totalBreakMins = meta.break_minutes;
      if (meta.on_break && meta.break_start) {
        const breakStartMs = new Date(meta.break_start).getTime();
        const openBreakMins = Number.isFinite(breakStartMs)
          ? Math.max(0, Math.round((now.getTime() - breakStartMs) / 60000))
          : 0;
        totalBreakMins += openBreakMins;
      }

      const hoursWorked = computeNetHoursWorked(openShift.clock_in, nowIso, totalBreakMins);
      const nextNotes = encodeNotesWithBreak(meta.clean_notes, null, totalBreakMins);

      const { data: updated, error } = await safeUpdateEntry(
        sb,
        openShift.id,
        venue_id,
        { clock_out: nowIso, hours_worked: hoursWorked, break_start: null, break_minutes: totalBreakMins, notes: nextNotes },
        { clock_out: nowIso, hours_worked: hoursWorked, notes: nextNotes }
      );
      if (error) throw error;

      return res.status(200).json({
        success: true,
        data: {
          action: 'clock_out',
          staff_name: staffName,
          staff_role: staff.role,
          clock_in: openShift.clock_in,
          clock_out: nowIso,
          hours_worked: hoursWorked,
          break_minutes: totalBreakMins,
          entry: updated,
        },
      });
    }

    if (action === 'clock_out' && !openShift && forgottenShift) {
      return res.status(409).json({
        success: false,
        code: 'FORGOTTEN_SHIFT',
        error: `${staffName}'s Last Shift Was Never Clocked Out. Ask A Manager To Enter The Time.`,
      });
    }

    if (action === 'clock_out' && !openShift) {
      return res.status(400).json({
        success: false,
        error: `${staffName} Is Not Currently Clocked In`,
      });
    }

    if (action === 'clock_in' && openShift) {
      return res.status(409).json({
        success: false,
        error: `${staffName} Is Already Clocked In`,
      });
    }

    // ── Clock In ── badge first, then that person's PIN. Neither alone opens a shift.
    if (!staff.verified?.badge) {
      return res.status(409).json({
        success: false,
        code: 'BADGE_REQUIRED',
        error: CLOCK_IN_BADGE_REQUIRED_MESSAGE,
      });
    }
    if (!staff.verified?.pin) {
      return res.status(409).json({
        success: false,
        code: 'PIN_REQUIRED',
        error: CLOCK_IN_PIN_REQUIRED_MESSAGE,
        data: { staff_name: staffName, staff_role: staff.role },
      });
    }

    const { data: entry, error } = await insertClockIn(sb, { venueId: venue_id, staffId, clockInIso: nowIso });

    if (error) throw error;

    return res.status(201).json({
      success: true,
      data: {
        action: 'clock_in',
        staff_name: staffName,
        staff_role: staff.role,
        clock_in: entry.clock_in,
        forgotten_shift: forgottenShift,
        entry,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Time clock POST error:', err);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

const MAX_SHIFT_MS = 48 * 60 * 60 * 1000;
const FUTURE_SLACK_MS = 5 * 60 * 1000;

/** Message for an out-of-bounds timecard correction, or null. Pure. */
export function timecardEditError({ clock_in, clock_out, break_minutes, notes }, now = Date.now()) {
  const badTime = (v) => typeof v !== 'string' || v.length > 40 || !Number.isFinite(Date.parse(v)) || Date.parse(v) > now + FUTURE_SLACK_MS;
  if (clock_in !== undefined && clock_in !== null && clock_in !== '' && badTime(clock_in)) {
    return 'Clock-In Must Be A Valid Time, Not In The Future';
  }
  if (clock_out !== undefined && clock_out !== null && clock_out !== '' && badTime(clock_out)) {
    return 'Clock-Out Must Be A Valid Time, Not In The Future';
  }
  if (break_minutes !== undefined && break_minutes !== null && break_minutes !== '') {
    const n = Number(break_minutes);
    if (!Number.isFinite(n) || n < 0 || n > 1440) return 'Break Minutes Must Be 0 To 1440';
  }
  if (notes !== undefined && notes !== null && (typeof notes !== 'string' || notes.length > 1000)) {
    return 'Notes Must Be At Most 1000 Characters';
  }
  return null;
}

async function handlePatch(req, res) {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { id, venue_id, action, clock_in, clock_out, break_minutes, notes } = body;

    if (!id || !venue_id) {
      return res.status(400).json({ success: false, error: 'Entry ID And Venue ID Are Required' });
    }

    // Manager-only timecard corrections / Force Clock-Out
    const authResult = await verifyManagerSession(req, venue_id);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: authResult.error.message,
      });
    }

    const sb = getSupabase();
    const { data: existing, error: fetchErr } = await sb
      .from('commander_time_clock')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (fetchErr || !existing) {
      return res.status(404).json({ success: false, error: 'Time Clock Entry Not Found' });
    }

    if (denyCrossVenue(res, { venue_id }, existing, 'Time Clock Entry')) return;

    // 2026-12-10 (security leftovers). A manager could correct their own
    // timecard (their own pay), and clock_in / clock_out / break_minutes /
    // notes were stored as sent (any string, a shift of any length). Another
    // manager, or the owner, corrects a manager's own card; a force clock-out
    // stamps "now" and stays open to anyone holding the card.
    const editsTimes = action !== 'force_clock_out'
      && (clock_in !== undefined || clock_out !== undefined || break_minutes !== undefined);
    if (editsTimes && authResult.staff && authResult.staff.role !== 'owner'
        && String(existing.staff_id) === String(authResult.staff.id)) {
      return res.status(403).json({
        success: false,
        error: 'Another Manager Or The Owner Must Correct Your Own Timecard',
      });
    }
    const timecardError = timecardEditError({ clock_in, clock_out, break_minutes, notes });
    if (timecardError) return res.status(400).json({ success: false, error: timecardError });

    const meta = parseBreakMeta(existing);
    const nextClockIn = clock_in || existing.clock_in;
    let nextClockOut = clock_out !== undefined ? clock_out : existing.clock_out;
    let nextBreakMins = break_minutes !== undefined ? Math.max(0, Math.round(Number(break_minutes) || 0)) : meta.break_minutes;
    let nextBreakStart = meta.break_start;
    const nextCleanNotes = notes !== undefined ? String(notes || '').trim() : meta.clean_notes;

    if (action === 'force_clock_out' && isForgottenShift(existing)) {
      return res.status(409).json({ success: false, code: 'FORGOTTEN_SHIFT', error: FORGOTTEN_SHIFT_MESSAGE });
    }
    if (action === 'force_clock_out') {
      nextClockOut = new Date().toISOString();
      if (meta.on_break && meta.break_start) {
        const breakStartMs = new Date(meta.break_start).getTime();
        const added = Number.isFinite(breakStartMs)
          ? Math.max(0, Math.round((new Date(nextClockOut).getTime() - breakStartMs) / 60000))
          : 0;
        nextBreakMins += added;
      }
      nextBreakStart = null;
    } else if (nextClockOut) {
      nextBreakStart = null;
    }

    if (nextClockOut && new Date(nextClockOut).getTime() < new Date(nextClockIn).getTime()) {
      return res.status(400).json({
        success: false,
        error: 'Clock-Out Time Cannot Be Earlier Than Clock-In Time',
      });
    }
    if (nextClockOut && new Date(nextClockOut).getTime() - new Date(nextClockIn).getTime() > MAX_SHIFT_MS) {
      return res.status(400).json({ success: false, error: 'A Shift Cannot Be Longer Than 48 Hours' });
    }

    const nextHours = nextClockOut
      ? computeNetHoursWorked(nextClockIn, nextClockOut, nextBreakMins)
      : null;
    const encodedNotes = encodeNotesWithBreak(nextCleanNotes, nextBreakStart, nextBreakMins);

    const primary = {
      clock_in: nextClockIn,
      clock_out: nextClockOut || null,
      hours_worked: nextHours,
      break_start: nextBreakStart,
      break_minutes: nextBreakMins,
      notes: encodedNotes,
    };
    const fallback = {
      clock_in: nextClockIn,
      clock_out: nextClockOut || null,
      hours_worked: nextHours,
      notes: encodedNotes,
    };

    const { data: updated, error: updateErr } = await safeUpdateEntry(sb, id, venue_id, primary, fallback);
    if (updateErr) throw updateErr;

    if (authResult.staff) {
      await logAction(AuditActions.STAFF_UPDATE, {
        venueId: venue_id,
        staffId: authResult.staff.id,
        targetId: id,
        targetType: 'commander_time_clock',
        targetName: action === 'force_clock_out' ? 'Force Clock-Out' : 'Timecard Edit',
        changes: {
          clock_in: nextClockIn,
          clock_out: nextClockOut || null,
          hours_worked: nextHours,
          break_minutes: nextBreakMins,
          notes: nextCleanNotes || null,
        },
        req,
      });
    }

    return res.status(200).json({
      success: true,
      data: { entry: updated },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Time clock PATCH error:', err);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
