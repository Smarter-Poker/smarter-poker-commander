/**
 * Commander Admin Pilots API
 * GET    /api/commander/admin/pilots - List pilot venues with metrics + live telemetry
 * POST   /api/commander/admin/pilots - Add a pilot venue
 * PATCH  /api/commander/admin/pilots - Update pilot metrics, status, assessment, conversion
 * DELETE /api/commander/admin/pilots - Remove a pilot venue record
 *
 * Wave 5E hardening:
 *  - Strictly restricted to verified Platform Super-Admins (403 for club managers/owners).
 *  - Uses LIMITS.write on POST/PATCH/DELETE and LIMITS.read on GET.
 *  - Preserves null metrics instead of coercing null -> 0.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { captureException } from '../../../src/lib/commander/errorMonitoring';
import { resolveAdminScope, isPlatformSuperAdmin } from '../../../src/lib/commander/adminAuth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('admin/pilots');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const ALLOWED_PILOT_STATUSES = new Set(['active', 'completed', 'paused', 'cancelled']);

function nullableFloat(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

function nullableInt(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const supabase = getSupabase();
    const scope = await resolveAdminScope(req, res, supabase);
    if (!scope.ok) {
      return res.status(scope.status || 401).json({ success: false, error: scope.error });
    }
    if (!scope.isSuperAdmin && !isPlatformSuperAdmin(scope.user, scope.staff)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Platform Admin Access Required' },
      });
    }

    if (req.method === 'POST') {
      try {
        const { venue_id, notes } = req.body || {};
        if (!venue_id) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Venue ID Is Required' },
          });
        }

        const { data: existing, error: existingErr } = await supabase
          .from('commander_pilot_venues')
          .select('id')
          .eq('venue_id', venue_id)
          .maybeSingle();
        if (existingErr) {
          console.warn('Commander admin pilots lookup error:', existingErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Check Existing Pilot' },
          });
        }
        if (existing) {
          return res.status(409).json({
            success: false,
            error: { code: 'ALREADY_EXISTS', message: 'Venue Is Already A Pilot' },
          });
        }

        const insertRow = {
          venue_id,
          status: 'active',
          pilot_start_date: new Date().toISOString(),
        };
        // commander_pilot_venues stores free-form pilot notes in final_assessment (no `notes` column).
        if (notes) insertRow.final_assessment = String(notes).slice(0, 2000);

        const { data, error } = await supabase
          .from('commander_pilot_venues')
          .insert(insertRow)
          .select()
          .maybeSingle();

        if (error) {
          console.warn('Commander admin pilots insert error:', error);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Create Pilot' },
          });
        }

        return res.status(201).json({ success: true, data: { pilot: data } });
      } catch (error) {
        captureException(error, {
          action: 'admin_pilots_create',
          endpoint: '/api/commander/admin/pilots',
        });
        return res.status(500).json({
          success: false,
          error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
        });
      }
    }

    if (req.method === 'PATCH') {
      try {
        const {
          id,
          status,
          uptime_percentage,
          support_tickets_count,
          staff_satisfaction_score,
          player_adoption_percentage,
          final_assessment,
          converted_to_paid,
          conversion_date,
          pilot_end_date,
        } = req.body || {};

        if (!id) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Pilot ID Is Required' },
          });
        }

        const updates = { updated_at: new Date().toISOString() };
        if (status !== undefined) {
          if (!ALLOWED_PILOT_STATUSES.has(status)) {
            return res.status(400).json({
              success: false,
              error: { code: 'VALIDATION_ERROR', message: 'Invalid Pilot Status' },
            });
          }
          updates.status = status;
        }
        if (uptime_percentage !== undefined) {
          const v = nullableFloat(uptime_percentage);
          if (v !== null && (v < 0 || v > 100)) {
            return res.status(400).json({
              success: false,
              error: { code: 'VALIDATION_ERROR', message: 'Uptime Must Be Between 0 And 100' },
            });
          }
          updates.uptime_percentage = v;
        }
        if (support_tickets_count !== undefined) {
          const v = nullableInt(support_tickets_count);
          if (v !== null && (v < 0 || v > 1000)) {
            return res.status(400).json({
              success: false,
              error: { code: 'VALIDATION_ERROR', message: 'Support Tickets Must Be Between 0 And 1000' },
            });
          }
          updates.support_tickets_count = v;
        }
        if (staff_satisfaction_score !== undefined) {
          const v = nullableFloat(staff_satisfaction_score);
          if (v !== null && (v < 0 || v > 5)) {
            return res.status(400).json({
              success: false,
              error: { code: 'VALIDATION_ERROR', message: 'Satisfaction Score Must Be Between 0 And 5' },
            });
          }
          updates.staff_satisfaction_score = v;
        }
        if (player_adoption_percentage !== undefined) {
          const v = nullableFloat(player_adoption_percentage);
          if (v !== null && (v < 0 || v > 100)) {
            return res.status(400).json({
              success: false,
              error: { code: 'VALIDATION_ERROR', message: 'Player Adoption Must Be Between 0 And 100' },
            });
          }
          updates.player_adoption_percentage = v;
        }
        if (final_assessment !== undefined) {
          updates.final_assessment = final_assessment === null ? null : String(final_assessment).slice(0, 4000);
        }
        if (converted_to_paid !== undefined) {
          updates.converted_to_paid = Boolean(converted_to_paid);
          if (updates.converted_to_paid && !conversion_date) {
            updates.conversion_date = new Date().toISOString();
          }
        }
        if (conversion_date !== undefined) {
          updates.conversion_date = conversion_date || null;
        }
        if (pilot_end_date !== undefined) {
          updates.pilot_end_date = pilot_end_date || null;
        }

        const { data, error } = await supabase
          .from('commander_pilot_venues')
          .update(updates)
          .eq('id', id)
          .select()
          .maybeSingle();

        if (error) {
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Update Pilot' },
          });
        }
        if (!data) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Pilot Not Found' },
          });
        }

        return res.status(200).json({ success: true, data: { pilot: data } });
      } catch (error) {
        captureException(error, {
          action: 'admin_pilots_update',
          endpoint: '/api/commander/admin/pilots',
        });
        return res.status(500).json({
          success: false,
          error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
        });
      }
    }

    if (req.method === 'DELETE') {
      try {
        const id = req.query.id || req.body?.id;
        if (!id) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Pilot ID Is Required' },
          });
        }

        const { error } = await supabase
          .from('commander_pilot_venues')
          .delete()
          .eq('id', id);

        if (error) {
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Delete Pilot' },
          });
        }

        return res.status(200).json({ success: true });
      } catch (error) {
        captureException(error, {
          action: 'admin_pilots_delete',
          endpoint: '/api/commander/admin/pilots',
        });
        return res.status(500).json({
          success: false,
          error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
        });
      }
    }

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    try {
      const { status } = req.query;

      let query = supabase
        .from('commander_pilot_venues')
        .select(`
          *,
          poker_venues (
            id,
            name,
            city,
            state
          )
        `)
        .order('pilot_start_date', { ascending: false });

      if (status) {
        query = query.eq('status', status);
      }

      const { data, error } = await query;

      if (error) {
        console.warn('Commander admin pilots query error:', error);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Fetch Pilots' },
        });
      }

      const rows = data || [];
      const venueIds = rows.map((r) => r.venue_id).filter(Boolean);
      let gamesAvailable = true;
      let tablesAvailable = true;
      const activeGamesByVenue = {};
      const tablesByVenue = {};

      if (venueIds.length > 0) {
        const [gamesRes, tablesRes] = await Promise.all([
          supabase
            .from('commander_games')
            .select('venue_id')
            .in('venue_id', venueIds)
            .in('status', ['waiting', 'running']),
          supabase
            .from('commander_tables')
            .select('venue_id')
            .in('venue_id', venueIds),
        ]);
        gamesAvailable = !gamesRes.error && Array.isArray(gamesRes.data);
        tablesAvailable = !tablesRes.error && Array.isArray(tablesRes.data);
        for (const g of gamesRes.data || []) {
          const vid = String(g.venue_id);
          activeGamesByVenue[vid] = (activeGamesByVenue[vid] || 0) + 1;
        }
        for (const t of tablesRes.data || []) {
          const vid = String(t.venue_id);
          tablesByVenue[vid] = (tablesByVenue[vid] || 0) + 1;
        }
      }

      // Preserve null metrics (never coerce null -> 0)
      const pilots = rows.map((pilot) => {
        const vid = String(pilot.venue_id);
        return {
          id: pilot.id,
          venue_id: pilot.venue_id,
          venue_name: pilot.poker_venues?.name || 'Unknown Venue',
          city: pilot.poker_venues?.city || '',
          state: pilot.poker_venues?.state || '',
          pilot_start_date: pilot.pilot_start_date,
          pilot_end_date: pilot.pilot_end_date,
          status: pilot.status,
          uptime_percentage: nullableFloat(pilot.uptime_percentage),
          support_tickets_count: nullableInt(pilot.support_tickets_count),
          staff_satisfaction_score: nullableFloat(pilot.staff_satisfaction_score),
          player_adoption_percentage: nullableFloat(pilot.player_adoption_percentage),
          weekly_reports: pilot.weekly_reports || [],
          final_assessment: pilot.final_assessment,
          converted_to_paid: Boolean(pilot.converted_to_paid),
          conversion_date: pilot.conversion_date,
          live_active_games: gamesAvailable ? activeGamesByVenue[vid] || 0 : null,
          live_tables_count: tablesAvailable ? tablesByVenue[vid] || 0 : null,
          created_at: pilot.created_at,
          updated_at: pilot.updated_at,
        };
      });

      return res.status(200).json({
        success: true,
        pilots,
      });
    } catch (error) {
      captureException(error, {
        action: 'admin_pilots_list',
        endpoint: '/api/commander/admin/pilots',
      });
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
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
