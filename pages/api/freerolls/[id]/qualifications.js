/**
 * Freeroll Qualifications API
 * GET    /api/commander/freerolls/[id]/qualifications - List qualifications
 * POST   /api/commander/freerolls/[id]/qualifications - Add / update a player (hours, points, tiers, chips)
 * PATCH  /api/commander/freerolls/[id]/qualifications - Register / Check In / Toggle Alternate / Adjust Chips
 * DELETE /api/commander/freerolls/[id]/qualifications - Remove a player (pass ?player_id= or ?qualification_id=)
 */
import { QUALIFICATION_COLUMNS } from '../../../../src/lib/commander/rewardPointsRetirement';
import { evaluateQualification } from '../../../../src/lib/commander/freerollTemplates';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff, verifyStaffSession, getUser } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';

const FREEROLL_QUAL_WRITE_ROLES = [...SUPERVISOR_ROLES, 'gm'];
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/qualifications');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const ATTENDANCE_ERRORS = {
  not_found: [404, 'NOT_FOUND', 'Qualification Not Found'],
  unavailable: [409, 'ATTENDANCE_UNAVAILABLE', 'Attendance Cannot Be Recorded For This Player'],
  registration_required: [409, 'REGISTRATION_REQUIRED', 'Register The Player Before Check-In'],
  invalid_action: [400, 'INVALID_ACTION', 'Invalid Attendance Action'],
};

// Auth: STAFF_WRITE - requires staff session for writes, venue-scoped
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const guard = await guardWriteStaff(req, res);
    if (!guard) return;

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (denyUnlessRole(res, guard, FREEROLL_QUAL_WRITE_ROLES, 'Managing Freeroll Qualifications')) return;
    }

    const freerollId = req.query.id;
    if (!freerollId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_ID', message: 'Freeroll ID Required' },
      });
    }

    const { data: freerollRow, error: frErr } = await getSupabase()
      .from('commander_freerolls')
      .select('id, venue_id, qualification_type, qualification_threshold, settings, status')
      .eq('id', freerollId)
      .maybeSingle();

    if (frErr) throw frErr;
    if (!freerollRow) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Freeroll Not Found' },
      });
    }

    if (req.method !== 'GET') {
      if (denyCrossVenue(res, guard, freerollRow, 'Freeroll')) return;
    }

    if (req.method === 'GET') return listQualifications(req, res, freerollId, freerollRow);
    if (req.method === 'PATCH') return handlePatch(req, res, freerollId, freerollRow);
    if (req.method === 'POST') return upsertQualification(req, res, freerollId);
    if (req.method === 'DELETE') return removeQualification(req, res, freerollId);

    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'GET, POST, PATCH, DELETE allowed' },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function handlePatch(req, res, freerollId, freerollRow) {
  const { qualification_id, action, is_alternate, starting_chips, bonus_chips, tier_label, notes } = req.body || {};
  if (!qualification_id || typeof qualification_id !== 'string' || !UUID_RE.test(qualification_id)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_ID', message: 'Valid qualification_id UUID Required' },
    });
  }

  if (action === 'register' || action === 'check_in') {
    const { data, error } = await getSupabase().rpc('commander_freeroll_mark_attendance', {
      p_venue_id: freerollRow.venue_id,
      p_freeroll_id: freerollId,
      p_qualification_id: qualification_id,
      p_action: action,
    });
    if (error) throw error;
    if (data !== 'ok') {
      const [status, code, message] = ATTENDANCE_ERRORS[data] || ATTENDANCE_ERRORS.invalid_action;
      return res.status(status).json({ success: false, error: { code, message } });
    }
    return res.status(200).json({ success: true });
  }

  if (action === 'toggle_alternate' || action === 'update_chips') {
    const patch = { updated_at: new Date().toISOString() };
    if (action === 'toggle_alternate') {
      patch.is_alternate = Boolean(is_alternate);
    }
    if (starting_chips !== undefined && starting_chips !== null) {
      const n = parseInt(starting_chips, 10);
      if (!Number.isFinite(n) || n < 0 || n > 10000000) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid Starting Chips' } });
      }
      patch.starting_chips = n;
    }
    if (bonus_chips !== undefined && bonus_chips !== null) {
      const n = parseInt(bonus_chips, 10);
      if (!Number.isFinite(n) || n < 0 || n > 10000000) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid Bonus Chips' } });
      }
      patch.bonus_chips = n;
    }
    if (tier_label !== undefined) patch.tier_label = tier_label ? String(tier_label).slice(0, 60) : null;
    if (notes !== undefined) patch.notes = notes ? String(notes).slice(0, 500) : null;

    const { data: updated, error } = await getSupabase()
      .from('commander_freeroll_qualifications')
      .update(patch)
      .eq('id', qualification_id)
      .eq('freeroll_id', freerollId)
      .select(QUALIFICATION_COLUMNS)
      .maybeSingle();

    if (error) throw error;
    if (!updated) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Qualification Not Found' } });
    }
    return res.status(200).json({ success: true, data: { qualification: updated } });
  }

  return sendInvalidAttendanceAction(res);
}

