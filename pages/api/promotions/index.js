/**
 * Promotions API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET /api/commander/promotions - List promotions (or ?resource=jackpots for progressive BBJ)
 * POST /api/commander/promotions - Create promotion (or resource='jackpot' for BBJ management)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import * as commanderAuth from '../../../src/lib/commander/auth';
import { guardStaffOrTvRead } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, venueTimeZone } from '../../../src/lib/commander/businessDate';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { normalizePromotionFields } from '../../../src/lib/commander/promotionFields';
import { recordPromoPayout } from '../../../src/lib/commander/cageTags';
import { splitPayoutKey } from '../../../src/lib/commander/splitPayoutKey';
import { refusePromoPayoutIfIdExpired } from '../../../src/lib/commander/promoPayoutIdStop';
import { refuseIfDayClosed } from '../../../src/lib/commander/closedDayGuard';
import { resolveApprovingStaff } from '../../../src/lib/commander/dualCustody';
import { recomputePromotionTotals } from '../../../src/lib/commander/promotionTotals';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { annotateRunningNow, onlyRunningWindowed } from '../../../src/lib/commander/promotionSchedule';
import { canDo, reasonFor } from '../../../src/lib/commander/promotionRoles';
import { announceBigWin, BIG_WIN_SETTING_PATH } from '../../../src/lib/commander/bigWinTakeover';
import { setDeskKey } from '../../../src/lib/commander/deskCustomizationWrite';
import { recordProgressiveEntry, combineWarnings, cageKeyNote } from '../../../src/lib/commander/progressiveJackpotLedger';
import { toCents, fromCents } from '../../../src/lib/commander/dedicatedLedgerAdapter';
import { publishVenueSocialEvent } from '../../../src/lib/commander/socialAutoPost';
import { evaluatePromoPayout1099Gate } from '../../../src/lib/commander/promo1099MiscAggregator';
import {
  DUAL_CUSTODY_THRESHOLD_PATH,
  BIG_WIN_PLAYER_ALERTS_PATH,
  BACKUP_JACKPOT_MAP_PATH,
  readPromoComplianceSettings,
  beginPromoIdempotency,
  refuseIneligiblePromoPlayer,
  enforcePromoDualCustody,
  refuseLoweringPromoDualCustodyThreshold,
  validateFeltPhotoProof,
  draftPromoW2gTaxEvent,
  enqueuePromoPayoutSlip,
  sendWinnerDigitalReceipt,
  sendOptedInBigWinRoomAlerts,
  executeProgressiveBackupAutoSeed,
} from '../../../src/lib/commander/promotionCompliance';

const { guardStaff } = commanderAuth;
import { createSignedReceiptVerification } from '../../../src/lib/commander/receiptVerification';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/index');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - works for PIN staff and venue owners
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const _g = req.method === 'GET'
      ? await guardStaffOrTvRead(req, res, getSupabase)
      : await guardStaff(req, res);
    if (!_g) return;

    if (req.method === 'GET') {
      if (req.query.resource === 'settings') {
        if (_g.isTvDevice) {
          return res.status(403).json({ success: false, error: 'Staff Authentication Required' });
        }
        return readPromotionSettings(req, res, _g);
      }
      if (req.query.resource === 'jackpots') {
        return listJackpots(req, res, _g);
      }
      return listPromotions(req, res, _g);
    }

    if (req.method === 'POST') {
      if (req.body && req.body.resource === 'settings') {
        return savePromotionSettings(req, res, _g);
      }
      if (req.body && req.body.resource === 'jackpot') {
        return handleJackpotMutation(req, res, _g);
      }
      return createPromotion(req, res, _g);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

/**
 * Room settings for Promotions, kept in commander_venue_settings
 * .desk_customization.promotions (existing JSON, no new column).
 *   tv_big_wins: show Bad Beat Jackpot payouts and high-hand period winners
 *                on the room TVs (default on).
 */
async function readPromotionSettings(req, res, staff) {
  const venueId = req.query.venue_id || (staff && staff !== true ? staff.venue_id : null);
  if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Required' });
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Promotion Settings')) return undefined;
  const { data: settingsRow, error } = await getSupabase()
    .from('commander_venue_settings')
    .select('desk_customization, nvr_camera_map')
    .eq('venue_id', venueId)
    .maybeSingle();
  if (error && !['42P01', 'PGRST205'].includes(String(error.code || ''))) {
    console.warn('[promotions] settings read failed:', error.message || error);
    return res.status(500).json({ success: false, error: 'Could Not Read Promotion Settings' });
  }
  const settings = {
    ...readPromoComplianceSettings(settingsRow?.desk_customization),
    nvr_camera_map: settingsRow?.nvr_camera_map || null,
  };
  return res.status(200).json({ success: true, data: settings });
}

