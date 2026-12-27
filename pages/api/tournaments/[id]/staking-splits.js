/**
 * Verified Tournament Staking / Action-Selling Ledger + Cage & IRS Form 5754 Split API
 * Phase 3 Wave 2 - Item #16
 *
 * GET  /api/commander/tournaments/[id]/staking-splits
 *      Lists all staking splits on the tournament and computes penny-exact Cage &
 *      IRS Form 5754 payout breakdowns for cashed/payable entries.
 * POST /api/commander/tournaments/[id]/staking-splits
 *      `add_split`    - validates `1 <= share_bps <= 10000`, `<= 100%` total sold,
 *                       and refuses writes once tournament registration is closed.
 *      `cancel_split` - cancels an active split before registration closes.
 *      `settle_entry` - locks & settles an entry's splits with penny-exact payout shares
 *                       and 24% Form 5754 / W-2G backup withholding amounts.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { CASHIER_VIEW_ROLES, SUPERVISOR_ROLES, denyUnlessRole } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { entryTotalInvested } from '../../../../src/lib/commander/taxEvents';
import {
  computeTournamentStakingPayoutSplit,
  isRegistrationLocked,
  validateStakingSplitSubmission,
} from '../../../../src/lib/commander/tournamentStakingSplit';

const STAKING_READ_ROLES = Array.from(new Set([...SUPERVISOR_ROLES, ...CASHIER_VIEW_ROLES]));
const STAKING_WRITE_ROLES = Array.from(new Set([...SUPERVISOR_ROLES, 'cashier']));

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/staking-splits');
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
    if (
      denyUnlessRole(
        res,
        staff,
        req.method === 'GET' ? STAKING_READ_ROLES : STAKING_WRITE_ROLES,
        'Tournament Staking & Form 5754 Ledger',
      )
    ) {
      return;
    }

    const tournamentId = typeof req.query?.id === 'string' ? req.query.id.trim() : '';
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Is Required' },
      });
    }

    const sb = getSupabase();
    const { data: tournament, error: tErr } = await sb
      .from('commander_tournaments')
      .select('id, venue_id, name, status, buyin_amount, buyin_fee, rebuy_amount, addon_amount, current_level, late_reg_open, late_registration_levels, settings')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, tournament, 'Tournament Staking & Form 5754 Ledger')) return;

    const normalizedTourney = {
      ...tournament,
      late_reg_closed: tournament.late_reg_open === false,
      late_reg_levels: tournament.late_registration_levels,
    };
    const registrationLocked = isRegistrationLocked(normalizedTourney);

    if (req.method === 'GET') {
      const [splitsRes, entriesRes] = await Promise.all([
        sb
          .from('commander_tournament_staking_splits')
          .select('id, venue_id, tournament_id, entry_id, seller_member_id, seller_player_id, seller_name, backer_member_id, backer_player_id, backer_name, backer_tin_last4, share_bps, markup, status, locked_at, payout_share_cents, withholding_cents, created_at')
          .eq('tournament_id', tournamentId)
          .order('created_at', { ascending: true })
          .limit(1000),
        sb
          .from('commander_tournament_entries')
          .select('id, player_id, player_name, total_invested, rebuy_count, addon_taken, payout_amount, bounty_winnings, status, metadata')
          .eq('tournament_id', tournamentId)
          .neq('status', 'cancelled')
          .limit(1000),
      ]);

      if (splitsRes.error) throw splitsRes.error;
      if (entriesRes.error) throw entriesRes.error;

      const splits = Array.isArray(splitsRes.data) ? splitsRes.data : [];
      const entries = Array.isArray(entriesRes.data) ? entriesRes.data : [];
      const entryMap = new Map(entries.map((e) => [String(e.id), e]));

      const splitsByEntry = new Map();
      for (const sp of splits) {
        const eid = String(sp.entry_id);
        if (!splitsByEntry.has(eid)) splitsByEntry.set(eid, []);
        splitsByEntry.get(eid).push(sp);
      }

      const entryWorksheets = [];
      for (const [eid, entrySplits] of splitsByEntry.entries()) {
        const entry = entryMap.get(eid);
        const grossDollars = (Number(entry?.payout_amount) || 0) + (Number(entry?.bounty_winnings) || 0);
        const grossPayoutCents = Math.max(0, Math.round(grossDollars * 100));
        const totalBuyinCents = Math.max(0, Math.round(entryTotalInvested(tournament, entry || {}) * 100));
        const firstSplit = entrySplits[0];

        const calculation = computeTournamentStakingPayoutSplit({
          grossPayoutCents,
          totalBuyinCents,
          seller: {
            member_id: firstSplit?.seller_member_id || entry?.metadata?.member_id || null,
            player_id: firstSplit?.seller_player_id || entry?.player_id || null,
            name: firstSplit?.seller_name || entry?.player_name || 'Seller',
            tin_on_file: Boolean(entry?.metadata?.tin_on_file),
          },
          splits: entrySplits,
        });

        entryWorksheets.push({
          entry_id: eid,
          seller_name: firstSplit?.seller_name || entry?.player_name || 'Seller',
          splits: entrySplits,
          payout_worksheet: calculation,
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          tournament_id: tournamentId,
          venue_id: tournament.venue_id,
          registration_locked: registrationLocked,
          splits,
          entry_worksheets: entryWorksheets,
        },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'add_split').trim().toLowerCase();
    const nowIso = new Date().toISOString();

    if (action === 'add_split') {
      const entryId = String(body.entry_id || '').trim();
      if (!entryId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'entry_id Is Required' },
        });
      }

      const [entryRes, existingSplitsRes] = await Promise.all([
        sb
          .from('commander_tournament_entries')
          .select('id, player_id, player_name, status, metadata')
          .eq('id', entryId)
          .eq('tournament_id', tournamentId)
          .maybeSingle(),
        sb
          .from('commander_tournament_staking_splits')
          .select('id, share_bps, status')
          .eq('tournament_id', tournamentId)
          .eq('entry_id', entryId)
          .neq('status', 'cancelled')
          .limit(500),
      ]);

      if (entryRes.error) throw entryRes.error;
      if (existingSplitsRes.error) throw existingSplitsRes.error;
      if (!entryRes.data || entryRes.data.status === 'cancelled') {
        return res.status(404).json({
          success: false,
          error: { code: 'ENTRY_NOT_FOUND', message: 'Active Tournament Entry Not Found' },
        });
      }

      const validation = validateStakingSplitSubmission({
        tournament: normalizedTourney,
        existingSplits: existingSplitsRes.data || [],
        incomingSplit: body,
      });

      if (!validation.valid) {
        const status = validation.code === 'REGISTRATION_CLOSED_LOCK' ? 409 : 422;
        return res.status(status).json({
          success: false,
          error: {
            code: validation.code,
            message: validation.message,
          },
        });
      }

      const sellerName = String(body.seller_name || entryRes.data.player_name || 'Seller').trim().slice(0, 120);
      const { data: created, error: insertErr } = await sb
        .from('commander_tournament_staking_splits')
        .insert({
          venue_id: tournament.venue_id,
          tournament_id: tournamentId,
          entry_id: entryId,
          seller_member_id: body.seller_member_id || entryRes.data.metadata?.member_id || null,
          seller_player_id: body.seller_player_id || entryRes.data.player_id || null,
          seller_name: sellerName,
          backer_member_id: body.backer_member_id || null,
          backer_player_id: body.backer_player_id || null,
          backer_name: validation.backer_name,
          backer_tin_last4: validation.backer_tin_last4,
          share_bps: validation.share_bps,
          markup: validation.markup,
          status: 'active',
        })
        .select('id, venue_id, tournament_id, entry_id, seller_name, backer_name, backer_tin_last4, share_bps, markup, status, created_at')
        .maybeSingle();

      if (insertErr) throw insertErr;

      return res.status(201).json({
        success: true,
        data: {
          split: created,
          total_sold_bps: validation.total_sold_bps,
          seller_retained_bps: validation.seller_retained_bps,
        },
      });
    }

    if (action === 'cancel_split') {
      if (registrationLocked) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'REGISTRATION_CLOSED_LOCK',
            message: 'Staking Splits Cannot Be Cancelled After Tournament Registration Closes',
          },
        });
      }

      const splitId = String(body.split_id || '').trim();
      if (!splitId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'split_id Is Required' },
        });
      }

      const { data: cancelled, error: cancelErr } = await sb
        .from('commander_tournament_staking_splits')
        .update({ status: 'cancelled' })
        .eq('id', splitId)
        .eq('tournament_id', tournamentId)
        .eq('venue_id', tournament.venue_id)
        .eq('status', 'active')
        .select('id, status')
        .maybeSingle();

      if (cancelErr) throw cancelErr;
      if (!cancelled) {
        return res.status(404).json({
          success: false,
          error: { code: 'SPLIT_NOT_ACTIVE', message: 'Active Staking Split Not Found' },
        });
      }

      return res.status(200).json({
        success: true,
        data: { split: cancelled },
      });
    }

    if (action === 'settle_entry') {
      const entryId = String(body.entry_id || '').trim();
      if (!entryId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'entry_id Is Required' },
        });
      }

      const [entryRes, splitsRes] = await Promise.all([
        sb
          .from('commander_tournament_entries')
          .select('id, player_id, player_name, total_invested, rebuy_count, addon_taken, payout_amount, bounty_winnings, metadata')
          .eq('id', entryId)
          .eq('tournament_id', tournamentId)
          .maybeSingle(),
        sb
          .from('commander_tournament_staking_splits')
          .select('id, seller_member_id, seller_player_id, seller_name, backer_member_id, backer_player_id, backer_name, backer_tin_last4, share_bps, markup, status')
          .eq('tournament_id', tournamentId)
          .eq('entry_id', entryId)
          .neq('status', 'cancelled')
          .limit(500),
      ]);

      if (entryRes.error) throw entryRes.error;
      if (splitsRes.error) throw splitsRes.error;
      if (!entryRes.data) {
        return res.status(404).json({
          success: false,
          error: { code: 'ENTRY_NOT_FOUND', message: 'Tournament Entry Not Found' },
        });
      }

      const grossPayoutCents = body.gross_payout_cents !== undefined
        ? Math.max(0, Math.round(Number(body.gross_payout_cents) || 0))
        : Math.max(
            0,
            Math.round(((Number(entryRes.data.payout_amount) || 0) + (Number(entryRes.data.bounty_winnings) || 0)) * 100),
          );
      const totalBuyinCents = body.total_buyin_cents !== undefined
        ? Math.max(0, Math.round(Number(body.total_buyin_cents) || 0))
        : Math.max(0, Math.round(entryTotalInvested(tournament, entryRes.data) * 100));

      const activeSplits = Array.isArray(splitsRes.data) ? splitsRes.data : [];
      const worksheet = computeTournamentStakingPayoutSplit({
        grossPayoutCents,
        totalBuyinCents,
        seller: {
          member_id: entryRes.data.metadata?.member_id || null,
          player_id: entryRes.data.player_id || null,
          name: entryRes.data.player_name || 'Seller',
          tin_on_file: Boolean(body.seller_tin_on_file ?? entryRes.data.metadata?.tin_on_file),
        },
        splits: activeSplits,
      });

      for (const alloc of worksheet.allocations) {
        if (alloc.recipient_role === 'backer' && alloc.split_id) {
          const { error: updErr } = await sb
            .from('commander_tournament_staking_splits')
            .update({
              status: 'settled',
              locked_at: nowIso,
              payout_share_cents: alloc.gross_share_cents,
              withholding_cents: alloc.withholding_cents,
            })
            .eq('id', alloc.split_id)
            .eq('tournament_id', tournamentId)
            .eq('venue_id', tournament.venue_id);
          if (updErr) throw updErr;
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          entry_id: entryId,
          settled_at: nowIso,
          worksheet,
        },
      });
    }

    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_ACTION', message: 'Action Must Be add_split, cancel_split, Or settle_entry' },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/tournaments/[id]/staking-splits] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
