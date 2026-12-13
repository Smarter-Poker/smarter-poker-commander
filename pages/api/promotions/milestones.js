/**
 * Player Milestone Rewards Policy & Win-Back Redemption Feed API
 * GET /api/commander/promotions/milestones[?venue_id=<id>]
 *   Returns the venue milestone policy, recent milestone comp awards, and recent win-back redemptions.
 * PUT /api/commander/promotions/milestones
 *   Saves `commander_venue_settings.desk_customization.milestone_rewards` via `setDeskKey` with audit logging.
 *
 * Auth: STAFF (`guardStaff` + `denyCrossVenue` + `promotionRoles` `denyUnless`).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnless } from '../../../src/lib/commander/promotionRoles';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { setDeskKey } from '../../../src/lib/commander/deskCustomizationWrite';
import { logAction } from '../../../src/lib/commander/audit';
import { isChurnWinbackRow } from '../../../src/lib/commander/churnOutreach';
import {
  readMilestonePolicy,
  validateMilestonePolicy,
} from '../../../src/lib/commander/playerMilestones';

const DAY_MS = 24 * 60 * 60 * 1000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/milestones');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'PUT') {
      res.setHeader('Allow', ['GET', 'PUT']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const requestedVenueId = req.method === 'GET'
      ? req.query?.venue_id
      : (req.body?.venue_id ?? req.query?.venue_id);
    if (requestedVenueId !== undefined && requestedVenueId !== null && requestedVenueId !== '') {
      if (denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Venue')) return;
    }

    const venueId = Number(
      staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null
        ? staff.venue_id
        : requestedVenueId
    );
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Is Required' },
      });
    }

    const supabase = getSupabase();

    if (req.method === 'GET') {
      if (denyUnless(res, staff, 'promotions.now')) return;

      const cutoffIso = new Date(Date.now() - 30 * DAY_MS).toISOString();
      const [settingsRes, compLogsRes, notifRes] = await Promise.all([
        supabase
          .from('commander_venue_settings')
          .select('venue_id, desk_customization, updated_at')
          .eq('venue_id', venueId)
          .maybeSingle(),
        supabase
          .from('commander_member_comp_log')
          .select('id, venue_id, member_id, amount, type, reason, notes, idempotency_key, created_at')
          .eq('venue_id', venueId)
          .like('idempotency_key', 'milestone:%')
          .order('created_at', { ascending: false })
          .limit(200),
        supabase
          .from('commander_notifications')
          .select('id, venue_id, player_id, notification_type, channel, title, status, sent_at, created_at, metadata')
          .eq('venue_id', venueId)
          .eq('notification_type', 'promotion')
          .in('status', ['sent', 'delivered'])
          .gte('created_at', cutoffIso)
          .order('created_at', { ascending: false })
          .limit(200),
      ]);

      if (settingsRes.error) {
        console.error('[promotions/milestones] settings read failed:', settingsRes.error.message || settingsRes.error);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Load Milestone Policy' },
        });
      }
      if (compLogsRes.error) {
        console.warn('[promotions/milestones] comp log read warning:', compLogsRes.error.message || compLogsRes.error);
      }
      if (notifRes.error) {
        console.warn('[promotions/milestones] notification read warning:', notifRes.error.message || notifRes.error);
      }

      const policy = readMilestonePolicy(settingsRes.data?.desk_customization);

      const recentMilestoneAwards = (compLogsRes.data || [])
        .filter((row) => String(row?.idempotency_key || '').startsWith('milestone:'))
        .slice(0, 50)
        .map((row) => {
          const key = String(row.idempotency_key || '');
          const kind = key.startsWith('milestone:visit:')
            ? 'visit'
            : key.startsWith('milestone:hours:')
              ? 'monthly_hours'
              : key.startsWith('milestone:birthday:')
                ? 'birthday'
                : 'milestone';
          return {
            id: row.id,
            member_id: row.member_id,
            kind,
            amount: Number(row.amount || 0),
            reason: row.reason || 'Milestone Reward',
            idempotency_key: key,
            created_at: row.created_at || null,
          };
        });

      // Deduplicate multi-channel win-back rows by idempotency_key
      const seenCampaigns = new Set();
      const recentWinbackRedemptions = [];
      for (const row of notifRes.data || []) {
        if (!isChurnWinbackRow(row)) continue;
        const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
        if (meta.redeemed !== true && !meta.returned_at) continue;
        const dedupeKey = meta.idempotency_key ? String(meta.idempotency_key) : String(row.id);
        if (seenCampaigns.has(dedupeKey)) continue;
        seenCampaigns.add(dedupeKey);
        recentWinbackRedemptions.push({
          notification_id: row.id,
          member_id: meta.member_id || null,
          player_id: row.player_id || meta.linked_user_id || null,
          player_name: meta.player_name || 'Member',
          offer_title: meta.offer_title || row.title || 'Win-Back Offer',
          offer_code: meta.offer_code || 'WINBACK',
          comp_amount: Number(meta.comp_amount || 0),
          sent_at: row.sent_at || row.created_at || null,
          returned_at: meta.returned_at || null,
          return_checkin_source: meta.return_checkin_source || 'front_desk_checkin',
        });
        if (recentWinbackRedemptions.length >= 50) break;
      }

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          policy,
          updated_at: settingsRes.data?.updated_at || null,
          recent_milestone_awards: recentMilestoneAwards,
          recent_winback_redemptions: recentWinbackRedemptions,
        },
      });
    }

    // PUT: Manager / Owner only (via central promotionRoles table)
    if (denyUnless(res, staff, 'promotion.settings')) return;

    const validated = validateMilestonePolicy(req.body);
    if (!validated.ok) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: validated.error },
      });
    }

    const saveRes = await setDeskKey(supabase, {
      venueId,
      path: ['milestone_rewards'],
      value: validated.policy,
      updatedBy: staff.id || null,
    });

    if (saveRes.error) {
      console.error('[promotions/milestones] setDeskKey failed:', saveRes.error.message || saveRes.error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Save Milestone Rewards Policy' },
      });
    }

    await logAction({ action: 'update_milestone_rewards_policy', category: 'promotion' }, {
      venueId,
      staffId: staff.id,
      targetType: 'commander_venue_settings',
      targetId: String(venueId),
      targetName: 'Milestone Rewards Policy',
      changes: validated.policy,
      req,
    }).catch((e) => console.warn('[promotions/milestones] audit warning:', e?.message || e));

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        policy: validated.policy,
        updated_at: saveRes.updated_at || null,
      },
      message: validated.policy.enabled
        ? 'Milestone Rewards Policy Saved And Enabled'
        : 'Milestone Rewards Policy Saved (Disabled)',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[promotions/milestones] error reporter failed:', _loggingErr?.message || _loggingErr); }
    console.error('[promotions/milestones] unhandled error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
