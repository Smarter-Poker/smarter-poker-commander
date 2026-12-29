// @ts-check
/**
 * Promotional Drop & Jackpot Pool Ledger API
 * GET  /api/commander/promotions/jackpot-ledger?venue_id=...
 * POST /api/commander/promotions/jackpot-ledger
 *
 * Persists audited jackpot/promo pool balances + immutable transaction history
 * inside commander_venue_settings.desk_customization.tc_config.jackpot_pools
 * and records every ledger mutation to commander_activity_log.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import * as commanderAuth from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnless } from '../../../src/lib/commander/promotionRoles';
import { refuseIfDayClosed } from '../../../src/lib/commander/closedDayGuard';
import { resolveApprovingStaff } from '../../../src/lib/commander/dualCustody';
import { refusePromoPayoutIfIdExpired } from '../../../src/lib/commander/promoPayoutIdStop';

const { guardStaff, guardManager } = commanderAuth;
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  readDedicatedRows,
  toCents,
  fromCents,
  toVenueIdInt,
} from '../../../src/lib/commander/dedicatedLedgerAdapter';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DESK_VERSION_COLUMNS, setDeskKey } from '../../../src/lib/commander/deskCustomizationWrite';
import { enqueuePrintJob } from '../../../src/lib/commander/printQueue';
import { createSignedReceiptVerification } from '../../../src/lib/commander/receiptVerification';
import {
  readPromoComplianceSettings,
  beginPromoIdempotency,
  refuseIneligiblePromoPlayer,
  enforcePromoDualCustody,
  draftPromoW2gTaxEvent,
  buildPromoPayoutSlipPayload,
  resolveMemberUserId,
  resolvePromoTaxContext,
} from '../../../src/lib/commander/promotionCompliance';
import { maybeTriggerAutomatedTvTakeover } from '../../../src/lib/commander/tvAutoTakeover';

const VALID_POOLS = ['primary_bbj', 'backup_bbj', 'high_hand_pool', 'splash_pot_pool'];
const VALID_ENTRY_TYPES = ['drop', 'seed', 'payout', 'transfer'];
const MAX_LEDGER_ENTRIES = 200;
const MAX_AMOUNT = 5000000;

const POOL_LABELS = {
  primary_bbj: 'Primary Bad Beat',
  backup_bbj: 'Backup Seed Pool',
  high_hand_pool: 'High Hand Fund',
  splash_pot_pool: 'Splash Pot Fund',
};

const ENTRY_TYPE_LABELS = {
  drop: 'Drop',
  seed: 'Seed',
  payout: 'Payout',
  transfer: 'Transfer',
};

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/jackpot-ledger');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function normalizeJackpotState(raw) {
  const container = raw && typeof raw === 'object' ? raw : {};
  const source = container.pools && typeof container.pools === 'object' ? container.pools : container;
  const pools = {};
  for (const key of VALID_POOLS) {
    const val = roundMoney(Number(source[key]));
    pools[key] = Number.isFinite(val) && val >= 0 ? val : 0;
  }
  const entries = Array.isArray(container.entries)
    ? container.entries.slice(0, MAX_LEDGER_ENTRIES)
    : [];
  return { pools, entries };
}

function computeTotalPromoFunds(pools) {
  return roundMoney(
    VALID_POOLS.reduce((sum, key) => sum + (Number(pools?.[key]) || 0), 0)
  );
}

const TRANSFER_TO_RE = /^\[TRANSFER_TO:([a-z0-9_]+)\]\s*/i;
const TRANSFER_IN_RE = /^\[TRANSFER_(?:IN|FROM):[^\]]+\]\s*/i;

