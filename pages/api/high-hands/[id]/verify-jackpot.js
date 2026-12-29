// @ts-check
/**
 * End-To-End BBJ & High-Hand Dual-Person Verification + Wall TV Takeover API (P4-19)
 * POST /api/commander/high-hands/[id]/verify-jackpot
 *
 * Enforces:
 *  - `applyRateLimit` + `guardStaff` + `denyCrossVenue`
 *  - Dual-person verification (`resolveApprovingStaff` + `refuseWithoutDualCustody`
 *    with `forceDualCustody: true` AND strict `verifier #2 !== verifier #1`)
 *  - Stamps `verified: true`, `status: 'verified'`, `nvr_bookmark_url` (`T - 90s` to `T + 30s`),
 *    `dual_verified_by`, `dual_verified_at`, `tv_celebration_until` (`now + 90s`), and split
 *    IRS Form W-2G draft records (`w2g_drafts`) for every recipient share (`share > $5,000`)
 *  - Records staff audit (`recordStaffAction`) and fires `fireServerVenuePulse(venueId, ['high_hands', 'promotions', 'tv'])`
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessRole } from '../../../../src/lib/commander/roleGuard';
import { rolesFor } from '../../../../src/lib/commander/promotionRoles';
import {
  isSameStaffIdentity,
  resolveApprovingStaff,
  refuseWithoutDualCustody,
} from '../../../../src/lib/commander/dualCustody';
import { recordStaffAction } from '../../../../src/lib/commander/staffAudit';
import { fireServerVenuePulse } from '../../../../src/lib/commander/venueRealtimePulse';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { dispatchPartnerWebhook } from '../../../../src/lib/commander/partnerWebhookDispatch';
import { UUID_RE, isValidRouteUuid } from '../../../../src/lib/commander/uuidGuard';

export { UUID_RE };

export const JACKPOT_W2G_SHARE_THRESHOLD_USD = 5000;
export const JACKPOT_NVR_PRE_ROLL_MS = 90 * 1000;
export const JACKPOT_NVR_POST_ROLL_MS = 30 * 1000;
export const JACKPOT_TV_CELEBRATION_DURATION_MS = 90 * 1000;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('high-hands/[id]/verify-jackpot');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * @param {Record<string, any>} [opts]
 */
export function buildJackpotNvrBookmarkUrl({
  venueId,
  tableNumber = null,
  highHandId,
  eventTimestampMs = Date.now(),
  nvrBaseUrl = '',
} = {}) {
  const anchorMs = Number.isFinite(Number(eventTimestampMs)) ? Number(eventTimestampMs) : Date.now();
  const fromIso = new Date(anchorMs - JACKPOT_NVR_PRE_ROLL_MS).toISOString();
  const toIso = new Date(anchorMs + JACKPOT_NVR_POST_ROLL_MS).toISOString();
  const cameraSegment = tableNumber != null && String(tableNumber).trim() !== ''
    ? `table-${encodeURIComponent(String(tableNumber).trim())}`
    : 'room-floor';
  const cleanBase = String(nvrBaseUrl || '').trim().replace(/\/+$/, '');
  const prefix = cleanBase && /^https?:\/\//i.test(cleanBase)
    ? cleanBase
    : `nvr://venue-${encodeURIComponent(String(venueId))}`;

  return `${prefix}/cameras/${cameraSegment}/bookmark?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&ref=${encodeURIComponent(String(highHandId || 'jackpot'))}`;
}

/**
 * @param {any[]} [recipients]
 * @param {Record<string, any>} [opts]
 */
