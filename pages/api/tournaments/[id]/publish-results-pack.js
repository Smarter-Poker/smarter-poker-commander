/**
 * 1-Click Post-Tournament Close & Publish Results Pack API (P6-20)
 * POST /api/commander/tournaments/[id]/publish-results-pack
 *
 * Validates tournament completion (or finalized payouts), builds:
 *   - Hendon Mob & GPI standardized export rows
 *   - ITM receipt & payout status summary
 *   - W-2G (>= $5,000 net win) compliance summary (zero raw TIN/SSN)
 *   - Public Club Recap JSON (zero PII: display names & payout amounts only)
 * Logs an immutable audit record via logAction.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { MANAGER_ROLES, denyUnlessRole } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { logAction } from '../../../../src/lib/commander/audit';

const W2G_NET_THRESHOLD_USD = 5000;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/publish-results-pack');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** @param {unknown} value */
function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * @param {unknown} rawName
 * @param {number} place
 */
function safePublicDisplayName(rawName, place) {
  const trimmed = String(rawName || '').trim();
  return trimmed || `Finisher #${place}`;
}

/**
 * @param {any} req
 * @param {any} res
 */
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Is Supported On Publish Results Pack' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Publish Tournament Results Pack')) return;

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
      .select('id, venue_id, name, status, variant, tournament_type, buyin_amount, buyin_fee, actual_prizepool, guaranteed_pool, final_payouts, current_entries, scheduled_start, ended_at')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Tournament Record' },
      });
    }
    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, tournament, 'Publish Tournament Results Pack')) return;

    const [entriesRes, taxRes] = await Promise.all([
      supabase
        .from('commander_tournament_entries')
        .select('id, player_id, player_name, finish_position, payout_position, payout_amount, payout_status, paid_at, total_invested, status, bounty_winnings, commander_unlisted')
        .eq('tournament_id', tournamentId),
      supabase
        .from('commander_tax_events')
        .select('id, entry_id, player_id, gross_amount, buy_in, net_amount, w2g_generated, withholding_required, tin_status, player_acknowledged')
        .eq('tournament_id', tournamentId)
        .eq('venue_id', tournament.venue_id),
    ]);

    if (entriesRes.error) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Tournament Entries' },
      });
    }
    if (taxRes.error) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Tournament Tax Events' },
      });
    }

    const allEntries = Array.isArray(entriesRes.data) ? entriesRes.data : [];
    const taxEvents = Array.isArray(taxRes.data) ? taxRes.data : [];

    const itmEntries = allEntries
      .filter((/** @type {any} */ e) => roundMoney(e.payout_amount) > 0)
      .sort((/** @type {any} */ a, /** @type {any} */ b) => {
        const posA = Number(a.payout_position ?? a.finish_position ?? 9999);
        const posB = Number(b.payout_position ?? b.finish_position ?? 9999);
        if (posA !== posB) return posA - posB;
        return roundMoney(b.payout_amount) - roundMoney(a.payout_amount);
      });

    const hasFinalPayouts =
      (Array.isArray(tournament.final_payouts) && tournament.final_payouts.length > 0)
      || itmEntries.length > 0;
    const isCompleted = String(tournament.status || '').toLowerCase() === 'completed';

    if (!isCompleted && !hasFinalPayouts) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'TOURNAMENT_NOT_COMPLETED',
          message: 'Tournament Must Be Completed Or Have Final Payouts Before Publishing Results Pack',
        },
      });
    }

    const eventDate = String(tournament.ended_at || tournament.scheduled_start || new Date().toISOString()).slice(0, 10);
    const buyinTotal = roundMoney((Number(tournament.buyin_amount) || 0) + (Number(tournament.buyin_fee) || 0));
    const entriesCount = Number(tournament.current_entries) || allEntries.filter((/** @type {any} */ e) => String(e.status || '').toLowerCase() !== 'cancelled').length;
    const prizePoolUsd = roundMoney(
      Number(tournament.actual_prizepool)
      || Number(tournament.guaranteed_pool)
      || itmEntries.reduce((/** @type {number} */ sum, /** @type {any} */ e) => sum + roundMoney(e.payout_amount), 0),
    );

    const taxByEntryId = new Map(taxEvents.filter((/** @type {any} */ t) => t.entry_id).map((/** @type {any} */ t) => [String(t.entry_id), t]));

    /** @type {any[]} */
    const hendonMobRows = [];
    /** @type {any[]} */
    const gpiRows = [];
    /** @type {any[]} */
    const publicFinishers = [];
    /** @type {any[]} */
    const unpaidEntries = [];
    /** @type {any[]} */
    const w2gEntries = [];
    let paidCount = 0;
    let totalPayoutsUsd = 0;

    itmEntries.forEach((/** @type {any} */ entry, /** @type {number} */ idx) => {
      const place = Number(entry.payout_position ?? entry.finish_position) || (idx + 1);
      const displayName = safePublicDisplayName(entry.player_name, place);
      const payoutUsd = roundMoney(entry.payout_amount);
      const bountyUsd = roundMoney(entry.bounty_winnings);
      const grossWinUsd = roundMoney(payoutUsd + bountyUsd);
      const totalInvestedUsd = roundMoney(entry.total_invested ?? buyinTotal);
      const netWinUsd = roundMoney(grossWinUsd - totalInvestedUsd);
      totalPayoutsUsd = roundMoney(totalPayoutsUsd + payoutUsd);

      const isPaid = String(entry.payout_status || '').toLowerCase() === 'paid' || Boolean(entry.paid_at);
      if (isPaid) {
        paidCount += 1;
      } else {
        unpaidEntries.push({
          entry_id: entry.id,
          place,
          player_name: displayName,
          payout_usd: payoutUsd,
          payout_status: entry.payout_status || 'pending',
        });
      }

      // Receipt and tax totals retain every payment. Results omit retired
      // identities and fixtures without changing any finish positions.
      if (!entry.commander_unlisted) {
        hendonMobRows.push({
          place,
          player_name: displayName,
          payout_usd: payoutUsd,
          currency: 'USD',
          event_name: tournament.name,
          event_date: eventDate,
          buyin_usd: buyinTotal,
          entries_count: entriesCount,
        });

        gpiRows.push({
          rank: place,
          player_name: displayName,
          prize_usd: payoutUsd,
          currency: 'USD',
          event_name: tournament.name,
          event_date: eventDate,
          variant: tournament.variant || 'NLH',
          buyin_usd: buyinTotal,
          total_entries: entriesCount,
        });

        // Public Club Recap: STRICTLY ZERO PII (display name + place + payout only)
        publicFinishers.push({
          place,
          display_name: displayName,
          payout_usd: payoutUsd,
        });
      }

      const taxRow = taxByEntryId.get(String(entry.id)) || null;
      if (netWinUsd >= W2G_NET_THRESHOLD_USD || taxRow) {
        w2gEntries.push({
          entry_id: entry.id,
          place,
          player_name: displayName,
          gross_usd: grossWinUsd,
          buyin_usd: totalInvestedUsd,
          net_win_usd: netWinUsd,
          w2g_generated: Boolean(taxRow?.w2g_generated),
          withholding_required: Boolean(taxRow?.withholding_required),
          tin_status: taxRow?.tin_status || 'pending',
          player_acknowledged: Boolean(taxRow?.player_acknowledged),
        });
      }
    });

    const w2gGeneratedCount = w2gEntries.filter((w) => w.w2g_generated).length;
    const itmReceiptSummary = {
      total_itm_count: itmEntries.length,
      paid_count: paidCount,
      unpaid_count: unpaidEntries.length,
      total_payouts_usd: totalPayoutsUsd,
      unpaid_entries: unpaidEntries,
    };

    const w2gSummary = {
      threshold_net_usd: W2G_NET_THRESHOLD_USD,
      required_count: w2gEntries.length,
      generated_count: w2gGeneratedCount,
      pending_count: w2gEntries.length - w2gGeneratedCount,
      entries: w2gEntries,
    };

    const publicClubRecap = {
      tournament_id: tournament.id,
      tournament_name: tournament.name,
      event_date: eventDate,
      variant: tournament.variant || 'NLH',
      tournament_type: tournament.tournament_type || 'freezeout',
      entries_count: entriesCount,
      prize_pool_usd: prizePoolUsd,
      finishers: publicFinishers,
    };

    const publishedAt = new Date().toISOString();
    const packHash = crypto
      .createHash('sha256')
      .update(JSON.stringify({
        tournament_id: tournament.id,
        venue_id: tournament.venue_id,
        hendon_mob_rows: hendonMobRows,
        total_payouts_usd: totalPayoutsUsd,
      }))
      .digest('hex');

    try {
      await logAction(
        { action: 'tournament_results_pack_published', category: 'tournament' },
        {
          venueId: tournament.venue_id,
          staffId: staff.id || null,
          actorType: 'staff',
          targetType: 'tournament',
          targetId: tournament.id,
          metadata: {
            pack_hash: packHash,
            itm_count: itmEntries.length,
            paid_count: paidCount,
            unpaid_count: unpaidEntries.length,
            w2g_required_count: w2gEntries.length,
            w2g_generated_count: w2gGeneratedCount,
            total_payouts_usd: totalPayoutsUsd,
            published_at: publishedAt,
          },
        },
      );
    } catch {
      // Non-fatal audit write failure
    }

    return res.status(200).json({
      success: true,
      data: {
        tournament_id: tournament.id,
        tournament_name: tournament.name,
        status: tournament.status,
        published_at: publishedAt,
        pack_hash: packHash,
        hendon_mob_rows: hendonMobRows,
        gpi_rows: gpiRows,
        itm_receipt_summary: itmReceiptSummary,
        w2g_summary: w2gSummary,
        public_club_recap: publicClubRecap,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed To Publish Tournament Results Pack' },
      });
    }
  }
}
