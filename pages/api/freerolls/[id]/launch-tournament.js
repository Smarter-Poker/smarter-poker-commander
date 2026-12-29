/**
 * 1-Click Launch Freeroll Into Tournament Manager
 * POST /api/commander/freerolls/[id]/launch-tournament
 *
 * Creates a $0 buy-in tournament row in commander_tournaments pre-configured
 * with the freeroll's structure, starting stack, blind levels, guarantee,
 * payout rules, and late-reg settings, then links its ID back onto the freeroll.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { normalizeFreerollSettings } from '../../../../src/lib/commander/freerollTemplates';
import { buildTournamentBlindAndPayoutPayload } from '../../../../src/lib/commander/freerollOperations';
import { recordStaffAction } from '../../../../src/lib/commander/staffAudit';
import { UUID_RE, isValidRouteUuid } from '../../../../src/lib/commander/uuidGuard';

export { UUID_RE };

// Allowed values for public.commander_tournaments.tournament_type CHECK constraint
const TOURNAMENT_TYPE_BY_FORMAT = {
  freezeout: 'freezeout',
  rebuy: 'rebuy',
  reentry: 'rebuy',
  bounty: 'bounty',
  survivor: 'freezeout',
  turbo: 'turbo',
};

function boundedNumber(raw, { min = 0, max, fallback = 0, integer = false } = {}) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: fallback };
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return { ok: false, value: null };
  return { ok: true, value: integer ? Math.trunc(n) : n };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/launch-tournament');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'POST allowed' } });
    }

    const guard = await guardStaff(req, res);
    if (!guard) return;
    if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Launching A Freeroll Tournament')) return;

    const rawFreerollId = Array.isArray(req.query?.id) ? req.query.id[0] : req.query?.id;
    const freerollId = typeof rawFreerollId === 'string' ? rawFreerollId.trim() : '';
    if (!freerollId || !isValidRouteUuid(freerollId, { allowLegacyTestStub: true })) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_ID', message: 'Valid Freeroll UUID Required' } });
    }

    const supabase = getSupabase();
    const { data: freeroll, error: frErr } = await supabase
      .from('commander_freerolls')
      .select('*')
      .eq('id', freerollId)
      .maybeSingle();

    if (frErr) throw frErr;
    if (!freeroll) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Freeroll Not Found' } });
    }
    if (denyCrossVenue(res, guard, freeroll, 'Freeroll')) return;

    const settings = normalizeFreerollSettings(freeroll.settings);
    if (settings.linked_tournament_id && !req.body?.force_new) {
      const { data: existingTournament, error: existErr } = await supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, scheduled_start, status, blind_structure, payout_structure')
        .eq('id', settings.linked_tournament_id)
        .eq('venue_id', freeroll.venue_id)
        .maybeSingle();
      if (existErr) throw existErr;
      if (existingTournament && existingTournament.status !== 'cancelled') {
        return res.status(200).json({
          success: true,
          already_launched: true,
          data: {
            tournament: existingTournament,
            tournament_id: existingTournament.id,
            already_launched: true,
          },
        });
      }
    }

    const tc = settings.tournament_config;
    const sc = settings.stack_config;
    const rr = settings.registration_rules;
    const scheduledStart = freeroll.scheduled_date || new Date(Date.now() + 86400 * 1000).toISOString();

    const startingChips = boundedNumber(sc.base_chips, { min: 1, max: 10000000, fallback: 15000, integer: true });
    const bountyAmount = boundedNumber(tc.bounty_amount, { min: 0, max: 100000, fallback: 0 });
    const guaranteedPool = boundedNumber(freeroll.prize_pool, { min: 0, max: 1000000, fallback: 0 });
    const maxEntries = freeroll.max_qualifiers !== null && freeroll.max_qualifiers !== undefined
      ? boundedNumber(freeroll.max_qualifiers, { min: 1, max: 10000, fallback: null, integer: true })
      : { ok: true, value: null };
    const lateRegLevels = rr.late_reg_allowed
      ? boundedNumber(rr.late_reg_levels, { min: 0, max: 50, fallback: 4, integer: true })
      : { ok: true, value: 0 };
    const rebuyAmount = tc.rebuy_allowed
      ? boundedNumber(tc.rebuy_cost, { min: 0, max: 100000, fallback: 0 })
      : { ok: true, value: 0 };
    const rebuyChips = tc.rebuy_allowed
      ? boundedNumber(tc.rebuy_chips, { min: 0, max: 10000000, fallback: 0, integer: true })
      : { ok: true, value: 0 };
    const addonEnabled = Boolean(tc.addon_allowed || settings.bonus_chips?.dealer_addon_enabled);
    const rawAddonAmount = tc.addon_allowed ? tc.addon_cost : settings.bonus_chips?.dealer_addon_fee;
    const rawAddonChips = tc.addon_allowed ? tc.addon_chips : settings.bonus_chips?.dealer_addon_chips;
    const addonAmount = addonEnabled
      ? boundedNumber(rawAddonAmount, { min: 0, max: 100000, fallback: 0 })
      : { ok: true, value: 0 };
    const addonChips = addonEnabled
      ? boundedNumber(rawAddonChips, { min: 0, max: 10000000, fallback: 0, integer: true })
      : { ok: true, value: 0 };

    if (
      !startingChips.ok ||
      !bountyAmount.ok ||
      !guaranteedPool.ok ||
      !maxEntries.ok ||
      !lateRegLevels.ok ||
      !rebuyAmount.ok ||
      !rebuyChips.ok ||
      !addonAmount.ok ||
      !addonChips.ok
    ) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Freeroll Financial Or Chip Configuration Is Out Of Valid Bounds',
        },
      });
    }

    const tournamentType = TOURNAMENT_TYPE_BY_FORMAT[tc.format] || 'freezeout';
    const { blind_structure, payout_structure, paying_places } = buildTournamentBlindAndPayoutPayload(
      freeroll,
      settings
    );

    const baseTournamentRow = {
      venue_id: freeroll.venue_id,
      name: freeroll.name,
      description: freeroll.description || freeroll.qualification_rules_text || null,
      tournament_type: tournamentType,
      buyin_amount: 0,
      buyin_fee: 0,
      bounty_amount: bountyAmount.value,
      starting_chips: startingChips.value,
      scheduled_start: scheduledStart,
      guaranteed_pool: guaranteedPool.value,
      max_entries: maxEntries.value,
      late_registration_levels: lateRegLevels.value,
      allows_rebuys: Boolean(tc.rebuy_allowed),
      rebuy_amount: rebuyAmount.value,
      rebuy_chips: rebuyChips.value,
      allows_addon: addonEnabled,
      addon_amount: addonAmount.value,
      addon_chips: addonChips.value,
      status: 'scheduled',
      created_by: guard.id || null,
    };

    let { data: tournament, error: tErr } = await supabase
      .from('commander_tournaments')
      .insert({
        ...baseTournamentRow,
        blind_structure,
        payout_structure,
        paying_places: paying_places > 0 ? paying_places : null,
      })
      .select('id, name, scheduled_start, status, blind_structure, payout_structure')
      .maybeSingle();

    if (tErr && (String(tErr.code || '') === '42703' || String(tErr.code || '') === 'PGRST204')) {
      const retry = await supabase
        .from('commander_tournaments')
        .insert(baseTournamentRow)
        .select('id, name, scheduled_start, status')
        .maybeSingle();
      tournament = retry.data;
      tErr = retry.error;
    }

    if (tErr) throw tErr;

    const updatedSettings = {
      ...settings,
      linked_tournament_id: tournament?.id || null,
    };

    const { error: linkErr } = await supabase
      .from('commander_freerolls')
      .update({ settings: updatedSettings, updated_at: new Date().toISOString() })
      .eq('id', freerollId)
      .eq('venue_id', freeroll.venue_id);

    if (linkErr) throw linkErr;

    try {
      await recordStaffAction({
        staff: guard,
        req,
        category: 'promotion',
        action: 'freeroll_launch_tournament',
        targetType: 'commander_freerolls',
        targetId: freerollId,
        targetName: freeroll.name || 'Freeroll',
        message: `Launched Linked Tournament For ${freeroll.name || 'Freeroll'}`,
        metadata: {
          freeroll_id: freerollId,
          tournament_id: tournament?.id || null,
          blind_levels: blind_structure.length,
          paying_places,
        },
      });
    } catch {
      /* best-effort staff audit */
    }

    return res.status(201).json({
      success: true,
      data: {
        tournament,
        tournament_id: tournament?.id || null,
        blind_structure,
        payout_structure,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/launch-tournament] error:', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