function mergeDedicatedJackpotLedger(dedicatedRows, jsonbPools, jsonbEntries) {
  const byId = new Map();
  for (const item of jsonbEntries) {
    if (item?.id) byId.set(String(item.id), item);
  }

  const pools = { ...jsonbPools };
  const seenPools = new Set();
  const seenIds = new Set();
  const entries = [];

  for (const row of dedicatedRows) {
    if (!VALID_POOLS.includes(row.pool_key)) continue;
    if (!seenPools.has(row.pool_key)) {
      const bal = roundMoney(fromCents(row.balance_after_cents));
      pools[row.pool_key] = bal >= 0 ? bal : 0;
      seenPools.add(row.pool_key);
    }

    const rawNotes = String(row.notes || '');
    if (row.entry_type === 'transfer_in' || TRANSFER_IN_RE.test(rawNotes)) continue;

    const idStr = String(row.id);
    const mirror = byId.get(idStr) || null;
    seenIds.add(idStr);

    const transferMatch = (row.entry_type === 'transfer_out' || (row.entry_type === 'adjustment' && Number(row.amount_cents) < 0))
      ? rawNotes.match(TRANSFER_TO_RE)
      : null;
    const isPairedTransfer = Boolean(transferMatch || mirror?.entry_type === 'transfer');
    const resolvedType = isPairedTransfer ? 'transfer' : row.entry_type;
    const resolvedTarget = transferMatch
      ? transferMatch[1]
      : (mirror?.target_pool || null);
    const resolvedNote = transferMatch
      ? rawNotes.replace(TRANSFER_TO_RE, '').trim()
      : (row.notes || mirror?.note || '');
    const rawAmount = roundMoney(fromCents(row.amount_cents));

    entries.push({
      id: idStr,
      at: row.created_at || mirror?.at || null,
      pool: row.pool_key,
      entry_type: resolvedType,
      amount: isPairedTransfer ? Math.abs(rawAmount) : rawAmount,
      balance_after: roundMoney(fromCents(row.balance_after_cents)),
      actor: row.created_by || mirror?.actor || 'Manager',
      note: resolvedNote,
      target_pool: resolvedTarget,
    });
  }

  for (const item of jsonbEntries) {
    if (item?.id && seenIds.has(String(item.id))) continue;
    entries.push(item);
  }

  return {
    pools,
    entries: entries.slice(0, MAX_LEDGER_ENTRIES),
  };
}