async function savePromotionSettings(req, res, terminalStaff) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const resolved = await resolveApprovingStaff(req, terminalStaff);
  if (resolved.error) {
    return res.status(resolved.error.status).json({ success: false, error: resolved.error.message });
  }
  const staff = resolved.staff;
  const venueId = body.venue_id || (staff && staff !== true ? staff.venue_id : null);
  if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Required' });
  if (denyCrossVenue(res, terminalStaff, { venue_id: venueId }, 'Promotion Settings')) return undefined;
  if (!canDo(staff, 'promotion.settings')) {
    return res.status(403).json({ success: false, code: 'FORBIDDEN', error: reasonFor('promotion.settings') });
  }

  const hasTvBigWins = body.tv_big_wins !== undefined;
  const hasDualThreshold = body.dual_custody_promo_threshold !== undefined;
  const hasBigWinAlerts = body.big_win_player_alerts_enabled !== undefined;
  const hasBackupMap = body.backup_jackpot_map !== undefined;

  if (!hasTvBigWins && !hasDualThreshold && !hasBigWinAlerts && !hasBackupMap) {
    return res.status(400).json({ success: false, error: 'TV Big Wins Must Be On Or Off' });
  }

  const patches = [];
  if (hasTvBigWins) {
    if (typeof body.tv_big_wins !== 'boolean') {
      return res.status(400).json({ success: false, error: 'TV Big Wins Must Be On Or Off' });
    }
    patches.push({ path: BIG_WIN_SETTING_PATH, value: body.tv_big_wins });
  }
  if (hasDualThreshold) {
    const t = Number(body.dual_custody_promo_threshold);
    if (!Number.isFinite(t) || t < 0 || t > 1000000) {
      return res.status(400).json({ success: false, error: 'Dual Custody Threshold Must Be Between $0 And $1,000,000' });
    }
    const roundedThreshold = Math.round(t * 100) / 100;
    if (await refuseLoweringPromoDualCustodyThreshold(getSupabase(), req, res, {
      venueId,
      actorStaff: staff,
      terminalStaff,
      nextThreshold: roundedThreshold,
    })) {
      return undefined;
    }
    patches.push({ path: DUAL_CUSTODY_THRESHOLD_PATH, value: roundedThreshold });
  }
  if (hasBigWinAlerts) {
    if (typeof body.big_win_player_alerts_enabled !== 'boolean') {
      return res.status(400).json({ success: false, error: 'Big-Win Player Alerts Must Be On Or Off' });
    }
    patches.push({ path: BIG_WIN_PLAYER_ALERTS_PATH, value: body.big_win_player_alerts_enabled });
  }
  if (hasBackupMap) {
    if (!body.backup_jackpot_map || typeof body.backup_jackpot_map !== 'object' || Array.isArray(body.backup_jackpot_map)) {
      return res.status(400).json({ success: false, error: 'Backup Jackpot Map Must Be An Object' });
    }
    const cleanMap = {};
    for (const [mainId, backupId] of Object.entries(body.backup_jackpot_map)) {
      const k = String(mainId || '').trim();
      const v = String(backupId || '').trim();
      if (k && v && k !== v) cleanMap[k] = v;
    }
    patches.push({ path: BACKUP_JACKPOT_MAP_PATH, value: cleanMap });
  }

  const updatedBy = staff && staff !== true ? staff.id || null : null;
  for (const patch of patches) {
    const { error } = await setDeskKey(getSupabase(), {
      venueId,
      path: patch.path,
      value: patch.value,
      updatedBy,
    });
    if (error) {
      console.warn('[promotions] settings save failed:', error.message || error);
      return res.status(500).json({ success: false, error: 'Could Not Save The Setting' });
    }
  }

  const { data: freshRow, error: freshErr } = await getSupabase()
    .from('commander_venue_settings')
    .select('desk_customization')
    .eq('venue_id', venueId)
    .maybeSingle();
  if (freshErr && !['42P01', 'PGRST205'].includes(String(freshErr.code || ''))) {
    console.warn('[promotions] settings refresh warning:', freshErr.message || freshErr);
  }
  const savedSettings = readPromoComplianceSettings(freshRow?.desk_customization);
  const message = patches.length === 1 && hasTvBigWins
    ? (body.tv_big_wins ? 'Big Wins Will Show On The TVs' : 'Big Wins Will Not Show On The TVs')
    : 'Promotion Settings Saved';
  return res.status(200).json({
    success: true,
    data: savedSettings,
    message,
  });
}

