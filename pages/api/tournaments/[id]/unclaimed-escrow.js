// @ts-check
/**
 * Unclaimed Prize Escrow Closeout Gate API (P5-02)
 * GET  /api/commander/tournaments/[id]/unclaimed-escrow
 * POST /api/commander/tournaments/[id]/unclaimed-escrow
 *
 * Security: `guardStaff` + `MANAGER_ROLES` + `denyCrossVenue` + `applyRateLimit`.
 *
 * - GET: lists escrowed unclaimed prizes for the tournament + closeout gate status.
 * - POST `action: 'escrow'`: transfers unpaid winning entries into
 *   `commander_unclaimed_prize_escrow` (`status: 'escrowed'`) with audit trail.
 * - POST `action: 'claim'`: marks an escrowed prize `status: 'claimed'` when
 *   disbursed at the cage (`payout_transaction_id`).
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { MANAGER_ROLES, denyUnlessRole } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { logAction } from '../../../../src/lib/commander/audit';
import {
  summarizeEscrowLiability,
  evaluateCloseoutEscrowGate,
} from '../../../../src/lib/commander/unclaimedPrizeEscrow';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/unclaimed-escrow');
    _supabase = createClient(url, key);
  }
  return _supabase;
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

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Unclaimed Prize Escrow')) return;

    const tournamentId = String(req.query?.id || '').trim();
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Is Required' },
      });
    }

    const supabase = getSupabase();
    const { data: tournament, error: tErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id, name, status')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr || !tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, tournament, 'Unclaimed Prize Escrow')) return;

    if (req.method === 'GET') {
      const [escrowRes, entriesRes] = await Promise.all([
        supabase
          .from('commander_unclaimed_prize_escrow')
          .select('id, venue_id, tournament_id, entry_id, member_id, player_name, finish_position, amount_dollars, status, notes, escrowed_by, escrowed_at, claimed_by, claimed_at, payout_transaction_id, created_at')
          .eq('tournament_id', tournamentId)
          .eq('venue_id', tournament.venue_id)
          .order('created_at', { ascending: false }),
        supabase
          .from('commander_tournament_entries')
          .select('id, player_id, player_name, finish_position, payout_position, payout_amount, payout_status, paid_at')
          .eq('tournament_id', tournamentId)
          .gt('payout_amount', 0),
      ]);

      if (escrowRes.error) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Load Unclaimed Prize Escrow Records' },
        });
      }

      const escrowRows = Array.isArray(escrowRes.data) ? escrowRes.data : [];
      const entries = Array.isArray(entriesRes.data) ? entriesRes.data : [];
      const summary = summarizeEscrowLiability(escrowRows);
      const closeoutGate = evaluateCloseoutEscrowGate({ entries, escrowRows });

      return res.status(200).json({
        success: true,
        data: {
          tournament_id: tournamentId,
          venue_id: tournament.venue_id,
          records: escrowRows,
          summary: {
            escrowed_total: summary.escrowedTotal,
            claimed_total: summary.claimedTotal,
            escrowed_count: summary.escrowedCount,
            claimed_count: summary.claimedCount,
          },
          closeout_gate: closeoutGate,
        },
      });
    }

    // POST
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'escrow').trim().toLowerCase();

    if (action === 'claim') {
      const escrowId = String(body.escrow_id || '').trim();
      const payoutTxId = String(body.payout_transaction_id || '').trim();
      if (!escrowId || !payoutTxId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'escrow_id And payout_transaction_id Are Required To Claim Escrowed Prize' },
        });
      }

      const { data: existing, error: readErr } = await supabase
        .from('commander_unclaimed_prize_escrow')
        .select('id, venue_id, tournament_id, entry_id, amount_dollars, status')
        .eq('id', escrowId)
        .eq('tournament_id', tournamentId)
        .eq('venue_id', tournament.venue_id)
        .maybeSingle();

      if (readErr || !existing) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Escrow Record Not Found' },
        });
      }
      if (existing.status !== 'escrowed') {
        return res.status(409).json({
          success: false,
          code: 'INVALID_ESCROW_STATUS',
          error: { code: 'INVALID_ESCROW_STATUS', message: `Cannot Claim Escrow Record In Status '${existing.status}'` },
        });
      }

      const nowIso = new Date().toISOString();
      const { data: updated, error: updErr } = await supabase
        .from('commander_unclaimed_prize_escrow')
        .update({
          status: 'claimed',
          claimed_by: staff.id ? String(staff.id) : null,
          claimed_at: nowIso,
          payout_transaction_id: payoutTxId,
        })
        .eq('id', escrowId)
        .eq('status', 'escrowed')
        .select('*')
        .maybeSingle();

      if (updErr || !updated) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Mark Escrowed Prize As Claimed' },
        });
      }

      if (existing.entry_id) {
        const { error: entryUpdErr } = await supabase
          .from('commander_tournament_entries')
          .update({
            payout_status: 'paid',
            paid_at: nowIso,
            paid_by: staff.id ? String(staff.id) : null,
          })
          .eq('id', existing.entry_id)
          .eq('tournament_id', tournamentId);
        if (entryUpdErr) {
          console.warn('[unclaimed-escrow] entry paid status update failed:', entryUpdErr.message || entryUpdErr);
        }
      }

      try {
        await logAction(
          { action: 'unclaimed_prize_escrow_claimed', category: 'tournament' },
          {
            venueId: tournament.venue_id,
            staffId: staff.id || null,
            actorType: 'staff',
            targetType: 'tournament',
            targetId: tournamentId,
            metadata: {
              escrow_id: escrowId,
              entry_id: existing.entry_id,
              amount_dollars: existing.amount_dollars,
              payout_transaction_id: payoutTxId,
            },
          },
        );
      } catch {
        // non-fatal
      }

      return res.status(200).json({ success: true, data: updated });
    }

    if (action !== 'escrow') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: "Action Must Be 'Escrow' Or 'Claim'" },
      });
    }

    // Transfer unpaid winning entries into unclaimed prize escrow
    const requestedEntryIds = Array.isArray(body.entry_ids)
      ? body.entry_ids.map((id) => String(id).trim()).filter(Boolean)
      : (body.entry_id ? [String(body.entry_id).trim()] : []);
    const reason = String(body.reason || 'Winner Departed Before Cage Collection').trim().slice(0, 300);

    const [entriesRes, existingEscrowRes] = await Promise.all([
      supabase
        .from('commander_tournament_entries')
        .select('id, player_id, player_name, finish_position, payout_position, payout_amount, payout_status, paid_at')
        .eq('tournament_id', tournamentId)
        .gt('payout_amount', 0),
      supabase
        .from('commander_unclaimed_prize_escrow')
        .select('id, entry_id, status, amount_dollars')
        .eq('tournament_id', tournamentId)
        .eq('venue_id', tournament.venue_id),
    ]);

    if (entriesRes.error) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Tournament Winning Entries' },
      });
    }

    const alreadyEscrowed = new Set(
      (existingEscrowRes.data || [])
        .filter((r) => r.status === 'escrowed' || r.status === 'claimed')
        .map((r) => String(r.entry_id))
    );

    const candidates = (entriesRes.data || []).filter((e) => {
      if (String(e.payout_status || '').toLowerCase() === 'paid' || e.paid_at) return false;
      if (alreadyEscrowed.has(String(e.id))) return false;
      if (requestedEntryIds.length > 0 && !requestedEntryIds.includes(String(e.id))) return false;
      return Number(e.payout_amount) > 0;
    });

    if (candidates.length === 0) {
      return res.status(409).json({
        success: false,
        code: 'NO_ELIGIBLE_UNPAID_ENTRIES',
        error: {
          code: 'NO_ELIGIBLE_UNPAID_ENTRIES',
          message: 'No Unpaid Un-Escrowed Winning Entries Found To Escrow',
        },
      });
    }

    const nowIso = new Date().toISOString();
    const rowsToInsert = candidates.map((e) => ({
      venue_id: tournament.venue_id,
      tournament_id: tournamentId,
      entry_id: e.id,
      member_id: e.player_id || null,
      player_name: e.player_name || 'Unknown Player',
      finish_position: e.finish_position ?? e.payout_position ?? null,
      amount_dollars: Math.round(Number(e.payout_amount) * 100) / 100,
      status: 'escrowed',
      notes: reason,
      escrowed_by: staff.id ? String(staff.id) : null,
      escrowed_at: nowIso,
    }));

    const { data: inserted, error: insErr } = await supabase
      .from('commander_unclaimed_prize_escrow')
      .insert(rowsToInsert)
      .select('*');

    if (insErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Escrow Unclaimed Prizes' },
      });
    }

    const totalEscrowedAmount = Math.round(rowsToInsert.reduce((s, r) => s + r.amount_dollars, 0) * 100) / 100;

    try {
      await logAction(
        { action: 'unclaimed_prize_escrowed', category: 'tournament' },
        {
          venueId: tournament.venue_id,
          staffId: staff.id || null,
          actorType: 'staff',
          targetType: 'tournament',
          targetId: tournamentId,
          metadata: {
            count: rowsToInsert.length,
            total_amount: totalEscrowedAmount,
            entry_ids: rowsToInsert.map((r) => r.entry_id),
            notes: reason,
          },
        },
      );
    } catch {
      // non-fatal
    }

    return res.status(201).json({
      success: true,
      data: {
        escrowed: Array.isArray(inserted) ? inserted : rowsToInsert,
        count: rowsToInsert.length,
        total_amount: totalEscrowedAmount,
      },
    });
  } catch (err) {
    reportApiError(err, req);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Unclaimed Prize Escrow Operation Failed' },
    });
  }
}
