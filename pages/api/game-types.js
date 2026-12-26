/**
 * Game Types Configuration API
 * GET    /api/commander/game-types - List game types for venue (any authenticated staff)
 * POST   /api/commander/game-types - Create new game type (manager/owner)
 * PUT    /api/commander/game-types?id=X - Update game type or batch reorder (manager/owner)
 * DELETE /api/commander/game-types?id=X[&hard=true] - Archive or permanently delete game type (manager/owner)
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { normalizeSdColor } from '../../src/lib/commander/sdPalette';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { fieldsError } from '../../src/lib/commander/inputBounds';
import { runInBatches } from '../../src/lib/commander/batchAsync';
import {
  loadVenueJurisdictionSettings,
  evaluateJurisdictionGameCompliance,
} from '../../src/lib/commander/jurisdictionCompliance';

// 2026-12-10 (security leftovers): text and the PUT's sort_order / is_active
// were stored exactly as sent (any length, any JSON type). Exported for tests.
export const GAME_TYPE_FIELD_RULES = Object.freeze({
  name: { type: 'text', max: 80 },
  short_code: { type: 'text', max: 12 },
  stakes: { type: 'text', max: 40 },
  notes: { type: 'text', max: 1000 },
  sort_order: { type: 'number', integer: true, min: 0, max: 10000 },
  is_active: { type: 'bool' },
  min_buyin: { type: 'number', min: 0, max: 10000000 },
  max_buyin: { type: 'number', min: 0, max: 10000000 },
  rake_percent: { type: 'number', min: 0, max: 100 },
  rake_cap: { type: 'number', min: 0, max: 100000 },
  time_rate: { type: 'number', min: 0, max: 100000 },
});
const GAME_TYPE_NUMBER_KEYS = new Set(['min_buyin', 'max_buyin', 'max_players', 'rake_percent', 'rake_cap', 'time_rate', 'sort_order']);
const MAX_REORDER_ITEMS = 200;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('game-types');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function validateGameTypeNumbers({ min_buyin, max_buyin, max_players, rake_percent, rake_cap, time_rate }) {
  if (min_buyin !== undefined && (Number.isNaN(Number(min_buyin)) || Number(min_buyin) < 0)) {
    return 'Min Buy-In Must Be Zero Or Greater';
  }
  if (max_buyin !== undefined && (Number.isNaN(Number(max_buyin)) || Number(max_buyin) < 0)) {
    return 'Max Buy-In Must Be Zero Or Greater';
  }
  const minVal = min_buyin !== undefined ? Number(min_buyin) : 0;
  const maxVal = max_buyin !== undefined ? Number(max_buyin) : 0;
  if (maxVal > 0 && minVal > 0 && maxVal < minVal) {
    return 'Max Buy-In Must Be At Least Min Buy-In';
  }
  if (max_players !== undefined) {
    const mp = Number(max_players);
    if (!Number.isInteger(mp) || mp < 2 || mp > 10) {
      return 'Max Seats Must Be Between 2 And 10';
    }
  }
  if (rake_percent !== undefined && (Number.isNaN(Number(rake_percent)) || Number(rake_percent) < 0 || Number(rake_percent) > 100)) {
    return 'Rake Percent Must Be Between 0 And 100';
  }
  if (rake_cap !== undefined && (Number.isNaN(Number(rake_cap)) || Number(rake_cap) < 0)) {
    return 'Rake Cap Must Be Zero Or Greater';
  }
  if (time_rate !== undefined && (Number.isNaN(Number(time_rate)) || Number(time_rate) < 0)) {
    return 'Time Rate Must Be Zero Or Greater';
  }
  return null;
}

export default async function handler(req, res) {
  try {
    // Venue-scoped catalog varies by staff session and mutates via CRUD:
    // NEVER allow public CDN caching (prevents cross-venue cache leak & stale edits).
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      // 2026-12-10 (CMD-J): reads had no rate limit.
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    // GET is readable by any authenticated staff at the venue (Open Game, Table Assignments, Tables, Waitlist);
    // mutations require owner or manager role. Both PIN sessions and Owner sessions are accepted by guardStaff/guardManager.
    const _g = req.method === 'GET'
      ? await guardStaff(req, res)
      : await guardManager(req, res);
    if (!_g) return;

    try {
      const staff = {
        id: _g.id || _g.user_id || _g.linked_user_id || null,
        venue_id: _g.venue_id,
        role: _g.role,
        name: _g.display_name || _g.name || 'Staff',
      };

      if (!staff?.venue_id) {
        return res.status(403).json({ success: false, error: 'Staff Access Required' });
      }

      const venueId = staff.venue_id;

      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        res.setHeader('Allow', 'GET, POST, PUT, PATCH, DELETE');
        return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      // GET - List all game types for this venue
      if (req.method === 'GET') {
        const showInactive = req.query.include_inactive === 'true';
        let query = getSupabase()
          .from('commander_game_types')
          .select('*')
          .eq('venue_id', venueId)
          .order('sort_order', { ascending: true })
          .order('name', { ascending: true })
          .limit(200);

        if (!showInactive) {
          query = query.eq('is_active', true);
        }

        const { data, error } = await query;
        if (error) return res.status(500).json({ success: false, error: 'Internal Server Error' });
        return res.status(200).json({ success: true, data: data || [] });
      }

      // POST - Create new game type
      if (req.method === 'POST') {
        if (!['owner', 'manager'].includes(staff.role)) {
          return res.status(403).json({ success: false, error: 'Manager Access Required' });
        }

        const body = req.body || {};
        const postFieldError = fieldsError(body, GAME_TYPE_FIELD_RULES);
        if (postFieldError) return res.status(400).json({ success: false, error: postFieldError });
        const { color } = body;
        const name = String(body.name || '').trim();
        const short_code = String(body.short_code || '').trim().toUpperCase();
        const stakes = String(body.stakes || '').trim();

        if (!name || !short_code || !stakes) {
          return res.status(400).json({ success: false, error: 'Name, Short Code, And Stakes Are Required' });
        }

        const jurisdiction = await loadVenueJurisdictionSettings(getSupabase(), venueId);
        const compliancePre = evaluateJurisdictionGameCompliance(jurisdiction, body, { entityType: 'game_type' });
        if (!compliancePre.allowed) {
          return res.status(compliancePre.status).json({
            success: false,
            code: compliancePre.code,
            error: { code: compliancePre.code, message: compliancePre.message, details: compliancePre.details },
          });
        }

        const min_buyin = body.min_buyin !== undefined ? Number(body.min_buyin) : 100;
        const max_buyin = body.max_buyin !== undefined ? Number(body.max_buyin) : 0;
        const max_players = body.max_players !== undefined ? Number(body.max_players) : 9;
        const rake_type = ['pot', 'time', 'none'].includes(body.rake_type)
          ? body.rake_type
          : (jurisdiction.texas_compliance_mode ? 'time' : 'pot');
        const rake_percent = body.rake_percent !== undefined ? Number(body.rake_percent) : (rake_type === 'pot' ? 5.00 : 0);
        const rake_cap = body.rake_cap !== undefined ? Number(body.rake_cap) : (rake_type === 'pot' ? 15.00 : 0);
        const time_rate = body.time_rate !== undefined ? Number(body.time_rate) : 0;
        const sort_order = body.sort_order !== undefined ? Number(body.sort_order) : 0;

        const complianceResolved = evaluateJurisdictionGameCompliance(
          jurisdiction,
          { ...body, min_buyin, max_buyin, rake_type, rake_percent, rake_cap },
          { entityType: 'game_type' },
        );
        if (!complianceResolved.allowed) {
          return res.status(complianceResolved.status).json({
            success: false,
            code: complianceResolved.code,
            error: { code: complianceResolved.code, message: complianceResolved.message, details: complianceResolved.details },
          });
        }

        const validationErr = validateGameTypeNumbers({
          min_buyin, max_buyin, max_players, rake_percent, rake_cap, time_rate,
        });
        if (validationErr) {
          return res.status(400).json({ success: false, error: validationErr });
        }

        const { data, error } = await getSupabase()
          .from('commander_game_types')
          .insert({
            venue_id: venueId,
            name,
            short_code,
            stakes,
            min_buyin,
            max_buyin,
            max_players,
            rake_type,
            rake_percent,
            rake_cap,
            time_rate,
            color: normalizeSdColor(color, '#1054AE'),
            notes: body.notes ? String(body.notes).trim() : null,
            sort_order: Number.isFinite(sort_order) ? sort_order : 0,
            is_active: true,
          })
          .select()
          .maybeSingle();

        if (error) return res.status(500).json({ success: false, error: 'Internal Server Error' });
        if (!data) return res.status(500).json({ success: false, error: 'Failed To Create Game Type' });

        // Non-blocking audit log (safe for PIN sessions without Supabase user_id)
        try {
          const { error: logErr } = await getSupabase().from('commander_system_log').insert({
            venue_id: venueId,
            action: 'game_type_created',
            details: { game_type_id: data.id, name, short_code, stakes },
            performed_by: staff.id || null,
            performed_by_name: staff.name,
          });
          if (logErr) console.warn('[game-types] system log warning:', logErr?.message || logErr);
        } catch (logErr) {
          console.warn('[game-types] system log warning:', logErr?.message || logErr);
        }

        return res.status(201).json({ success: true, data });
      }

      // PUT / PATCH - Update game type or batch reorder
      if (req.method === 'PUT' || req.method === 'PATCH') {
        if (!['owner', 'manager'].includes(staff.role)) {
          return res.status(403).json({ success: false, error: 'Manager Access Required' });
        }

        const body = req.body || {};

        // Batch reorder: { action: 'reorder', order: [{ id, sort_order }, ...] }
        if (body.action === 'reorder' || Array.isArray(body.order)) {
          const items = Array.isArray(body.order) ? body.order : [];
          if (items.length === 0) {
            return res.status(400).json({ success: false, error: 'Order List Is Required' });
          }
          if (items.length > MAX_REORDER_ITEMS) {
            return res.status(400).json({ success: false, error: `Order List Must Have At Most ${MAX_REORDER_ITEMS} Items` });
          }
          const now = new Date().toISOString();
          const reorderTasks = items
            .map((item, i) => ({ item, index: i }))
            .filter(({ item }) => Boolean(item?.id));
          const reorderResults = await runInBatches(reorderTasks, 10, async ({ item, index }) => {
            const orderVal = Number.isFinite(Number(item.sort_order)) ? Number(item.sort_order) : index;
            const { error: reorderErr } = await getSupabase()
              .from('commander_game_types')
              .update({ sort_order: orderVal, updated_at: now })
              .eq('id', item.id)
              .eq('venue_id', venueId);
            return { error: reorderErr || null };
          });
          if (reorderResults.some((r) => r.error)) {
            return res.status(500).json({ success: false, error: 'Failed To Reorder Game Types' });
          }
          const reorderResponse = { success: true, data: { reordered: items.length } };
          return res.status(200).json(reorderResponse);
        }

        const id = req.query.id;
        if (!id) return res.status(400).json({ success: false, error: 'Game Type ID Required' });

        const putFieldError = fieldsError(body, GAME_TYPE_FIELD_RULES);
        if (putFieldError) return res.status(400).json({ success: false, error: putFieldError });
        for (const key of ['name', 'short_code', 'stakes']) {
          if (body[key] !== undefined && !String(body[key] ?? '').trim()) {
            return res.status(400).json({ success: false, error: 'Name, Short Code, And Stakes Cannot Be Empty' });
          }
        }

        if (body.rake_type !== undefined && !['pot', 'time', 'none'].includes(body.rake_type)) {
          return res.status(400).json({ success: false, error: 'Rake Type Must Be Pot, Time, Or None' });
        }

        // Load existing row to validate cross-field min_buyin <= max_buyin on partial updates
        const { data: existingRow, error: existingErr } = await getSupabase()
          .from('commander_game_types')
          .select('id, min_buyin, max_buyin, rake_type, rake_percent, rake_cap')
          .eq('id', id)
          .eq('venue_id', venueId)
          .maybeSingle();

        if (existingErr) {
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }
        if (!existingRow) {
          return res.status(404).json({ success: false, error: 'Game Type Not Found' });
        }

        const effectiveMinBuyin = body.min_buyin !== undefined ? body.min_buyin : existingRow.min_buyin;
        const effectiveMaxBuyin = body.max_buyin !== undefined ? body.max_buyin : existingRow.max_buyin;

        const jurisdiction = await loadVenueJurisdictionSettings(getSupabase(), venueId);
        const putCompliance = evaluateJurisdictionGameCompliance(
          jurisdiction,
          {
            ...body,
            min_buyin: effectiveMinBuyin,
            max_buyin: effectiveMaxBuyin,
            ...(body.rake_type !== undefined ? { rake_type: body.rake_type } : {}),
            ...(body.rake_percent !== undefined ? { rake_percent: body.rake_percent } : {}),
            ...(body.rake_cap !== undefined ? { rake_cap: body.rake_cap } : {}),
          },
          { entityType: 'game_type' },
        );
        if (!putCompliance.allowed) {
          return res.status(putCompliance.status).json({
            success: false,
            code: putCompliance.code,
            error: { code: putCompliance.code, message: putCompliance.message, details: putCompliance.details },
          });
        }

        const validationErr = validateGameTypeNumbers({
          min_buyin: effectiveMinBuyin,
          max_buyin: effectiveMaxBuyin,
          max_players: body.max_players,
          rake_percent: body.rake_percent,
          rake_cap: body.rake_cap,
          time_rate: body.time_rate,
        });
        if (validationErr) {
          return res.status(400).json({ success: false, error: validationErr });
        }

        const updates = {};
        const allowed = [
          'name', 'short_code', 'stakes', 'min_buyin', 'max_buyin', 'max_players',
          'rake_type', 'rake_percent', 'rake_cap', 'time_rate', 'color', 'notes',
          'sort_order', 'is_active',
        ];
        for (const key of allowed) {
          if (req.body && req.body[key] !== undefined) {
            updates[key] = key === 'short_code'
              ? String(req.body[key]).trim().toUpperCase()
              : key === 'color' ? normalizeSdColor(req.body[key], '#1054AE')
              : (key === 'name' || key === 'stakes') ? String(req.body[key]).trim()
              : key === 'notes' ? (req.body[key] ? String(req.body[key]).trim() : null)
              : GAME_TYPE_NUMBER_KEYS.has(key) ? (req.body[key] === null || req.body[key] === '' ? null : Number(req.body[key]))
              : req.body[key];
          }
        }
        updates.updated_at = new Date().toISOString();

        const { data, error } = await getSupabase()
          .from('commander_game_types')
          .update(updates)
          .eq('id', id)
          .eq('venue_id', venueId)
          .select()
          .maybeSingle();

        if (error) return res.status(500).json({ success: false, error: 'Internal Server Error' });
        if (!data) return res.status(404).json({ success: false, error: 'Game Type Not Found' });
        return res.status(200).json({ success: true, data });
      }

      // DELETE - Archive (soft delete) by default, or hard delete with ?hard=true
      if (req.method === 'DELETE') {
        if (!['owner', 'manager'].includes(staff.role)) {
          return res.status(403).json({ success: false, error: 'Manager Access Required' });
        }

        const id = req.query.id;
        if (!id) return res.status(400).json({ success: false, error: 'Game Type ID Required' });

        const hardDelete = req.query.hard === 'true';

        if (hardDelete) {
          const { data, error } = await getSupabase()
            .from('commander_game_types')
            .delete()
            .eq('id', id)
            .eq('venue_id', venueId)
            .select()
            .maybeSingle();

          if (error) return res.status(500).json({ success: false, error: 'Failed To Delete Game Type' });
          if (!data) return res.status(404).json({ success: false, error: 'Game Type Not Found' });
          return res.status(200).json({ success: true, data, deleted: true });
        }

        const { data, error } = await getSupabase()
          .from('commander_game_types')
          .update({ is_active: false, updated_at: new Date().toISOString() })
          .eq('id', id)
          .eq('venue_id', venueId)
          .select()
          .maybeSingle();

        if (error) return res.status(500).json({ success: false, error: 'Internal Server Error' });
        if (!data) return res.status(404).json({ success: false, error: 'Game Type Not Found' });
        return res.status(200).json({ success: true, data, archived: true });
      }
    } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
      console.error('[game-types] API error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
