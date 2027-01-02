/**
 * Tournament Template Detail API
 * GET /api/commander/tournaments/templates/[id] - Get template
 * PUT /api/commander/tournaments/templates/[id] - Update template
 * DELETE /api/commander/tournaments/templates/[id] - Delete template
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { structureRejection, normalizeStructure, withScheduledBreaks } from '../../../../src/lib/commander/structureValidation';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/templates/[id]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

/**
 * 2026-08-20 audit fix: every handler in this file addressed the template by id
 * alone with no venue check, so any authenticated staff member could read,
 * overwrite, or DELETE another venue's tournament templates by guessing/holding
 * a template id. Load the row first and reject a venue mismatch.
 *
 * Returns the template row, or null after having already sent the response.
 */
async function loadOwnedTemplate(res, id, staff) {
    if (!id) {
        res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Template ID Required' } });
        return null;
    }

    const { data, error } = await getSupabase()
        .from('commander_tournament_templates')
        .select('*')
        .eq('id', id)
        .maybeSingle();

    if (error) {
        console.error('[tournaments/templates] template read failed', {
            id, code: error.code, message: error.message, details: error.details,
        });
        res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Read Template' } });
        return null;
    }

    if (!data) {
        res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Template Not Found' } });
        return null;
    }

    if (denyCrossVenue(res, staff, data, 'Template')) {
        return null;
    }

    return data;
}

