/**
 * Automated Venue Qualification Sync API
 * POST /api/commander/freerolls/[id]/sync
 *
 * Syncs live venue player stats, high-hand winners, or new/VIP members into
 * commander_freeroll_qualifications according to the freeroll's configured
 * qualification_type, points formula, tiered starting stacks, and max_qualifiers.
 * Never overwrites existing manually_added staff approvals.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import {
  normalizeFreerollSettings,
  calculateCashHoursPoints,
  evaluateQualification,
} from '../../../../src/lib/commander/freerollTemplates';
import { PLAYER_STATS_COLUMNS } from '../../../../src/lib/commander/rewardPointsRetirement';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/sync');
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
    if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Syncing Freeroll Qualifiers')) return;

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
    const venueId = freeroll.venue_id;
    const qType = freeroll.qualification_type || 'cash_hours';

    // Load existing qualifications so manually approved staff entries are never lost.
    const { data: existingRows, error: exErr } = await supabase
      .from('commander_freeroll_qualifications')
      .select('id, player_id, manually_added, is_qualified')
      .eq('freeroll_id', freerollId)
      .limit(1000);
    if (exErr) throw exErr;

    const existingByPlayer = new Map();
    for (const r of existingRows || []) {
      if (r.player_id) existingByPlayer.set(r.player_id, r);
    }

    // Gather candidate players from venue data sources based on qualification_type.
    const candidates = new Map(); // player_id -> { player_id, player_name, hours_logged, points_earned, custom_value, is_vip }

    if (['cash_hours', 'tournament_points', 'hybrid', 'vip_tier', 'open'].includes(qType)) {
      const { data: statsRows, error: statsErr } = await supabase
        .from('commander_player_stats')
        .select(PLAYER_STATS_COLUMNS)
        .eq('venue_id', venueId)
        .limit(500);
      if (statsErr) throw statsErr;

      const playerIds = (statsRows || []).map((s) => s.player_id).filter(Boolean);
      const nameById = new Map();
      if (playerIds.length) {
        const { data: profiles, error: profilesErr } = await supabase
          .from('profiles')
          .select('id, display_name, full_name, username')
          .in('id', playerIds.slice(0, 500));
        if (profilesErr) throw profilesErr;
        for (const p of profiles || []) {
          nameById.set(p.id, p.display_name || p.full_name || p.username || 'Club Player');
        }
      }

      for (const s of statsRows || []) {
        if (!s.player_id) continue;
        const hrs =
          freeroll.qualification_period === 'monthly'
            ? Number(s.hours_this_month ?? s.total_hours ?? 0)
            : freeroll.qualification_period === 'season' || freeroll.qualification_period === 'quarterly'
              ? Number(s.hours_this_year ?? s.total_hours ?? 0)
              : Number(s.hours_this_month ?? s.total_hours ?? 0);

        const cashPts = calculateCashHoursPoints({
          hours: hrs,
          offPeakMultiplier: settings.off_peak_multiplier || 1,
          config: settings.points_config,
        });
        const mttPts =
          (Number(s.tournaments_played) || 0) * Number(settings.points_config?.attendance_points ?? 10) +
          (Number(s.tournament_cashes) || 0) * Number(settings.points_config?.itm_bonus_points ?? 15) +
          (Number(s.tournament_wins) || 0) * Number(settings.points_config?.podium_bonus?.[0] ?? 50);

        const totalPoints =
          settings.points_config?.formula === 'cash_hours_weighted'
            ? cashPts
            : settings.points_config?.formula === 'fixed_finish' || settings.points_config?.formula === 'field_scaled_sqrt'
              ? mttPts + cashPts
              : cashPts + mttPts;

        if (qType === 'vip_tier' && !s.is_vip) continue;

        candidates.set(s.player_id, {
          player_id: s.player_id,
          player_name: nameById.get(s.player_id) || 'Club Player',
          hours_logged: Math.round(hrs * 10) / 10,
          points_earned: totalPoints,
          custom_value: qType === 'vip_tier' ? 'VIP Member' : null,
          is_vip: Boolean(s.is_vip),
        });
      }
    }

    if (qType === 'new_player') {
      const days = Math.max(1, Number(settings.new_player_window_days) || 30);
      const cutoffIso = new Date(Date.now() - days * 86400 * 1000).toISOString();
      const { data: members, error: membersErr } = await supabase
        .from('commander_members')
        .select('id, user_id, first_name, last_name, created_at, membership_tier')
        .eq('venue_id', venueId)
        .gte('created_at', cutoffIso)
        .limit(500);
      if (membersErr) throw membersErr;

      for (const m of members || []) {
        if (!m.user_id) continue;
        const name = [m.first_name, m.last_name].filter(Boolean).join(' ') || 'New Member';
        candidates.set(m.user_id, {
          player_id: m.user_id,
          player_name: name,
          hours_logged: 0,
          points_earned: 0,
          custom_value: `Joined ${String(m.created_at || '').slice(0, 10)}`,
          is_qualified: true,
        });
      }
    }

    if (qType === 'high_hand') {
      const { data: hands, error: handsErr } = await supabase
        .from('commander_high_hands')
        .select('player_id, player_name, hand_rank, created_at')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(500);
      if (handsErr) throw handsErr;

      const hitMap = new Map();
      for (const h of hands || []) {
        if (!h.player_id) continue;
        const prev = hitMap.get(h.player_id) || {
          player_id: h.player_id,
          player_name: h.player_name || 'High-Hand Winner',
          hits: 0,
          lastHand: h.hand_rank || 'High Hand',
        };
        prev.hits += 1;
        hitMap.set(h.player_id, prev);
      }

      for (const item of hitMap.values()) {
        candidates.set(item.player_id, {
          player_id: item.player_id,
          player_name: item.player_name,
          hours_logged: 0,
          points_earned: item.hits,
          custom_value: `${item.hits} High-Hand Hit${item.hits === 1 ? '' : 's'} (${item.lastHand})`,
        });
      }
    }

    // Sort candidates by primary metric to assign leaderboard ranks (seat_priority) & Top-N / max_qualifiers cutoffs.
    const sorted = [...candidates.values()].sort((a, b) => {
      if (qType === 'tournament_points' || qType === 'high_hand') {
        return (b.points_earned || 0) - (a.points_earned || 0) || (b.hours_logged || 0) - (a.hours_logged || 0);
      }
      return (b.hours_logged || 0) - (a.hours_logged || 0) || (b.points_earned || 0) - (a.points_earned || 0);
    });

    const maxSeats = Number(freeroll.max_qualifiers) > 0 ? Number(freeroll.max_qualifiers) : Infinity;
    let qualifiedSlots = 0;
    const upserts = [];
    const nowIso = new Date().toISOString();

    for (let i = 0; i < sorted.length; i += 1) {
      const c = sorted[i];
      const rank = i + 1;
      const existing = existingByPlayer.get(c.player_id);
      const preserveManual = Boolean(existing?.manually_added);

      const evalResult = evaluateQualification(freeroll, {
        ...c,
        seat_priority: rank,
        manually_added: preserveManual,
        is_qualified: preserveManual ? existing.is_qualified : c.is_qualified,
      });

      let isAlternate = false;
      if (evalResult.isQualified) {
        if (qualifiedSlots >= maxSeats) {
          isAlternate = Boolean(settings.registration_rules?.alternates_allowed);
        }
        qualifiedSlots += 1;
      }

      upserts.push({
        freeroll_id: freerollId,
        player_id: c.player_id,
        player_name: c.player_name,
        hours_logged: c.hours_logged || 0,
        points_earned: c.points_earned || 0,
        custom_value: c.custom_value || null,
        tier_label: evalResult.tierLabel || null,
        starting_chips: evalResult.startingChips || 0,
        bonus_chips: evalResult.bonusChips || 0,
        is_alternate: isAlternate,
        seat_priority: rank,
        is_qualified: evalResult.isQualified,
        qualified_at: evalResult.isQualified ? nowIso : null,
        manually_added: preserveManual,
        updated_at: nowIso,
      });
    }

    if (upserts.length > 0) {
      const { error: upsertErr } = await supabase
        .from('commander_freeroll_qualifications')
        .upsert(upserts, { onConflict: 'freeroll_id,player_id', ignoreDuplicates: false });
      if (upsertErr) throw upsertErr;
    }

    const qualifiedCount = upserts.filter((u) => u.is_qualified && !u.is_alternate).length;
    const alternateCount = upserts.filter((u) => u.is_alternate).length;

    return res.status(200).json({
      success: true,
      data: {
        synced_count: upserts.length,
        qualified_count: qualifiedCount,
        alternate_count: alternateCount,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/sync] error:', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