// Auth: GET -> guardStaff, POST -> guardManager
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const terminalStaff =
      req.method === 'GET' ? await guardStaff(req, res) : await guardManager(req, res);
    if (!terminalStaff) return;
    let staff = terminalStaff;
    if (req.method !== 'GET') {
      const resolvedActor = await resolveApprovingStaff(req, terminalStaff);
      if (resolvedActor.error) {
        return res.status(resolvedActor.error.status).json({ success: false, error: resolvedActor.error.message });
      }
      staff = resolvedActor.staff;
      if (denyUnless(res, staff, 'jackpot.ledger_post')) return;
    }
    if (req.method === 'GET' && denyUnless(res, staff, 'ledger.view')) return;

    const venue_id =
      (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || terminalStaff.venue_id;
    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, terminalStaff, { venue_id }, 'Jackpot Pool Ledger')) return;

    const supabase = getSupabase();

    const { data: settingsRow, error: fetchErr } = await supabase
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', venue_id)
      .maybeSingle();

    if (fetchErr) {
      console.warn('Jackpot ledger fetch error:', fetchErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Jackpot Pool Ledger' });
    }

    const currentDesk =
      settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? { ...settingsRow.desk_customization }
        : {};
    const currentTcConfig =
      currentDesk.tc_config && typeof currentDesk.tc_config === 'object'
        ? { ...currentDesk.tc_config }
        : {};

    const { pools: jsonbPools, entries: jsonbEntries } = normalizeJackpotState(
      currentTcConfig.jackpot_pools
    );

    // The table also holds the progressive jackpot cards' rows
    // (pool_key progressive:<id>, progressiveJackpotLedger.js). They are not
    // reserve pools: read recent feed rows AND one authoritative latest row per
    // reserve pool so high volume in one pool never evicts quiet pools' balances.
    const [dedicatedRead, ...perPoolReads] = await Promise.all([
      readDedicatedRows(supabase, 'jackpot_ledger', venue_id, {
        limit: MAX_LEDGER_ENTRIES,
        in: { pool_key: VALID_POOLS },
      }),
      ...VALID_POOLS.map((poolKey) =>
        readDedicatedRows(supabase, 'jackpot_ledger', venue_id, {
          filters: { pool_key: poolKey },
          limit: 1,
        })
      ),
    ]);
    const merged =
      dedicatedRead.available && dedicatedRead.rows.length > 0
        ? mergeDedicatedJackpotLedger(dedicatedRead.rows, jsonbPools, jsonbEntries)
        : { pools: { ...jsonbPools }, entries: jsonbEntries };

    const seenInRecent = new Set(
      dedicatedRead.available
        ? dedicatedRead.rows.map((r) => r?.pool_key).filter((k) => VALID_POOLS.includes(k))
        : []
    );
    const currentPools = { ...merged.pools };
    for (let i = 0; i < VALID_POOLS.length; i += 1) {
      const poolKey = VALID_POOLS[i];
      if (seenInRecent.has(poolKey)) continue;
      const poolRead = perPoolReads[i];
      const latestRow = poolRead?.available && Array.isArray(poolRead.rows) ? poolRead.rows[0] : null;
      if (latestRow && latestRow.pool_key === poolKey) {
        const bal = roundMoney(fromCents(latestRow.balance_after_cents));
        currentPools[poolKey] = bal >= 0 ? bal : 0;
      }
    }
    const currentEntries = merged.entries;

    const complianceSettings = readPromoComplianceSettings(currentDesk);

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        data: {
          pools: currentPools,
          total_promo_funds: computeTotalPromoFunds(currentPools),
          entries: currentEntries,
          backup_jackpot_map: complianceSettings.backup_jackpot_map,
        },
      });
    }

    // POST - Record drop, seed, payout, or atomic pool transfer
    const {
      pool,
      entry_type,
      amount,
      note,
      target_pool,
      auto_seed_amount,
      seed_amount,
      winner_name,
      player_id,
      member_id,
    } = req.body || {};

    const idem = await beginPromoIdempotency(supabase, req, res, {
      venueId: venue_id,
      operation: `promo.jackpot_ledger.${String(entry_type || 'unknown')}`,
      intent: {
        pool: pool || null,
        entry_type: entry_type || null,
        amount: amount ?? null,
        target_pool: target_pool || null,
      },
    });
    if (idem.handled) return;

    try {
      if (!VALID_POOLS.includes(pool)) {
        await idem.fail();
        return res.status(400).json({ success: false, error: 'Invalid Jackpot Pool' });
      }

      if (!VALID_ENTRY_TYPES.includes(entry_type)) {
        await idem.fail();
        return res.status(400).json({ success: false, error: 'Invalid Ledger Entry Type' });
      }

      const rawAmount = Number(amount);
      if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > MAX_AMOUNT) {
        await idem.fail();
        return res.status(400).json({
          success: false,
          error: 'Amount Must Be Greater Than $0 And At Most $5,000,000',
        });
      }
      const parsedAmount = roundMoney(rawAmount);
      if (parsedAmount <= 0) {
        await idem.fail();
        return res.status(400).json({
          success: false,
          error: 'Amount Must Be Greater Than $0 And At Most $5,000,000',
        });
      }

      let resolvedTargetPool = null;
      if (entry_type === 'transfer') {
        if (!VALID_POOLS.includes(target_pool)) {
          await idem.fail();
          return res.status(400).json({
            success: false,
            error: 'Valid Target Pool Is Required For Transfer',
          });
        }
        if (target_pool === pool) {
          await idem.fail();
          return res.status(400).json({
            success: false,
            error: 'Target Pool Must Differ From Source Pool',
          });
        }
        resolvedTargetPool = target_pool;
      }

      if (entry_type === 'payout') {
        if ('guardCageSecondFactor' in commanderAuth
            && typeof commanderAuth.guardCageSecondFactor === 'function'
            && !(await commanderAuth.guardCageSecondFactor(req, res, staff))) {
          await idem.fail();
          return;
        }
        if (await refuseIfDayClosed(supabase, res, venue_id)) {
          await idem.fail();
          return;
        }
      }

      const sourceBalance = roundMoney(Number(currentPools[pool]) || 0);
      if ((entry_type === 'payout' || entry_type === 'transfer') && parsedAmount > sourceBalance) {
        await idem.fail();
        return res.status(400).json({
          success: false,
          error: 'Insufficient Pool Balance',
        });
      }

      let dualCustodyApprover = null;
      let resolvedWinnerUserId = null;
      if (entry_type === 'payout') {
        const eligibility = await refuseIneligiblePromoPlayer(supabase, res, {
          venueId: venue_id,
          memberId: member_id || null,
          playerId: player_id || null,
        });
        if (eligibility.refused) {
          await idem.fail();
          return;
        }
        resolvedWinnerUserId = eligibility.verdict?.resolved_user_id
          || await resolveMemberUserId(supabase, venue_id, member_id || null, player_id || null);

        const idStop = await refusePromoPayoutIfIdExpired(supabase, req, res, {
          venueId: venue_id,
          actorStaff: staff,
          route: 'jackpot_pool_ledger_payout',
          winners: [{ memberId: member_id || null, playerId: player_id || null, amount: parsedAmount }],
          recordedKey: null,
        });
        if (!idStop.ok) {
          await idem.fail();
          return;
        }

        const dual = await enforcePromoDualCustody(supabase, req, res, {
          venueId: venue_id,
          amount: parsedAmount,
          actorStaff: staff,
          what: 'Jackpot Pool Payout',
        });
        if (!dual.ok) {
          await idem.fail();
          return;
        }
        dualCustodyApprover = dual.approver;
      }

      const nowIso = new Date().toISOString();
      const actor = staff.display_name || staff.name || staff.email || 'Manager';
      const cleanNote = typeof note === 'string' ? note.trim().slice(0, 300) : '';
      const venueInt = toVenueIdInt(venue_id);
      const amountCents = toCents(parsedAmount);
      const winnerLabel = String(winner_name || POOL_LABELS[pool] || 'Jackpot Winner').trim();

      let backupPoolKey = null;
      let seedAmountCents = null;
      let autoDrainBackup = false;
      let cageKeyRef = null;
      let cageIdemKey = null;
      let taxCtx = { eventDate: null, threshold: 600, reportable: false };
      let taxNotes = null;
      const taxEventType = pool === 'high_hand_pool' ? 'high_hand' : 'bad_beat_jackpot';

      if (entry_type === 'payout') {
        const mappedBackup = complianceSettings.backup_jackpot_map[pool] || null;
        if (mappedBackup && VALID_POOLS.includes(mappedBackup) && mappedBackup !== pool) {
          backupPoolKey = mappedBackup;
          const effectiveSeedInput = auto_seed_amount !== undefined && auto_seed_amount !== null && auto_seed_amount !== ''
            ? auto_seed_amount
            : seed_amount;
          if (effectiveSeedInput !== undefined && effectiveSeedInput !== null && effectiveSeedInput !== '') {
            const requestedSeed = roundMoney(Math.max(0, Number(effectiveSeedInput) || 0));
            seedAmountCents = toCents(requestedSeed);
            autoDrainBackup = false;
          } else {
            // Let the locked SQL RPC atomically drain whatever backup balance
            // is available under the dual-pool lock with zero phantom house top-up.
            seedAmountCents = null;
            autoDrainBackup = true;
          }
        }
        cageKeyRef = idem.requestId || crypto.randomUUID();
        cageIdemKey = `promo-payout:pool-payout:${venueInt}:${cageKeyRef}`;
        taxCtx = await resolvePromoTaxContext(supabase, {
          venueId: venue_id,
          amount: parsedAmount,
          paidAt: nowIso,
        });
        taxNotes = [
          winnerLabel ? `[Player: ${winnerLabel}]` : '',
          `[Source: pool-payout:${venueInt}:${cageKeyRef}]`,
          cleanNote || `${POOL_LABELS[pool] || pool} Payout`,
        ].filter(Boolean).join(' ');
      }

      // Single locked PostgreSQL RPC eliminates read-then-insert balance races
      // and executes payout + backup auto-seed + cage + W-2G (or dual-pool
      // atomic transfer under canonical advisory locks) in 1 DB transaction.
      const rpcEntryType = entry_type === 'seed' ? 'seed_in' : entry_type;
      const rpcAmountCents = amountCents;
      const rpcNotes = cleanNote || null;

      const { data: rpcData, error: rpcErr } = await supabase.rpc('fn_commander_jackpot_ledger_mutate', {
        p_venue_id: venueInt,
        p_pool_key: pool,
        p_entry_type: rpcEntryType,
        p_amount_cents: rpcAmountCents,
        p_notes: rpcNotes,
        p_created_by: actor,
        p_backup_pool_key: backupPoolKey,
        p_seed_amount_cents: seedAmountCents,
        p_cage_player_name: entry_type === 'payout' ? winnerLabel : null,
        p_cage_processed_by: entry_type === 'payout' ? (staff.id || null) : null,
        p_cage_idempotency_key: cageIdemKey,
        p_tax_player_id: entry_type === 'payout' ? (resolvedWinnerUserId || null) : null,
        p_tax_event_date: entry_type === 'payout' ? taxCtx.eventDate : null,
        p_tax_threshold: entry_type === 'payout' ? taxCtx.threshold : 600,
        p_tax_notes: entry_type === 'payout' ? taxNotes : null,
        p_now: nowIso,
        p_tax_event_type: entry_type === 'payout' ? taxEventType : 'bad_beat_jackpot',
        p_auto_drain_backup: autoDrainBackup,
        p_target_pool_key: entry_type === 'transfer' ? resolvedTargetPool : null,
        p_idempotency_key: entry_type === 'transfer' ? (idem.requestId || null) : null,
      });

      if (rpcErr) {
        await idem.fail();
        const errCode = String(rpcErr.code || '');
        if (errCode === 'P0001') {
          return res.status(400).json({ success: false, error: 'Insufficient Pool Balance' });
        }
        if (errCode === '23505') {
          return res.status(409).json({
            success: false,
            code: 'IDEMPOTENCY_KEY_CONFLICT',
            error: 'Idempotency Key Conflict',
          });
        }
        if (errCode === '22023') {
          return res.status(400).json({ success: false, error: rpcErr.message || 'Invalid Jackpot Ledger Mutation' });
        }
        throw rpcErr;
      }

      if (!rpcData || !rpcData.entry) {
        await idem.fail();
        return res.status(500).json({ success: false, error: 'Failed To Save Jackpot Pool Ledger' });
      }

      const nextPools = { ...currentPools };
      const mainBalanceAfterCents = rpcData.pool_balance_cents ?? rpcData.balance_after_cents ?? rpcData.entry.balance_after_cents;
      if (mainBalanceAfterCents !== null && mainBalanceAfterCents !== undefined) {
        nextPools[pool] = roundMoney(fromCents(mainBalanceAfterCents));
      }
      const rawSeed = rpcData.backup_auto_seed || null;
      if (rawSeed?.backup_pool_key && rpcData.backup_balance_cents !== null && rpcData.backup_balance_cents !== undefined) {
        nextPools[rawSeed.backup_pool_key] = roundMoney(fromCents(rpcData.backup_balance_cents));
      }
      if (entry_type === 'transfer' && resolvedTargetPool) {
        const targetBalanceAfterCents = rpcData.target_balance_after_cents ?? rpcData.target_entry?.balance_after_cents;
        if (targetBalanceAfterCents !== null && targetBalanceAfterCents !== undefined) {
          nextPools[resolvedTargetPool] = roundMoney(fromCents(targetBalanceAfterCents));
        }
      }

      const backupAutoSeed = rawSeed
        ? {
          ...rawSeed,
          backup_pool: rawSeed.backup_pool_key || backupPoolKey,
          main_pool: rawSeed.main_pool_key || pool,
        }
        : null;

      const entry = {
        id: String(rpcData.entry.id),
        at: rpcData.entry.created_at || nowIso,
        pool,
        entry_type,
        amount: parsedAmount,
        balance_after: roundMoney(fromCents(rpcData.entry.balance_after_cents)),
        actor,
        note: cleanNote,
        target_pool: resolvedTargetPool,
        ...(dualCustodyApprover ? { dual_custody: dualCustodyApprover } : {}),
      };

      const extraMirrorEntries = [];
      if (backupAutoSeed?.seeded) {
        const houseTopupAmt = roundMoney(Number(backupAutoSeed.house_topup_amount) || 0);
        if (backupAutoSeed.house_topup_entry_id && houseTopupAmt > 0) {
          extraMirrorEntries.push({
            id: String(backupAutoSeed.house_topup_entry_id),
            at: nowIso,
            pool,
            entry_type: 'seed',
            amount: houseTopupAmt,
            balance_after: roundMoney(Number(backupAutoSeed.main_balance_after) || 0),
            actor,
            note: 'House Top-Up Seed',
            target_pool: null,
          });
        }
        if (backupAutoSeed.seed_in_entry_id && backupAutoSeed.transfer_amount > 0) {
          const seedInBalanceAfter = roundMoney(entry.balance_after + backupAutoSeed.transfer_amount);
          extraMirrorEntries.push({
            id: String(backupAutoSeed.seed_in_entry_id),
            at: nowIso,
            pool,
            entry_type: 'seed_in',
            amount: backupAutoSeed.transfer_amount,
            balance_after: seedInBalanceAfter,
            actor,
            note: `Auto-Seeded From ${POOL_LABELS[backupAutoSeed.backup_pool] || backupAutoSeed.backup_pool}`,
            target_pool: null,
          });
        }
        if (backupAutoSeed.transfer_out_entry_id && backupAutoSeed.transfer_amount > 0) {
          extraMirrorEntries.push({
            id: String(backupAutoSeed.transfer_out_entry_id),
            at: nowIso,
            pool: backupAutoSeed.backup_pool,
            entry_type: 'transfer_out',
            amount: backupAutoSeed.transfer_amount,
            balance_after: backupAutoSeed.backup_balance_after,
            actor,
            note: `Auto-Seed Transfer Out To ${POOL_LABELS[pool] || pool}`,
            target_pool: pool,
          });
        }
      }

      const nextEntries = [...extraMirrorEntries, entry, ...currentEntries].slice(0, MAX_LEDGER_ENTRIES);
      const totalPromoFunds = computeTotalPromoFunds(nextPools);

      // Keep the desk_customization JSONB mirror in sync after the atomic SQL commit.
      const mirrorSave = await setDeskKey(supabase, {
        venueId: venue_id,
        path: ['tc_config', 'jackpot_pools'],
        value: { ...nextPools, entries: nextEntries },
        updatedBy: staff.id || null,
      });
      if (mirrorSave.error) {
        console.warn('Jackpot ledger mirror sync warning:', mirrorSave.error.message || mirrorSave.error);
      }

      let w2gEvent = null;
      let printJob = null;
      let verificationToken = null;
      let verificationUrl = null;
      const cageRecorded = entry_type === 'payout' ? Boolean(rpcData.cage_recorded) : false;

      if (entry_type === 'payout') {
        const signedReceipt = createSignedReceiptVerification({
          kind: 'jackpot',
          id: entry.id,
          venueId: venueInt,
          amount: parsedAmount,
        });
        verificationToken = signedReceipt?.token || null;
        verificationUrl = signedReceipt?.url || null;

        if (rpcData.tax_event_id) {
          const { data: taxRow, error: taxRowErr } = await supabase
            .from('commander_tax_events')
            .select('*')
            .eq('id', rpcData.tax_event_id)
            .maybeSingle();
          if (taxRowErr) {
            console.warn('[jackpot-ledger] tax_event readback warning:', taxRowErr.message || taxRowErr);
          }
          w2gEvent = taxRow || {
            id: rpcData.tax_event_id,
            venue_id: venueInt,
            player_id: resolvedWinnerUserId,
            event_type: taxEventType,
            event_date: taxCtx.eventDate,
            gross_amount: parsedAmount,
            w2g_generated: false,
            notes: `${taxNotes || ''} [RECORD_ID:${entry.id}]`.trim(),
          };
        } else if (!resolvedWinnerUserId && taxCtx.reportable) {
          const walkInDraft = await draftPromoW2gTaxEvent(supabase, {
            venueId: venue_id,
            eventType: taxEventType,
            amount: parsedAmount,
            playerId: null,
            memberId: member_id || null,
            playerName: winnerLabel,
            sourceKey: `pool-payout:${venueInt}:${cageKeyRef}`,
            description: `${cleanNote || `${POOL_LABELS[pool] || pool} Payout`} [RECORD_ID:${entry.id}]`.trim(),
            paidAt: nowIso,
          });
          w2gEvent = walkInDraft.event;
        }

        const builtSlip = buildPromoPayoutSlipPayload({
          kind: pool === 'high_hand_pool' ? 'high_hand' : 'bad_beat',
          winnerName: String(winner_name || 'Jackpot Winner').trim(),
          amount: parsedAmount,
          promotionName: POOL_LABELS[pool] || pool,
          handDescription: cleanNote || '',
          paidAt: nowIso,
          paidBy: actor,
          dualCustodyApprover,
          w2gRequired: Boolean(taxCtx.reportable),
          referenceId: entry.id,
        });
        if (builtSlip) {
          if (signedReceipt) {
            if (Array.isArray(builtSlip.receipts) && builtSlip.receipts[0]) {
              builtSlip.receipts[0].verification_token = signedReceipt.token;
              builtSlip.receipts[0].verification_url = signedReceipt.url;
            }
            builtSlip.meta = {
              ...(builtSlip.meta || {}),
              verification_token: signedReceipt.token,
              verification_url: signedReceipt.url,
            };
          }
          try {
            printJob = await enqueuePrintJob(supabase, {
              venueId: venue_id,
              jobType: 'payout',
              title: builtSlip.title,
              source: builtSlip.source,
              tableNumber: null,
              createdBy: staff.id || null,
              receipts: builtSlip.receipts,
              meta: builtSlip.meta,
            });
          } catch (printErr) {
            console.warn('[jackpot-ledger] payout slip queue warning:', printErr?.message || printErr);
          }
        }
      }

      // Best-effort immutable audit log entry
      try {
        const poolLabel = POOL_LABELS[pool] || pool;
        const targetLabel = resolvedTargetPool ? (POOL_LABELS[resolvedTargetPool] || resolvedTargetPool) : '';
        const actionLabel = ENTRY_TYPE_LABELS[entry_type] || entry_type;
        const activityMessage = entry_type === 'transfer'
          ? `Jackpot Pool Transfer: ${poolLabel} To ${targetLabel} - $${parsedAmount.toFixed(2)}`
          : `Jackpot Pool ${actionLabel}: ${poolLabel} - $${parsedAmount.toFixed(2)}`;

        const { error: logInsertErr } = await supabase.from('commander_activity_log').insert({
          venue_id,
          event_type: `jackpot_ledger_${entry_type}`,
          message: activityMessage,
          detail: cleanNote || `Balance After: $${Number(entry.balance_after || 0).toFixed(2)}`,
          actor_id: staff.id || null,
          actor_name: actor,
          metadata: {
            entry_id: entry.id,
            pool,
            target_pool: resolvedTargetPool,
            entry_type,
            amount: parsedAmount,
            balance_after: entry.balance_after,
            total_promo_funds: totalPromoFunds,
          },
        });
        if (logInsertErr) {
          console.warn('Jackpot ledger activity log insert warning:', logInsertErr?.message || logInsertErr);
        }
      } catch (logErr) {
        console.warn('Jackpot ledger activity log warning:', logErr?.message || logErr);
      }

      if (entry_type === 'payout' && pool === 'primary_bbj') {
        await maybeTriggerAutomatedTvTakeover(supabase, {
          venueId: venue_id,
          flagKey: 'auto_bbj_takeover',
          kind: 'bbj',
          headline: 'Bad Beat Jackpot Hit!',
          amount: `$${parsedAmount.toLocaleString('en-US')}`,
          subtext: winner_name
            ? `${String(winner_name).trim().slice(0, 60)} · All Qualifying Tables Hold Action For Verification`
            : 'All Qualifying Tables Hold Action For Floor Verification',
          durationSeconds: 30,
          targetZoneOverride: '',
          actor,
          updatedBy: staff.id || null,
        });
      }

      const responsePayload = {
        success: true,
        ...(entry_type === 'payout' ? {
          cage_recorded: cageRecorded,
          verification_token: verificationToken,
          verification_url: verificationUrl,
        } : {}),
        data: {
          pools: nextPools,
          total_promo_funds: totalPromoFunds,
          entry,
          ...(extraMirrorEntries.length > 0 ? { auto_seed_entries: extraMirrorEntries } : {}),
          backup_auto_seed: backupAutoSeed,
          dual_custody: dualCustodyApprover,
          w2g_event: w2gEvent,
          print_job_id: printJob?.id || null,
          cage_tx_id: rpcData.cage_tx_id || null,
          ...(entry_type === 'payout' ? {
            cage_recorded: cageRecorded,
            verification_token: verificationToken,
            verification_url: verificationUrl,
          } : {}),
        },
      };
      await idem.commit(200, responsePayload);
      return res.status(200).json(responsePayload);
    } catch (innerErr) {
      await idem.fail().catch(() => {});
      throw innerErr;
    }
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] Jackpot Ledger:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