// Auth: STAFF on EVERY method, reads included.
// 2026-08-20 audit fix: this used guardWriteStaff, which returns `true` for GET
// and let an unauthenticated caller read any venue's template by id.
export default async function handler(req, res) {
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

      const _g = await guardStaff(req, res); if (!_g) return;
      // 2026-12-10 (lane CMD-C): directing an event is for the Tournament Director roles the screens allow
      // (owner, manager, dual rate, floor). This route answered any staff session.
      if (req.method !== 'GET' && denyNonDirector(res, _g)) return;
      const { id } = req.query;

      if (req.method === 'GET') return getTemplate(req, res, id, _g);
      if (req.method === 'PUT' || req.method === 'PATCH') return updateTemplate(req, res, id, _g);
      if (req.method === 'DELETE') return deleteTemplate(req, res, id, _g);

      res.setHeader('Allow', ['GET', 'PUT', 'PATCH', 'DELETE']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

function hydrateTemplate(row) {
    if (!row || typeof row !== 'object') return row;
    const settings = (row.settings && typeof row.settings === 'object') ? row.settings : {};
    return {
        ...row,
        bounty_amount: row.bounty_amount !== undefined ? row.bounty_amount : (settings.bounty_amount ?? null),
        variant: row.variant || settings.variant || settings.game_variant || 'nlh',
        game_variant: row.game_variant || settings.game_variant || settings.variant || 'nlh',
        is_multi_day: row.is_multi_day !== undefined ? Boolean(row.is_multi_day) : Boolean(settings.is_multi_day),
        total_days: row.total_days ?? settings.total_days ?? 1,
        flight_label: row.flight_label ?? settings.flight_label ?? null,
        bag_and_tag_level: row.bag_and_tag_level ?? settings.bag_and_tag_level ?? null,
        structure_notes: row.structure_notes ?? settings.structure_notes ?? null,
        tour: row.tour ?? settings.tour ?? null,
        currency: settings.currency || 'USD',
        table_max: settings.table_max || 9,
        redraw_levels: Array.isArray(settings.redraw_levels) ? settings.redraw_levels : [27, 18, 9],
        payout_preset: settings.payout_preset || null,
        fee_breakdown: settings.fee_breakdown || null,
        dealer_bonus: settings.dealer_bonus || null,
        shot_clock: settings.shot_clock || null,
        tda_rules: settings.tda_rules || null,
        is_favorite: Boolean(settings.is_favorite),
        is_locked: Boolean(settings.is_locked),
        archived: Boolean(settings.archived),
        template_version: Number(settings.template_version) || 1,
        version_history: Array.isArray(settings.version_history) ? settings.version_history : [],
    };
}

function isManagerOrOwner(staff) {
    const role = String(staff?.role || '').toLowerCase();
    return role === 'owner' || role === 'manager' || role === 'admin';
}

function isMissingBountyColumnError(err) {
    if (!err) return false;
    const msg = String(err.message || '');
    return (err.code === 'PGRST204' || err.code === '42703') && /bounty_amount/i.test(msg);
}

async function getTemplate(req, res, id, staff) {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        const template = await loadOwnedTemplate(res, id, staff);
        if (!template) return;

        return res.status(200).json({ success: true, data: { template: hydrateTemplate(template) } });
    } catch (error) {
        console.warn('Get template error:', error);
        return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
}

async function updateTemplate(req, res, id, staff) {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        const template = await loadOwnedTemplate(res, id, staff);
        if (!template) return;

        // Role Lock: locked approved templates can only be modified by Owner/Manager.
        if (template.settings?.is_locked && !isManagerOrOwner(staff)) {
            return res.status(403).json({
                success: false,
                error: { code: 'TEMPLATE_LOCKED', message: 'This Template Is Locked. Only A Manager Or Owner Can Edit It.' }
            });
        }

        const allowed = [
            'name', 'tournament_type', 'buyin_amount', 'buyin_fee', 'starting_chips',
            'blind_structure', 'break_schedule', 'payout_structure', 'late_registration_levels',
            'allows_rebuys', 'rebuy_amount', 'rebuy_chips', 'max_rebuys', 'rebuy_end_level',
            'allows_addon', 'addon_amount', 'addon_chips', 'max_entries', 'bounty_amount',
            'settings', 'leaderboard_id'
        ];
        const updates = {};
        allowed.forEach(key => { if (req.body && req.body[key] !== undefined) updates[key] = req.body[key]; });

        const settingsKeys = [
            'game_variant', 'variant', 'is_multi_day', 'total_days', 'flight_label',
            'bag_and_tag_level', 'structure_notes', 'tour', 'currency', 'table_max',
            'redraw_levels', 'payout_preset', 'fee_breakdown', 'dealer_bonus',
            'shot_clock', 'tda_rules', 'is_favorite', 'is_locked', 'archived'
        ];
        const hasSettingsOnlyPatch = settingsKeys.some((k) => req.body && req.body[k] !== undefined);

        const hasRollback = req.body && req.body.rollback_version !== undefined && req.body.rollback_version !== null && req.body.rollback_version !== '';

        if (Object.keys(updates).length === 0 && !hasSettingsOnlyPatch && !hasRollback) {
            return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'No Editable Fields Were Provided' } });
        }

        const prevSettingsObj = (template.settings && typeof template.settings === 'object' && !Array.isArray(template.settings))
            ? template.settings
            : {};
        const existingHistory = Array.isArray(prevSettingsObj.version_history) ? prevSettingsObj.version_history : [];
        const prevVersion = Number(prevSettingsObj.template_version) || 1;
        const { version_history: _prevHist, clock_state: _prevClock, ...prevSettingsClean } = prevSettingsObj;
        const currentSnapshot = {
            version: prevVersion,
            saved_at: new Date().toISOString(),
            changed_by: staff?.display_name || staff?.name || staff?.id || 'Staff',
            name: template.name,
            buyin_amount: template.buyin_amount,
            buyin_fee: template.buyin_fee,
            starting_chips: template.starting_chips,
            blind_structure: template.blind_structure,
            settings: prevSettingsClean,
        };
        const nextVersionHistory = [...existingHistory, currentSnapshot].slice(-10);

        if (hasRollback) {
            const targetVersion = Number(req.body.rollback_version);
            const snap = existingHistory.find((entry) => Number(entry?.version) === targetVersion);
            if (!snap) {
                return res.status(404).json({
                    success: false,
                    error: { code: 'VERSION_NOT_FOUND', message: `Template Version ${req.body.rollback_version} Not Found In History` }
                });
            }
            const restoredSettings = (snap.settings && typeof snap.settings === 'object' && !Array.isArray(snap.settings))
                ? { ...snap.settings }
                : {};
            delete restoredSettings.clock_state;
            delete restoredSettings.version_history;
            delete restoredSettings.template_version;

            const rollbackUpdate = {
                ...(snap.name !== undefined ? { name: snap.name } : {}),
                ...(snap.buyin_amount !== undefined ? { buyin_amount: snap.buyin_amount } : {}),
                ...(snap.buyin_fee !== undefined ? { buyin_fee: snap.buyin_fee } : {}),
                ...(snap.starting_chips !== undefined ? { starting_chips: snap.starting_chips } : {}),
                ...(snap.blind_structure !== undefined ? { blind_structure: withScheduledBreaks(snap.blind_structure) } : {}),
                settings: {
                    ...restoredSettings,
                    template_version: prevVersion + 1,
                    version_history: nextVersionHistory,
                    rolled_back_from_version: targetVersion,
                },
                updated_at: new Date().toISOString(),
            };

            const { data: rolledBack, error: rbErr } = await getSupabase()
                .from('commander_tournament_templates')
                .update(rollbackUpdate)
                .eq('id', id)
                .eq('venue_id', template.venue_id)
                .select()
                .maybeSingle();

            if (rbErr) throw rbErr;
            return res.status(200).json({ success: true, data: { template: hydrateTemplate(rolledBack) } });
        }

        if (updates.buyin_amount !== undefined && updates.buyin_amount !== null) {
            const b = Number(updates.buyin_amount);
            if (!Number.isFinite(b) || b < 0) {
                return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Buy-In Amount Must Be Zero Or Greater' } });
            }
            updates.buyin_amount = b;
        }
        if (updates.buyin_fee !== undefined && updates.buyin_fee !== null) {
            const f = Number(updates.buyin_fee);
            if (!Number.isFinite(f) || f < 0) {
                return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'House Fee Must Be Zero Or Greater' } });
            }
            updates.buyin_fee = f;
        }
        let bountyValue;
        let hasBountyUpdate = false;
        if (updates.bounty_amount !== undefined && updates.bounty_amount !== null && updates.bounty_amount !== '') {
            const b = Number(updates.bounty_amount);
            if (!Number.isFinite(b) || b < 0) {
                return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Bounty Amount Must Be Zero Or Greater' } });
            }
            bountyValue = b;
            hasBountyUpdate = true;
            delete updates.bounty_amount;
        } else if (updates.bounty_amount === '' || updates.bounty_amount === null) {
            bountyValue = null;
            hasBountyUpdate = true;
            delete updates.bounty_amount;
        }
        if (updates.blind_structure !== undefined && updates.blind_structure !== null) {
            const blindErr = structureRejection(updates.blind_structure);
            if (blindErr) {
                return res.status(400).json({ success: false, error: blindErr });
            }
            updates.blind_structure = withScheduledBreaks(normalizeStructure(updates.blind_structure));
        }

        // A template must never carry live clock state.
        if (updates.settings && typeof updates.settings === 'object') {
            const { clock_state: _droppedClock, ...cleanSettings } = updates.settings;
            updates.settings = cleanSettings;
        }

        // commander_tournament_templates stores bounty_amount and extended template metadata inside settings JSONB.
        const settingsPatch = {};
        if (hasBountyUpdate) settingsPatch.bounty_amount = bountyValue;
        const body = req.body || {};
        const resolvedVariant = body.game_variant !== undefined ? body.game_variant : body.variant;
        if (resolvedVariant !== undefined) {
            settingsPatch.game_variant = resolvedVariant ? String(resolvedVariant) : 'nlh';
            settingsPatch.variant = settingsPatch.game_variant;
        }
        if (body.is_multi_day !== undefined) settingsPatch.is_multi_day = Boolean(body.is_multi_day);
        if (body.total_days !== undefined) settingsPatch.total_days = body.total_days ? Number(body.total_days) : 1;
        if (body.flight_label !== undefined) settingsPatch.flight_label = body.flight_label ? String(body.flight_label).trim() : null;
        if (body.bag_and_tag_level !== undefined) settingsPatch.bag_and_tag_level = body.bag_and_tag_level ? Number(body.bag_and_tag_level) : null;
        if (body.structure_notes !== undefined) settingsPatch.structure_notes = body.structure_notes ? String(body.structure_notes).trim() : null;
        if (body.tour !== undefined) settingsPatch.tour = body.tour ? String(body.tour).trim() : null;
        if (body.currency !== undefined) settingsPatch.currency = String(body.currency || 'USD').toUpperCase();
        if (body.table_max !== undefined) settingsPatch.table_max = Number(body.table_max) || 9;
        if (Array.isArray(body.redraw_levels)) settingsPatch.redraw_levels = body.redraw_levels.map(Number).filter(Number.isFinite);
        if (body.payout_preset !== undefined) settingsPatch.payout_preset = body.payout_preset || null;
        if (body.fee_breakdown && typeof body.fee_breakdown === 'object') settingsPatch.fee_breakdown = body.fee_breakdown;
        if (body.dealer_bonus && typeof body.dealer_bonus === 'object') settingsPatch.dealer_bonus = body.dealer_bonus;
        if (body.shot_clock && typeof body.shot_clock === 'object') settingsPatch.shot_clock = body.shot_clock;
        if (body.tda_rules && typeof body.tda_rules === 'object') settingsPatch.tda_rules = body.tda_rules;
        if (body.is_favorite !== undefined) settingsPatch.is_favorite = Boolean(body.is_favorite);
        if (body.is_locked !== undefined) {
            if (!isManagerOrOwner(staff)) {
                return res.status(403).json({
                    success: false,
                    error: { code: 'FORBIDDEN', message: 'Only A Manager Or Owner Can Lock Or Unlock Templates.' }
                });
            }
            settingsPatch.is_locked = Boolean(body.is_locked);
        }
        if (body.archived !== undefined) settingsPatch.archived = Boolean(body.archived);

        settingsPatch.template_version = prevVersion + 1;
        settingsPatch.version_history = nextVersionHistory;

        if (Object.keys(settingsPatch).length > 0) {
            updates.settings = {
                ...prevSettingsObj,
                ...((updates.settings && typeof updates.settings === 'object') ? updates.settings : {}),
                ...settingsPatch,
            };
        }

        updates.updated_at = new Date().toISOString();

        const { data, error } = await getSupabase()
            .from('commander_tournament_templates')
            .update(updates)
            .eq('id', id)
            // Scope the write to the owning venue as well as the id.
            .eq('venue_id', template.venue_id)
            .select()
            .maybeSingle();

        if (error) throw error;
        return res.status(200).json({ success: true, data: { template: hydrateTemplate(data) } });
    } catch (error) {
        console.warn('Update template error:', error);
        return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
}

async function deleteTemplate(req, res, id, staff) {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        const template = await loadOwnedTemplate(res, id, staff);
        if (!template) return;

        if (template.settings?.is_locked && !isManagerOrOwner(staff)) {
            return res.status(403).json({
                success: false,
                error: { code: 'TEMPLATE_LOCKED', message: 'This Template Is Locked. Only A Manager Or Owner Can Delete It.' }
            });
        }

        const { error } = await getSupabase()
            .from('commander_tournament_templates')
            .delete()
            .eq('id', id)
            .eq('venue_id', template.venue_id);

        if (error) throw error;
        return res.status(200).json({ success: true, data: { deleted_id: id, message: 'Template Deleted' } });
    } catch (error) {
        try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
        console.warn('Delete template error:', error);
        return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
}