export function buildSplitW2gDrafts(recipients = [], {
  fallbackPlayerName = 'Winner',
  fallbackPlayerId = null,
  totalPrizeUsd = 0,
  thresholdUsd = JACKPOT_W2G_SHARE_THRESHOLD_USD,
} = {}) {
  const list = Array.isArray(recipients) && recipients.length > 0
    ? recipients
    : [
        {
          recipient_role: 'winner',
          player_name: fallbackPlayerName || 'Winner',
          player_id: fallbackPlayerId || null,
          gross_share_usd: Math.max(0, Number(totalPrizeUsd) || 0),
        },
      ];

  return list.map((r, index) => {
    const share = Math.round(((Math.max(0, Number(r?.gross_share_usd ?? r?.amount ?? 0) || 0)) + Number.EPSILON) * 100) / 100;
    return {
      recipient_role: String(r?.recipient_role || (index === 0 ? 'bad_beat_loser' : 'winner')).trim(),
      player_name: String(r?.player_name || `Recipient ${index + 1}`).trim().slice(0, 120),
      player_id: r?.player_id ? String(r.player_id) : null,
      gross_share_usd: share,
      w2g_required: share > thresholdUsd,
    };
  });
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const terminalStaff = await guardStaff(req, res);
    if (!terminalStaff) return;
    if (denyUnlessRole(res, terminalStaff, rolesFor('highhand.edit'), 'Jackpot And High-Hand Verification')) {
      return;
    }

    const highHandId = typeof req.query?.id === 'string' ? req.query.id.trim() : '';
    if (!highHandId || !isValidRouteUuid(highHandId, { allowLegacyTestStub: true })) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid High Hand UUID Is Required' },
      });
    }

    const resolvedActor = await resolveApprovingStaff(req, terminalStaff);
    if (resolvedActor.error) {
      return res.status(resolvedActor.error.status).json({
        success: false,
        error: { code: 'STAFF_OVERRIDE_INVALID', message: resolvedActor.error.message },
      });
    }
    const primaryVerifier = terminalStaff;

    const sb = getSupabase();
    const { data: existing, error: fetchErr } = await sb
      .from('commander_high_hands')
      .select('*')
      .eq('id', highHandId)
      .maybeSingle();

    if (fetchErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load High Hand Record' },
      });
    }
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'High Hand Or Jackpot Record Not Found' },
      });
    }
    if (denyCrossVenue(res, terminalStaff, existing, 'High Hand Jackpot Verification')) return;

    if (String(existing.status || '').toLowerCase() === 'rejected') {
      return res.status(409).json({
        success: false,
        error: { code: 'VOIDED_HIGH_HAND', message: 'A Voided High Hand Cannot Be Verified' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const prizeAmount = body.prize_amount !== undefined && body.prize_amount !== null
      ? Number(body.prize_amount)
      : Number(existing.prize_amount || 0);
    if (!Number.isFinite(prizeAmount) || prizeAmount < 0 || prizeAmount > 10000000) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Non-Negative Prize Amount Required' },
      });
    }

    const approvalOut = {};
    const dualRefused = await refuseWithoutDualCustody(sb, res, {
      venueId: existing.venue_id,
      amount: prizeAmount,
      actorStaff: primaryVerifier,
      terminalStaff,
      req,
      what: 'Jackpot And High-Hand Dual Verification',
      processedBy: existing.verified_by || primaryVerifier?.id || null,
      forceDualCustody: true,
      approvalOut,
    });
    if (dualRefused) return;

    const firstVerifierId = existing.verified_by || primaryVerifier?.id || null;
    const secondVerifierId = approvalOut.approver_id || (resolvedActor.overrideUsed ? resolvedActor.staff?.id : null);

    if (
      !approvalOut.solo_owner_self_approval
      && (
        !secondVerifierId
        || (firstVerifierId && String(secondVerifierId).toLowerCase() === String(firstVerifierId).toLowerCase())
        || (resolvedActor.overrideUsed && isSameStaffIdentity(resolvedActor.staff, primaryVerifier))
      )
    ) {
      return res.status(403).json({
        success: false,
        code: 'DISTINCT_SECOND_VERIFIER_REQUIRED',
        error: 'A Second Distinct Supervisor Or Manager Must Co-Verify Jackpot And High-Hand Awards',
      });
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const eventTimeMs = body.hand_timestamp
      ? (Date.parse(String(body.hand_timestamp)) || nowMs)
      : (Date.parse(String(existing.created_at || '')) || nowMs);

    const nvrBookmarkUrl = buildJackpotNvrBookmarkUrl({
      venueId: existing.venue_id,
      tableNumber: body.table_number ?? existing.table_number ?? null,
      highHandId: existing.id,
      eventTimestampMs: eventTimeMs,
      nvrBaseUrl: body.nvr_base_url || '',
    });

    const celebrationSeconds = Math.max(
      15,
      Math.min(300, Number(body.celebration_seconds) || (JACKPOT_TV_CELEBRATION_DURATION_MS / 1000))
    );
    const tvCelebrationUntil = new Date(nowMs + (celebrationSeconds * 1000)).toISOString();

    const w2gDrafts = buildSplitW2gDrafts(body.recipients, {
      fallbackPlayerName: existing.player_name || 'Winner',
      fallbackPlayerId: existing.player_id || null,
      totalPrizeUsd: prizeAmount,
    });

    if (Array.isArray(body.recipients) && body.recipients.length > 0 && prizeAmount > 0) {
      const sharesSumCents = w2gDrafts.reduce((sum, d) => sum + Math.round(d.gross_share_usd * 100), 0);
      const totalCents = Math.round(prizeAmount * 100);
      if (sharesSumCents !== totalCents) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'SPLIT_SUM_MISMATCH',
            message: `Recipient Split Total ($${(sharesSumCents / 100).toFixed(2)}) Must Match Prize Amount ($${(totalCents / 100).toFixed(2)})`,
          },
        });
      }
    }

    const updates = {
      verified: true,
      status: 'verified',
      verified_by: firstVerifierId,
      verified_at: existing.verified_at || nowIso,
      dual_verified_by: secondVerifierId || firstVerifierId,
      dual_verified_at: nowIso,
      nvr_bookmark_url: nvrBookmarkUrl,
      tv_celebration_until: tvCelebrationUntil,
      w2g_drafts: w2gDrafts,
      ...(body.prize_amount !== undefined ? { prize_amount: prizeAmount } : {}),
    };

    const { data: updated, error: updErr } = await sb
      .from('commander_high_hands')
      .update(updates)
      .eq('id', existing.id)
      .eq('venue_id', existing.venue_id)
      .select('*')
      .maybeSingle();

    if (updErr || !updated) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Persist Dual Jackpot Verification' },
      });
    }

    await recordStaffAction({
      staff: primaryVerifier,
      req,
      category: 'promotion',
      action: 'verify_jackpot_dual_custody',
      targetType: 'commander_high_hands',
      targetId: existing.id,
      targetName: existing.player_name || 'Jackpot Winner',
      tableNumber: existing.table_number ?? null,
      metadata: {
        verifier_id: secondVerifierId || null,
        verifier_name: approvalOut.approver_name || null,
      },
      message: 'Dual-Verified High Hand / Jackpot Award',
      detail: `Prize $${prizeAmount.toFixed(2)}, ${w2gDrafts.filter((d) => d.w2g_required).length} W-2G Draft(s) Staged`,
    });

    fireServerVenuePulse(existing.venue_id, ['high_hands', 'promotions', 'tv']);

    await dispatchPartnerWebhook(sb, {
      venueId: existing.venue_id,
      eventType: 'jackpot.verified',
      payload: {
        high_hand_id: existing.id,
        player_name: existing.player_name || null,
        table_number: existing.table_number ?? null,
        prize_amount: prizeAmount,
        verified_at: nowIso,
        w2g_count: w2gDrafts.filter((d) => d.w2g_required).length,
      },
    });

    return res.status(200).json({
      success: true,
      data: {
        high_hand: updated,
        dual_custody: {
          first_verifier_id: firstVerifierId,
          second_verifier_id: secondVerifierId || firstVerifierId,
          second_verifier_name: approvalOut.approver_name || null,
          solo_owner_self_approval: Boolean(approvalOut.solo_owner_self_approval),
          verified_at: nowIso,
        },
        nvr_bookmark_url: nvrBookmarkUrl,
        tv_celebration_until: tvCelebrationUntil,
        w2g_drafts: w2gDrafts,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.error('[verify-jackpot] unexpected error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
