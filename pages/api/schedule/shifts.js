/**
 * Staff Schedule Shifts API - GET/POST/PATCH/DELETE /api/commander/schedule/shifts
 * Manages weekly shift assignments for all staff roles.
 * Security: private, no-store cache header; strict venue_id ownership via denyCrossVenue;
 * overlap detection on create/edit; one-click Copy Previous Week.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyStaffSession, verifyManagerSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { addDaysToKey, diffDaysKeys, isDateKey } from '../../../src/lib/commander/businessDate';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('schedule/shifts');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function toMinutesRange(startTime, endTime) {
  const [sh, sm] = String(startTime || '00:00').split(':').map(Number);
  const [eh, em] = String(endTime || '00:00').split(':').map(Number);
  const start = sh * 60 + sm;
  let end = eh * 60 + em;
  if (end <= start) end += 24 * 60; // overnight shift
  return [start, end];
}

export function shiftsOverlap(aStart, aEnd, bStart, bEnd) {
  const [s1, e1] = toMinutesRange(aStart, aEnd);
  const [s2, e2] = toMinutesRange(bStart, bEnd);
  return s1 < e2 && s2 < e1;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method === 'GET') return handleGet(req, res);
    if (req.method === 'POST') return handlePost(req, res);
    if (req.method === 'PATCH') return handlePatch(req, res);
    if (req.method === 'DELETE') return handleDelete(req, res);
    return res.status(405).json({ success: false, error: { message: 'Method Not Allowed' } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

/** GET - fetch shifts and safe active staff roster for a week (7 days from week_start) */
async function handleGet(req, res) {
  const { venue_id, week_start } = req.query;
  if (!venue_id || !week_start) {
    return res.status(400).json({
      success: false,
      error: { message: 'Venue ID And Week Start Are Required' },
    });
  }

  // Auth: any venue staff can read shifts for their OWN venue
  const authResult = await verifyStaffSession(req);
  if (authResult.error) {
    return res.status(authResult.error.status).json({
      success: false,
      error: { code: authResult.error.code, message: authResult.error.message },
    });
  }

  // SC-P0-4: strictly enforce venue_id ownership on GET (blocks cross-venue IDOR)
  if (denyCrossVenue(res, authResult.staff, { venue_id }, 'Staff Schedule')) return;

  try {
    const endStr = addDaysToKey(String(week_start), 7);
    if (!endStr || !isDateKey(String(week_start))) {
      return res.status(400).json({
        success: false,
        error: { message: 'Week Start Must Be YYYY-MM-DD' },
      });
    }

    const sb = getSupabase();
    const [shiftsResult, staffResult] = await Promise.all([
      sb
        .from('commander_staff_shifts')
        .select('*')
        .eq('venue_id', venue_id)
        .gte('shift_date', week_start)
        .lt('shift_date', endStr)
        .order('shift_date')
        .order('start_time')
        .limit(1000),
      sb
        .from('commander_staff')
        .select('id, display_name, role, is_active, phone, email')
        .eq('venue_id', venue_id)
        .eq('is_active', true)
        .order('role', { ascending: true })
        .limit(1000),
    ]);

    if (shiftsResult.error) throw shiftsResult.error;
    if (staffResult.error) throw staffResult.error;

    // Return privacy-safe staff roster (boolean contact readiness flags, no PINs/PII)
    const safeStaff = (staffResult.data || []).map((s) => ({
      id: s.id,
      display_name: s.display_name || 'Staff Member',
      role: s.role || 'staff',
      is_active: s.is_active !== false,
      has_phone: Boolean(s.phone && String(s.phone).trim()),
      has_email: Boolean(s.email && String(s.email).trim()),
    }));

    return res.status(200).json({
      success: true,
      data: {
        shifts: shiftsResult.data || [],
        staff: safeStaff,
      },
    });
  } catch (err) {
    console.warn('[Schedule Shifts] GET error:', err);
    return res.status(500).json({
      success: false,
      error: { message: 'Failed To Fetch Shifts' },
    });
  }
}

