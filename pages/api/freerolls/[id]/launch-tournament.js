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

    const freerollId = req.query.id;
    if (!freerollId) {
      return res.status(400).json({ success: false, error: { code: 'MISSING_ID', message: 'Freeroll ID Required' } });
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
    if (settings.linked_tournament_id) {
      return res.status(200).json({
        success: true,
        already_launched: true,
        data: { tournament_id: settings.linked_tournament_id },
      });
    }

    const tc = settings.tournament_config;
    const sc = settings.stack_config;
    const rr = settings.registration_rules;
    const scheduledStart = freeroll.scheduled_date || new Date(Date.now() + 86400 * 1000).toISOString();

    const { data: tournament, error: tErr } = await supabase
      .from('commander_tournaments')
      .insert({
        venue_id: freeroll.venue_id,
        name: freeroll.name,
        description: freeroll.description || freeroll.qualification_rules_text || null,
        tournament_type: tc.format === 'bounty' ? 'bounty' : 'freeroll',
        buyin_amount: 0,
        buyin_fee: 0,
        bounty_amount: tc.bounty_amount ? Number(tc.bounty_amount) : 0,
        starting_chips: Number(sc.base_chips) || 15000,
        scheduled_start: scheduledStart,
        guaranteed_pool: Number(freeroll.prize_pool) || 0,
        max_entries: freeroll.max_qualifiers ? Number(freeroll.max_qualifiers) : null,
        late_registration_levels: rr.late_reg_allowed ? Number(rr.late_reg_levels || 4) : 0,
        allows_rebuys: Boolean(tc.rebuy_allowed),
        rebuy_amount: tc.rebuy_allowed ? Number(tc.rebuy_cost || 0) : 0,
        rebuy_chips: tc.rebuy_allowed ? Number(tc.rebuy_chips || 0) : 0,
        allows_addon: Boolean(tc.addon_allowed || settings.bonus_chips?.dealer_addon_enabled),
        addon_amount: tc.addon_allowed
          ? Number(tc.addon_cost || 0)
          : settings.bonus_chips?.dealer_addon_enabled
            ? Number(settings.bonus_chips.dealer_addon_fee || 0)
            : 0,
        addon_chips: tc.addon_allowed
          ? Number(tc.addon_chips || 0)
          : settings.bonus_chips?.dealer_addon_enabled
            ? Number(settings.bonus_chips.dealer_addon_chips || 0)
            : 0,
        status: 'scheduled',
        created_by: guard.id || null,
      })
      .select('id, name, scheduled_start, status')
      .maybeSingle();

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

    return res.status(201).json({
      success: true,
      data: {
        tournament,
        tournament_id: tournament?.id || null,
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