function sendInvalidAttendanceAction(res) {
  return res.status(400).json({
    success: false,
    error: { code: 'INVALID_ACTION', message: 'Invalid Attendance Action' },
  });
}

async function listQualifications(req, res, freerollId, freerollRow) {
  try {
    let playerScope = null;
    const sessionResult = await verifyStaffSession(req);
    if (sessionResult.staff) {
      if (denyCrossVenue(res, sessionResult.staff, freerollRow, 'Freeroll')) return;
    } else {
      const player = await getUser(req);
      if (!player) {
        return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' } });
      }
      playerScope = player.id;
    }

    const { qualified_only } = req.query;
    const pageSize = 500;
    const rows = [];
    const columns = playerScope
      ? QUALIFICATION_COLUMNS
      : QUALIFICATION_COLUMNS + ',attendance:commander_freeroll_attendance(registered_at,checked_in_at)';

    for (let from = 0; ; from += pageSize) {
      let query = getSupabase()
        .from('commander_freeroll_qualifications')
        .select(columns)
        .eq('freeroll_id', freerollId)
        .order('is_qualified', { ascending: false })
        .order('points_earned', { ascending: false })
        .order('hours_logged', { ascending: false })
        .range(from, from + pageSize - 1);

      if (playerScope) query = query.eq('player_id', playerScope);
      if (qualified_only === 'true') query = query.eq('is_qualified', true);

      const { data: page, error } = await query;
      if (error) throw error;
      rows.push(...(page || []));
      if ((page || []).length < pageSize) break;
    }

    return res.status(200).json({
      success: true,
      data: { qualifications: rows },
    });
  } catch (error) {
    console.warn('List qualifications error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Qualifications' },
    });
  }
}