/** POST - create a new shift OR copy previous week's shifts */
async function handlePost(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const { action, venue_id } = body;

  if (!venue_id) {
    return res.status(400).json({
      success: false,
      error: { message: 'Venue ID Is Required' },
    });
  }

  // Auth: manager/owner only
  const authResult = await verifyManagerSession(req, venue_id);
  if (authResult.error) {
    return res.status(authResult.error.status).json({
      success: false,
      error: { code: authResult.error.code, message: authResult.error.message },
    });
  }

  if (denyCrossVenue(res, authResult.staff, { venue_id }, 'Staff Schedule')) return;

  if (action === 'copy_week') {
    return handleCopyWeek(req, res, authResult, body);
  }

  const {
    staff_id,
    staff_name,
    staff_role,
    shift_date,
    start_time,
    end_time,
    notes,
    allow_overlap = false,
  } = body;

  if (!staff_id || !shift_date || !start_time || !end_time) {
    return res.status(400).json({
      success: false,
      error: { message: 'Staff, Shift Date, Start Time, And End Time Are Required' },
    });
  }

  if (!isDateKey(String(shift_date))) {
    return res.status(400).json({
      success: false,
      error: { message: 'Shift Date Must Be YYYY-MM-DD' },
    });
  }

  if (!TIME_RE.test(String(start_time)) || !TIME_RE.test(String(end_time))) {
    return res.status(400).json({
      success: false,
      error: { message: 'Start Time And End Time Must Be HH:MM' },
    });
  }

  try {
    const sb = getSupabase();

    // Verify staff_id belongs to this venue (blocks cross-venue staff injection)
    const { data: staffMember, error: staffLookupErr } = await sb
      .from('commander_staff')
      .select('id, venue_id, display_name, role')
      .eq('id', staff_id)
      .maybeSingle();
    if (staffLookupErr) throw staffLookupErr;
    if (!staffMember) {
      return res.status(400).json({
        success: false,
        error: { message: 'Staff Member Not Found' },
      });
    }
    if (denyCrossVenue(res, { venue_id }, staffMember, 'Staff Member')) return;

    // Check overlap against existing shifts for this employee on the same day
    if (!allow_overlap) {
      const { data: sameDayShifts, error: overlapErr } = await sb
        .from('commander_staff_shifts')
        .select('id, start_time, end_time')
        .eq('venue_id', venue_id)
        .eq('staff_id', staff_id)
        .eq('shift_date', shift_date)
        .limit(50);
      if (overlapErr) throw overlapErr;

      const conflict = (sameDayShifts || []).find((s) =>
        shiftsOverlap(start_time, end_time, s.start_time, s.end_time)
      );
      if (conflict) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'SHIFT_OVERLAP',
            message: 'Shift Overlaps With An Existing Shift For This Employee',
          },
        });
      }
    }

    const { data, error } = await sb
      .from('commander_staff_shifts')
      .insert({
        venue_id,
        staff_id,
        staff_name: staff_name || staffMember.display_name || '',
        staff_role: staff_role || staffMember.role || 'staff',
        shift_date,
        start_time,
        end_time,
        notes: notes || null,
        created_by: authResult.staff?.display_name || 'Manager',
      })
      .select()
      .maybeSingle();

    if (error) throw error;
    if (!data) throw new Error('Failed to create shift');

    await recordStaffAction({
      staff: authResult.staff, req, category: 'schedule', action: 'shift_create',
      targetType: 'commander_staff_shifts', targetId: data.id, targetName: data.staff_name,
      changes: { shift_date: data.shift_date, start_time: data.start_time, end_time: data.end_time },
      message: `Shift Scheduled: ${data.staff_name || 'Staff'} ${data.shift_date} ${data.start_time}-${data.end_time}`,
    });

    return res.status(201).json({ success: true, data });
  } catch (err) {
    console.warn('[Schedule Shifts] POST error:', err);
    return res.status(500).json({
      success: false,
      error: { message: 'Failed To Create Shift' },
    });
  }
}

