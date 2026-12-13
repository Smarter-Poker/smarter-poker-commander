/**
 * Tournament Templates API
 * GET /api/commander/tournaments/templates - List templates for venue
 * POST /api/commander/tournaments/templates - Create template (or save from existing tournament)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { structureRejection, normalizeStructure } from '../../../src/lib/commander/structureValidation';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { loadVenueSettings } from '../../../src/lib/commander/venueSettings';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../src/lib/commander/tournamentRoles';
import { STARTER_ROOM_PACKS } from '../../../src/lib/commander/tournamentAnalytics';
import { TOURNAMENT_TEMPLATES } from '../../../src/components/commander/tournaments/tournamentTemplates';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/templates');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF on EVERY method, reads included.
// 2026-08-20 audit fix: this used guardWriteStaff, which returns `true` for GET
// and lets the request through unauthenticated. Tournament templates are venue
// business configuration (buy-in, fee, guarantee, payout structure), so the
// listing was readable by anyone who knew a venue_id. Templates have no public
// consumer, so the read side is now staff-only too.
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

      if (req.method === 'GET') return listTemplates(req, res, _g);
      if (req.method === 'POST') return createTemplate(req, res, _g);

      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

function hydrateTemplate(row, calibrationMap = null) {
    if (!row || typeof row !== 'object') return row;
    const settings = (row.settings && typeof row.settings === 'object') ? row.settings : {};
    const stats = calibrationMap && row.id ? (calibrationMap.get(String(row.id)) || null) : null;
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
        calibration_stats: stats,
    };
}

function isMissingBountyColumnError(err) {
    if (!err) return false;
    const msg = String(err.message || '');
    return (err.code === 'PGRST204' || err.code === '42703') && /bounty_amount/i.test(msg);
}

async function listTemplates(req, res, staff) {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        const { venue_id } = req.query;
        const resolvedVenueId = venue_id || (staff && staff !== true ? staff.venue_id : null);
        if (!resolvedVenueId) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' } });

        if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Templates')) return;

        const { data, error } = await getSupabase()
            .from('commander_tournament_templates')
            .select('*')
            .eq('venue_id', resolvedVenueId)
            .order('created_at', { ascending: false })
            .limit(200);

        if (error) throw error;

        // Optional actual-vs-projected runtime calibration across past completed runs
        let calibrationMap = null;
        if (String(req.query.include_stats || '') === '1' || String(req.query.include_stats || '') === 'true') {
            const { data: pastRuns, error: pastRunsErr } = await getSupabase()
                .from('commander_tournaments')
                .select('actual_start, ended_at, current_level, settings')
                .eq('venue_id', resolvedVenueId)
                .eq('status', 'completed')
                .not('actual_start', 'is', null)
                .not('ended_at', 'is', null)
                .order('ended_at', { ascending: false })
                .limit(500);
            if (pastRunsErr) {
                console.warn('[templates] runtime calibration query failed:', pastRunsErr.message);
            }

            calibrationMap = new Map();
            const buckets = new Map();
            for (const run of (pastRuns || [])) {
                const tid = run?.settings?.template_id;
                if (!tid) continue;
                const mins = Math.round((Date.parse(run.ended_at) - Date.parse(run.actual_start)) / 60000);
                if (!Number.isFinite(mins) || mins <= 10 || mins > 2880) continue;
                const key = String(tid);
                if (!buckets.has(key)) buckets.set(key, { runs: 0, totalMins: 0, totalLevels: 0 });
                const b = buckets.get(key);
                b.runs += 1;
                b.totalMins += mins;
                b.totalLevels += Number(run.current_level) || 0;
            }
            for (const [k, b] of buckets.entries()) {
                calibrationMap.set(k, {
                    run_count: b.runs,
                    avg_duration_minutes: Math.round(b.totalMins / b.runs),
                    avg_finish_level: Math.round(b.totalLevels / b.runs),
                });
            }
        }

        const hydrated = (data || []).map((row) => hydrateTemplate(row, calibrationMap));
        // Favorites first, then newest
        hydrated.sort((a, b) => Number(b.is_favorite) - Number(a.is_favorite));

        return res.status(200).json({ success: true, data: { templates: hydrated } });
    } catch (error) {
        console.warn('List templates error:', error);
        return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
}

async function insertTemplateRow(row) {
    let result = await getSupabase()
        .from('commander_tournament_templates')
        .insert(row)
        .select()
        .maybeSingle();

    // If PostgREST schema lacks a dedicated bounty_amount column, persist it
    // cleanly inside settings.bounty_amount so bounty configuration is never lost.
    if (result.error && 'bounty_amount' in row && isMissingBountyColumnError(result.error)) {
        const { bounty_amount, ...fallbackRow } = row;
        const nextSettings = (fallbackRow.settings && typeof fallbackRow.settings === 'object') ? { ...fallbackRow.settings } : {};
        if (bounty_amount !== undefined) nextSettings.bounty_amount = bounty_amount;
        fallbackRow.settings = nextSettings;
        result = await getSupabase()
            .from('commander_tournament_templates')
            .insert(fallbackRow)
            .select()
            .maybeSingle();
    }
    return result;
}

async function createTemplate(req, res, staff) {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        if (!staff || staff === true) {
            return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } });
        }

        // Starter Room Pack batch import
        if (req.body?.action === 'import_pack') {
            const resolvedVenueId = req.body.venue_id || staff.venue_id;
            if (!resolvedVenueId) {
                return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' } });
            }
            if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Templates')) return;

            const packId = String(req.body.pack_id || '').trim();
            const pack = STARTER_ROOM_PACKS.find((p) => p.id === packId);
            if (!pack) {
                return res.status(400).json({ success: false, error: { code: 'INVALID_PACK', message: 'Starter Room Pack Not Found' } });
            }

            const { data: existingTemplates, error: existingErr } = await getSupabase()
                .from('commander_tournament_templates')
                .select('id, name')
                .eq('venue_id', resolvedVenueId)
                .limit(500);
            if (existingErr) throw existingErr;

            const existingNames = new Set(
                (existingTemplates || []).map((t) => String(t?.name || '').trim().toLowerCase()).filter(Boolean)
            );

            const importedTemplates = [];
            const skipped = [];

            for (const tplId of pack.templateIds) {
                const tpl = TOURNAMENT_TEMPLATES.find((t) => t.id === tplId);
                if (!tpl) continue;
                const cleanName = String(tpl.name || '').trim();
                const nameKey = cleanName.toLowerCase();
                if (!cleanName || existingNames.has(nameKey)) {
                    skipped.push({ id: tpl.id, name: cleanName, reason: 'already_exists' });
                    continue;
                }

                const packSettings = {
                    game_variant: tpl.game_variant || tpl.variant || 'nlh',
                    variant: tpl.game_variant || tpl.variant || 'nlh',
                    tour: tpl.tour || null,
                    currency: String(tpl.currency || 'USD').toUpperCase(),
                    table_max: Number(tpl.table_max) || 9,
                    redraw_levels: Array.isArray(tpl.redraw_levels) ? tpl.redraw_levels : [27, 18, 9],
                    payout_preset: tpl.payout_preset || null,
                    is_multi_day: Boolean(tpl.is_multi_day),
                    total_days: Number(tpl.total_days) || (tpl.is_multi_day ? 2 : 1),
                    bag_and_tag_level: tpl.bag_and_tag_level ?? null,
                    structure_notes: tpl.structure_notes || null,
                    ...(tpl.shot_clock && typeof tpl.shot_clock === 'object' ? { shot_clock: tpl.shot_clock } : {}),
                    ...(tpl.tda_rules && typeof tpl.tda_rules === 'object' ? { tda_rules: tpl.tda_rules } : {}),
                    ...(tpl.dealer_bonus && typeof tpl.dealer_bonus === 'object' ? { dealer_bonus: tpl.dealer_bonus } : {}),
                    template_version: 1,
                    version_history: [],
                    imported_from_pack: pack.id,
                    source_template_id: tpl.id,
                };

                const { data: inserted, error: insErr } = await insertTemplateRow({
                    venue_id: resolvedVenueId,
                    name: cleanName,
                    tournament_type: tpl.tournament_type || 'freezeout',
                    buyin_amount: Number(tpl.buyin_amount) || 0,
                    buyin_fee: Number(tpl.buyin_fee) || 0,
                    starting_chips: Number(tpl.starting_chips) || 20000,
                    blind_structure: Array.isArray(tpl.blind_structure) ? normalizeStructure(tpl.blind_structure) : [],
                    break_schedule: tpl.break_schedule || [],
                    payout_structure: tpl.payout_structure || [],
                    late_registration_levels: tpl.late_registration_levels ?? 6,
                    allows_rebuys: Boolean(tpl.allows_rebuys),
                    rebuy_amount: tpl.rebuy_amount ?? null,
                    rebuy_chips: tpl.rebuy_chips ?? null,
                    max_rebuys: tpl.max_rebuys ?? null,
                    rebuy_end_level: tpl.rebuy_end_level ?? null,
                    allows_addon: Boolean(tpl.allows_addon),
                    addon_amount: tpl.addon_amount ?? null,
                    addon_chips: tpl.addon_chips ?? null,
                    max_entries: tpl.max_entries ?? null,
                    bounty_amount: tpl.bounty_amount ?? null,
                    settings: packSettings,
                });

                if (insErr) throw insErr;
                if (inserted) {
                    existingNames.add(nameKey);
                    importedTemplates.push(hydrateTemplate(inserted));
                }
            }

            return res.status(201).json({
                success: true,
                data: {
                    pack_id: pack.id,
                    pack_name: pack.name,
                    imported: importedTemplates.length,
                    skipped: skipped.length,
                    skipped_templates: skipped,
                    templates: importedTemplates,
                }
            });
        }

        const {
            venue_id, name, tournament_type, variant, game_variant, buyin_amount, buyin_fee,
            starting_chips, blind_structure, break_schedule, payout_structure,
            late_registration_levels, allows_rebuys, rebuy_amount, rebuy_chips,
            max_rebuys, rebuy_end_level, allows_addon, addon_amount, addon_chips,
            max_entries, bounty_amount, is_multi_day, total_days, flight_label,
            bag_and_tag_level, structure_notes, tour, currency, table_max, redraw_levels,
            payout_preset, fee_breakdown, dealer_bonus, shot_clock, tda_rules,
            is_favorite, is_locked, archived, settings, leaderboard_id,
            // "Save from tournament" mode
            from_tournament_id
        } = req.body || {};

        // If saving from existing tournament, fetch its data
        if (from_tournament_id) {
            const { data: tournament, error: tErr } = await getSupabase()
                .from('commander_tournaments')
                .select('*')
                .eq('id', from_tournament_id)
                .maybeSingle();

            if (tErr || !tournament) {
                return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
            }

            if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

            // Never copy live clock state into a reusable template - a tournament
            // created from it would start already holding another event's clock.
            const srcSettings = (tournament.settings && typeof tournament.settings === 'object') ? tournament.settings : {};
            const { clock_state: _droppedClock, ...templateSettings } = srcSettings;

            const { data: template, error } = await insertTemplateRow({
                venue_id: tournament.venue_id,
                name: (name && String(name).trim()) || `${tournament.name} Template`,
                tournament_type: tournament.tournament_type,
                buyin_amount: tournament.buyin_amount ?? 0,
                buyin_fee: tournament.buyin_fee ?? 0,
                starting_chips: tournament.starting_chips,
                blind_structure: tournament.blind_structure,
                break_schedule: tournament.break_schedule,
                payout_structure: tournament.payout_structure,
                late_registration_levels: tournament.late_registration_levels,
                allows_rebuys: tournament.allows_rebuys,
                rebuy_amount: tournament.rebuy_amount,
                rebuy_chips: tournament.rebuy_chips,
                max_rebuys: tournament.max_rebuys,
                rebuy_end_level: tournament.rebuy_end_level,
                allows_addon: tournament.allows_addon,
                addon_amount: tournament.addon_amount,
                addon_chips: tournament.addon_chips,
                max_entries: tournament.max_entries,
                bounty_amount: tournament.bounty_amount ?? null,
                settings: templateSettings,
                leaderboard_id: tournament.leaderboard_id
            });

            if (error) throw error;
            return res.status(201).json({ success: true, data: { template: hydrateTemplate(template) } });
        }

        // Manual creation
        const resolvedVenueId = venue_id || staff.venue_id;
        if (!resolvedVenueId || !name || !String(name).trim()) {
            return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Venue ID And Template Name Required' } });
        }

        if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Templates')) return;

        const parsedBuyin = buyin_amount !== undefined && buyin_amount !== null && buyin_amount !== '' ? Number(buyin_amount) : 0;
        const parsedFee = buyin_fee !== undefined && buyin_fee !== null && buyin_fee !== '' ? Number(buyin_fee) : 0;
        if (!Number.isFinite(parsedBuyin) || parsedBuyin < 0 || !Number.isFinite(parsedFee) || parsedFee < 0) {
            return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Buy-In And Fee Must Be Zero Or Greater' } });
        }

        let parsedBounty = null;
        if (bounty_amount !== undefined && bounty_amount !== null && bounty_amount !== '') {
            const b = Number(bounty_amount);
            if (!Number.isFinite(b) || b < 0) {
                return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Bounty Amount Must Be Zero Or Greater' } });
            }
            parsedBounty = b;
        }

        let normalizedBlinds = blind_structure;
        if (blind_structure !== undefined && blind_structure !== null) {
            const blindErr = structureRejection(blind_structure);
            if (blindErr) {
                return res.status(400).json({ success: false, error: blindErr });
            }
            normalizedBlinds = normalizeStructure(blind_structure);
        }

        const cleanSettings = (settings && typeof settings === 'object') ? { ...settings } : {};
        delete cleanSettings.clock_state;
        const resolvedVariant = game_variant || variant || cleanSettings.game_variant || cleanSettings.variant;
        if (resolvedVariant) {
            cleanSettings.game_variant = String(resolvedVariant);
            cleanSettings.variant = String(resolvedVariant);
        }
        if (is_multi_day !== undefined) cleanSettings.is_multi_day = Boolean(is_multi_day);
        if (total_days !== undefined && total_days !== null && total_days !== '') cleanSettings.total_days = Number(total_days) || 2;
        if (flight_label !== undefined) cleanSettings.flight_label = flight_label ? String(flight_label).trim() : null;
        if (bag_and_tag_level !== undefined && bag_and_tag_level !== null && bag_and_tag_level !== '') {
            cleanSettings.bag_and_tag_level = Number(bag_and_tag_level) || null;
        }
        if (structure_notes !== undefined) cleanSettings.structure_notes = structure_notes ? String(structure_notes).trim() : null;
        if (tour !== undefined) cleanSettings.tour = tour ? String(tour).trim() : null;
        if (currency !== undefined) cleanSettings.currency = String(currency || 'USD').toUpperCase();
        if (table_max !== undefined && table_max !== null) cleanSettings.table_max = Number(table_max) || 9;
        if (Array.isArray(redraw_levels)) cleanSettings.redraw_levels = redraw_levels.map(Number).filter(Number.isFinite);
        if (payout_preset !== undefined) cleanSettings.payout_preset = payout_preset || null;
        if (fee_breakdown && typeof fee_breakdown === 'object') cleanSettings.fee_breakdown = fee_breakdown;
        if (dealer_bonus && typeof dealer_bonus === 'object') cleanSettings.dealer_bonus = dealer_bonus;
        if (shot_clock && typeof shot_clock === 'object') cleanSettings.shot_clock = shot_clock;
        if (tda_rules && typeof tda_rules === 'object') cleanSettings.tda_rules = tda_rules;
        if (is_favorite !== undefined) cleanSettings.is_favorite = Boolean(is_favorite);
        if (is_locked !== undefined) cleanSettings.is_locked = Boolean(is_locked);
        if (archived !== undefined) cleanSettings.archived = Boolean(archived);
        cleanSettings.template_version = Number(cleanSettings.template_version) || 1;

        // Missing stack / late-reg levels take the room's Settings values (D-8).
        const roomSettings = await loadVenueSettings(resolvedVenueId, getSupabase());

        const { data: template, error } = await insertTemplateRow({
            venue_id: resolvedVenueId,
            name: String(name).trim(),
            tournament_type: tournament_type || 'freezeout',
            buyin_amount: parsedBuyin,
            buyin_fee: parsedFee,
            starting_chips: (starting_chips === undefined || starting_chips === null || starting_chips === '')
                ? roomSettings.default_starting_chips : starting_chips,
            blind_structure: normalizedBlinds,
            break_schedule,
            payout_structure,
            late_registration_levels: (late_registration_levels === undefined || late_registration_levels === null || late_registration_levels === '')
                ? roomSettings.late_reg_levels : late_registration_levels,
            allows_rebuys: Boolean(allows_rebuys),
            rebuy_amount,
            rebuy_chips,
            max_rebuys,
            rebuy_end_level,
            allows_addon: Boolean(allows_addon),
            addon_amount,
            addon_chips,
            max_entries,
            bounty_amount: parsedBounty,
            settings: cleanSettings,
            leaderboard_id
        });

        if (error) throw error;

        return res.status(201).json({ success: true, data: { template: hydrateTemplate(template) } });
    } catch (error) {
        try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
        console.warn('Create template error:', error);
        return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
}
