import { fitsTvConfig } from '../../../src/lib/commander/tvConfigBudget';
/**
 * Multi-TV Wall Zones & Staggered Playlists API
 * GET  /api/commander/displays/zones?venue_id=...
 * POST /api/commander/displays/zones
 *   - action: 'assign_zone'       -> assigns device config.wall_zone & config.stagger_index
 *   - action: 'apply_zone_preset' -> atomically switches all TVs in zone to preset & staggers playlist phases
 *   - action: 'stagger_zone'      -> re-indexes all rotation TVs in zone with contiguous stagger_index
 *
 * Auth: STAFF (`guardStaff` + `DISPLAY_ROLES` + `denyCrossVenue`)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { logAction } from '../../../src/lib/commander/audit';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, DISPLAY_ROLES, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DEFAULT_WALL_ZONES,
  WALL_ZONE_PRESET_LIST,
  sanitizeWallZoneName,
  normalizeStaggerIndex,
  getWallZonePreset,
  staggerPlaylistScreens,
  computeZoneStaggerAssignments,
  groupDevicesByWallZone,
} from '../../../src/lib/commander/tvWallZones';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('displays/zones');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const rawVenueId = req.method === 'GET'
      ? req.query?.venue_id
      : (req.body?.venue_id || req.query?.venue_id);
    const venueId = rawVenueId || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'TV Wall Zones')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const { data: rows, error: listErr } = await supabase
        .from('commander_table_displays')
        .select('id, device_id, device_name, device_type, assignment_locked, display_mode, rotation_screens, rotation_interval, is_online, config')
        .eq('venue_id', venueId)
        .limit(200);
      if (listErr) {
        console.warn('[displays/zones] GET error:', listErr.message || listErr);
        return res.status(500).json({ success: false, error: 'Failed To Load TV Wall Zones' });
      }
      const tvRows = (Array.isArray(rows) ? rows : []).filter((d) =>
        ['tv', 'monitor', 'projector'].includes(String(d.device_type || '').toLowerCase())
      );
      return res.status(200).json({
        success: true,
        data: {
          default_zones: DEFAULT_WALL_ZONES,
          presets: WALL_ZONE_PRESET_LIST,
          zones: groupDevicesByWallZone(tvRows),
        },
      });
    }

    if (denyUnlessRole(res, staff, DISPLAY_ROLES, 'Managing TV Wall Zones')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();

    if (action === 'swap_screens') {
      if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Swapping TV Screens')) return;
      const { first, second, first_version, second_version } = body;
      if (![first, second].every(id => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
        || first.toLowerCase() === second.toLowerCase()
        || ![first_version, second_version].every(n => Number.isInteger(n) && n >= 0 && n <= 2147483647)) {
        return res.status(400).json({ success: false, error: 'Select Two Different TVs And Refresh Their Settings' });
      }
      const { data, error } = await supabase.rpc('commander_swap_tv_screens', {
        p_venue_id: venueId, p_first: first, p_second: second,
        p_first_version: first_version, p_second_version: second_version,
      });
      if (error) throw error;
      if (data !== true) return res.status(409).json({ success: false, error: 'TVs Changed, Locked Or Scheduled. Refresh Before Swapping.' });
      try {
        await logAction({ action: 'tv_screens_swapped', category: 'settings' }, {
          venueId, staffId: staff.id, targetType: 'commander_device', targetId: first,
          targetName: 'Two TVs', metadata: { first, second, first_version, second_version }, req,
        });
      } catch (err) { console.warn('[displays/zones] swap audit failed', err?.message); }
      return res.status(200).json({ success: true, data: { updated_count: 2 } });
    }

    if (action === 'assign_zone') {
      const deviceId = typeof body.device_id === 'string' ? body.device_id.trim().slice(0, 128) : '';
      if (!deviceId) {
        return res.status(400).json({ success: false, error: 'Device ID Is Required' });
      }
      const wallZone = sanitizeWallZoneName(body.wall_zone);
      const staggerIndex = body.stagger_index !== undefined
        ? normalizeStaggerIndex(body.stagger_index)
        : undefined;

      const { data: existing, error: loadErr } = await supabase
        .from('commander_table_displays')
        .select('id, venue_id, device_id, device_name, config')
        .eq('device_id', deviceId)
        .maybeSingle();

      if (loadErr) {
        console.warn('[displays/zones] load device error:', loadErr.message || loadErr);
        return res.status(500).json({ success: false, error: 'Failed To Load TV Device' });
      }
      if (!existing) {
        return res.status(404).json({ success: false, error: 'Display Not Found' });
      }
      if (denyCrossVenue(res, staff, existing, 'Display')) return;

      const baseCfg = existing.config && typeof existing.config === 'object' && !Array.isArray(existing.config)
        ? { ...existing.config }
        : {};
      if (wallZone) baseCfg.wall_zone = wallZone;
      else delete baseCfg.wall_zone;
      if (staggerIndex !== undefined) {
        baseCfg.stagger_index = staggerIndex;
        delete baseCfg.stagger_pre_rotated;
      }

      if (!fitsTvConfig(baseCfg)) {
        return res.status(400).json({ success: false, error: 'Display Config Size Limit Exceeded' });
      }

      const { data: updated, error: updErr } = await supabase
        .from('commander_table_displays')
        .update({ config: baseCfg })
        .eq('device_id', deviceId)
        .eq('venue_id', existing.venue_id)
        .select()
        .maybeSingle();

      if (updErr) {
        console.warn('[displays/zones] assign_zone update error:', updErr.message || updErr);
        return res.status(500).json({ success: false, error: 'Failed To Assign TV Wall Zone' });
      }
      return res.status(200).json({
        success: true,
        data: {
          display: updated,
          wall_zone: wallZone,
          stagger_index: baseCfg.stagger_index ?? 0,
        },
      });
    }

    if (action === 'apply_zone_preset') {
      const wallZone = sanitizeWallZoneName(body.wall_zone || 'Main Wall');
      const preset = getWallZonePreset(body.preset);
      if (!preset) {
        return res.status(400).json({ success: false, error: 'Unknown Wall Zone Preset' });
      }

      const { data: rows, error: loadErr } = await supabase
        .from('commander_table_displays')
        .select('id, venue_id, device_id, device_name, device_type, assignment_locked, display_mode, rotation_screens, rotation_interval, config')
        .eq('venue_id', venueId)
        .limit(200);

      if (loadErr) {
        console.warn('[displays/zones] load venue TVs error:', loadErr.message || loadErr);
        return res.status(500).json({ success: false, error: 'Failed To Load Venue Displays' });
      }

      const assignments = computeZoneStaggerAssignments(rows || [], wallZone);
      if (assignments.length === 0) {
        return res.status(404).json({
          success: false,
          error: 'No Paired TVs Found In Selected Wall Zone',
        });
      }

      const rowById = new Map((rows || []).map((r) => [r.device_id, r]));
      if (assignments.some(item => rowById.get(item.device_id)?.assignment_locked)) {
        return res.status(409).json({ success: false, error: 'Unlock TVs In This Zone First' });
      }
      const results = [];
      for (const item of assignments) {
        const cur = rowById.get(item.device_id);
        const baseCfg = cur?.config && typeof cur.config === 'object' && !Array.isArray(cur.config)
          ? { ...cur.config }
          : {};
        const nextCfg = {
          ...baseCfg,
          wall_zone: baseCfg.wall_zone || wallZone,
          stagger_index: item.stagger_index,
          stagger_pre_rotated: true,
          zone_preset: preset.id,
        };
        if (!fitsTvConfig(nextCfg)) {
          return res.status(400).json({ success: false, error: 'Display Config Size Limit Exceeded' });
        }
        const staggeredScreens = staggerPlaylistScreens(preset.rotation_screens, item.stagger_index);
        const { error: updErr } = await supabase
          .from('commander_table_displays')
          .update({
            display_mode: preset.display_mode,
            rotation_screens: staggeredScreens,
            rotation_interval: preset.rotation_interval,
            config: nextCfg,
          })
          .eq('device_id', item.device_id)
          .eq('venue_id', venueId);

        if (updErr) {
          console.warn('[displays/zones] apply_zone_preset update error:', updErr.message || updErr);
          return res.status(500).json({ success: false, error: 'Failed To Apply Wall Zone Preset' });
        }
        results.push({
          device_id: item.device_id,
          device_name: item.device_name,
          wall_zone: nextCfg.wall_zone,
          stagger_index: item.stagger_index,
          display_mode: preset.display_mode,
          rotation_screens: staggeredScreens,
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          wall_zone: wallZone,
          preset: preset.id,
          updated_count: results.length,
          devices: results,
        },
      });
    }

    if (action === 'stagger_zone') {
      const wallZone = sanitizeWallZoneName(body.wall_zone || 'Main Wall');
      const { data: rows, error: loadErr } = await supabase
        .from('commander_table_displays')
        .select('id, venue_id, device_id, device_name, device_type, assignment_locked, display_mode, rotation_screens, config')
        .eq('venue_id', venueId)
        .limit(200);

      if (loadErr) {
        console.warn('[displays/zones] stagger_zone load error:', loadErr.message || loadErr);
        return res.status(500).json({ success: false, error: 'Failed To Load Venue Displays' });
      }

      const rotationRows = (rows || []).filter(
        (r) => String(r.display_mode || 'rotation').toLowerCase() === 'rotation'
      );
      const assignments = computeZoneStaggerAssignments(rotationRows, wallZone);
      if (assignments.length === 0) {
        return res.status(404).json({
          success: false,
          error: 'No Rotating TVs Found In Selected Wall Zone',
        });
      }

      const rowById = new Map(rotationRows.map((r) => [r.device_id, r]));
      if (assignments.some(item => rowById.get(item.device_id)?.assignment_locked)) {
        return res.status(409).json({ success: false, error: 'Unlock TVs In This Zone First' });
      }
      const results = [];
      for (const item of assignments) {
        const cur = rowById.get(item.device_id);
        const baseCfg = cur?.config && typeof cur.config === 'object' && !Array.isArray(cur.config)
          ? { ...cur.config }
          : {};
        const nextCfg = { ...baseCfg, stagger_index: item.stagger_index, stagger_pre_rotated: true };
        if (!fitsTvConfig(nextCfg)) {
          return res.status(400).json({ success: false, error: 'Display Config Size Limit Exceeded' });
        }
        const screens = Array.isArray(cur?.rotation_screens) && cur.rotation_screens.length > 1
          ? staggerPlaylistScreens(cur.rotation_screens, item.stagger_index)
          : (cur?.rotation_screens || ['waitlist', 'high_hand', 'promotions']);

        const { error: updErr } = await supabase
          .from('commander_table_displays')
          .update({
            rotation_screens: screens,
            config: nextCfg,
          })
          .eq('device_id', item.device_id)
          .eq('venue_id', venueId);

        if (updErr) {
          console.warn('[displays/zones] stagger_zone update error:', updErr.message || updErr);
          return res.status(500).json({ success: false, error: 'Failed To Stagger Wall Zone' });
        }
        results.push({
          device_id: item.device_id,
          device_name: item.device_name,
          stagger_index: item.stagger_index,
          rotation_screens: screens,
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          wall_zone: wallZone,
          updated_count: results.length,
          devices: results,
        },
      });
    }

    return res.status(400).json({ success: false, error: 'Unknown Wall Zone Action' });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error /displays/zones]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