async function handleCopyWeek(req, res, authResult, body) {
  const { venue_id, source_week_start, target_week_start } = body;
  if (!isDateKey(String(source_week_start || '')) || !isDateKey(String(target_week_start || ''))) {
    return res.status(400).json({
      success: false,
      error: { message: 'Source And Target Week Start Dates Must Be YYYY-MM-DD' },
    });
  }

  const dayDelta = diffDaysKeys(source_week_start, target_week_start);
  if (!Number.isFinite(dayDelta) || dayDelta === 0) {
    return res.status(400).json({
      success: false,
      error: { message: 'Target Week Must Differ From Source Week' },
    });
  }

  try {
    const sb = getSupabase();
    const sourceEnd = addDaysToKey(source_week_start, 7);
    const targetEnd = addDaysToKey(target_week_start, 7);

    const [sourceRes, targetRes] = await Promise.all([
      sb
        .from('commander_staff_shifts')
        .select('*')
        .eq('venue_id', venue_id)
        .gte('shift_date', source_week_start)
        .lt('shift_date', sourceEnd)
        .limit(1000),
      sb
        .from('commander_staff_shifts')
        .select('staff_id, shift_date, start_time, end_time')
        .eq('venue_id', venue_id)
        .gte('shift_date', target_week_start)
        .lt('shift_date', targetEnd)
        .limit(1000),
    ]);

    if (sourceRes.error) throw sourceRes.error;
    if (targetRes.error) throw targetRes.error;

    const sourceShifts = sourceRes.data || [];
    if (sourceShifts.length === 0) {
      return res.status(400).json({
        success: false,
        error: { message: 'No Shifts Found In Previous Week To Copy' },
      });
    }

    const existingKeys = new Set(
      (targetRes.data || []).map(
        (s) => `${s.staff_id}|${s.shift_date}|${s.start_time}|${s.end_time}`
      )
    );

    const toInsert = [];
    let skipped = 0;

    for (const s of sourceShifts) {
      const nextDate = addDaysToKey(s.shift_date, dayDelta);
      if (!nextDate) continue;
      const key = `${s.staff_id}|${nextDate}|${s.start_time}|${s.end_time}`;
      if (existingKeys.has(key)) {
        skipped += 1;
        continue;
      }
      existingKeys.add(key);
      toInsert.push({
        venue_id,
        staff_id: s.staff_id,
        staff_name: s.staff_name || '',
        staff_role: s.staff_role || 'staff',
        shift_date: nextDate,
        start_time: s.start_time,
        end_time: s.end_time,
        notes: s.notes || null,
        created_by: authResult.staff?.display_name || 'Manager',
      });
    }

    let inserted = [];
    if (toInsert.length > 0) {
      const { data, error: insertErr } = await sb
        .from('commander_staff_shifts')
        .insert(toInsert)
        .select();
      if (insertErr) throw insertErr;
      inserted = data || [];
    }

    if (inserted.length > 0) {
      await recordStaffAction({
        staff: authResult.staff, req, category: 'schedule', action: 'week_copy',
        targetType: 'commander_staff_shifts', targetName: 'Week Schedule',
        changes: { copied: inserted.length, skipped },
        message: `Schedule Week Copied: ${inserted.length} Shift${inserted.length === 1 ? '' : 's'}`,
      });
    }

    return res.status(201).json({
      success: true,
      data: {
        copied: inserted.length,
        skipped,
        shifts: inserted,
      },
    });
  } catch (err) {
    console.warn('[Schedule Shifts] Copy week error:', err);
    return res.status(500).json({
      success: false,
      error: { message: 'Failed To Copy Previous Week' },
    });
  }
}

