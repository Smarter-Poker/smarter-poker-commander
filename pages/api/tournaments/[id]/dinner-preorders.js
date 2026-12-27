/**
 * Zero-DDL Tournament Dinner-Break Pre-Order KDS API
 * Phase 4 Lane C - Item P4-19
 *
 * GET  /api/commander/tournaments/[id]/dinner-preorders
 *      - Authenticated player (`guardUser`) reads their own dinner pre-orders for this tournament.
 *      - Authenticated venue staff (`verifyStaffSession`) reads the full wave list & counts for KDS prep.
 *
 * POST /api/commander/tournaments/[id]/dinner-preorders
 *      - Authenticated player (`guardUser`) with a verified non-cancelled entry in `commander_tournament_entries`
 *        (matched by `player_id` or `commander_members` at `venue_id`).
 *      - Validates ordered items & server-authoritative catalog prices via `resolveVerifiedMenuOrder`
 *        (never trusting client-supplied prices).
 *      - Inserts a KDS food ticket into `commander_service_requests` (`order_kind: 'tournament_dinner_preorder'`).
 *
 * Rule 0: Zero em-dashes or en-dashes anywhere.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardUser, verifyStaffSession } from '../../../../src/lib/commander/auth';
import { CASHIER_VIEW_ROLES, SUPERVISOR_ROLES, denyUnlessRole } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { DEFAULT_PAYMENT_METHOD, normalizeCashTxPaymentMethod } from '../../../../src/lib/commander/paymentMethods';
import { resolveVerifiedMenuOrder } from '../../services/request';

const DINNER_WAVE_STAFF_ROLES = Array.from(new Set([...SUPERVISOR_ROLES, ...CASHIER_VIEW_ROLES]));
const ALLOWED_PICKUP_WAVES = new Set(['wave_1', 'wave_2', 'wave_3', 'dinner_break', 'next_break']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/dinner-preorders');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sanitizeText(raw, maxLen = 200) {
  return String(raw ?? '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function formatPreorderRow(row) {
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
    items,
    created_at: row.created_at || null,
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const tournamentId = typeof req.query?.id === 'string' ? req.query.id.trim() : '';
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Is Required' },
      });
    }

    const sb = getSupabase();
    const { data: tourney, error: tourneyErr } = await sb
      .from('commander_tournaments')
      .select('id, venue_id, name, status')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tourneyErr) throw tourneyErr;
    if (!tourney) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }

    if (req.method === 'GET') {
      let staff = null;
      const hasStaffHeader = Boolean(
        req.headers?.['x-staff-session']
        || req.headers?.['x-commander-api-key']
        || /^Bearer\s+cmd_live_/i.test(String(req.headers?.authorization || '')),
      );

      if (hasStaffHeader) {
        const staffAuth = await verifyStaffSession(req);
        if (!staffAuth?.error && staffAuth?.staff) {
          staff = staffAuth.staff;
        } else if (!req.headers?.authorization || /^Bearer\s+cmd_live_/i.test(String(req.headers?.authorization || ''))) {
          const errObj = staffAuth?.error || { status: 401, code: 'AUTH_REQUIRED', message: 'Authentication Required' };
          return res.status(errObj.status || 401).json({ success: false, error: errObj });
        }
      }

      if (staff) {
        if (denyUnlessRole(res, staff, DINNER_WAVE_STAFF_ROLES, 'Tournament Dinner-Break KDS Waves')) return;
        if (denyCrossVenue(res, staff, tourney, 'Tournament Dinner-Break KDS Waves')) return;

        const { data: rows, error: listErr } = await sb
          .from('commander_service_requests')
          .select('id, venue_id, player_id, request_type, status, kds_status, menu_items, subtotal_cents, details, created_at')
          .eq('venue_id', tourney.venue_id)
          .eq('request_type', 'food')
          .order('created_at', { ascending: true })
          .limit(500);

        if (listErr) throw listErr;

        const waveFilter = typeof req.query?.pickup_wave === 'string' ? req.query.pickup_wave.trim() : '';
        const preorders = (Array.isArray(rows) ? rows : [])
          .filter((r) => {
            const det = r?.details && typeof r.details === 'object' ? r.details : {};
            if (det.order_kind !== 'tournament_dinner_preorder') return false;
            if (String(det.tournament_id || '') !== String(tournamentId)) return false;
            if (waveFilter && String(det.pickup_wave || '') !== waveFilter) return false;
            return true;
          })
          .map(formatPreorderRow);

        const waveSummary = {};
        for (const p of preorders) {
          waveSummary[p.pickup_wave] = (waveSummary[p.pickup_wave] || 0) + 1;
        }

        return res.status(200).json({
          success: true,
          data: {
            tournament_id: tournamentId,
            venue_id: tourney.venue_id,
            preorders,
            wave_summary: waveSummary,
          },
        });
      }

      const user = await guardUser(req, res);
      if (!user) return;

      const { data: rows, error: playerErr } = await sb
        .from('commander_service_requests')
        .select('id, venue_id, player_id, request_type, status, kds_status, menu_items, subtotal_cents, details, created_at')
        .eq('venue_id', tourney.venue_id)
        .eq('player_id', user.id)
        .eq('request_type', 'food')
        .order('created_at', { ascending: false })
        .limit(100);

      if (playerErr) throw playerErr;

      const preorders = (Array.isArray(rows) ? rows : [])
        .filter((r) => {
          const det = r?.details && typeof r.details === 'object' ? r.details : {};
          return det.order_kind === 'tournament_dinner_preorder' && String(det.tournament_id || '') === String(tournamentId);
        })
        .map(formatPreorderRow);

      return res.status(200).json({
        success: true,
        data: {
          tournament_id: tournamentId,
          preorders,
        },
      });
    }

    // POST: Authenticated player dinner-break pre-order creation
    const user = await guardUser(req, res);
    if (!user) return;

    const tourneyStatus = String(tourney.status || '').toLowerCase();
    if (tourneyStatus === 'cancelled' || tourneyStatus === 'completed') {
      return res.status(409).json({
        success: false,
        error: {
          code: 'TOURNAMENT_CLOSED',
          message: 'Completed Or Cancelled Tournaments Cannot Accept Dinner-Break Pre-Orders',
        },
      });
    }

    const [entriesRes, membersRes] = await Promise.all([
      sb
        .from('commander_tournament_entries')
        .select('id, tournament_id, player_id, player_name, table_number, seat_number, status, metadata')
        .eq('tournament_id', tournamentId)
        .neq('status', 'cancelled')
        .limit(1000),
      sb
        .from('commander_members')
        .select('id, user_id, first_name, last_name, membership_status')
        .eq('venue_id', tourney.venue_id)
        .eq('user_id', user.id)
        .limit(20),
    ]);

    if (entriesRes.error) throw entriesRes.error;
    if (membersRes.error) throw membersRes.error;

    const activeMembers = (Array.isArray(membersRes.data) ? membersRes.data : []).filter(
      (m) => m && !['banned', 'suspended', 'self_excluded'].includes(String(m.membership_status || '').toLowerCase()),
    );
    const memberIdSet = new Set(activeMembers.map((m) => String(m.id)).filter(Boolean));
    const memberFullNames = new Set(
      activeMembers
        .map((m) => `${m.first_name || ''} ${m.last_name || ''}`.trim().toLowerCase())
        .filter(Boolean),
    );

    const allEntries = Array.isArray(entriesRes.data) ? entriesRes.data : [];
    const matchedEntry = allEntries.find((ent) => {
      if (!ent || String(ent.status || '').toLowerCase() === 'cancelled') return false;
      if (ent.player_id && String(ent.player_id) === String(user.id)) return true;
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

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawItems = body.items ?? body.menu_items;
    const verifiedOrder = await resolveVerifiedMenuOrder(sb, tourney.venue_id, rawItems);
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
    const pickupWave = ALLOWED_PICKUP_WAVES.has(rawWave) ? rawWave : 'wave_1';
    const rawPayment = sanitizeText(body.payment_method || DEFAULT_PAYMENT_METHOD, 24).toLowerCase();
    const paymentMethod = rawPayment === 'comps'
      ? 'comps'
      : normalizeCashTxPaymentMethod(rawPayment, DEFAULT_PAYMENT_METHOD);
    const specialInstructions = sanitizeText(body.special_instructions || body.notes || '', 240);

    const memberDisplayName = activeMembers[0]
      ? `${activeMembers[0].first_name || ''} ${activeMembers[0].last_name || ''}`.trim()
      : '';
    const playerName =
      sanitizeText(matchedEntry.player_name || memberDisplayName || body.player_name || 'Tournament Player', 100)
      || 'Tournament Player';

    const orderNote = specialInstructions
      ? `[Dinner ${pickupWave.toUpperCase()}] ${verifiedOrder.summaryNote} - ${specialInstructions}`.slice(0, 500)
      : `[Dinner ${pickupWave.toUpperCase()}] ${verifiedOrder.summaryNote}`.slice(0, 500);

    const detailsPayload = {
      order_kind: 'tournament_dinner_preorder',
      tournament_id: tournamentId,
      tournament_name: tourney.name || 'Tournament',
      player_name: playerName,
      table_number: matchedEntry.table_number ?? null,
      seat_number: matchedEntry.seat_number ?? null,
      pickup_wave: pickupWave,
      payment_method: paymentMethod,
      special_instructions: specialInstructions,
      items: verifiedOrder.verifiedItems,
      subtotal_cents: verifiedOrder.subtotalCents,
    };

    const { data: created, error: insertErr } = await sb
      .from('commander_service_requests')
      .insert({
        venue_id: tourney.venue_id,
        player_id: user.id,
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

    return res.status(201).json({
      success: true,
      data: {
        preorder_id: created.id,
        status: created.status || 'pending',
        pickup_wave: pickupWave,
        payment_method: paymentMethod,
        table_number: matchedEntry.table_number ?? null,
        seat_number: matchedEntry.seat_number ?? null,
        subtotal_cents: verifiedOrder.subtotalCents,
        items: verifiedOrder.verifiedItems,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/tournaments/[id]/dinner-preorders] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