async function upsertQualification(req, res, freerollId) {
  const {
    player_id,
    player_name,
    hours_logged,
    points_earned,
    custom_value,
    tier_label,
    starting_chips,
    bonus_chips,
    is_alternate,
    seat_priority,
    is_qualified,
    manually_added,
    notes,
  } = req.body || {};

  if (!player_id && !player_name) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'player_id or player_name required' },
    });
  }

  try {
    const { data: freeroll, error: freerollError } = await getSupabase()
      .from('commander_freerolls')
      .select('qualification_type, qualification_threshold, settings')
      .eq('id', freerollId)
      .maybeSingle();

    if (freerollError) throw freerollError;
    if (!freeroll) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Freeroll Not Found' } });
    }

    const parsedHours = hours_logged !== undefined && hours_logged !== null && hours_logged !== '' ? Number(hours_logged) : 0;
    const parsedPoints = points_earned !== undefined && points_earned !== null && points_earned !== '' ? Math.round(Number(points_earned)) : 0;
    if (!Number.isFinite(parsedHours) || parsedHours < 0 || parsedHours > 100000) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Hours Logged Is Out Of Range' } });
    }
    if (!Number.isFinite(parsedPoints) || parsedPoints < 0 || parsedPoints > 10000000) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Points Earned Is Out Of Range' } });
    }
    if (starting_chips !== undefined && starting_chips !== null && starting_chips !== '') {
      const sc = Number(starting_chips);
      if (!Number.isFinite(sc) || sc < 0 || sc > 10000000) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid Starting Chips' } });
      }
    }
    if (bonus_chips !== undefined && bonus_chips !== null && bonus_chips !== '') {
      const bc = Number(bonus_chips);
      if (!Number.isFinite(bc) || bc < 0 || bc > 10000000) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid Bonus Chips' } });
      }
    }
    if (seat_priority !== undefined && seat_priority !== null && seat_priority !== '') {
      const sp = Number(seat_priority);
      if (!Number.isFinite(sp) || sp < 1 || sp > 100000) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid Seat Priority' } });
      }
    }
    if (player_name && String(player_name).length > 120) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Player Name Is Too Long' } });
    }
    if (custom_value && String(custom_value).length > 200) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Custom Value Is Too Long' } });
    }
    if (tier_label && String(tier_label).length > 60) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tier Label Is Too Long' } });
    }
    if (notes && String(notes).length > 500) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Notes Are Too Long' } });
    }

    const evaluated = evaluateQualification(freeroll, {
      hours_logged: parsedHours,
      points_earned: parsedPoints,
      custom_value: custom_value || null,
      tier_label: tier_label || null,
      starting_chips: starting_chips !== undefined && starting_chips !== '' ? Number(starting_chips) : undefined,
      bonus_chips: bonus_chips !== undefined && bonus_chips !== '' ? Number(bonus_chips) : undefined,
      seat_priority: seat_priority !== undefined && seat_priority !== '' ? Number(seat_priority) : null,
      is_qualified,
      manually_added: Boolean(manually_added),
    });

    const payload = {
      freeroll_id: freerollId,
      player_id: player_id || null,
      player_name: player_name || null,
      hours_logged: parsedHours,
      points_earned: parsedPoints,
      custom_value: custom_value || null,
      tier_label: evaluated.tierLabel || null,
      starting_chips: evaluated.startingChips || 0,
      bonus_chips: evaluated.bonusChips || 0,
      is_alternate: Boolean(is_alternate),
      seat_priority: seat_priority !== undefined && seat_priority !== null && seat_priority !== '' ? parseInt(seat_priority, 10) : null,
      is_qualified: evaluated.isQualified,
      qualified_at: evaluated.isQualified ? new Date().toISOString() : null,
      manually_added: Boolean(manually_added),
      notes: notes || null,
      updated_at: new Date().toISOString(),
    };

    let qual;
    let error;

    if (player_id) {
      const result = await getSupabase()
        .from('commander_freeroll_qualifications')
        .upsert(payload, {
          onConflict: 'freeroll_id,player_id',
          ignoreDuplicates: false,
        })
        .select(QUALIFICATION_COLUMNS)
        .maybeSingle();
      qual = result.data;
      error = result.error;
    } else {
      const result = await getSupabase()
        .from('commander_freeroll_qualifications')
        .insert(payload)
        .select(QUALIFICATION_COLUMNS)
        .maybeSingle();
      qual = result.data;
      error = result.error;
    }

    if (error) throw error;

    return res.status(200).json({ success: true, data: { qualification: qual } });
  } catch (error) {
    console.warn('Upsert qualification error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
    });
  }
}

async function removeQualification(req, res, freerollId) {
  const playerId = req.query.player_id || req.body?.player_id || null;
  let qualId = req.query.qualification_id || req.query.qual_id || req.body?.qualification_id || req.body?.id || null;
  if (!qualId && req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      const qsId = parsed.searchParams.get('id');
      if (qsId && String(qsId) !== String(freerollId)) {
        qualId = qsId;
      }
    } catch {
      /* ignore malformed URL */
    }
  }

  if (!playerId && !qualId) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Player ID Or Qualification ID Required' },
    });
  }

  try {
    let query = getSupabase()
      .from('commander_freeroll_qualifications')
      .delete()
      .eq('freeroll_id', freerollId);

    if (qualId) {
      query = query.eq('id', qualId);
    } else {
      query = query.eq('player_id', playerId);
    }

    const { error } = await query;
    if (error) throw error;

    return res.status(200).json({ success: true });
  } catch (error) {
    try {
      reportApiError(error, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('Remove qualification error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
    });
  }
}
