// @ts-check
/**
 * Tournament Dinner-Break Pre-Order & Staggered Pickup Waves KDS API (P2-23 + P4-19)
 *
 * GET   /api/commander/tournaments/[id]/dinner-preorders
 *   - Staff (`x-staff-session` / API key): lists all pre-orders for the tournament + wave counts.
 *   - Player (`Authorization: Bearer <jwt>`): lists the authenticated player's own
 *     pre-orders for this tournament + anonymized wave queue counts (`1..3`).
 *
 * POST  /api/commander/tournaments/[id]/dinner-preorders
 *   - Accepts authenticated player (`guardUser`) OR venue staff (`guardStaff`).
 *   - Catalog KDS mode (`items[].menu_item_id`): enforces active tournament entry for players,
 *     verifies server-authoritative menu availability & catalog prices via `resolveVerifiedMenuOrder`,
 *     and inserts a KDS food ticket into `commander_service_requests` (`order_kind: 'tournament_dinner_preorder'`).
 *   - Direct wave preorder mode (`items[].name`): auto-assigns balanced `pickup_wave` (`1..3`) when omitted,
 *     deducts comps safely via `commander_txn_award_comp` when `payment_method === 'comps'`, and writes
 *     `commander_dinner_preorders`.
 *
 * PATCH /api/commander/tournaments/[id]/dinner-preorders
 *   - Staff only (`guardStaff` + venue scope): advances `status` cleanly along
 *     `ordered -> preparing -> ready -> picked_up` (or `cancelled`).
 *
 * Rule 0: Zero em-dashes or en-dashes anywhere.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff, guardUser, verifyStaffSession } from '../../../../src/lib/commander/auth';
import { CASHIER_VIEW_ROLES, SUPERVISOR_ROLES, denyUnlessRole } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { DEFAULT_PAYMENT_METHOD, normalizeCashTxPaymentMethod } from '../../../../src/lib/commander/paymentMethods';
import { fireServerVenuePulse } from '../../../../src/lib/commander/venueRealtimePulse';
import { resolveVerifiedMenuOrder } from '../../services/request';
import { readAllPages, sortRows } from '../../../../src/lib/commander/pagedRead';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DINNER_WAVE_STAFF_ROLES = Array.from(new Set([...SUPERVISOR_ROLES, ...CASHIER_VIEW_ROLES]));
const ALLOWED_PICKUP_WAVES = new Set(['wave_1', 'wave_2', 'wave_3', 'dinner_break', 'next_break']);
const ALLOWED_PAYMENT_METHODS = new Set(['comps', 'prepaid', 'cash_at_counter']);
/** @type {Readonly<Record<string, readonly string[]>>} */
const ALLOWED_STATUS_TRANSITIONS = Object.freeze({
  ordered: ['preparing', 'ready', 'cancelled'],
  preparing: ['ready', 'picked_up', 'cancelled'],
  ready: ['picked_up'],
  picked_up: [],
  cancelled: [],
});

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/dinner-preorders');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** @param {() => any} buildQuery */
function pagedQuery(buildQuery) {
  return readAllPages(buildQuery).then(
    (r) => ({ data: r.rows, error: null }),
    (error) => ({ data: null, error }),
  );
}