async function listJackpots(req, res, staff) {
  try {
    const { venue_id } = req.query;
    const resolvedVenueId = venue_id || (staff && staff !== true ? staff.venue_id : null);

    if (!resolvedVenueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Jackpots')) return;

    const { data, error } = await getSupabase()
      .from('commander_progressive_jackpots')
      .select('*')
      .eq('venue_id', resolvedVenueId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205') {
        return res.status(200).json({
          success: true,
          jackpots: [],
          data: { jackpots: [] },
        });
      }
      throw error;
    }

    // A closed pool stays in the table for the audit trail but is not a live
    // pool: the staff page and the room TVs (which read this list) must not
    // offer it for drops, payouts or display. ?include_closed=1 returns all.
    const includeClosed = String(req.query.include_closed || '') === '1';
    const jackpots = (data || []).filter((j) => includeClosed || isLiveJackpot(j));
    return res.status(200).json({
      success: true,
      jackpots,
      data: { jackpots },
    });
  } catch (error) {
    console.warn('List jackpots error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

const JACKPOT_STATUSES = ['active', 'closed'];

// Rows written before the status column was populated have a null status and
// are live pools.
export function isLiveJackpot(jackpot) {
  return Boolean(jackpot) && String(jackpot.status || 'active').trim().toLowerCase() === 'active';
}

function money(n) {
  return `$${(Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

// The ledger row's outcome, on every money response (progressiveJackpotLedger.js).
function ledgerFields(results) {
  const list = (results || []).filter(Boolean);
  const warning = combineWarnings(list);
  return { ledger_recorded: list.every((r) => r.recorded), ledger_warning: warning };
}

async function handleJackpotMutation(req, res, staff) {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { action, venue_id, jackpot_id } = body;
    const resolvedVenueId = venue_id || (staff && staff !== true ? staff.venue_id : null);

    if (!resolvedVenueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Jackpot')) return;

    if (!canDo(staff, 'jackpot.manage')) {
      return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required' });
    }

    if (action === 'create_jackpot') {
      const name = String(body.name || 'Bad Beat Jackpot').trim();
      const seedAmount = Math.max(0, Number(body.seed_amount || 0));
      const currentAmount = Math.max(0, Number(body.current_amount ?? seedAmount));
      if (!name || name.length > 80) {
        return res.status(400).json({ success: false, error: 'Jackpot Name Is Required (80 Characters Or Fewer)' });
      }
      // Two live pools with one name are indistinguishable on the staff page
      // and on the TVs, and a drop or payout can land on the wrong one.
      const { data: sameVenue, error: dupErr } = await getSupabase()
        .from('commander_progressive_jackpots')
        .select('id, name, status')
        .eq('venue_id', resolvedVenueId)
        .limit(200);
      if (dupErr) throw dupErr;
      const wanted = name.toLowerCase();
      const clash = (sameVenue || []).find((j) => isLiveJackpot(j) && String(j.name || '').trim().toLowerCase() === wanted);
      if (clash) {
        return res.status(409).json({
          success: false,
          code: 'JACKPOT_NAME_IN_USE',
          error: 'A Live Jackpot Pool With This Name Already Exists',
        });
      }
      const { data: jackpot, error } = await getSupabase()
        .from('commander_progressive_jackpots')
        .insert({
          venue_id: resolvedVenueId,
          name,
          current_amount: currentAmount,
          seed_amount: seedAmount,
          status: 'active',
        })
        .select('*')
        .maybeSingle();
      if (error) throw error;
      const ledger = jackpot && currentAmount > 0
        ? ledgerFields([await recordProgressiveEntry(getSupabase(), {
          jackpot, entryType: 'seed', amount: currentAmount, balanceAfter: jackpot.current_amount ?? currentAmount,
          notes: `Pool Created With ${money(currentAmount)}`, staff,
        })])
        : { ledger_recorded: true, ledger_warning: null };
      return res.status(201).json({
        success: true,
        jackpot,
        ...ledger,
        data: { jackpot, ...ledger },
        message: 'Progressive Jackpot Created',
      });
    }

    if (!jackpot_id) {
      return res.status(400).json({ success: false, error: 'Jackpot ID Required' });
    }

    const { data: existing, error: fetchErr } = await getSupabase()
      .from('commander_progressive_jackpots')
      .select('*')
      .eq('id', jackpot_id)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Jackpot Not Found' });
    }
    if (denyCrossVenue(res, staff, existing, 'Jackpot')) return;

    // A closed pool takes no money and pays none. The page hides closed
    // pools, but a tab opened before the pool was closed still shows its
    // card, and its drop and payout buttons reached the pool.
    if ((action === 'add_drop' || action === 'payout_jackpot') && !isLiveJackpot(existing)) {
      return res.status(409).json({
        success: false,
        code: 'JACKPOT_CLOSED',
        error: 'This Jackpot Pool Is Closed. Refresh The Page.',
      });
    }

    if (action === 'add_drop') {
      const dropAmount = Number(body.drop_amount);
      if (!Number.isFinite(dropAmount) || dropAmount <= 0 || dropAmount > 100000) {
        return res.status(400).json({ success: false, error: 'Valid Drop Amount Required' });
      }
      // 2026-12-11: the page sends the amount it showed (expected_amount).
      // The drop is added only onto that amount, once: a double-tapped or
      // resent drop finds the pool already moved and is refused, so it adds
      // no money and writes no ledger row. A caller that does not send it
      // keeps the retry loop below (concurrent drops are never lost).
      const expectedRaw = body.expected_amount;
      const hasExpected = expectedRaw !== undefined && expectedRaw !== null && expectedRaw !== '';
      const expectedAmount = Number(expectedRaw);
      if (hasExpected && !Number.isFinite(expectedAmount)) {
        return res.status(400).json({ success: false, error: 'Valid Expected Amount Required' });
      }
      let updated = null;
      let baseAmount = hasExpected ? expectedAmount : Number(existing.current_amount || 0);
      for (let attempt = 0; attempt < (hasExpected ? 1 : 3); attempt++) {
        const nextAmount = baseAmount + dropAmount;
        const { data: casRow, error: casErr } = await getSupabase()
          .from('commander_progressive_jackpots')
          .update({ current_amount: nextAmount })
          .eq('id', jackpot_id)
          .eq('venue_id', existing.venue_id)
          .eq('current_amount', baseAmount)
          .select('*')
          .maybeSingle();
        if (casErr) throw casErr;
        if (casRow) {
          updated = casRow;
          break;
        }
        if (hasExpected) break;
        const { data: latest, error: reloadErr } = await getSupabase()
          .from('commander_progressive_jackpots')
          .select('current_amount')
          .eq('id', jackpot_id)
          .maybeSingle();
        if (reloadErr) throw reloadErr;
        if (!latest) break;
        baseAmount = Number(latest.current_amount || 0);
      }
      if (!updated && hasExpected) {
        const { data: latest, error: latestErr } = await getSupabase()
          .from('commander_progressive_jackpots')
          .select('*')
          .eq('id', jackpot_id)
          .maybeSingle();
        // The refusal stands either way; the pool is only a convenience.
        if (latestErr) console.warn('[promotions] refused drop: pool reload failed:', latestErr.message || latestErr);
        return res.status(409).json({
          success: false,
          code: 'JACKPOT_AMOUNT_CHANGED',
          error: 'The Pool Changed Since This Page Loaded. Nothing Was Added. Check The Amount And Try Again.',
          jackpot: latest || null,
        });
      }
      if (!updated) {
        return res.status(409).json({ success: false, error: 'Jackpot Changed Concurrently - Please Retry' });
      }
      const ledger = ledgerFields([await recordProgressiveEntry(getSupabase(), {
        jackpot: updated,
        entryType: 'drop',
        amount: dropAmount,
        balanceAfter: updated.current_amount,
        notes: body.note ? String(body.note) : '',
        staff,
      })]);
      return res.status(200).json({
        success: true,
        jackpot: updated,
        ...ledger,
        data: { jackpot: updated, ...ledger },
        message: `Added $${dropAmount.toLocaleString()} Drop To Jackpot`,
      });
    }

    if (action === 'update_jackpot') {
      const updates = {};
      if (body.name !== undefined) updates.name = String(body.name).trim();
      if (body.current_amount !== undefined) updates.current_amount = Math.max(0, Number(body.current_amount) || 0);
      if (body.seed_amount !== undefined) updates.seed_amount = Math.max(0, Number(body.seed_amount) || 0);
      if (body.status !== undefined) {
        const nextStatus = String(body.status).trim().toLowerCase();
        if (!JACKPOT_STATUSES.includes(nextStatus)) {
          return res.status(400).json({ success: false, error: 'Jackpot Status Must Be Active Or Closed' });
        }
        updates.status = nextStatus;
      }
      if (Object.keys(updates).length === 0) {
        return res.status(400).json({ success: false, error: 'No Updates Provided' });
      }
      const oldCents = toCents(existing.current_amount || 0);
      const amountChanged = updates.current_amount !== undefined && toCents(updates.current_amount) !== oldCents;
      const wasLive = isLiveJackpot(existing);
      const statusChanged = updates.status !== undefined && (updates.status === 'active') !== wasLive;
      let query = getSupabase()
        .from('commander_progressive_jackpots')
        .update(updates)
        .eq('id', jackpot_id)
        .eq('venue_id', existing.venue_id);
      // 2026-12-11: an amount edit or a close is written only onto the pool
      // that was read, so its ledger row says what really changed and a
      // repeated close writes one close row, not two.
      if (amountChanged) {
        query = existing.current_amount === null || existing.current_amount === undefined
          ? query.is('current_amount', null)
          : query.eq('current_amount', existing.current_amount);
      }
      if (statusChanged) {
        query = existing.status === null || existing.status === undefined
          ? query.is('status', null)
          : query.eq('status', existing.status);
      }
      const { data: updated, error } = await query.select('*').maybeSingle();
      if (error) throw error;
      if (!updated) {
        return res.status(409).json({ success: false, code: 'JACKPOT_CHANGED', error: 'The Pool Changed Since This Page Loaded. Refresh And Try Again.' });
      }
      const results = [];
      if (amountChanged) {
        const delta = fromCents(toCents(updated.current_amount || 0) - oldCents);
        results.push(await recordProgressiveEntry(getSupabase(), {
          jackpot: updated,
          entryType: 'adjust',
          amount: delta,
          balanceAfter: updated.current_amount,
          notes: `Amount Edited From ${money(existing.current_amount)} To ${money(updated.current_amount)}`,
          staff,
        }));
      }
      if (statusChanged) {
        const closing = updates.status === 'closed';
        results.push(await recordProgressiveEntry(getSupabase(), {
          jackpot: updated,
          entryType: closing ? 'close' : 'reopen',
          amount: 0,
          balanceAfter: updated.current_amount || 0,
          notes: closing
            ? `Pool Closed With ${money(updated.current_amount)} Left In It`
            : `Pool Reopened With ${money(updated.current_amount)}`,
          staff,
        }));
      }
      const ledger = results.length ? ledgerFields(results) : { ledger_recorded: true, ledger_warning: null };
      return res.status(200).json({
        success: true,
        jackpot: updated,
        ...ledger,
        data: { jackpot: updated, ...ledger },
        message: 'Jackpot Updated',
      });
    }

    if (action === 'payout_jackpot') {
      const resolvedPayoutActor = await resolveApprovingStaff(req, staff);
      if (resolvedPayoutActor.error) {
        return res.status(resolvedPayoutActor.error.status).json({ success: false, error: resolvedPayoutActor.error.message });
      }
      const actorStaff = resolvedPayoutActor.staff;
      if (!canDo(actorStaff, 'jackpot.payout')) {
        return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required' });
      }
      if ('guardCageSecondFactor' in commanderAuth
          && typeof commanderAuth.guardCageSecondFactor === 'function'
          && !(await commanderAuth.guardCageSecondFactor(req, res, actorStaff))) {
        return;
      }
      if (await refuseIfDayClosed(getSupabase(), res, existing.venue_id)) {
        return;
      }
      const totalPayout = Number(body.payout_amount ?? existing.current_amount ?? 0);
      const idem = await beginPromoIdempotency(getSupabase(), req, res, {
        venueId: existing.venue_id,
        operation: 'promo.jackpot.payout',
        intent: {
          jackpot_id: String(jackpot_id),
          payout_amount: Number.isFinite(totalPayout) ? totalPayout : null,
          promotion_id: body.promotion_id || null,
        },
      });
      if (idem.handled) return;

      try {
        if (!Number.isFinite(totalPayout) || totalPayout <= 0) {
          await idem.fail();
          return res.status(400).json({ success: false, error: 'Positive Payout Amount Required' });
        }
        // 2026-12-10 route audit (CMD-B). The payout was whatever the request
        // named: a 2,000 pool could be paid out as 200,000, which wrote a
        // 200,000 cage payout row and a paid award. A jackpot pays what is in
        // its pool and no more.
        const poolAmount = Number(existing.current_amount || 0);
        if (totalPayout > poolAmount) {
          await idem.fail();
          return res.status(400).json({
            success: false,
            error: `Payout Cannot Exceed The Jackpot Pool ($${poolAmount.toLocaleString()})`,
          });
        }
        const loserPct = Number(body.loser_pct ?? 50);
        const winnerPct = Number(body.winner_pct ?? 25);
        const tablePct = Number(body.table_pct ?? 25);
        if (!Number.isFinite(loserPct) || !Number.isFinite(winnerPct) || !Number.isFinite(tablePct)
            || loserPct < 0 || winnerPct < 0 || tablePct < 0
            || Math.round(loserPct + winnerPct + tablePct) !== 100) {
          await idem.fail();
          return res.status(400).json({ success: false, error: 'Payout Split Percentages Must Total 100%' });
        }
        const tableSeats = Math.max(1, parseInt(body.table_seats, 10) || 6);
        const resetAmount = Math.max(0, Number(body.reset_amount ?? existing.seed_amount ?? 0));

        const photoCheck = validateFeltPhotoProof(body.photo_data_url ?? body.proof_photo_url);
        if (!photoCheck.ok) {
          await idem.fail();
          return res.status(400).json({ success: false, code: 'INVALID_PROOF_PHOTO', error: photoCheck.error });
        }

        // Self-Exclusion & Banned-Player Gate for named loser/winner IDs
        const idsToCheck = [
          { memberId: body.loser_member_id || body.member_id || null, playerId: body.loser_id || body.player_id || null },
          { memberId: body.winner_member_id || null, playerId: body.winner_id || null },
        ].filter((pair) => pair.memberId || pair.playerId);
        let primaryWinnerUserId = null;
        for (const pair of idsToCheck) {
          const eligibility = await refuseIneligiblePromoPlayer(getSupabase(), res, {
            venueId: existing.venue_id,
            memberId: pair.memberId,
            playerId: pair.playerId,
          });
          if (eligibility.refused) {
            await idem.fail();
            return;
          }
          if (!primaryWinnerUserId && eligibility.verdict?.resolved_user_id) {
            primaryWinnerUserId = eligibility.verdict.resolved_user_id;
          }
        }

        const loserShare = Math.round((totalPayout * loserPct) / 100);
        const winnerShare = Math.round((totalPayout * winnerPct) / 100);
        const tableShareTotal = Math.max(0, totalPayout - loserShare - winnerShare);
        const perSeatShare = Math.floor(tableShareTotal / tableSeats);

        // Expired-ID stop on each named share paid in cash (promoPayoutIdStop.js),
        // before dual custody and any write. The payout's cage key carries the
        // time it is paid, so no row for it exists yet: a repeat of this request
        // is answered by idem before this point.
        const idStop = await refusePromoPayoutIfIdExpired(getSupabase(), req, res, {
          venueId: existing.venue_id, actorStaff: staff, route: 'bad_beat_jackpot_payout',
          winners: [
            { memberId: body.loser_member_id || body.member_id || null, playerId: body.loser_id || body.player_id || null, amount: loserShare },
            { memberId: body.winner_member_id || null, playerId: body.winner_id || null, amount: winnerShare },
          ],
          recordedKey: null,
        });
        if (!idStop.ok) {
          await idem.fail();
          return;
        }

        // Dual-Custody Second-Staff PIN Check when payout meets/exceeds venue threshold
        const dualCustody = await enforcePromoDualCustody(getSupabase(), req, res, {
          venueId: existing.venue_id,
          amount: totalPayout,
          actorStaff: staff,
          what: 'Bad Beat Jackpot Payout',
        });
        if (!dualCustody.ok) {
          await idem.fail();
          return;
        }

        // IRS Form 1099-MISC pre-payout W-9 gate for each named share below the single-event $2,000 W-2G threshold
        const bbjNamedShares = [
          {
            role: 'loser',
            amount: loserShare,
            memberId: body.loser_member_id || body.member_id || null,
            playerId: body.loser_id || body.player_id || null,
            playerName: String(body.loser_name || 'Bad Beat Loser').trim(),
            specificTin: body.loser_w9_tin || null,
          },
          {
            role: 'winner',
            amount: winnerShare,
            memberId: body.winner_member_id || null,
            playerId: body.winner_id || null,
            playerName: String(body.winner_name || 'Bad Beat Winner').trim(),
            specificTin: body.winner_w9_tin || null,
          },
        ].filter((s) => s.amount > 0 && (s.memberId || s.playerId) && (s.amount < 2000 || body.enforce_1099_misc_gate === true));

        let bbjW9OverrideDigest = null;
        const targetTinMember = body.w9_target_member_id ? String(body.w9_target_member_id).trim().toLowerCase() : '';
        const targetTinPlayer = body.w9_target_player_id ? String(body.w9_target_player_id).trim().toLowerCase() : '';

        for (const share of bbjNamedShares) {
          const matchesTarget = (!targetTinMember && !targetTinPlayer)
            || (targetTinMember && share.memberId && String(share.memberId).trim().toLowerCase() === targetTinMember)
            || (targetTinPlayer && share.playerId && String(share.playerId).trim().toLowerCase() === targetTinPlayer);
          const candidateTin = share.specificTin || (matchesTarget ? (body.w9_tin || body.tin || null) : null);

          const w9Gate = await evaluatePromoPayout1099Gate(getSupabase(), {
            venueId: existing.venue_id,
            memberId: share.memberId,
            playerId: share.playerId,
            playerName: share.playerName,
            proposedAmountUsd: share.amount,
            rawTin: candidateTin,
            overrideReason: body.w9_override_reason || null,
            staffId: actorStaff.id || null,
            staffName: actorStaff.display_name || actorStaff.name || null,
            staffRole: actorStaff.role || null,
            targetId: `${jackpot_id}:${share.role}`,
          });
          if (w9Gate.blocked) {
            await idem.fail();
            return res.status(w9Gate.status).json({
              success: false,
              code: w9Gate.code,
              error: w9Gate.error,
              recipient_role: share.role,
              recipient_name: share.playerName,
              w9_target_member_id: share.memberId,
              w9_target_player_id: share.playerId,
              summary: w9Gate.summary,
            });
          }
          if (w9Gate.override_applied && w9Gate.audit_witness_digest) {
            bbjW9OverrideDigest = w9Gate.audit_witness_digest;
          }
        }

        // Validate linked promotion_id belongs to this venue before updating jackpot
        if (body.promotion_id) {
          const { data: promoRow, error: promoErr } = await getSupabase()
            .from('commander_promotions')
            .select('id, venue_id')
            .eq('id', body.promotion_id)
            .maybeSingle();
          if (promoErr) throw promoErr;
          if (!promoRow) {
            await idem.fail();
            return res.status(404).json({ success: false, error: 'Linked Promotion Not Found' });
          }
          if (denyCrossVenue(res, staff, promoRow, 'Promotion')) {
            await idem.fail();
            return;
          }
        }

        const { data: updated, error } = await getSupabase()
          .from('commander_progressive_jackpots')
          .update({ current_amount: resetAmount })
          .eq('id', jackpot_id)
          .eq('venue_id', existing.venue_id)
          // Only the pool that was just read is paid: two payouts sent together
          // both passed the check above and both wrote a cage payout row. The
          // second now matches no row and is refused (same guard as add_drop).
          .eq('current_amount', existing.current_amount)
          .select('*')
          .maybeSingle();
        if (error) throw error;
        if (!updated) {
          await idem.fail();
          return res.status(409).json({ success: false, error: 'Jackpot Changed Concurrently - Please Retry' });
        }

        const payoutStamp = Date.now();
        const payoutAt = new Date(payoutStamp).toISOString();
        const autoSeedAt = new Date(payoutStamp + 1).toISOString();
        const houseTopUpAt = new Date(payoutStamp + 2).toISOString();
        const nowIso = payoutAt;
        const awardMetadata = {
          jackpot_id: String(jackpot_id),
          ...(photoCheck.url ? { proof_photo_url: photoCheck.url } : {}),
          ...(dualCustody.approver ? { dual_custody: dualCustody.approver } : {}),
          ...(bbjW9OverrideDigest ? { w9_override_audit_sha256: bbjW9OverrideDigest } : {}),
        };

        // Optionally record award under verified venue bad_beat promotion
        let createdAwardId = null;
        if (body.promotion_id) {
          const { data: createdAward, error: awardErr } = await getSupabase()
            .from('commander_promotion_awards')
            .insert({
              promotion_id: body.promotion_id,
              venue_id: resolvedVenueId,
              player_id: body.loser_id || body.player_id || null,
              player_name: String(body.loser_name || 'Bad Beat Table').trim(),
              award_type: 'bad_beat',
              prize_value: totalPayout,
              prize_description: `BBJ Split: Loser $${loserShare.toLocaleString()} (${loserPct}%), Winner $${winnerShare.toLocaleString()} (${winnerPct}%), Table $${tableShareTotal.toLocaleString()} (${tablePct}% / ${tableSeats} Seats)`,
              game_details: photoCheck.url ? { proof_photo_url: photoCheck.url } : null,
              metadata: awardMetadata,
              status: 'paid',
              approved_by: staff.id || null,
              approved_at: nowIso,
              paid_at: nowIso,
              notes: body.notes || `Winner: ${body.winner_name || 'TBD'} | Table ${body.table_number || 'N/A'}`,
            })
            .select('id')
            .maybeSingle();
          if (awardErr) {
            console.warn('[promotions] BBJ award insert warning:', awardErr.message || awardErr);
          } else {
            createdAwardId = createdAward?.id || null;
            await recomputePromotionTotals(getSupabase(), body.promotion_id, 'promotions:bbj', resolvedVenueId);
          }
        }

        // The jackpot is paid out of the cage (QA 2026-12-07: BBJ payouts left
        // no cage row) as one cash row per recipient (2026-12-23): the loser's
        // and the winner's shares tagged to their members, so their Title 31
        // cash out sees them, and the table share. They sum to the payout.
        const cageSourceKey = `bbj:${jackpot_id}:${payoutStamp}`;
        const cageParts = [
          { part: 'loser', amount: loserShare, label: 'Loser Share', playerName: String(body.loser_name || 'Bad Beat Loser').trim(), memberId: body.loser_member_id || body.member_id || null, playerId: body.loser_id || body.player_id || null },
          { part: 'winner', amount: winnerShare, label: 'Winner Share', playerName: String(body.winner_name || 'Bad Beat Winner').trim(), memberId: body.winner_member_id || null, playerId: body.winner_id || null },
          { part: 'table', amount: tableShareTotal, label: `Table Share (${tableSeats} Seats)`, playerName: 'Bad Beat Table Share' },
        ].filter((p) => p.amount > 0);
        const cageResults = [];
        for (const p of cageParts) {
          cageResults.push(await recordPromoPayout(getSupabase(), {
            venueId: existing.venue_id,
            amount: p.amount,
            playerName: p.playerName,
            label: `Bad Beat Jackpot${body.table_number ? ` Table ${body.table_number}` : ''} ${p.label}`,
            sourceKey: splitPayoutKey(cageSourceKey, p.part),
            staffId: staff.id || null,
            tableNumber: body.table_number,
            memberId: p.memberId || null,
            playerId: p.playerId || null,
          }));
        }
        // Every share is in the cage (a part already written is a retry's duplicate).
        const cagePayout = { recorded: cageResults.length > 0 && cageResults.every((r) => r.recorded || r.duplicate) };

        const split = {
          total_payout: totalPayout,
          loser_share: loserShare,
          winner_share: winnerShare,
          table_share_total: tableShareTotal,
          per_seat_share: perSeatShare,
          table_seats: tableSeats,
          reset_amount: resetAmount,
        };

        // One payout row with the split in its notes (one row per payout, not
        // per recipient: the cage row and the award carry the people), then
        // either a Backup Pool Auto-Seed transfer (transfer_out + seed_in) or
        // a plain reset row when the pool was set to anything but what was left.
        const leftAfterPayout = fromCents(toCents(poolAmount) - toCents(totalPayout));
        const ledgerResults = [await recordProgressiveEntry(getSupabase(), {
          jackpot: updated,
          entryType: 'payout',
          amount: totalPayout,
          balanceAfter: leftAfterPayout,
          notes: [
            `Split: Loser ${money(loserShare)} (${loserPct}%), Winner ${money(winnerShare)} (${winnerPct}%), Table ${money(tableShareTotal)} (${tablePct}% / ${tableSeats} Seats)`,
            body.table_number ? `Table ${body.table_number}` : '',
            dualCustody.approver ? `Dual Custody: ${dualCustody.approver.display_name}` : '',
            cageKeyNote(cageSourceKey),
          ].filter(Boolean).join(' | '),
          staff,
          at: payoutAt,
        })];

        let backupSeed = { seeded: false, transfer_amount: 0, backup_pool_id: null };
        const resetDelta = fromCents(toCents(updated.current_amount || 0) - toCents(leftAfterPayout));
        if (resetDelta > 0) {
          backupSeed = await executeProgressiveBackupAutoSeed(getSupabase(), {
            venueId: existing.venue_id,
            mainJackpot: updated,
            seedAmount: resetDelta,
            balanceAfterPayout: leftAfterPayout,
            staff,
            nowIso: autoSeedAt,
          });
          if (backupSeed.seeded) {
            if (!backupSeed.ledger_recorded) {
              ledgerResults.push({ recorded: false, warning: backupSeed.ledger_warning });
            }
            const remainingHouseSeed = fromCents(toCents(resetDelta) - toCents(backupSeed.transfer_amount));
            if (remainingHouseSeed > 0) {
              ledgerResults.push(await recordProgressiveEntry(getSupabase(), {
                jackpot: updated,
                entryType: 'reset',
                amount: remainingHouseSeed,
                balanceAfter: updated.current_amount || 0,
                notes: `House Seed Top-Up To ${money(updated.current_amount)} After Backup Transfer`,
                staff,
                at: houseTopUpAt,
              }));
            }
          } else {
            ledgerResults.push(await recordProgressiveEntry(getSupabase(), {
              jackpot: updated,
              entryType: 'reset',
              amount: resetDelta,
              balanceAfter: updated.current_amount || 0,
              notes: `Reset To ${money(updated.current_amount)} After Payout (${money(leftAfterPayout)} Was Left)`,
              staff,
              at: houseTopUpAt,
            }));
          }
        } else if (resetDelta < 0) {
          ledgerResults.push(await recordProgressiveEntry(getSupabase(), {
            jackpot: updated,
            entryType: 'reset',
            amount: resetDelta,
            balanceAfter: updated.current_amount || 0,
            notes: `Reset To ${money(updated.current_amount)} After Payout (${money(leftAfterPayout)} Was Left)`,
            staff,
            at: houseTopUpAt,
          }));
        }
        const ledger = ledgerFields(ledgerResults);

        // Auto-draft W-2G tax events strictly for positive recipient shares
        const w2gEvents = [];
        let loserDraft = { event: null, reportable: false };
        if (loserShare > 0) {
          loserDraft = await draftPromoW2gTaxEvent(getSupabase(), {
            venueId: existing.venue_id,
            eventType: 'bad_beat_jackpot',
            amount: loserShare,
            playerId: body.loser_id || body.player_id || null,
            memberId: body.loser_member_id || body.member_id || null,
            playerName: String(body.loser_name || 'Bad Beat Loser').trim(),
            sourceKey: `${cageSourceKey}:loser`,
            description: `${existing.name || 'Bad Beat Jackpot'} Loser Share (${loserPct}%)`,
            paidAt: nowIso,
          });
          if (loserDraft.event) w2gEvents.push(loserDraft.event);
        }
        let winnerDraft = { event: null, reportable: false };
        if (winnerShare > 0) {
          winnerDraft = await draftPromoW2gTaxEvent(getSupabase(), {
            venueId: existing.venue_id,
            eventType: 'bad_beat_jackpot',
            amount: winnerShare,
            playerId: body.winner_id || null,
            memberId: body.winner_member_id || null,
            playerName: String(body.winner_name || 'Bad Beat Winner').trim(),
            sourceKey: `${cageSourceKey}:winner`,
            description: `${existing.name || 'Bad Beat Jackpot'} Winner Share (${winnerPct}%)`,
            paidAt: nowIso,
          });
          if (winnerDraft.event) w2gEvents.push(winnerDraft.event);
        }

        const payoutVerification = createdAwardId
          ? createSignedReceiptVerification({
            k: 'award',
            id: createdAwardId,
            v: existing.venue_id,
            amount: totalPayout,
          })
          : null;

        // Queue thermal payout slip, digital winner receipt, and opted-in big-win alerts
        const [printJob, winnerReceipt, roomAlert] = await Promise.all([
          enqueuePromoPayoutSlip(getSupabase(), {
            venueId: existing.venue_id,
            kind: 'bad_beat',
            winnerName: String(body.loser_name || body.winner_name || 'Bad Beat Table').trim(),
            amount: totalPayout,
            promotionName: existing.name || 'Bad Beat Jackpot',
            tableNumber: body.table_number || null,
            handDescription: `Loser ${money(loserShare)} / Winner ${money(winnerShare)} / Table ${money(tableShareTotal)}`,
            paidAt: nowIso,
            paidBy: staff.display_name || staff.name || 'Manager',
            paidById: staff.id || null,
            dualCustodyApprover: dualCustody.approver,
            w2gRequired: Boolean(loserDraft.reportable || winnerDraft.reportable || w2gEvents.length > 0),
            referenceId: cageSourceKey,
            verificationToken: payoutVerification?.token || '',
            verificationUrl: payoutVerification?.url || '',
            verificationQrDataUrl: payoutVerification?.verification_qr_data_url || '',
          }),
          sendWinnerDigitalReceipt(getSupabase(), {
            venueId: existing.venue_id,
            playerId: body.loser_id || body.player_id || null,
            memberId: body.loser_member_id || body.member_id || null,
            winnerName: String(body.loser_name || body.winner_name || 'Bad Beat Winner').trim(),
            kind: 'bad_beat',
            amount: loserShare > 0 ? loserShare : totalPayout,
            promotionName: existing.name || 'Bad Beat Jackpot',
            referenceId: cageSourceKey,
            paidAt: nowIso,
          }),
          sendOptedInBigWinRoomAlerts(getSupabase(), {
            venueId: existing.venue_id,
            winnerUserId: primaryWinnerUserId,
            winnerName: String(body.loser_name || body.winner_name || '').trim(),
            kind: 'bad_beat',
            amount: totalPayout,
            promotionName: existing.name || 'Bad Beat Jackpot',
            referenceId: cageSourceKey,
          }),
        ]);

        // The room's TVs show the hit (bigWinTakeover.js; per room, on by default).
        const tvTakeover = await announceBigWin(req, getSupabase(), {
          venueId: existing.venue_id,
          kind: 'bbj',
          winnerName: String(body.loser_name || body.winner_name || '').trim(),
          amount: totalPayout,
          detail: body.table_number ? `Table ${body.table_number}` : '',
        });

        const responsePayload = {
          success: true,
          jackpot: updated,
          split,
          cage_recorded: cagePayout.recorded,
          tv_takeover: tvTakeover,
          dual_custody: dualCustody.approver,
          backup_auto_seed: backupSeed,
          w2g_events: w2gEvents,
          proof_photo_url: photoCheck.url,
          print_job_id: printJob?.id || null,
          award_id: createdAwardId,
          verification_token: payoutVerification?.token || null,
          verification_url: payoutVerification?.url || null,
          verification_qr_data_url: payoutVerification?.verification_qr_data_url || null,
          winner_receipt: winnerReceipt,
          room_alert: roomAlert,
          ...ledger,
          data: {
            jackpot: updated,
            split,
            cage_recorded: cagePayout.recorded,
            tv_takeover: tvTakeover,
            dual_custody: dualCustody.approver,
            backup_auto_seed: backupSeed,
            w2g_events: w2gEvents,
            proof_photo_url: photoCheck.url,
            print_job_id: printJob?.id || null,
            award_id: createdAwardId,
            verification_token: payoutVerification?.token || null,
            verification_url: payoutVerification?.url || null,
            verification_qr_data_url: payoutVerification?.verification_qr_data_url || null,
            winner_receipt: winnerReceipt,
            room_alert: roomAlert,
            ...ledger,
          },
          message: `Jackpot Paid Out ($${totalPayout.toLocaleString()}) And Reset To $${resetAmount.toLocaleString()}`,
        };
        await idem.commit(200, responsePayload);
        return res.status(200).json(responsePayload);
      } catch (innerErr) {
        await idem.fail().catch(() => {});
        throw innerErr;
      }
    }

    return res.status(400).json({ success: false, error: 'Unsupported Jackpot Action' });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Jackpot mutation error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function listPromotions(req, res, staff) {
  try {
    const {
      venue_id,
      status = 'all',
      promotion_type,
      limit: rawLimit = '50',
      offset: rawOffset = '0',
    } = req.query;
    const limit = Math.min(Math.max(parseInt(rawLimit, 10) || 50, 1), 500);
    const offset = Math.max(parseInt(rawOffset, 10) || 0, 0);

    if (venue_id && staff && staff !== true
        && staff.venue_id !== undefined && staff.venue_id !== null
        && String(staff.venue_id) !== String(venue_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' },
      });
    }

    const resolvedVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : venue_id;

    let query = getSupabase()
      .from('commander_promotions')
      .select(`
        *,
        poker_venues:venue_id (id, name, city, state, timezone)
      `, { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (resolvedVenueId) {
      query = query.eq('venue_id', resolvedVenueId);
    }

    if (status && status !== 'all') {
      query = query.eq('status', status);
    }

    if (promotion_type) {
      query = query.eq('promotion_type', promotion_type);
    }

    const { data, error, count } = await query;
    if (error) throw error;

    // Auto-expire any active promos past their end_date in the venue's timezone,
    // keeping status and is_active strictly synchronized (PR-P0-4).
    const now = new Date();
    const expiredIds = (data || [])
      .filter(p => (p.status === 'active' || p.is_active) && p.end_date
        && String(p.end_date).slice(0, 10) < businessDateKey(now, venueTimeZone(p.poker_venues)))
      .map(p => p.id);

    if (expiredIds.length > 0) {
      noteWrite(await getSupabase()
        .from('commander_promotions')
        // The database allows 'completed' (not 'expired') for a promotion past its end date.
        .update({ status: 'completed', is_active: false, updated_at: new Date().toISOString() })
        .in('id', expiredIds), 'promotions/index:commander_promotions.update');
      data.forEach(p => {
        if (expiredIds.includes(p.id)) {
          p.status = 'completed';
          p.is_active = false;
        }
      });
    }

    // Hours and weekdays are evaluated on read (promotionSchedule.js): every
    // row says whether it is running now, and a list asked for with
    // status=active (the room TVs) leaves out a windowed promotion outside
    // its hours. Nothing is written.
    const annotated = annotateRunningNow(data || [], now, (p) => venueTimeZone(p.poker_venues));
    const promotions = status === 'active' && String(req.query.include_off_hours || '') !== '1'
      ? onlyRunningWindowed(annotated)
      : annotated;

    return res.status(200).json({
      success: true,
      data: {
        promotions,
        total: count ?? (data || []).length,
        limit,
        offset,
      },
    });
  } catch (error) {
    console.warn('List promotions error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
    });
  }
}

async function createPromotion(req, res, staff) {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const resolvedVenueId = body.venue_id || (staff && staff !== true ? staff.venue_id : null);

    if (!resolvedVenueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    // PR-P0-2: Authorize directly from verified _g staff session (supports PIN staff + owners)
    if (!staff || staff === true || String(staff.venue_id) !== String(resolvedVenueId)) {
      return res.status(403).json({
        success: false,
        error: 'You Are Not Authorized To Create Promotions For This Venue',
      });
    }

    if (!canDo(staff, 'promotion.create')) {
      return res.status(403).json({
        success: false,
        error: 'Owner Or Manager Role Required To Create Promotions',
      });
    }

    const {
      name,
      description,
      promotion_type,
      promo_type,
      prize_type = 'cash',
      prize_value,
      prize_amount,
      prize_description,
      start_date,
      end_date,
      days_of_week,
      start_time,
      end_time,
      is_recurring = false,
      min_stakes,
      min_hours_played,
      min_buyin,
      game_types,
      qualifying_hands,
      status,
      is_active,
      is_featured = false,
      image_url,
      terms_conditions,
      settings = {},
    } = body;

    const rawPromotionType = promotion_type !== undefined ? promotion_type : promo_type;
    const rawPrizeValue = prize_value !== undefined ? prize_value : prize_amount;

    if (!name || !rawPromotionType) {
      return res.status(400).json({ success: false, error: 'Name And Promotion Type Are Required' });
    }

    // PR-P0-4: Keep status and is_active in lockstep on creation
    const resolvedStatus = status || (is_active === true ? 'active' : 'draft');
    const resolvedIsActive = resolvedStatus === 'active';

    const insertPayload = {
      venue_id: resolvedVenueId,
      name,
      description,
      promotion_type: rawPromotionType,
      prize_type,
      prize_value: rawPrizeValue,
      prize_description,
      start_date,
      end_date,
      days_of_week,
      start_time,
      end_time,
      is_recurring,
      min_stakes,
      min_hours_played,
      min_buyin,
      game_types,
      qualifying_hands,
      status: resolvedStatus,
      is_active: resolvedIsActive,
      is_featured,
      image_url,
      terms_conditions,
      settings,
      created_by: staff.id || null,
    };

    const normalized = normalizePromotionFields(insertPayload);
    if (normalized.error) {
      return res.status(400).json({ success: false, error: normalized.error });
    }

    const { data: promotion, error } = await getSupabase()
      .from('commander_promotions')
      .insert(normalized.value)
      .select(`
        *,
        poker_venues:venue_id (id, name)
      `)
      .maybeSingle();

    if (error) throw error;

    // Broadcast to realtime channel so TV displays auto-update (non-critical)
    try {
      const channel = getSupabase().channel('promotions-push');
      await channel.send({
        type: 'broadcast',
        event: 'new_promotion',
        payload: {
          id: promotion?.id,
          name: promotion?.name,
          venue_id: resolvedVenueId,
          promotion_type: normalized.value.promotion_type,
        },
      });
      getSupabase().removeChannel(channel);
    } catch (broadcastErr) {
      console.warn('Broadcast notification failed (non-critical):', broadcastErr?.message || broadcastErr);
    }

    if (promotion?.id && promotion?.status === 'active') {
      try {
        await publishVenueSocialEvent(getSupabase(), {
          venueId: resolvedVenueId,
          eventType: 'promotion_launched',
          data: {
            promotion_id: promotion.id,
            name: promotion.name,
            promotion_type: promotion.promotion_type,
            prize_value: promotion.prize_value,
            prize_description: promotion.prize_description,
            description: promotion.description,
            venue_name: promotion.poker_venues?.name || '',
          },
        });
      } catch (spErr) {
        console.warn('[promotions/index] social auto-post warning:', spErr?.message || spErr);
      }
    }

    return res.status(201).json({
      success: true,
      promotion,
      data: { promotion },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create promotion error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
