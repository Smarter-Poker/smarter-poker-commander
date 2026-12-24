/**
 * Clock preset usage (2026-12-13, Tournament Clock Builder). Counts only, no
 * player data.
 *
 * POST /api/commander/clock-preset-usage  { preset_id }
 *      A clock screen (paired TV or staff screen) loaded this preset: one more
 *      load, the time, and one more for every tile it shows. The clock page
 *      sends it once per preset per page load.
 * GET  /api/commander/clock-preset-usage
 *      Owner only: which tiles this room's presets use most, and each
 *      preset's counts. Scoped to the owner's current room.
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff } from '../../src/lib/commander/auth';
import { guardStaffOrTvRead } from '../../src/lib/commander/deviceCredential';
import { denyUnlessRole } from '../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import {
    clockPresetLastUsed, nextClockPresetUsage, readClockPresetUsage, summarizeClockTileUsage,
} from '../../src/lib/commander/clockPresetSharing';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('clock-preset-usage');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });

/**
 * Add one load. The write is conditional on the row's updated_at, so a preset
 * saved, locked or re-themed in between is read again (twice at most) instead
 * of being overwritten. A count does not move updated_at (an editor saving at
 * that moment is never refused because a TV loaded), so two screens loading
 * the same preset in the same instant can count once: a known limit of an
 * approximate counter, never a loss of preset content.
 */
async function recordLoad(db, venueId, presetId) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
        const { data: row, error } = await db.from('commander_clock_presets')
            .select('id, display_options, updated_at').eq('id', presetId).eq('venue_id', venueId).maybeSingle();
        if (error) throw error;
        if (!row) return { status: 404 };
        const stored = row.display_options && typeof row.display_options === 'object' ? row.display_options : {};
        const usage = nextClockPresetUsage(stored, 'load');
        let write = db.from('commander_clock_presets')
            .update({ display_options: { ...stored, usage } })
            .eq('id', presetId).eq('venue_id', venueId);
        write = row.updated_at ? write.eq('updated_at', row.updated_at) : write.is('updated_at', null);
        const { data, error: writeErr } = await write.select('id').maybeSingle();
        if (writeErr) throw writeErr;
        if (data) return { status: 200, usage };
    }
    return { status: 409 };
}

export default async function handler(req, res) {
    try {
        if (req.method !== 'GET' && req.method !== 'POST') {
            res.setHeader('Allow', ['GET', 'POST']);
            return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
        }
        if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
        res.setHeader('Cache-Control', 'private, no-store');
        const db = getSupabase();

        if (req.method === 'POST') {
            const caller = await guardStaffOrTvRead(req, res, getSupabase);
            if (!caller) return;
            const venueId = caller.venue_id ?? null;
            if (!venueId) return fail(res, 401, 'AUTH_REQUIRED', 'Staff Auth Required');
            const presetId = typeof req.body?.preset_id === 'string' && UUID.test(req.body.preset_id) ? req.body.preset_id : null;
            if (!presetId) return fail(res, 400, 'VALIDATION', 'Preset ID Required');
            const result = await recordLoad(db, venueId, presetId);
            if (result.status === 404) return fail(res, 404, 'NOT_FOUND', 'Clock Preset Not Found');
            if (result.status === 409) return fail(res, 409, 'CONFLICT', 'Clock Preset Busy. Try Again');
            return res.status(200).json({ success: true, data: { loads: result.usage.loads, last_loaded_at: result.usage.last_loaded_at } });
        }

        const staff = await guardStaff(req, res);
        if (!staff) return;
        if (denyUnlessRole(res, staff, ['owner'], 'Tile Usage')) return;
        const venueId = staff.venue_id ?? null;
        if (!venueId) return fail(res, 401, 'AUTH_REQUIRED', 'Staff Auth Required');
        const { data, error } = await db.from('commander_clock_presets')
            .select('id, name, display_options').eq('venue_id', venueId).limit(50);
        if (error) throw error;
        const presets = data || [];
        const summary = summarizeClockTileUsage(presets);
        summary.preset_usage = presets.map(preset => {
            const usage = readClockPresetUsage(preset);
            return { id: preset.id, name: preset.name, loads: usage.loads, saves: usage.saves, last_used_at: clockPresetLastUsed(preset) };
        }).sort((a, b) => b.loads - a.loads || a.name.localeCompare(b.name));
        return res.status(200).json({ success: true, data: summary });
    } catch (err) {
        try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
        console.error('[clock-preset-usage] error:', err);
        if (!res.headersSent) return fail(res, 500, 'SERVER_ERROR', 'Clock Preset Usage Failed');
    }
}
