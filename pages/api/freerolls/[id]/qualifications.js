/**
 * Freeroll Qualifications API
 * GET    /api/commander/freerolls/[id]/qualifications - List qualifications
 * POST   /api/commander/freerolls/[id]/qualifications - Add / update a player
 * DELETE /api/commander/freerolls/[id]/qualifications - Remove a player (pass ?player_id=)
 */
import { POINTS_REWARDS_RETIRED, usesRetiredRewardPoints, QUALIFICATION_COLUMNS } from '../../../../src/lib/commander/rewardPointsRetirement';
import { createClient } from '../../../../src/lib/supabaseServerClient';
// 2026-07-25 audit fix: verifyStaffSession/getUser imported so GET reads are
// scoped - staff at THIS venue see the full list, players see only their own row.
import { guardWriteStaff, verifyStaffSession, getUser } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';

const FREEROLL_QUAL_WRITE_ROLES = [...SUPERVISOR_ROLES, 'gm'];

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('freerolls/[id]/qualifications');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF_WRITE for writes; GET requires verified same-venue staff OR authenticated user (own row only)
export default async function handler(req, res) {
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

      res.setHeader('Cache-Control', 'private, no-store');

      const guard = await guardWriteStaff(req, res);
      if (!guard) return;

      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
          if (denyUnlessRole(res, guard, FREEROLL_QUAL_WRITE_ROLES, 'Managing Freeroll Qualifications')) return;
      }

      const freerollId = req.query.id;
      if (!freerollId) {
          return res.status(400).json({
              success: false,
              error: { code: 'MISSING_ID', message: 'Freeroll ID Required' }
          });
      }

      const { data: freerollRow, error: frErr } = await getSupabase()
          .from('commander_freerolls')
          .select('id, venue_id')
          .eq('id', freerollId)
          .maybeSingle();

      if (frErr) throw frErr;
      if (!freerollRow) {
          return res.status(404).json({
              success: false,
              error: { code: 'NOT_FOUND', message: 'Freeroll Not Found' }
          });
      }

      // Fail-closed venue scope for all write methods
      if (req.method !== 'GET') {
          if (denyCrossVenue(res, guard, freerollRow, 'Freeroll')) return;
      }

      if (req.method === 'GET') return listQualifications(req, res, freerollId, freerollRow);
      if (req.method === 'PATCH') {
          const { action, qualification_id } = req.body || {};
          if (!['register', 'check_in'].includes(action) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(qualification_id || '')) {
              return res.status(400).json({ success: false, error: 'Select A Player And Attendance Action' });
          }
          const { data, error } = await getSupabase().rpc('commander_freeroll_mark_attendance', {
              p_venue_id: freerollRow.venue_id, p_freeroll_id: freerollId, p_qualification_id: qualification_id, p_action: action,
          });
          if (error) throw error;
          if (data === 'not_found') return res.status(404).json({ success: false, error: 'Player Or Event Unavailable' });
          if (data !== 'ok') return res.status(409).json({ success: false, error: data === 'registration_required' ? 'Register This Player Before Check-In' : 'Player Or Event Is No Longer Eligible' });
          return res.status(200).json({ success: true });
      }
      if (req.method === 'POST') return upsertQualification(req, res, freerollId);
      if (req.method === 'DELETE') return removeQualification(req, res, freerollId);

      return res.status(405).json({
          success: false,
          error: { code: 'METHOD_NOT_ALLOWED', message: 'GET, POST, PATCH, DELETE Allowed' }
      });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function listQualifications(req, res, freerollId, freerollRow) {
    try {
        // Verified staff sessions must belong to THIS freeroll's venue (fail closed);
        // authenticated non-staff players see only their own qualification row.
        let playerScope = null;
        const sessionResult = await verifyStaffSession(req);
        if (!sessionResult.error && sessionResult.staff) {
            if (denyCrossVenue(res, sessionResult.staff, freerollRow, 'Freeroll')) return;
        } else {
            const user = await getUser(req, res);
            if (!user) {
                return res.status(401).json({
                    success: false,
                    error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
                });
            }
            playerScope = user.id;
        }

        const columns = playerScope ? QUALIFICATION_COLUMNS : QUALIFICATION_COLUMNS + ',attendance:commander_freeroll_attendance(registered_at,checked_in_at)';
        const quals = [];
        const pageSize = 500;
        for (let offset = 0; ; offset += pageSize) {
            let query = getSupabase().from('commander_freeroll_qualifications')
                .select(columns).eq('freeroll_id', freerollId)
                .order('is_qualified', { ascending: false }).order('hours_logged', { ascending: false }).order('id')
                .range(offset, offset + pageSize - 1);
            if (playerScope) query = query.eq('player_id', playerScope);
            const { data, error } = await query;
            if (error) throw error;
            quals.push(...(data || []));
            if (!data || data.length < pageSize) break;
        }

        return res.status(200).json({
            success: true,
            data: { qualifications: quals || [] }
        });
    } catch (error) {
        console.warn('Qualifications fetch error:', error);
        return res.status(500).json({
            success: false,
            error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Qualifications' }
        });
    }
}

async function upsertQualification(req, res, freerollId) {
    const {
        player_id, player_name, hours_logged, points_earned,
        custom_value, is_qualified, manually_added, notes
    } = req.body || {};

    if (!player_id && !player_name) {
        return res.status(400).json({
            success: false,
            error: { code: 'MISSING_FIELDS', message: 'player_id or player_name required' }
        });
    }

    try {
        // First check the freeroll to auto-qualify based on threshold
        const { data: freeroll, error: freerollError } = await getSupabase()
            .from('commander_freerolls')
            .select('qualification_type, qualification_threshold')
            .eq('id', freerollId)
            .maybeSingle();

        if (freerollError) throw freerollError;
        if (!freeroll) {
            return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Freeroll Not Found' } });
        }

        if (usesRetiredRewardPoints(freeroll?.qualification_type, points_earned)) {
            return res.status(400).json({ success: false, error: POINTS_REWARDS_RETIRED });
        }

        let autoQualified = is_qualified || false;
        const threshold = freeroll?.qualification_threshold || 0;

        if (freeroll && threshold > 0) {
            if (freeroll.qualification_type === 'cash_hours' && (hours_logged || 0) >= threshold) {
                autoQualified = true;
            }
        }

        if (manually_added && is_qualified !== false) autoQualified = true;

        const payload = {
            freeroll_id: freerollId,
            player_id: player_id || null,
            player_name: player_name || null,
            hours_logged: hours_logged ?? 0,
            custom_value: custom_value || null,
            is_qualified: autoQualified,
            qualified_at: autoQualified ? new Date().toISOString() : null,
            manually_added: manually_added || false,
            notes: notes || null,
            updated_at: new Date().toISOString(),
        };

        let qual, error;

        if (player_id) {
            // Upsert based on freeroll_id + player_id (real user)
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
            // Insert for name-only players (no real user_id)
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
            error: { code: 'SERVER_ERROR', message: 'Internal Server Error' }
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
        } catch { /* ignore malformed URL */ }
    }

    if (!playerId && !qualId) {
        return res.status(400).json({
            success: false,
            error: { code: 'MISSING_FIELDS', message: 'Player ID Or Qualification ID Required' }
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
        try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
        console.warn('Remove qualification error:', error);
        return res.status(500).json({
            success: false,
            error: { code: 'SERVER_ERROR', message: 'Internal Server Error' }
        });
    }
}