function sanitizeText(raw, maxLen = 200) {
  return String(raw ?? '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Pick the staggered pickup wave (`1`, `2`, or `3`) with the fewest active orders.
 */
export function selectBalancedPickupWave(existingOrders = []) {
  const counts = { 1: 0, 2: 0, 3: 0 };
  for (const row of Array.isArray(existingOrders) ? existingOrders : []) {
    if (!row || row.status === 'cancelled') continue;
    const rawWave = row.pickup_wave;
    const numericWave = typeof rawWave === 'string' && /^wave_([123])$/i.test(rawWave)
      ? Number(rawWave.slice(-1))
      : Number(rawWave);
    if (numericWave === 1 || numericWave === 2 || numericWave === 3) {
      counts[numericWave] += 1;
    }
  }
  let bestWave = 1;
  for (const w of [2, 3]) {
    if (counts[w] < counts[bestWave]) {
      bestWave = w;
    }
  }
  return { wave: bestWave, waveCounts: counts };
}

function formatServiceRequestPreorderRow(row) {
  const det = row?.details && typeof row.details === 'object' && !Array.isArray(row.details)
    ? row.details
    : {};
  const items = Array.isArray(row?.menu_items) && row.menu_items.length > 0
    ? row.menu_items
    : (Array.isArray(det.items) ? det.items : []);
  const subtotalCents = row?.subtotal_cents !== undefined && row?.subtotal_cents !== null
    ? Math.max(0, Math.round(Number(row.subtotal_cents) || 0))
    : Math.max(0, Math.round(Number(det.subtotal_cents) || 0));

  return {
    id: row.id,
    preorder_id: row.id,
    status: row.status || 'pending',
    kds_status: row.kds_status || 'queued',
    tournament_id: det.tournament_id || null,
    tournament_name: det.tournament_name || null,
    player_id: row.player_id || null,
    player_name: det.player_name || 'Tournament Player',
    table_number: det.table_number ?? null,
    seat_number: det.seat_number ?? null,
    pickup_wave: det.pickup_wave || 'wave_1',
    payment_method: det.payment_method || 'cash',
    special_instructions: det.special_instructions || '',
    subtotal_cents: subtotalCents,
    amount_cents: subtotalCents,
    items,
    created_at: row.created_at || null,
  };
}

function formatTablePreorderRow(row) {
  const amountCents = Math.max(0, Math.round(Number(row?.amount_cents) || 0));
  return {
    ...row,
    preorder_id: row.id,
    subtotal_cents: amountCents,
  };
}

function sanitizeOrderItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 25) return null;
  const out = [];
  let computedTotalCents = 0;
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') return null;
    const name = String(item.name || item.title || '').trim().slice(0, 120);
    if (!name) return null;
    const quantity = Math.max(1, Math.min(20, Math.round(Number(item.quantity ?? item.qty ?? 1) || 1)));
    const unitPriceCents = Math.max(0, Math.round(Number(item.price_cents ?? item.unit_price_cents ?? 0) || 0));
    if (unitPriceCents > 100_000) return null;
    computedTotalCents += quantity * unitPriceCents;
    out.push({
      name,
      quantity,
      price_cents: unitPriceCents,
      ...(item.notes ? { notes: String(item.notes).trim().slice(0, 160) } : {}),
    });
  }
  return { items: out, computedTotalCents };
}

