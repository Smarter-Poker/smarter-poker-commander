/**
 * Dynamic Off-Peak Seat-Fee & Comp-Multiplier Active Yield API (Phase 3 - Item #17)
 * GET /api/commander/venues/[id]/active-yield  (public/player-readable Happy-Hour & 2x Comps badges)
 * PUT /api/commander/venues/[id]/active-yield  (manager-guarded update of `yield_pricing_rules`)
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import {
  sanitizeYieldPricingRules,
  evaluateActiveYieldRules,
  resolveEffectiveSeatRateAndComps,
} from '../../../../src/lib/commander/yieldPricingEngine';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('venues/[id]/active-yield');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'PUT') {
      res.setHeader('Allow', ['GET', 'PUT']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const venueId = Number(req.query?.id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Positive Venue ID Is Required' });
    }

    const sb = getSupabase();

    if (req.method === 'PUT') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;

      const staff = await guardStaff(req, res);
      if (!staff) return;
      if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Configure Dynamic Yield Pricing Rules')) return;
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const parsed = sanitizeYieldPricingRules(body.yield_pricing_rules ?? body.rules ?? []);
      if (!parsed.ok) {
        return res.status(400).json({ success: false, error: parsed.error });
      }

      const { data: updatedSettings, error: upsertErr } = await sb
        .from('commander_venue_settings')
        .upsert(
          {
            venue_id: venueId,
            yield_pricing_rules: parsed.rules,
          },
          { onConflict: 'venue_id' },
        )
        .select('venue_id, yield_pricing_rules')
        .maybeSingle();

      if (upsertErr) throw upsertErr;

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          yield_pricing_rules: updatedSettings?.yield_pricing_rules || parsed.rules,
        },
      });
    }

    // GET: Public / World Hub player-readable active yield promotions
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const [
      { data: venueRow, error: venueErr },
      { data: settingsRow, error: settingsErr },
      { data: tablesData, error: tablesErr },
    ] = await Promise.all([
      sb.from('poker_venues').select('id, name, timezone').eq('id', venueId).maybeSingle(),
      sb.from('commander_venue_settings').select('venue_id, yield_pricing_rules').eq('venue_id', venueId).maybeSingle(),
      sb.from('commander_tables').select('id, status, mode').eq('venue_id', venueId).limit(500),
    ]);

    if (venueErr) console.warn('[active-yield] venue warning:', venueErr.message || venueErr);
    if (settingsErr) console.warn('[active-yield] settings warning:', settingsErr.message || settingsErr);
    if (tablesErr) console.warn('[active-yield] tables warning:', tablesErr.message || tablesErr);

    const cashTables = (Array.isArray(tablesData) ? tablesData : []).filter(
      (t) => t && String(t.mode || 'cash').toLowerCase() !== 'tournament' && String(t.status || '').toLowerCase() !== 'maintenance',
    );
    const activeTables = cashTables.filter((t) => String(t.status || '').toLowerCase() === 'in_use');
    const occupancyPct = cashTables.length > 0
      ? Math.round((activeTables.length / cashTables.length) * 1000) / 10
      : 0;

    const timezone = venueRow?.timezone || 'America/Chicago';
    const rawRules = Array.isArray(settingsRow?.yield_pricing_rules) ? settingsRow.yield_pricing_rules : [];
    const baseHourlyRate = req.query?.base_hourly_rate != null ? Number(req.query.base_hourly_rate) : 12;
    const baseCompRate = req.query?.base_comp_rate != null ? Number(req.query.base_comp_rate) : 1;
    const seatedOrderIndex = req.query?.seated_order_index != null ? Number(req.query.seated_order_index) : null;
    const gameType = req.query?.game_type ? String(req.query.game_type) : null;

    const evaluation = evaluateActiveYieldRules({
      rules: rawRules,
      occupancyPct,
      timezone,
      gameType,
    });

    const effective = resolveEffectiveSeatRateAndComps({
      baseHourlyRate,
      baseCompRate,
      seatedOrderIndex,
      occupancyPct,
      rules: rawRules,
      timezone,
      gameType,
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        venue_name: venueRow?.name || null,
        timezone,
        occupancy_pct: occupancyPct,
        active_tables: activeTables.length,
        total_cash_tables: cashTables.length,
        is_yield_active: effective.is_yield_active,
        badge_label: effective.badge_label,
        effective_pricing: effective,
        active_promotions: evaluation.active_rules.map((r) => ({
          id: r.id,
          name: r.name,
          badge_label: r.badge_label,
          seat_fee_discount_pct: r.seat_fee_discount_pct,
          early_bird_free_seats: r.early_bird_free_seats,
          comp_multiplier: r.comp_multiplier,
          max_occupancy_pct: r.max_occupancy_pct,
        })),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch { /* ignore */ }
    console.warn('[api/venues/[id]/active-yield] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
