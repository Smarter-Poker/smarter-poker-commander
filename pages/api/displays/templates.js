import { fitsTvConfig } from '../../../src/lib/commander/tvConfigBudget';
/**
 * Multi-Venue TV Wall Templates API
 * GET  /api/commander/displays/templates?venue_id=... -> Export current room's TV wall blueprint + saved templates
 * POST /api/commander/displays/templates
 *   - action: 'save'          -> Save named TV wall template in desk_customization.tv_wall_templates
 *   - action: 'apply'|'clone' -> Apply validated blueprint to current venue OR another manager-owned venue
 *
 * Auth: MANAGER / OWNER (`guardStaff` + `MANAGER_ROLES` + verified `commander_staff` membership on target venue)
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue, isSameVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DESK_VERSION_COLUMNS,
  DESK_CONFLICT_BODY,
  setDeskKey,
  patchDeskKeyIfUnchanged,
} from '../../../src/lib/commander/deskCustomizationWrite';
import {
  MAX_SAVED_WALL_TEMPLATES,
  exportWallTemplate,
  validateWallTemplate,
} from '../../../src/lib/commander/tvWallTemplates';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('displays/templates');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

async function verifyTargetVenueManager(supabase, staff, targetVenueId) {
  if (isSameVenue(staff, { venue_id: targetVenueId })) {
    return { allowed: true };
  }
  const userIds = [
    ...new Set(
      [staff?.user_id, staff?.linked_user_id]
        .filter((v) => v !== undefined && v !== null && String(v).trim() !== '')
        .map((v) => String(v).trim())
        .filter((v) => !/[,()]/.test(v))
    ),
  ];
  if (userIds.length === 0) {
    return { allowed: false, status: 403, message: 'Cross-Venue Cloning Requires Verified Multi-Venue Manager Access' };
  }

  const orClauses = userIds.flatMap((uid) => [`user_id.eq.${uid}`, `linked_user_id.eq.${uid}`]);
  const { data: memberships, error } = await supabase
    .from('commander_staff')
    .select('id, role, venue_id, is_active')
    .or(orClauses.join(','))
    .eq('venue_id', targetVenueId)
    .eq('is_active', true)
    .limit(20);

  if (error) {
    console.warn('[displays/templates] target venue membership error:', error.message || error);
    return { allowed: false, status: 500, message: 'Failed To Verify Target Venue Access' };
  }

  const hasManagerRow = Array.isArray(memberships) && memberships.some(
    (row) => row && row.is_active !== false && MANAGER_ROLES.includes(String(row.role || '').toLowerCase())
  );
  if (hasManagerRow) {
    return { allowed: true };
  }

  // Match auth.js Path 2: owner-only accounts with an active/trialing subscription
  // at the target venue and no commander_staff row.
  const { data: subs, error: subErr } = await supabase
    .from('commander_subscriptions')
    .select('id, venue_id, owner_id, status')
    .in('owner_id', userIds)
    .eq('venue_id', targetVenueId)
    .in('status', ['active', 'trialing'])
    .limit(5);

  if (subErr) {
    console.warn('[displays/templates] target venue subscription error:', subErr.message || subErr);
    return { allowed: false, status: 500, message: 'Failed To Verify Target Venue Access' };
  }
  if (Array.isArray(subs) && subs.length > 0) {
    return { allowed: true };
  }

  return { allowed: false, status: 403, message: 'Manager Or Owner Role Required On Target Venue' };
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
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Managing TV Wall Templates')) return;

    const venueId = (req.method === 'GET' ? req.query?.venue_id : (req.body?.venue_id || req.query?.venue_id))
      || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'TV Wall Templates')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const [displaysRes, settingsRes] = await Promise.all([
        supabase
          .from('commander_table_displays')
          .select('device_name, device_type, display_mode, rotation_screens, rotation_interval, config')
          .eq('venue_id', venueId)
          .limit(200),
        supabase
          .from('commander_venue_settings')
          .select('desk_customization')
          .eq('venue_id', venueId)
          .maybeSingle(),
      ]);

      if (displaysRes.error) {
        console.warn('[displays/templates] GET displays error:', displaysRes.error.message || displaysRes.error);
        return res.status(500).json({ success: false, error: 'Failed To Load Room Displays' });
      }
      if (settingsRes.error) {
        console.warn('[displays/templates] GET settings error:', settingsRes.error.message || settingsRes.error);
        return res.status(500).json({ success: false, error: 'Failed To Load Room Settings' });
      }

      const desk = settingsRes.data?.desk_customization && typeof settingsRes.data.desk_customization === 'object'
        ? settingsRes.data.desk_customization
        : {};
      const blueprint = exportWallTemplate({
        name: typeof req.query?.name === 'string' && req.query.name.trim()
          ? req.query.name.trim()
          : 'Room TV Wall Blueprint',
        devices: displaysRes.data || [],
        bilingualMode: desk.tc_config?.bilingual_tv_mode || 'off',
        waitlistTheme: desk.waitlist_colors || null,
        displaySlides: Array.isArray(desk.display_slides) ? desk.display_slides : [],
      });
      const currentTvCount = (Array.isArray(displaysRes.data) ? displaysRes.data : []).filter(
        (d) => d && ['tv', 'monitor', 'projector', 'kiosk'].includes(String(d.device_type || '').toLowerCase())
      ).length;
      const savedTemplates = (Array.isArray(desk.tv_wall_templates) ? desk.tv_wall_templates : []).map((t) => {
        const slotCount = Array.isArray(t?.slots) ? t.slots.length : 0;
        const slotWarning = slotCount > currentTvCount
          ? `Template Has ${slotCount} TV Slots, Room Currently Has ${currentTvCount}`
          : null;
        return slotWarning ? { ...t, slot_warning: slotWarning } : t;
      });

      return res.status(200).json({
        success: true,
        data: {
          blueprint,
          saved_templates: savedTemplates,
          current_tv_count: currentTvCount,
        },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'apply').trim().toLowerCase();

    const checked = validateWallTemplate(body.template);
    if (!checked.ok) {
      return res.status(400).json({ success: false, error: checked.error });
    }
    const tpl = checked.template;

    if (action === 'save') {
      const { data: settingsRow, error: readErr } = await supabase
        .from('commander_venue_settings')
        .select(DESK_VERSION_COLUMNS)
        .eq('venue_id', venueId)
        .maybeSingle();

      if (readErr) {
        console.warn('[displays/templates] read saved templates error:', readErr.message || readErr);
        return res.status(500).json({ success: false, error: 'Failed To Load Saved Wall Templates' });
      }
      const desk = settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? settingsRow.desk_customization
        : {};
      const existingList = Array.isArray(desk.tv_wall_templates) ? desk.tv_wall_templates : [];
      const entry = {
        ...tpl,
        saved_at: new Date().toISOString(),
      };
      const nextList = [entry, ...existingList.filter((t) => t?.name !== entry.name)]
        .slice(0, MAX_SAVED_WALL_TEMPLATES);

      const patchResult = await patchDeskKeyIfUnchanged(supabase, {
        venueId,
        readRow: settingsRow,
        path: ['tv_wall_templates'],
        value: nextList,
        updatedBy: staff.id || null,
      });
      if (patchResult.conflict) {
        return res.status(409).json(DESK_CONFLICT_BODY);
      }
      if (patchResult.error) {
        console.warn('[displays/templates] save template error:', patchResult.error.message || patchResult.error);
        return res.status(500).json({ success: false, error: 'Failed To Save Wall Template' });
      }
      return res.status(200).json({
        success: true,
        data: {
          saved_templates: nextList,
        },
      });
    }

    if (action === 'apply' || action === 'clone') {
      const targetVenueId = body.target_venue_id || venueId;
      const access = await verifyTargetVenueManager(supabase, staff, targetVenueId);
      if (!access.allowed) {
        return res.status(access.status).json({
          success: false,
          error: { code: access.status === 403 ? 'FORBIDDEN' : 'SERVER_ERROR', message: access.message },
        });
      }

      // Apply room-level settings (bilingual mode, theme colors, slides when included)
      if (tpl.room_settings?.bilingual_tv_mode) {
        const { error: biErr } = await setDeskKey(supabase, {
          venueId: targetVenueId,
          path: ['tc_config', 'bilingual_tv_mode'],
          value: tpl.room_settings.bilingual_tv_mode,
          updatedBy: staff.id || null,
        });
        if (biErr) {
          console.warn('[displays/templates] bilingual apply error:', biErr.message || biErr);
          return res.status(500).json({ success: false, error: 'Failed To Apply Room Settings' });
        }
      }
      if (tpl.room_settings?.waitlist_theme) {
        const { error: themeErr } = await setDeskKey(supabase, {
          venueId: targetVenueId,
          path: ['waitlist_colors'],
          value: tpl.room_settings.waitlist_theme,
          updatedBy: staff.id || null,
        });
        if (themeErr) {
          console.warn('[displays/templates] theme apply error:', themeErr.message || themeErr);
          return res.status(500).json({ success: false, error: 'Failed To Apply Waitlist Theme' });
        }
      }
      if (body.include_slides === true && Array.isArray(tpl.room_settings?.display_slides)) {
        const { error: slidesErr } = await setDeskKey(supabase, {
          venueId: targetVenueId,
          path: ['display_slides'],
          value: tpl.room_settings.display_slides,
          updatedBy: staff.id || null,
        });
        if (slidesErr) {
          console.warn('[displays/templates] slides apply error:', slidesErr.message || slidesErr);
          return res.status(500).json({ success: false, error: 'Failed To Apply Display Slides' });
        }
      }

      const { data: targetRows, error: loadTargetErr } = await supabase
        .from('commander_table_displays')
        .select('id, device_id, device_name, device_type, display_mode, rotation_screens, rotation_interval, assignment_locked, clock_tournament_id, config')
        .eq('venue_id', targetVenueId)
        .limit(200);

      if (loadTargetErr) {
        console.warn('[displays/templates] load target TVs error:', loadTargetErr.message || loadTargetErr);
        return res.status(500).json({ success: false, error: 'Failed To Load Target Venue Displays' });
      }

      const targetTvs = (Array.isArray(targetRows) ? targetRows : [])
        .filter((d) => ['tv', 'monitor', 'projector', 'kiosk'].includes(String(d.device_type || '').toLowerCase()))
        .sort((a, b) => String(a.device_name || a.device_id).localeCompare(String(b.device_name || b.device_id)));

      if (targetTvs.length > 0 && tpl.slots.length > 0) {
        const affected = targetTvs.slice(0, tpl.slots.length);
        if (affected.some(d => d.assignment_locked)) {
          return res.status(409).json({ success: false, error: 'Unlock Target TVs Before Applying This Template' });
        }
        const preApplySnap = {
          id: crypto.randomUUID(),
          label: `Apply Wall Blueprint: ${tpl.name}`.slice(0, 80),
          saved_at: new Date().toISOString(),
          actor: String(staff.display_name || staff.name || staff.email || 'Manager').slice(0, 80),
          devices: affected.map((d) => {
            const cfg = d?.config && typeof d.config === 'object' && !Array.isArray(d.config) ? d.config : {};
            return {
              device_id: String(d.device_id),
              device_name: typeof d.device_name === 'string' ? d.device_name.slice(0, 80) : String(d.device_id),
              display_mode: typeof d.display_mode === 'string' ? d.display_mode : 'rotation',
              rotation_screens: Array.isArray(d.rotation_screens) ? d.rotation_screens.slice(0, 12) : [],
              rotation_interval: Number(d.rotation_interval) || 30,
              clock_tournament_id: d.clock_tournament_id || null,
              zone: typeof cfg.zone === 'string' ? cfg.zone : '',
              dim_mode: typeof cfg.dim_mode === 'string' ? cfg.dim_mode : 'branded',
            };
          }),
        };
        const { error: snapErr } = await setDeskKey(supabase, {
          venueId: targetVenueId,
          path: ['tc_config', 'tv_last_fleet_snapshot'],
          value: preApplySnap,
          updatedBy: staff.id || null,
        });
        if (snapErr) {
          console.warn('[displays/templates] pre-apply snapshot warning:', snapErr.message || snapErr);
        }
      }

      const applied = [];
      const hasPrimarySlot = tpl.slots
        .slice(0, Math.min(targetTvs.length, tpl.slots.length))
        .some((s) => s?.primary_audio === true);
      for (let i = 0; i < targetTvs.length && i < tpl.slots.length; i += 1) {
        const dev = targetTvs[i];
        const slot = tpl.slots[i];
        const baseCfg = dev.config && typeof dev.config === 'object' && !Array.isArray(dev.config)
          ? { ...dev.config }
          : {};
        const isPrimarySlot = slot.primary_audio === true;
        const nextCfg = {
          ...baseCfg,
          orientation: slot.orientation,
          rotation_deg: slot.rotation_deg,
          overscan_pct: slot.overscan_pct,
          stagger_index: slot.stagger_index,
          audio_chimes: slot.audio_chimes,
          voice_callouts: slot.voice_callouts,
          primary_audio: isPrimarySlot,
        };
        if (hasPrimarySlot && !isPrimarySlot) {
          nextCfg.primary_audio_only = true;
        } else {
          delete nextCfg.primary_audio_only;
        }
        if (slot.wall_zone) nextCfg.wall_zone = slot.wall_zone;
        else delete nextCfg.wall_zone;
        if (slot.wall_slice) nextCfg.wall_slice = slot.wall_slice;
        else delete nextCfg.wall_slice;
        if (slot.fallback_screen) nextCfg.fallback_screen = slot.fallback_screen;
        else delete nextCfg.fallback_screen;
        if (slot.tv_schedule) nextCfg.tv_schedule = slot.tv_schedule;
        if (slot.audio_profile) nextCfg.audio_profile = slot.audio_profile;
        if (slot.display_prefs) nextCfg.display_prefs = slot.display_prefs;

        if (!fitsTvConfig(nextCfg)) {
          return res.status(400).json({ success: false, error: 'Display Config Size Limit Exceeded' });
        }

        const { error: updErr } = await supabase
          .from('commander_table_displays')
          .update({
            display_mode: slot.display_mode,
            rotation_screens: slot.rotation_screens,
            rotation_interval: slot.rotation_interval,
            config: nextCfg,
          })
          .eq('device_id', dev.device_id)
          .eq('venue_id', targetVenueId);

        if (updErr) {
          console.warn('[displays/templates] update target TV error:', updErr.message || updErr);
          return res.status(500).json({ success: false, error: 'Failed To Apply Wall Template To TV' });
        }
        applied.push({
          device_id: dev.device_id,
          device_name: dev.device_name || dev.device_id,
          slot_label: slot.slot_label,
          display_mode: slot.display_mode,
          wall_zone: slot.wall_zone,
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          target_venue_id: targetVenueId,
          template_name: tpl.name,
          applied_count: applied.length,
          applied_devices: applied,
        },
      });
    }

    return res.status(400).json({ success: false, error: 'Unknown Wall Template Action' });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error /displays/templates]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