/** PATCH - edit an existing shift */
async function handlePatch(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const {
    id,
    venue_id,
    staff_id,
    staff_name,
    staff_role,
    shift_date,
    start_time,
    end_time,
    notes,
    allow_overlap = false,
  } = body;

  if (!id || !venue_id) {
    return res.status(400).json({
      success: false,
      error: { message: 'Shift ID And Venue ID Are Required' },
    });
  }

  const authResult = await verifyManagerSession(req, venue_id);
  if (authResult.error) {
    return res.status(authResult.error.status).json({
      success: false,
      error: { code: authResult.error.code, message: authResult.error.message },
    });
  }

  if (denyCrossVenue(res, authResult.staff, { venue_id }, 'Staff Schedule')) return;

  try {
    const sb = getSupabase();
    const { data: existing, error: fetchErr } = await sb
      .from('commander_staff_shifts')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (fetchErr || !existing) {
      return res.status(404).json({
        success: false,
        error: { message: 'Shift Not Found' },
      });
    }

    if (denyCrossVenue(res, { venue_id }, existing, 'Shift')) return;

    const nextStaffId = staff_id || existing.staff_id;
    const nextDate = shift_date || existing.shift_date;
    const nextStart = start_time || existing.start_time;
    const nextEnd = end_time || existing.end_time;

    if (staff_id && String(staff_id) !== String(existing.staff_id)) {
      const { data: staffMember, error: staffLookupErr } = await sb
        .from('commander_staff')
        .select('id, venue_id')
        .eq('id', staff_id)
        .maybeSingle();
      if (staffLookupErr) throw staffLookupErr;
      if (!staffMember) {
        return res.status(400).json({
          success: false,
          error: { message: 'Staff Member Not Found' },
        });
      }
      if (denyCrossVenue(res, { venue_id }, staffMember, 'Staff Member')) return;
    }

    if (!isDateKey(String(nextDate))) {
      return res.status(400).json({
        success: false,
        error: { message: 'Shift Date Must Be YYYY-MM-DD' },
      });
    }
    if (!TIME_RE.test(String(nextStart)) || !TIME_RE.test(String(nextEnd))) {
      return res.status(400).json({
        success: false,
        error: { message: 'Start Time And End Time Must Be HH:MM' },
      });
    }

    if (!allow_overlap) {
      const { data: sameDayShifts, error: overlapErr } = await sb
        .from('commander_staff_shifts')
        .select('id, start_time, end_time')
        .eq('venue_id', venue_id)
        .eq('staff_id', nextStaffId)
        .eq('shift_date', nextDate)
        .neq('id', id)
        .limit(50);
      if (overlapErr) throw overlapErr;

      const conflict = (sameDayShifts || []).find((s) =>
        shiftsOverlap(nextStart, nextEnd, s.start_time, s.end_time)
      );
      if (conflict) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'SHIFT_OVERLAP',
            message: 'Shift Overlaps With An Existing Shift For This Employee',
          },
        });
      }
    }

    const updates = {
      staff_id: nextStaffId,
      shift_date: nextDate,
      start_time: nextStart,
      end_time: nextEnd,
    };
    if (staff_name !== undefined) updates.staff_name = staff_name;
    if (staff_role !== undefined) updates.staff_role = staff_role;
    if (notes !== undefined) updates.notes = notes || null;

    const { data: updated, error: updateErr } = await sb
      .from('commander_staff_shifts')
      .update(updates)
      .eq('id', id)
      .eq('venue_id', venue_id)
      .select()
      .maybeSingle();

    if (updateErr) throw updateErr;

    await recordStaffAction({
      staff: authResult.staff, req, category: 'schedule', action: 'shift_update',
      targetType: 'commander_staff_shifts', targetId: id, targetName: updated?.staff_name,
      changes: updates,
      message: `Shift Changed: ${updated?.staff_name || 'Staff'} ${updated?.shift_date || ''}`.trim(),
    });

    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[Schedule Shifts] PATCH error:', err);
    return res.status(500).json({
      success: false,
      error: { message: 'Failed To Update Shift' },
    });
  }
}

/** DELETE - remove a shift */
async function handleDelete(req, res) {
  const { id, venue_id } = req.query;
  if (!id || !venue_id) {
    return res.status(400).json({
      success: false,
      error: { message: 'Shift ID And Venue ID Are Required' },
    });
  }

  const authResult = await verifyManagerSession(req, venue_id);
  if (authResult.error) {
    return res.status(authResult.error.status).json({
      success: false,
      error: { code: authResult.error.code, message: authResult.error.message },
    });
  }

  if (denyCrossVenue(res, authResult.staff, { venue_id }, 'Staff Schedule')) return;

  try {
    const { error } = await getSupabase()
      .from('commander_staff_shifts')
      .delete()
      .eq('id', id)
      .eq('venue_id', venue_id);

    if (error) throw error;

    await recordStaffAction({
      staff: authResult.staff, req, category: 'schedule', action: 'shift_delete',
      targetType: 'commander_staff_shifts', targetId: id, targetName: 'Shift',
      changes: { deleted: true },
      message: 'Shift Removed From Schedule',
    });

    return res.status(200).json({ success: true });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[Schedule Shifts] DELETE error:', err);
    return res.status(500).json({
      success: false,
      error: { message: 'Failed To Delete Shift' },
    });
  }
}
