/**
 * Tournament Templates API
 * GET /api/commander/tournaments/templates - List templates for venue
 * POST /api/commander/tournaments/templates - Create template (or save from existing tournament)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { structureRejection, normalizeStructure, withScheduledBreaks } from '../../../src/lib/commander/structureValidation';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { loadVenueSettings } from '../../../src/lib/commander/venueSettings';
import { DESK_VERSION_COLUMNS, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';
import { applyTournamentSettingsPatch, validateSettingsPatch } from '../../../src/lib/commander/tournamentSettingsPatch';
import { verifySharedVenueOperator } from '../../../src/lib/commander/crossVenueVouchers';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../src/lib/commander/tournamentRoles';
import {
  STARTER_ROOM_PACKS,
  parseImportedBlindStructure,
  validateStructurePreflight,
  computePostEventStructureAutoTune,
  generateCrossVenueSatelliteVoucher,
  applyJurisdictionCompliancePreset,
  JURISDICTION_COMPLIANCE_PRESETS,
} from '../../../src/lib/commander/tournamentAnalytics';
import {
  validateMasterTourTemplateOverride,
  auditPhysicalChipInventory,
} from '../../../src/lib/commander/tournamentOperationsWave5';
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

        // Optional template performance analytics rollup (?analytics=1)
        let templateAnalytics = null;
        if (String(req.query.analytics || '') === '1' || String(req.query.analytics || '') === 'true') {
            const { data: analyticsRows, error: analyticsErr } = await getSupabase()
                .from('commander_tournaments')
                .select('id, status, current_entries, buyin_amount, buyin_fee, guaranteed_pool, actual_prizepool, actual_start, ended_at, settings')
                .eq('venue_id', resolvedVenueId)
                .order('created_at', { ascending: false })
                .limit(1000);
            if (analyticsErr) {
                console.warn('[templates] template analytics query failed:', analyticsErr.message);
            }

            const makeBucket = () => ({
                event_count: 0,
                total_entries: 0,
                total_fees: 0,
                overlay_count: 0,
                duration_runs: 0,
                total_duration_minutes: 0,
            });
            const finalizeBucket = (b) => ({
                event_count: b.event_count,
                avg_entries: b.event_count > 0 ? Math.round((b.total_entries / b.event_count) * 10) / 10 : 0,
                total_fees: Math.round((b.total_fees + Number.EPSILON) * 100) / 100,
                overlay_count: b.overlay_count,
                avg_duration_minutes: b.duration_runs > 0 ? Math.round(b.total_duration_minutes / b.duration_runs) : null,
            });

            const overall = makeBucket();
            const byTemplateBuckets = new Map();

            for (const row of (analyticsRows || [])) {
                if (!row || row.status === 'cancelled') continue;
                const entriesCount = Math.max(0, Number(row.current_entries) || 0);
                const buyin = Math.max(0, Number(row.buyin_amount) || 0);
                const fee = Math.max(0, Number(row.buyin_fee) || 0);
                const gtd = Math.max(0, Number(row.guaranteed_pool) || 0);
                const collectedEst = entriesCount * buyin;
                const actualPool = Number(row.actual_prizepool) || 0;
                const effectiveCollected = actualPool > 0 ? Math.min(collectedEst || actualPool, actualPool) : collectedEst;
                const isOverlay = gtd > 0 && effectiveCollected < gtd;
                const mins = (row.actual_start && row.ended_at)
                    ? Math.round((Date.parse(row.ended_at) - Date.parse(row.actual_start)) / 60000)
                    : NaN;
                const validDuration = Number.isFinite(mins) && mins > 10 && mins <= 2880;

                const applyTo = (bucket) => {
                    bucket.event_count += 1;
                    bucket.total_entries += entriesCount;
                    bucket.total_fees += entriesCount * fee;
                    if (isOverlay) bucket.overlay_count += 1;
                    if (validDuration) {
                        bucket.duration_runs += 1;
                        bucket.total_duration_minutes += mins;
                    }
                };

                applyTo(overall);
                const tid = row?.settings?.template_id;
                if (tid) {
                    const key = String(tid);
                    if (!byTemplateBuckets.has(key)) byTemplateBuckets.set(key, makeBucket());
                    applyTo(byTemplateBuckets.get(key));
                }
            }

            const byTemplate = {};
            for (const [k, b] of byTemplateBuckets.entries()) {
                byTemplate[k] = finalizeBucket(b);
            }
            templateAnalytics = {
                ...finalizeBucket(overall),
                by_template: byTemplate,
            };
        }

        const hydrated = (data || []).map((row) => hydrateTemplate(row, calibrationMap));
        // Favorites first, then newest
        hydrated.sort((a, b) => Number(b.is_favorite) - Number(a.is_favorite));

        return res.status(200).json({
            success: true,
            data: {
                templates: hydrated,
                ...(templateAnalytics ? { template_analytics: templateAnalytics } : {}),
            }
        });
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

        // Wave 5: Multi-Venue / Tour Master Template Override Governance
        if (req.body?.action === 'validate_master_tour_override') {
            const resolvedVenueId = req.body.venue_id || staff.venue_id;
            if (!resolvedVenueId) {
                return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' } });
            }
            if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Templates')) return;

            let masterTemplate = (req.body.master_template && typeof req.body.master_template === 'object')
                ? req.body.master_template
                : {};
            if (req.body.master_template_id) {
                const { data: tplRow, error: tplErr } = await getSupabase()
                    .from('commander_tournament_templates')
                    .select('*')
                    .eq('id', String(req.body.master_template_id).trim())
                    .maybeSingle();
                if (tplErr) throw tplErr;
                if (!tplRow) {
                    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Master Template Not Found' } });
                }
                if (denyCrossVenue(res, staff, tplRow, 'Template')) return;
                masterTemplate = {
                    ...hydrateTemplate(tplRow),
                    ...(tplRow.settings && typeof tplRow.settings === 'object' ? tplRow.settings : {}),
                    ...masterTemplate,
                };
            }
            const venueOverride = (req.body.venue_override && typeof req.body.venue_override === 'object')
                ? req.body.venue_override
                : {};
            const validation = validateMasterTourTemplateOverride(masterTemplate, venueOverride);
            return res.status(200).json({
                success: true,
                data: {
                    validation,
                    wave5_master_tour_override: validation,
                },
            });
        }

        // Wave 5: Physical Chip-Set Inventory & Denomination Shortfall Guard
        if (req.body?.action === 'audit_chip_inventory') {
            const resolvedVenueId = req.body.venue_id || staff.venue_id;
            if (!resolvedVenueId) {
                return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' } });
            }
            if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Templates')) return;

            const audit = auditPhysicalChipInventory({
                projectedEntries: req.body.projected_entries ?? req.body.projectedEntries ?? 100,
                projectedReentries: req.body.projected_reentries ?? req.body.projectedReentries ?? 25,
                projectedAddons: req.body.projected_addons ?? req.body.projectedAddons ?? 0,
                startingStackBreakdown: req.body.starting_stack_breakdown ?? req.body.startingStackBreakdown ?? undefined,
                addonBreakdown: req.body.addon_breakdown ?? req.body.addonBreakdown ?? {},
                vaultInventory: req.body.vault_inventory ?? req.body.vaultInventory ?? {},
                colorUpBufferPct: req.body.color_up_buffer_pct ?? req.body.colorUpBufferPct ?? 15,
            });
            return res.status(200).json({
                success: true,
                data: {
                    chip_inventory_audit: audit,
                    wave5_chip_inventory: audit,
                },
            });
        }

        // Wave 4.9: Post-Event Structure Debrief & 1-Click Auto-Tuner
        if (req.body?.action === 'auto_tune_template') {
            const resolvedVenueId = req.body.venue_id || staff.venue_id;
            if (!resolvedVenueId) {
                return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' } });
            }
            if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Templates')) return;

            const templateId = req.body?.template_id ? String(req.body.template_id).trim() : '';
            let existingTpl = null;
            if (templateId) {
                const { data: tplRow, error: tplErr } = await getSupabase()
                    .from('commander_tournament_templates')
                    .select('*')
                    .eq('id', templateId)
                    .maybeSingle();
                if (tplErr) throw tplErr;
                if (!tplRow) {
                    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Template Not Found' } });
                }
                if (denyCrossVenue(res, staff, tplRow, 'Template')) return;
                existingTpl = tplRow;
            }

            const baseStructure = Array.isArray(req.body?.blind_structure)
                ? req.body.blind_structure
                : (Array.isArray(existingTpl?.blind_structure) ? existingTpl.blind_structure : []);
            const autoTune = computePostEventStructureAutoTune({
                plannedMinutes: req.body?.planned_minutes,
                actualMinutes: req.body?.actual_minutes,
                finalTableAvgBb: req.body?.final_table_avg_bb,
                targetFtAvgBb: req.body?.target_ft_avg_bb,
                blindStructure: baseStructure,
            });

            let updatedTemplate = null;
            if (existingTpl && req.body?.preview_only !== true) {
                const tunedLevels = autoTune.tunedStructure.length > 0
                    ? normalizeStructure(autoTune.tunedStructure)
                    : (existingTpl.blind_structure || []);
                const prevSettings = (existingTpl.settings && typeof existingTpl.settings === 'object' && !Array.isArray(existingTpl.settings))
                    ? existingTpl.settings
                    : {};
                const nextVersion = (Number(prevSettings.template_version) || 1) + 1;
                const nextHistory = [
                    ...(Array.isArray(prevSettings.version_history) ? prevSettings.version_history : []).slice(-19),
                    {
                        version: Number(prevSettings.template_version) || 1,
                        tuned_at: new Date().toISOString(),
                        drift_minutes: autoTune.driftMinutes,
                    },
                ];
                const { data: savedTpl, error: updErr } = await getSupabase()
                    .from('commander_tournament_templates')
                    .update({
                        blind_structure: withScheduledBreaks(tunedLevels),
                        settings: {
                            ...prevSettings,
                            template_version: nextVersion,
                            version_history: nextHistory,
                            last_auto_tuned_at: new Date().toISOString(),
                            last_auto_tune_recommendations: autoTune.recommendations,
                        },
                    })
                    .eq('id', existingTpl.id)
                    .eq('venue_id', existingTpl.venue_id)
                    .select('*')
                    .maybeSingle();
                if (updErr) throw updErr;
                updatedTemplate = savedTpl ? hydrateTemplate(savedTpl) : null;
            }

            return res.status(200).json({
                success: true,
                data: {
                    auto_tune: autoTune,
                    persisted: Boolean(existingTpl && req.body?.preview_only !== true),
                    ...(updatedTemplate ? { template: updatedTemplate } : {}),
                },
            });
        }

        // Wave 4.3: Issue Cross-Venue Satellite Seat Voucher & Log Source Venue Payable
        if (req.body?.action === 'issue_cross_venue_voucher') {
            const sourceVenueId = req.body.source_venue_id || req.body.venue_id || staff.venue_id;
            if (!sourceVenueId) {
                return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Source Venue ID Required' } });
            }
            if (denyCrossVenue(res, staff, { venue_id: sourceVenueId }, 'Templates')) return;

            const targetVenueId = req.body?.target_venue_id ?? sourceVenueId;
            const rawSeatValue = Number(req.body?.seat_value ?? 1100);
            if (!Number.isFinite(rawSeatValue) || rawSeatValue <= 0 || rawSeatValue > 1000000) {
                return res.status(400).json({
                    success: false,
                    error: { code: 'VALIDATION_ERROR', message: 'seat_value Must Be A Positive Amount Up To $1,000,000' },
                });
            }

            if (String(targetVenueId) !== String(sourceVenueId)) {
                const opCheck = await verifySharedVenueOperator(getSupabase(), sourceVenueId, targetVenueId);
                if (!opCheck.ok) {
                    return res.status(opCheck.status).json({
                        success: false,
                        error: { code: opCheck.code, message: opCheck.message },
                    });
                }
            }

            const voucher = generateCrossVenueSatelliteVoucher({
                sourceVenueId,
                targetVenueId,
                sourceTournamentId: req.body?.source_tournament_id || null,
                targetEventName: req.body?.target_event_name || 'Championship Main Event',
                playerName: req.body?.player_name || 'Player',
                playerId: req.body?.player_id || null,
                seatValue: rawSeatValue,
                ...(req.body?.issued_at ? { issuedAt: req.body.issued_at } : {}),
            });

            const logRecord = {
                ...voucher,
                issued_by: staff.id || null,
            };

            let loggedTo = null;
            if (req.body?.template_id) {
                const { data: srcTpl, error: srcTplErr } = await getSupabase()
                    .from('commander_tournament_templates')
                    .select('id, venue_id, settings')
                    .eq('id', String(req.body.template_id).trim())
                    .maybeSingle();
                if (srcTplErr) throw srcTplErr;
                if (!srcTpl) {
                    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Template Not Found' } });
                }
                if (denyCrossVenue(res, staff, srcTpl, 'Template')) return;
                const prevS = (srcTpl.settings && typeof srcTpl.settings === 'object' && !Array.isArray(srcTpl.settings)) ? srcTpl.settings : {};
                const nextLog = [...(Array.isArray(prevS.issued_cross_venue_vouchers) ? prevS.issued_cross_venue_vouchers : []), logRecord].slice(-200);
                const { error: tplLogErr } = await getSupabase()
                    .from('commander_tournament_templates')
                    .update({ settings: { ...prevS, issued_cross_venue_vouchers: nextLog } })
                    .eq('id', srcTpl.id)
                    .eq('venue_id', srcTpl.venue_id);
                if (tplLogErr) throw tplLogErr;
                loggedTo = 'template';
            } else if (req.body?.source_tournament_id) {
                const { data: srcTourney, error: srcTErr } = await getSupabase()
                    .from('commander_tournaments')
                    .select('id, venue_id, settings')
                    .eq('id', String(req.body.source_tournament_id).trim())
                    .maybeSingle();
                if (srcTErr) throw srcTErr;
                if (srcTourney) {
                    if (denyCrossVenue(res, staff, srcTourney, 'Tournament')) return;
                    // The running event's settings hold its clock: only this list changes.
                    const logged = await applyTournamentSettingsPatch(getSupabase(), {
                        tournamentId: srcTourney.id,
                        venueId: srcTourney.venue_id,
                        computePatch: (fresh) => ({
                            issued_cross_venue_vouchers: [...(Array.isArray(fresh.issued_cross_venue_vouchers) ? fresh.issued_cross_venue_vouchers : []), logRecord].slice(-200),
                        }),
                    });
                    if (logged.ok) loggedTo = 'tournament';
                    else console.warn('[templates] source tournament voucher log warning:', logged.error?.message || 'conflict');
                }
            }

            if (!loggedTo) {
                const { data: vsRow, error: vsErr } = await getSupabase()
                    .from('commander_venue_settings')
                    .select(DESK_VERSION_COLUMNS)
                    .eq('venue_id', sourceVenueId)
                    .maybeSingle();
                if (vsErr) throw vsErr;
                const issued = vsRow?.desk_customization?.issued_cross_venue_vouchers;
                const saved = await patchDeskKeyIfUnchanged(getSupabase(), {
                    venueId: sourceVenueId,
                    readRow: vsRow,
                    path: 'issued_cross_venue_vouchers',
                    value: [...(Array.isArray(issued) ? issued : []), logRecord].slice(-200),
                });
                if (saved.ok) loggedTo = 'venue_settings';
            }
            // The cage redeems a voucher from this record. One that was not
            // recorded is worth nothing, so it is never handed out.
            if (!loggedTo) {
                return res.status(503).json({
                    success: false,
                    error: { code: 'VOUCHER_NOT_RECORDED', message: 'The Voucher Could Not Be Recorded. Nothing Was Issued, Please Try Again.' },
                });
            }

            return res.status(201).json({
                success: true,
                data: {
                    voucher,
                    logged_to: loggedTo,
                },
            });
        }

        // Wave 4.12: State / Jurisdiction Regulatory Compliance Presets
        if (req.body?.action === 'apply_jurisdiction_preset') {
            const resolvedVenueId = req.body.venue_id || staff.venue_id;
            if (!resolvedVenueId) {
                return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' } });
            }
            if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Templates')) return;

            const presetId = String(req.body?.preset_id || '').trim();
            const matchedPreset = JURISDICTION_COMPLIANCE_PRESETS.find((p) => p.id === presetId) || null;
            if (!matchedPreset) {
                return res.status(400).json({
                    success: false,
                    error: {
                        code: 'INVALID_JURISDICTION_PRESET',
                        message: `Unknown Jurisdiction Preset. Supported: ${JURISDICTION_COMPLIANCE_PRESETS.map((p) => p.id).join(', ')}`,
                    },
                });
            }

            const baseCurrentSettings = (req.body?.current_settings && typeof req.body.current_settings === 'object' && !Array.isArray(req.body.current_settings))
                ? req.body.current_settings
                : {};
            let appliedSettings = applyJurisdictionCompliancePreset(presetId, baseCurrentSettings);
            let updatedTemplate = null;
            let updatedTournament = null;

            if (req.body?.template_id) {
                const { data: tplRow, error: tplErr } = await getSupabase()
                    .from('commander_tournament_templates')
                    .select('*')
                    .eq('id', String(req.body.template_id).trim())
                    .maybeSingle();
                if (tplErr) throw tplErr;
                if (!tplRow) {
                    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Template Not Found' } });
                }
                if (denyCrossVenue(res, staff, tplRow, 'Template')) return;
                appliedSettings = applyJurisdictionCompliancePreset(
                    presetId,
                    (tplRow.settings && typeof tplRow.settings === 'object' && !Array.isArray(tplRow.settings)) ? tplRow.settings : {}
                );
                const { data: savedTpl, error: saveTplErr } = await getSupabase()
                    .from('commander_tournament_templates')
                    .update({ settings: appliedSettings })
                    .eq('id', tplRow.id)
                    .eq('venue_id', tplRow.venue_id)
                    .select('*')
                    .maybeSingle();
                if (saveTplErr) throw saveTplErr;
                updatedTemplate = savedTpl ? hydrateTemplate(savedTpl) : null;
            }

            if (req.body?.tournament_id) {
                const { data: tRow, error: tErr } = await getSupabase()
                    .from('commander_tournaments')
                    .select('id, venue_id, name, settings')
                    .eq('id', String(req.body.tournament_id).trim())
                    .maybeSingle();
                if (tErr) throw tErr;
                if (!tRow) {
                    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
                }
                if (denyCrossVenue(res, staff, tRow, 'Tournament')) return;
                const presetDelta = applyJurisdictionCompliancePreset(presetId, {});
                delete presetDelta.clock_state;
                const patched = await applyTournamentSettingsPatch(getSupabase(), {
                    tournamentId: tRow.id,
                    venueId: tRow.venue_id,
                    computePatch: (fresh) => {
                        const merged = applyJurisdictionCompliancePreset(presetId, fresh);
                        const delta = {};
                        for (const [k, v] of Object.entries(merged)) {
                            if (k === 'clock_state') continue;
                            if (fresh[k] !== v) delta[k] = v;
                        }
                        return Object.keys(delta).length > 0 ? delta : presetDelta;
                    },
                });
                if (patched.conflict) {
                    return res.status(409).json({
                        success: false,
                        error: { code: 'SETTINGS_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' },
                    });
                }
                if (patched.error) throw patched.error;
                const nextTSettings = patched.settings || applyJurisdictionCompliancePreset(
                    presetId,
                    (tRow.settings && typeof tRow.settings === 'object' && !Array.isArray(tRow.settings)) ? tRow.settings : {}
                );
                updatedTournament = { ...tRow, settings: nextTSettings };
                appliedSettings = nextTSettings;
            }

            return res.status(200).json({
                success: true,
                data: {
                    preset: matchedPreset,
                    settings: appliedSettings,
                    presets: JURISDICTION_COMPLIANCE_PRESETS,
                    ...(updatedTemplate ? { template: updatedTemplate } : {}),
                    ...(updatedTournament ? { tournament: updatedTournament } : {}),
                },
            });
        }

        // Wave 3: Import & preflight-validate blind structure (CSV / TSV / Excel-paste / JSON)
        if (req.body?.action === 'import_structure') {
            const resolvedVenueId = req.body.venue_id || staff.venue_id;
            if (!resolvedVenueId) {
                return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' } });
            }
            if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Templates')) return;

            const rawInput = req.body?.raw_structure ?? req.body?.structure_text ?? req.body?.input ?? '';
            const parsed = parseImportedBlindStructure(rawInput, {
                defaultDuration: Math.max(1, Math.min(180, Number(req.body?.default_duration) || 20)),
            });
            if (!parsed.ok || parsed.levels.length === 0) {
                return res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_STRUCTURE', message: parsed.warnings[0] || 'Could Not Parse Any Valid Blind Levels' },
                    warnings: parsed.warnings,
                });
            }

            const startingChipsNum = Math.max(100, Number(req.body?.starting_chips) || 20000);
            const lateRegNum = Math.max(0, Number(req.body?.late_registration_levels) || 6);
            const gameVariant = String(req.body?.game_variant || req.body?.variant || 'nlh').trim().toLowerCase();
            const tournType = String(req.body?.tournament_type || 'freezeout').trim().toLowerCase();

            const preflight = validateStructurePreflight({
                blindStructure: parsed.levels,
                startingChips: startingChipsNum,
                lateRegLevels: lateRegNum,
                gameVariant,
                tournamentType: tournType,
                bountyAmount: Number(req.body?.bounty_amount) || 0,
                expectedEntries: Number(req.body?.expected_entries) || 50,
            });

            if (!preflight.ok) {
                return res.status(400).json({
                    success: false,
                    error: {
                        code: 'PREFLIGHT_FAILED',
                        message: preflight.errors[0]?.message || 'Imported Structure Failed Preflight Validation',
                    },
                    preflight,
                    warnings: parsed.warnings,
                });
            }

            const normalizedLevels = normalizeStructure(parsed.levels);
            const blindErr = structureRejection(normalizedLevels);
            if (blindErr) {
                return res.status(400).json({ success: false, error: blindErr, preflight, warnings: parsed.warnings });
            }

            if (req.body?.preview_only === true) {
                return res.status(200).json({
                    success: true,
                    data: {
                        levels: normalizedLevels,
                        preflight,
                        warnings: parsed.warnings,
                    },
                });
            }

            const tplName = String(req.body?.name || '').trim() || `Imported Structure (${normalizedLevels.filter((l) => !l.is_break).length} Levels)`;
            const parsedBuyin = Math.max(0, Number(req.body?.buyin_amount) || 0);
            const parsedFee = Math.max(0, Number(req.body?.buyin_fee) || 0);
            const importSettings = {
                game_variant: gameVariant,
                variant: gameVariant,
                currency: String(req.body?.currency || 'USD').toUpperCase(),
                table_max: Number(req.body?.table_max) || 9,
                imported_via: 'wave3_structure_importer',
                preflight_score: preflight.score,
                template_version: 1,
                version_history: [],
            };

            const { data: inserted, error: insErr } = await insertTemplateRow({
                venue_id: resolvedVenueId,
                name: tplName.slice(0, 120),
                tournament_type: tournType,
                buyin_amount: parsedBuyin,
                buyin_fee: parsedFee,
                starting_chips: startingChipsNum,
                blind_structure: withScheduledBreaks(normalizedLevels),
                break_schedule: [],
                payout_structure: Array.isArray(req.body?.payout_structure) ? req.body.payout_structure : [],
                late_registration_levels: lateRegNum,
                allows_rebuys: Boolean(req.body?.allows_rebuys),
                allows_addon: Boolean(req.body?.allows_addon),
                bounty_amount: req.body?.bounty_amount !== undefined && req.body?.bounty_amount !== null && req.body?.bounty_amount !== ''
                    ? Math.max(0, Number(req.body.bounty_amount) || 0)
                    : null,
                settings: importSettings,
            });

            if (insErr) throw insErr;

            return res.status(201).json({
                success: true,
                data: {
                    template: hydrateTemplate(inserted),
                    preflight,
                    warnings: parsed.warnings,
                },
            });
        }

        // Wave 3: Sync an existing template across authorized venues in the staff member's venue group
        if (req.body?.action === 'sync_to_group') {
            const templateId = req.body?.template_id ? String(req.body.template_id).trim() : '';
            if (!templateId) {
                return res.status(400).json({
                    success: false,
                    error: { code: 'VALIDATION_ERROR', message: 'template_id Is Required For Group Sync' },
                });
            }

            const { data: sourceTemplate, error: srcErr } = await getSupabase()
                .from('commander_tournament_templates')
                .select('*')
                .eq('id', templateId)
                .maybeSingle();

            if (srcErr) throw srcErr;
            if (!sourceTemplate) {
                return res.status(404).json({
                    success: false,
                    error: { code: 'NOT_FOUND', message: 'Source Template Not Found' },
                });
            }
            // Venue scope: caller MUST belong to the source template's venue
            if (denyCrossVenue(res, staff, sourceTemplate, 'Template')) return;

            const actorUserId = staff.user_id || staff.linked_user_id || null;
            const authorizedVenueIds = new Set();
            if (actorUserId) {
                const DIRECTOR_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor'];
                const [staffRowsRes, subRowsRes] = await Promise.all([
                    getSupabase()
                        .from('commander_staff')
                        .select('venue_id, role')
                        .or(`user_id.eq.${actorUserId},linked_user_id.eq.${actorUserId}`)
                        .eq('is_active', true)
                        .in('role', DIRECTOR_ROLES)
                        .limit(100),
                    getSupabase()
                        .from('commander_subscriptions')
                        .select('venue_id')
                        .eq('owner_id', actorUserId)
                        .in('status', ['active', 'trialing'])
                        .limit(100),
                ]);
                if (staffRowsRes.error) {
                    console.warn('[templates] sync_to_group staff group lookup warning:', staffRowsRes.error.message);
                } else {
                    for (const r of (staffRowsRes.data || [])) {
                        if (r?.venue_id != null) authorizedVenueIds.add(String(r.venue_id));
                    }
                }
                if (subRowsRes.error) {
                    console.warn('[templates] sync_to_group subscription group lookup warning:', subRowsRes.error.message);
                } else {
                    for (const r of (subRowsRes.data || [])) {
                        if (r?.venue_id != null) authorizedVenueIds.add(String(r.venue_id));
                    }
                }
            }
            authorizedVenueIds.delete(String(sourceTemplate.venue_id));

            const requestedTargets = Array.isArray(req.body?.target_venue_ids) && req.body.target_venue_ids.length > 0
                ? [...new Set(req.body.target_venue_ids.map((v) => String(v).trim()).filter(Boolean))]
                : [...authorizedVenueIds];

            // Fail closed: refuse ANY target venue not verified as belonging to this staff member's group
            const unauthorized = requestedTargets.filter((vid) => !authorizedVenueIds.has(String(vid)));
            if (unauthorized.length > 0) {
                return res.status(403).json({
                    success: false,
                    error: {
                        code: 'WRONG_VENUE',
                        message: 'One Or More Target Venues Are Outside Your Authorized Venue Group',
                    },
                });
            }

            const nowIso = new Date().toISOString();
            const srcSettings = (sourceTemplate.settings && typeof sourceTemplate.settings === 'object' && !Array.isArray(sourceTemplate.settings))
                ? { ...sourceTemplate.settings }
                : {};
            delete srcSettings.clock_state;

            const syncedVenues = [];
            const skippedVenues = [];

            for (const targetVidRaw of requestedTargets) {
                const targetVenueId = Number.isFinite(Number(targetVidRaw)) ? Number(targetVidRaw) : targetVidRaw;
                const { data: existingMatch, error: existErr } = await getSupabase()
                    .from('commander_tournament_templates')
                    .select('id, name')
                    .eq('venue_id', targetVenueId)
                    .eq('name', sourceTemplate.name)
                    .limit(1);

                if (existErr) {
                    console.warn('[templates] sync_to_group target lookup warning:', existErr.message);
                    skippedVenues.push({ venue_id: targetVenueId, reason: 'lookup_failed' });
                    continue;
                }

                if (Array.isArray(existingMatch) && existingMatch.length > 0 && req.body?.overwrite !== true) {
                    skippedVenues.push({ venue_id: targetVenueId, template_id: existingMatch[0].id, reason: 'already_exists' });
                    continue;
                }

                const copySettings = {
                    ...srcSettings,
                    synced_from_template_id: sourceTemplate.id,
                    synced_from_venue_id: sourceTemplate.venue_id,
                    synced_at: nowIso,
                    synced_by: staff.id || null,
                };

                const copyPayload = {
                    venue_id: targetVenueId,
                    name: sourceTemplate.name,
                    tournament_type: sourceTemplate.tournament_type || 'freezeout',
                    buyin_amount: sourceTemplate.buyin_amount ?? 0,
                    buyin_fee: sourceTemplate.buyin_fee ?? 0,
                    starting_chips: sourceTemplate.starting_chips ?? 20000,
                    blind_structure: withScheduledBreaks(sourceTemplate.blind_structure),
                    break_schedule: sourceTemplate.break_schedule || [],
                    payout_structure: sourceTemplate.payout_structure || [],
                    late_registration_levels: sourceTemplate.late_registration_levels ?? 6,
                    allows_rebuys: Boolean(sourceTemplate.allows_rebuys),
                    rebuy_amount: sourceTemplate.rebuy_amount ?? null,
                    rebuy_chips: sourceTemplate.rebuy_chips ?? null,
                    max_rebuys: sourceTemplate.max_rebuys ?? null,
                    rebuy_end_level: sourceTemplate.rebuy_end_level ?? null,
                    allows_addon: Boolean(sourceTemplate.allows_addon),
                    addon_amount: sourceTemplate.addon_amount ?? null,
                    addon_chips: sourceTemplate.addon_chips ?? null,
                    max_entries: sourceTemplate.max_entries ?? null,
                    bounty_amount: sourceTemplate.bounty_amount ?? null,
                    settings: copySettings,
                };

                if (Array.isArray(existingMatch) && existingMatch.length > 0 && req.body?.overwrite === true) {
                    const { venue_id: _v, ...updateFields } = copyPayload;
                    const { data: updatedCopy, error: updErr } = await getSupabase()
                        .from('commander_tournament_templates')
                        .update(updateFields)
                        .eq('id', existingMatch[0].id)
                        .eq('venue_id', targetVenueId)
                        .select('id, venue_id, name')
                        .maybeSingle();
                    if (updErr) {
                        console.warn('[templates] sync_to_group overwrite warning:', updErr.message);
                        skippedVenues.push({ venue_id: targetVenueId, reason: 'update_failed' });
                    } else if (updatedCopy) {
                        syncedVenues.push({ venue_id: targetVenueId, template_id: updatedCopy.id, mode: 'updated' });
                    }
                } else {
                    const { data: insertedCopy, error: insCopyErr } = await insertTemplateRow(copyPayload);
                    if (insCopyErr) {
                        console.warn('[templates] sync_to_group insert warning:', insCopyErr.message);
                        skippedVenues.push({ venue_id: targetVenueId, reason: 'insert_failed' });
                    } else if (insertedCopy) {
                        syncedVenues.push({ venue_id: targetVenueId, template_id: insertedCopy.id, mode: 'created' });
                    }
                }
            }

            return res.status(200).json({
                success: true,
                data: {
                    source_template_id: sourceTemplate.id,
                    synced_count: syncedVenues.length,
                    skipped_count: skippedVenues.length,
                    synced_venues: syncedVenues,
                    skipped_venues: skippedVenues,
                },
            });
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
                    blind_structure: Array.isArray(tpl.blind_structure) ? withScheduledBreaks(normalizeStructure(tpl.blind_structure)) : [],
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
                blind_structure: withScheduledBreaks(tournament.blind_structure),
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
            normalizedBlinds = withScheduledBreaks(normalizeStructure(blind_structure));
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