async function resolveCaller(req, res, { staffOnly = false } = {}) {
  const hasStaffHeader = Boolean(
    req.headers?.['x-staff-session']
    || req.headers?.['x-commander-api-key']
    || /^Bearer\s+cmd_live_/i.test(String(req.headers?.authorization || '')),
  );
  if (staffOnly) {
    const staff = await guardStaff(req, res);
    if (!staff) return null;
    return { kind: 'staff', staff, user: null };
  }
  if (hasStaffHeader) {
    const staffAuth = await verifyStaffSession(req);
    if (!staffAuth?.error && staffAuth?.staff) {
      return { kind: 'staff', staff: staffAuth.staff, user: null };
    }
    if (!req.headers?.authorization || /^Bearer\s+cmd_live_/i.test(String(req.headers?.authorization || ''))) {
      const errObj = staffAuth?.error || { status: 401, code: 'AUTH_REQUIRED', message: 'Authentication Required' };
      res.status(errObj.status || 401).json({ success: false, error: errObj });
      return null;
    }
  }
  const user = await guardUser(req, res);
  if (!user) return null;
  return { kind: 'player', staff: null, user };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!['GET', 'POST', 'PATCH'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST, PATCH');
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const rawId = Array.isArray(req.query?.id) ? req.query.id[0] : req.query?.id;
    const tournamentId = String(rawId || '').trim();
    if (!tournamentId || !UUID_RE.test(tournamentId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Tournament UUID Is Required' },
      });
    }

    const caller = await resolveCaller(req, res, { staffOnly: req.method === 'PATCH' });
    if (!caller) return;

    const sb = getSupabase();
    const { data: tournament, error: tErr } = await sb
      .from('commander_tournaments')
      .select('id, venue_id, name, status')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) {
      console.error('[dinner-preorders] tournament lookup failed:', tErr.message || tErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Tournament' },
      });
    }
    if (!tournament || !tournament.venue_id) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }

    const venueId = Number(tournament.venue_id);
    if (caller.kind === 'staff') {
      if (denyUnlessRole(res, caller.staff, DINNER_WAVE_STAFF_ROLES, 'Tournament Dinner Pre-Orders')) {
        return;
      }
      if (denyCrossVenue(res, caller.staff, { venue_id: venueId }, 'Tournament Dinner Pre-Orders')) {
        return;
      }
    }

    // GET: List Pre-Orders + Staggered Wave Counts across both stores
    if (req.method === 'GET') {
      const waveFilter = typeof req.query?.pickup_wave === 'string' ? req.query.pickup_wave.trim() : '';

      const [tableOrdersRes, kdsOrdersRes] = await Promise.all([
        pagedQuery(() =>
          sb
            .from('commander_dinner_preorders')
            .select('id, venue_id, tournament_id, member_id, player_id, player_name, table_number, seat_number, pickup_wave, items, payment_method, amount_cents, status, notes, created_at, updated_at')
            .eq('venue_id', venueId)
            .eq('tournament_id', tournamentId),
        ),
        pagedQuery(() =>
          sb
            .from('commander_service_requests')
            .select('id, venue_id, player_id, request_type, status, kds_status, menu_items, subtotal_cents, details, created_at')
            .eq('venue_id', venueId)
            .eq('request_type', 'food'),
        ),
      ]);

      const tableRows = !tableOrdersRes.error && Array.isArray(tableOrdersRes.data)
        ? sortRows(tableOrdersRes.data, [['pickup_wave', 'asc'], ['created_at', 'asc']])
        : [];
      const kdsRows = !kdsOrdersRes.error && Array.isArray(kdsOrdersRes.data)
        ? sortRows(kdsOrdersRes.data, [['created_at', caller.kind === 'staff' ? 'asc' : 'desc']])
            .filter((r) => {
              const det = r?.details && typeof r.details === 'object' ? r.details : {};
              if (det.order_kind !== 'tournament_dinner_preorder') return false;
              if (String(det.tournament_id || '') !== String(tournamentId)) return false;
              if (waveFilter && String(det.pickup_wave || '') !== waveFilter) return false;
              return true;
            })
            .map(formatServiceRequestPreorderRow)
        : [];

      if (tableOrdersRes.error && kdsOrdersRes.error) {
        console.error('[dinner-preorders] list failed:', tableOrdersRes.error?.message || kdsOrdersRes.error?.message);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Dinner Pre-Orders' },
        });
      }

      const combinedForWaves = [...tableRows, ...kdsRows];
      const { waveCounts, wave: recommendedWave } = selectBalancedPickupWave(combinedForWaves);

      let visibleTableOrders = tableRows;
      let visibleKdsPreorders = kdsRows;
      if (caller.kind === 'player' && caller.user) {
        const userId = String(caller.user.id);
        visibleTableOrders = tableRows.filter((r) => r.player_id && String(r.player_id) === userId);
        visibleKdsPreorders = kdsRows.filter((r) => r.player_id && String(r.player_id) === userId);
      }

      const mergedPreorders = [
        ...visibleKdsPreorders,
        ...visibleTableOrders.map(formatTablePreorderRow),
      ];

      /** @type {Record<string, number>} */
      const waveSummary = {};
      for (const p of mergedPreorders) {
        const wKey = String(p.pickup_wave ?? 'wave_1');
        waveSummary[wKey] = (waveSummary[wKey] || 0) + 1;
      }

      return res.status(200).json({
        success: true,
        data: {
          tournament_id: tournamentId,
          venue_id: venueId,
          wave_counts: waveCounts,
          recommended_wave: recommendedWave,
          wave_summary: waveSummary,
          orders: visibleTableOrders.length > 0 ? visibleTableOrders : mergedPreorders,
          preorders: mergedPreorders,
        },
      });
    }

    // PATCH: Staff Wave Status Progression
    if (req.method === 'PATCH') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const preorderId = String(body.preorder_id || body.id || '').trim();
      const nextStatus = String(body.status || '').trim().toLowerCase();

      if (!UUID_RE.test(preorderId) || !ALLOWED_STATUS_TRANSITIONS[nextStatus]) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Pre-Order ID And Target Status Are Required' },
        });
      }

      const { data: existing, error: exErr } = await sb
        .from('commander_dinner_preorders')
        .select('id, venue_id, tournament_id, status, pickup_wave')
        .eq('id', preorderId)
        .eq('venue_id', venueId)
        .eq('tournament_id', tournamentId)
        .maybeSingle();

      if (exErr) {
        console.error('[dinner-preorders] fetch order failed:', exErr.message || exErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Dinner Pre-Order' },
        });
      }
      if (!existing) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Dinner Pre-Order Not Found' },
        });
      }

      const currentStatus = String(existing.status || 'ordered').toLowerCase();
      if (currentStatus !== nextStatus && !(ALLOWED_STATUS_TRANSITIONS[currentStatus] || []).includes(nextStatus)) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'INVALID_STATUS_TRANSITION',
            message: `Cannot Transition Dinner Pre-Order From ${currentStatus.toUpperCase()} To ${nextStatus.toUpperCase()}`,
          },
        });
      }

      const nowIso = new Date().toISOString();
      const { data: updated, error: upErr } = await sb
        .from('commander_dinner_preorders')
        .update({
          status: nextStatus,
          updated_at: nowIso,
        })
        .eq('id', preorderId)
        .eq('venue_id', venueId)
        .eq('tournament_id', tournamentId)
        .eq('status', existing.status)
        .select('*')
        .maybeSingle();

      if (upErr || !updated) {
        console.error('[dinner-preorders] status update failed:', upErr?.message || upErr);
        return res.status(409).json({
          success: false,
          error: { code: 'STATE_CHANGED', message: 'Dinner Pre-Order Status Changed - Refresh And Try Again' },
        });
      }

      fireServerVenuePulse(venueId, ['tournaments', 'services']);

      return res.status(200).json({
        success: true,
        data: { order: updated },
      });
    }

    // POST: Create Dinner-Break Pre-Order
    const tourneyStatus = String(tournament.status || '').toLowerCase();
    if (tourneyStatus === 'completed' || tourneyStatus === 'cancelled') {
      return res.status(409).json({
        success: false,
        error: {
          code: 'TOURNAMENT_CLOSED',
          message: 'Completed Or Cancelled Tournaments Cannot Accept Dinner-Break Pre-Orders',
        },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawItems = body.items ?? body.menu_items;
    const hasCatalogMenuItems = Array.isArray(rawItems)
      && rawItems.some((it) => it && typeof it === 'object' && (it.menu_item_id || it.id) && !it.name && !it.title);

    // Path A: Server-authoritative catalog menu item KDS order (P4-19)
    if (hasCatalogMenuItems) {
      let matchedEntry = null;
      let activeMembers = [];

      if (caller.kind === 'player' && caller.user) {
        const callerUserId = String(caller.user.id);
        const [entriesRes, membersRes] = await Promise.all([
          pagedQuery(() =>
            sb
              .from('commander_tournament_entries')
              .select('id, tournament_id, player_id, player_name, table_number, seat_number, status, metadata')
              .eq('tournament_id', tournamentId)
              .neq('status', 'cancelled'),
          ),
          sb
            .from('commander_members')
            .select('id, user_id, first_name, last_name, membership_status')
            .eq('venue_id', venueId)
            .eq('user_id', callerUserId)
            .limit(20),
        ]);

        if (entriesRes.error) throw entriesRes.error;
        if (membersRes.error) throw membersRes.error;

        activeMembers = (Array.isArray(membersRes.data) ? membersRes.data : []).filter(
          (m) => m && !['banned', 'suspended', 'self_excluded'].includes(String(m.membership_status || '').toLowerCase()),
        );
        const memberIdSet = new Set(activeMembers.map((m) => String(m.id)).filter(Boolean));
        const memberFullNames = new Set(
          activeMembers
            .map((m) => `${m.first_name || ''} ${m.last_name || ''}`.trim().toLowerCase())
            .filter(Boolean),
        );

        const allEntries = Array.isArray(entriesRes.data) ? entriesRes.data : [];
        matchedEntry = allEntries.find((ent) => {
          if (!ent || String(ent.status || '').toLowerCase() === 'cancelled') return false;
          if (ent.player_id && String(ent.player_id) === callerUserId) return true;
          const metaMemberId = ent.metadata && typeof ent.metadata === 'object' ? ent.metadata.member_id : null;
          if (metaMemberId && memberIdSet.has(String(metaMemberId))) return true;
          const eName = String(ent.player_name || '').trim().toLowerCase();
          if (eName && memberFullNames.has(eName)) return true;
          return false;
        });

        if (!matchedEntry) {
          return res.status(403).json({
            success: false,
            error: {
              code: 'TOURNAMENT_ENTRY_REQUIRED',
              message: 'Active Tournament Entry Is Required To Submit A Dinner-Break Pre-Order',
            },
          });
        }
      }

      const verifiedOrder = await resolveVerifiedMenuOrder(sb, venueId, rawItems);
      if (verifiedOrder.error) {
        return res.status(verifiedOrder.error.status || 400).json({
          success: false,
          error: {
            code: verifiedOrder.error.code || 'INVALID_MENU_ITEMS',
            message: verifiedOrder.error.message || 'Invalid Menu Items',
          },
        });
      }

      const rawWave = sanitizeText(body.pickup_wave || 'wave_1', 40).toLowerCase().replace(/\s+/g, '_');
      const normalizedWave = /^[123]$/.test(rawWave) ? `wave_${rawWave}` : rawWave;
      const pickupWave = ALLOWED_PICKUP_WAVES.has(normalizedWave) ? normalizedWave : 'wave_1';
      const rawPayment = sanitizeText(body.payment_method || DEFAULT_PAYMENT_METHOD, 24).toLowerCase();
      const paymentMethod = rawPayment === 'comps'
        ? 'comps'
        : normalizeCashTxPaymentMethod(rawPayment, DEFAULT_PAYMENT_METHOD);
      const specialInstructions = sanitizeText(body.special_instructions || body.notes || '', 240);

      const memberDisplayName = activeMembers[0]
        ? `${activeMembers[0].first_name || ''} ${activeMembers[0].last_name || ''}`.trim()
        : '';
      const playerName =
        sanitizeText(matchedEntry?.player_name || memberDisplayName || body.player_name || 'Tournament Player', 100)
        || 'Tournament Player';
      const resolvedTable = matchedEntry?.table_number ?? (body.table_number ? Number(body.table_number) : null);
      const resolvedSeat = matchedEntry?.seat_number ?? (body.seat_number ? Number(body.seat_number) : null);

      const orderNote = specialInstructions
        ? `[Dinner ${pickupWave.toUpperCase()}] ${verifiedOrder.summaryNote} - ${specialInstructions}`.slice(0, 500)
        : `[Dinner ${pickupWave.toUpperCase()}] ${verifiedOrder.summaryNote}`.slice(0, 500);

      const detailsPayload = {
        order_kind: 'tournament_dinner_preorder',
        tournament_id: tournamentId,
        tournament_name: tournament.name || 'Tournament',
        player_name: playerName,
        table_number: resolvedTable,
        seat_number: resolvedSeat,
        pickup_wave: pickupWave,
        payment_method: paymentMethod,
        special_instructions: specialInstructions,
        items: verifiedOrder.verifiedItems,
        subtotal_cents: verifiedOrder.subtotalCents,
      };

      const { data: created, error: insertErr } = await sb
        .from('commander_service_requests')
        .insert({
          venue_id: venueId,
          player_id: caller.kind === 'player' && caller.user ? caller.user.id : (UUID_RE.test(String(body.player_id || '')) ? String(body.player_id) : null),
          request_type: 'food',
          status: 'pending',
          kds_status: 'queued',
          menu_items: verifiedOrder.verifiedItems,
          subtotal_cents: verifiedOrder.subtotalCents,
          comp_deducted_cents: 0,
          cash_due_cents: verifiedOrder.subtotalCents,
          notes: orderNote,
          details: detailsPayload,
        })
        .select('id, status, kds_status, subtotal_cents, menu_items, details, created_at')
        .maybeSingle();

      if (insertErr) throw insertErr;
      if (!created) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Create Dinner-Break Pre-Order' },
        });
      }

      fireServerVenuePulse(venueId, ['tournaments', 'services']);

      return res.status(201).json({
        success: true,
        data: {
          preorder_id: created.id,
          order: created,
          status: created.status || 'pending',
          pickup_wave: pickupWave,
          payment_method: paymentMethod,
          table_number: resolvedTable,
          seat_number: resolvedSeat,
          subtotal_cents: verifiedOrder.subtotalCents,
          items: verifiedOrder.verifiedItems,
        },
      });
    }

    // Path B: Direct staggered pickup wave order with comp deduction (P2-23)
    const parsedItems = sanitizeOrderItems(rawItems);
    if (!parsedItems) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'At Least One Valid Menu Item Is Required' },
      });
    }

    const paymentMethod = String(body.payment_method || 'comps').trim().toLowerCase();
    if (!ALLOWED_PAYMENT_METHODS.has(paymentMethod)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Payment Method Must Be Comps, Prepaid, Or Cash At Counter' },
      });
    }

    const explicitAmountCents = body.amount_cents !== undefined && body.amount_cents !== null
      ? Math.round(Number(body.amount_cents))
      : parsedItems.computedTotalCents;
    if (!Number.isInteger(explicitAmountCents) || explicitAmountCents < 0 || explicitAmountCents > 500_000) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Order Amount' },
      });
    }
    const amountCents = Math.max(explicitAmountCents, parsedItems.computedTotalCents);

    let pickupWave = body.pickup_wave !== undefined && body.pickup_wave !== null && body.pickup_wave !== ''
      ? parseInt(String(body.pickup_wave).replace(/^wave_/i, ''), 10)
      : null;
    if (pickupWave !== null && (!Number.isInteger(pickupWave) || pickupWave < 1 || pickupWave > 10)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Pickup Wave Must Be Between 1 And 10' },
      });
    }
    if (pickupWave === null) {
      const { data: waveRows, error: waveErr } = await pagedQuery(() =>
        sb
          .from('commander_dinner_preorders')
          .select('id, pickup_wave, status')
          .eq('venue_id', venueId)
          .eq('tournament_id', tournamentId)
          .neq('status', 'cancelled'),
      );
      if (waveErr) {
        console.warn('[dinner-preorders] wave load warning:', waveErr.message || waveErr);
        pickupWave = 1;
      } else {
        pickupWave = selectBalancedPickupWave(waveRows || []).wave;
      }
    }

    let resolvedPlayerId = caller.kind === 'player' && caller.user
      ? caller.user.id
      : (UUID_RE.test(String(body.player_id || '')) ? String(body.player_id) : null);
    let resolvedMemberId = UUID_RE.test(String(body.member_id || '')) ? String(body.member_id) : null;
    let memberRow = null;

    if (caller.kind === 'player' && caller.user) {
      const { data: byUser, error: mErr } = await sb
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, comp_balance, membership_status')
        .eq('venue_id', venueId)
        .eq('user_id', caller.user.id)
        .limit(1)
        .maybeSingle();
      if (mErr) {
        console.error('[dinner-preorders] player member lookup error:', mErr.message || mErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Member Profile' },
        });
      }
      if (byUser) {
        memberRow = byUser;
        resolvedMemberId = byUser.id;
      } else {
        resolvedMemberId = null;
      }
    } else if (resolvedMemberId) {
      const { data: byId, error: mErr } = await sb
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, comp_balance, membership_status')
        .eq('venue_id', venueId)
        .eq('id', resolvedMemberId)
        .maybeSingle();
      if (mErr) {
        console.error('[dinner-preorders] staff member lookup error:', mErr.message || mErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Member Profile' },
        });
      }
      if (!byId) {
        return res.status(404).json({
          success: false,
          error: { code: 'MEMBER_NOT_FOUND', message: 'Member Not Found At This Venue' },
        });
      }
      memberRow = byId;
      resolvedPlayerId = resolvedPlayerId || byId.user_id || null;
    }

    const derivedName = memberRow
      ? `${memberRow.first_name || ''} ${memberRow.last_name || ''}`.trim()
      : '';
    const playerName = String(body.player_name || derivedName || 'Tournament Player').trim().slice(0, 120);
    const tableNumber = body.table_number !== undefined && body.table_number !== null && body.table_number !== ''
      ? Math.max(1, parseInt(body.table_number, 10) || 1)
      : null;
    const seatNumber = body.seat_number !== undefined && body.seat_number !== null && body.seat_number !== ''
      ? Math.max(1, parseInt(body.seat_number, 10) || 1)
      : null;

    const orderId = UUID_RE.test(String(req.headers?.['x-idempotency-key'] || ''))
      ? String(req.headers['x-idempotency-key'])
      : crypto.randomUUID();

    let deductedCompDollars = 0;
    if (paymentMethod === 'comps' && amountCents > 0) {
      if (!memberRow || !resolvedMemberId) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'MEMBER_REQUIRED_FOR_COMPS',
            message: 'A Linked Club Member Account Is Required To Pay With Comps',
          },
        });
      }
      const amountDollars = Math.round(amountCents) / 100;
      const availableComps = Number(memberRow.comp_balance) || 0;
      if (availableComps + 1e-6 < amountDollars) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INSUFFICIENT_COMPS',
            message: 'Insufficient Comp Balance For Dinner Pre-Order',
          },
        });
      }

      const staffUuid = caller.kind === 'staff' && UUID_RE.test(String(caller.staff.id || ''))
        ? caller.staff.id
        : null;
      const { error: compErr } = await sb.rpc('commander_txn_award_comp', {
        p_member_id: resolvedMemberId,
        p_venue_id: venueId,
        p_log_amount: -amountDollars,
        p_comp_delta: -amountDollars,
        p_time_delta: 0,
        p_earned_delta: 0,
        p_redeemed_delta: amountDollars,
        p_type: 'redeem',
        p_reason: `Dinner Break Pre-Order (Wave ${pickupWave})`,
        p_authorized_by: caller.kind === 'staff' ? (caller.staff.display_name || 'Staff') : 'Player Self-Order',
        p_authorized_pin: false,
        p_processed_by: staffUuid,
        p_comp_category: 'food_beverage',
        p_notes: `tournament:${tournamentId}|order:${orderId}`,
        p_idempotency_key: `dinner-preorder:${orderId}`,
      });

      if (compErr) {
        console.error('[dinner-preorders] comp deduction failed:', compErr.message || compErr);
        const insufficient = /insufficient|balance|negative/i.test(String(compErr.message || ''));
        return res.status(insufficient ? 400 : 500).json({
          success: false,
          error: {
            code: insufficient ? 'INSUFFICIENT_COMPS' : 'COMP_DEDUCTION_FAILED',
            message: insufficient
              ? 'Insufficient Comp Balance For Dinner Pre-Order'
              : 'Could Not Deduct Comp Balance - Please Try Again',
          },
        });
      }
      deductedCompDollars = amountDollars;
    }

    const nowIso = new Date().toISOString();
    const { data: created, error: insErr } = await sb
      .from('commander_dinner_preorders')
      .insert({
        id: orderId,
        venue_id: venueId,
        tournament_id: tournamentId,
        member_id: resolvedMemberId,
        player_id: resolvedPlayerId,
        player_name: playerName,
        table_number: tableNumber,
        seat_number: seatNumber,
        pickup_wave: pickupWave,
        items: parsedItems.items,
        payment_method: paymentMethod,
        amount_cents: amountCents,
        status: 'ordered',
        notes: body.notes ? String(body.notes).trim().slice(0, 240) : null,
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select('*')
      .maybeSingle();

    if (insErr || !created) {
      if (deductedCompDollars > 0 && resolvedMemberId) {
        const { error: refundErr } = await sb.rpc('commander_txn_award_comp', {
          p_member_id: resolvedMemberId,
          p_venue_id: venueId,
          p_log_amount: deductedCompDollars,
          p_comp_delta: deductedCompDollars,
          p_time_delta: 0,
          p_earned_delta: 0,
          p_redeemed_delta: -deductedCompDollars,
          p_type: 'void',
          p_reason: 'Refund For Failed Dinner Pre-Order Insert',
          p_authorized_by: 'System Rollback',
          p_authorized_pin: false,
          p_processed_by: null,
          p_comp_category: 'food_beverage',
          p_notes: `rollback:${orderId}`,
          p_idempotency_key: `dinner-preorder-rollback:${orderId}`,
        });
        if (refundErr) {
          console.error('[dinner-preorders] CRITICAL comp rollback failure:', refundErr.message || refundErr);
        }
      }
      console.error('[dinner-preorders] insert failed:', insErr?.message || insErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Place Dinner Pre-Order' },
      });
    }

    fireServerVenuePulse(venueId, ['tournaments', 'services']);

    return res.status(201).json({
      success: true,
      data: {
        order: created,
        deducted_comp_dollars: deductedCompDollars,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[dinner-preorders] unexpected error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
