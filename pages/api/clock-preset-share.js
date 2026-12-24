/**
 * Clock preset sharing between rooms (2026-12-13, Tournament Clock Builder).
 *
 * GET  /api/commander/clock-preset-share
 *      The other rooms where the signed-in account may create clock presets
 *      (owner of an active subscription, or active supervisor staff), for
 *      Copy To Another Room.
 * POST /api/commander/clock-preset-share  { action: 'copy', preset_id, target_venue_id }
 *      Copies a preset of the current room into the target room, after
 *      verifying the caller's role THERE. Lock and usage do not travel;
 *      images stored for another room are dropped.
 * POST /api/commander/clock-preset-share  { action: 'import', file }
 *      Creates a preset in the current room from an exported file, rebuilt
 *      through the same validators as every write.
 *
 * Auth: signed staff session with a supervisor role in the current room.
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff } from '../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { parseVenueIdInt } from '../../src/lib/commander/ownerDisplayName';
import { normalizeClockDisplayOptions } from '../../src/lib/commander/clockLayout';
import { DEFAULT_CLOCK_THEME, DEFAULT_CLOCK_DISPLAY_OPTIONS } from '../../src/lib/commander/clockDisplayDefaults';
import {
    CLOCK_PRESET_IMPORT_MAX_BYTES, nextClockPresetUsage, parseClockPresetImport,
    sanitizeForeignClockPreset, withoutServerKeys,
} from '../../src/lib/commander/clockPresetSharing';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('clock-preset-share');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RANK = ['owner', 'manager', 'admin', 'dualrate', 'floor'];
const fail = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });

function accountId(staff) {
    const id = staff?.linked_user_id || staff?.user_id || null;
    return typeof id === 'string' && UUID.test(id) ? id : null;
}

/**
 * The supervisor role this account holds in each venue: owner through an
 * active or trialing subscription, otherwise its best active staff row.
 * `venueIds` narrows the lookup; null reads every venue.
 */
async function supervisorRoles(db, userId, venueIds = null) {
    let subs = db.from('commander_subscriptions').select('venue_id').eq('owner_id', userId).in('status', ['active', 'trialing']);
    let rows = db.from('commander_staff').select('venue_id, role')
        .or(`linked_user_id.eq.${userId},user_id.eq.${userId}`).eq('is_active', true);
    if (venueIds) {
        subs = subs.in('venue_id', venueIds);
        rows = rows.in('venue_id', venueIds);
    }
    const [subsRes, rowsRes] = await Promise.all([subs, rows]);
    if (subsRes.error || rowsRes.error) throw subsRes.error || rowsRes.error;
    const roles = new Map();
    const better = (venue, role) => {
        const r = String(role || '').toLowerCase();
        if (!RANK.includes(r)) return;
        const current = roles.get(venue);
        if (!current || RANK.indexOf(r) < RANK.indexOf(current)) roles.set(venue, r);
    };
    for (const row of subsRes.data || []) better(Number(row.venue_id), 'owner');
    for (const row of rowsRes.data || []) better(Number(row.venue_id), row.role);
    return roles;
}

async function insertPreset(db, venueId, preset) {
    const { data, error } = await db.from('commander_clock_presets').insert({
        venue_id: venueId,
        name: preset.name,
        theme: { ...DEFAULT_CLOCK_THEME, ...preset.theme },
        display_options: {
            ...DEFAULT_CLOCK_DISPLAY_OPTIONS,
            ...normalizeClockDisplayOptions(preset.display_options),
            usage: nextClockPresetUsage({}, 'save'),
        },
        is_default: false,
    }).select().maybeSingle();
    if (error) throw error;
    return data;
}

export default async function handler(req, res) {
    try {
        if (req.method !== 'GET' && req.method !== 'POST') {
            res.setHeader('Allow', ['GET', 'POST']);
            return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
        }
        if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
        const staff = await guardStaff(req, res);
        if (!staff) return;
        res.setHeader('Cache-Control', 'private, no-store');
        if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Clock Presets')) return;
        const venueId = parseVenueIdInt(staff.venue_id);
        if (!venueId) return fail(res, 401, 'AUTH_REQUIRED', 'Staff Auth Required');
        const db = getSupabase();

        if (req.method === 'GET') {
            const userId = accountId(staff);
            if (!userId) return res.status(200).json({ success: true, data: { rooms: [] } });
            const roles = await supervisorRoles(db, userId);
            roles.delete(venueId);
            const ids = [...roles.keys()];
            let names = new Map();
            if (ids.length) {
                const { data, error } = await db.from('poker_venues').select('id, name').in('id', ids);
                if (error) throw error;
                names = new Map((data || []).map(v => [Number(v.id), v.name]));
            }
            const rooms = ids.map(id => ({ venue_id: id, name: names.get(id) || `Room ${id}`, role: roles.get(id) }))
                .sort((a, b) => a.name.localeCompare(b.name));
            return res.status(200).json({ success: true, data: { rooms } });
        }

        const body = req.body && typeof req.body === 'object' ? req.body : {};

        if (body.action === 'import') {
            const file = body.file;
            const size = typeof file === 'string' ? file.length : JSON.stringify(file ?? null).length;
            if (size > CLOCK_PRESET_IMPORT_MAX_BYTES) return fail(res, 413, 'TOO_LARGE', 'This File Is Too Large For A Clock Preset');
            const parsed = parseClockPresetImport(file, venueId);
            if (!parsed.ok) return fail(res, 400, 'VALIDATION', parsed.error);
            const data = await insertPreset(db, venueId, parsed.preset);
            return res.status(201).json({ success: true, data });
        }

        if (body.action === 'copy') {
            const presetId = typeof body.preset_id === 'string' && UUID.test(body.preset_id) ? body.preset_id : null;
            if (!presetId) return fail(res, 400, 'VALIDATION', 'Preset ID Required');
            const targetVenueId = parseVenueIdInt(body.target_venue_id);
            if (!targetVenueId) return fail(res, 400, 'VALIDATION', 'Choose A Room To Copy To');
            if (targetVenueId === venueId) return fail(res, 400, 'VALIDATION', 'Choose A Different Room');
            const userId = accountId(staff);
            if (!userId) return fail(res, 403, 'FORBIDDEN', 'Copying To Another Room Needs A Signed In Account');
            const roles = await supervisorRoles(db, userId, [targetVenueId]);
            if (!roles.has(targetVenueId)) {
                return fail(res, 403, 'FORBIDDEN', 'You Cannot Create Clock Presets In That Room');
            }
            const { data: source, error: sourceErr } = await db.from('commander_clock_presets')
                .select('id, name, theme, display_options').eq('id', presetId).eq('venue_id', venueId).maybeSingle();
            if (sourceErr) throw sourceErr;
            if (!source) return fail(res, 404, 'NOT_FOUND', 'Clock Preset Not Found');
            const copy = sanitizeForeignClockPreset({
                name: source.name, theme: source.theme, display_options: withoutServerKeys(source.display_options),
            }, targetVenueId);
            if (!copy.name) copy.name = 'Copied Preset';
            const data = await insertPreset(db, targetVenueId, copy);
            return res.status(201).json({ success: true, data: { id: data?.id, venue_id: targetVenueId, name: data?.name } });
        }

        return fail(res, 400, 'VALIDATION', 'Unknown Action');
    } catch (err) {
        try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
        console.error('[clock-preset-share] error:', err);
        if (!res.headersSent) return fail(res, 500, 'SERVER_ERROR', 'Clock Preset Sharing Failed');
    }
}
