import { recordedRebuyFees } from '../../../../src/lib/commander/tournamentMoney';
/**
 * Tournament Reports API
 * GET /api/commander/tournaments/[id]/reports?type=registration|cashier|activity
 * Provides detailed reporting for TD operations
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
// Shared money math so the reports reconcile with the payouts screen.
import {
  collectedPrizePool,
  collectedBountyPool,
  bountyPortionPerEntry,
  effectivePrizePool
} from './payout';
import { mysteryPayouts } from '../../../../src/lib/commander/mysteryPayouts';
import { entryBountyValue, entryBountyWinnings, hasBounties } from '../../../../src/lib/commander/tournamentBounty';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';

import { isTournamentDirector } from '../../../../src/lib/commander/tournamentRoles';
import { readAllPages, sortRows } from '../../../../src/lib/commander/pagedRead';
import { computeTotalPausedMs } from './clock';
import { entryPlayerName } from '../../../../src/lib/commander/tournamentTicket';
import { prizePoolCounts, tournamentEntryTotal } from '../../../../src/lib/commander/prizePoolCounts';
import { entryMoneyDue, settlementOfEntry } from '../../../../src/lib/commander/tournamentBuyInSettlement';

const TOURNAMENT_CORRECTION_ACTIONS = ['ticket_correction', 'seat_correction', 'correct_chip_count'];

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]/reports');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

      const _staff = await guardStaff(req, res);
      if (!_staff) return;
      // 2026-12-10 (lane CMD-C): tournament money and tax figures are for the roles that see cage records
      // (owner, manager, admin, dual rate, floor, cashier). This route answered any staff session.
      if (denyUnlessRole(res, _staff, CASHIER_VIEW_ROLES, 'Tournament Money Reports')) return;

      res.setHeader('Cache-Control', 'private, no-store');

      if (req.method !== 'GET') {
          return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
      }

      const { id: tournamentId, type } = req.query;

      switch (type) {
          case 'registration': return registrationReport(req, res, tournamentId, _staff);
          case 'cashier': return cashierReport(req, res, tournamentId, _staff);
          case 'activity': return activityReport(req, res, tournamentId, _staff);
          case 'corrections': return await correctionReport(res, tournamentId, _staff);
          default:
              return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Select Registration, Cashier, Activity, Or Corrections' } });
      }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

/**
 * Registration Report - per-entry breakdown
 * Player name, seat, buy-in, payment method, cashier, timestamp
 */
async function registrationReport(req, res, tournamentId, staff) {
    try {
        const { data: tournament, error: tournamentErr } = await getSupabase()
            .from('commander_tournaments')
            // tournament_type, bounty_amount and settings are needed for the
            // bounty slice that is held out of the prize pool.
            .select('name, venue_id, tournament_type, buyin_amount, buyin_fee, bounty_amount, rebuy_amount, addon_amount, guaranteed_pool, actual_prizepool, settings, scheduled_start')
            .eq('id', tournamentId)
            .maybeSingle();

        if (tournamentErr) {
            console.error('[reports] Registration report tournament lookup error:', tournamentErr.message || tournamentErr);
            return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
        }

        if (!tournament) {
            return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
        }

        // Venue scope: this report carries player names, payment methods and
        // cashier attribution. See src/lib/commander/venueScope.js.
        if (denyCrossVenue(res, staff, tournament)) return;

        // payment_method and cashier_staff_id ARE real columns on
        // commander_tournament_entries (verified against the live schema
        // 2026-08-19); registration writes them, so the report surfaces them.
        //
        // bounty_value/bounty_winnings arrive with migration
        // 20260821130000_commander_entry_bounty_columns.sql. Selected optionally so
        // this report keeps working on a deploy that lands before it, in which
        // case the numbers come out of metadata instead.
        const BASE_ENTRY_COLUMNS = `
        commander_unlisted, id, player_id, player_name, status, table_number, seat_number,
        registration_method, payment_method, cashier_staff_id,
        rebuy_count, rebuy_fees, addon_taken, payout_amount, payout_status, paid_at, finish_position,
        registered_at, eliminated_at, current_chips,
        bounties_collected, metadata,
        profiles (id, display_name, avatar_url)`;

        const readEntriesWith = (columns) => readAllPages(
            () => getSupabase()
                .from('commander_tournament_entries')
                .select(columns)
                .eq('tournament_id', tournamentId),
            { maxRows: 50000 }
        ).then((r) => ({ data: sortRows(r.rows, [['registered_at', 'asc']]), error: null }), (err) => ({ data: null, error: err }));

        let { data: entries, error } = await readEntriesWith(
            `${BASE_ENTRY_COLUMNS}, bounty_value, bounty_winnings`
        );
        if (error && (error.code === '42703' || error.code === 'PGRST204' ||
            /column .* does not exist/i.test(String(error.message || '')))) {
            ({ data: entries, error } = await readEntriesWith(BASE_ENTRY_COLUMNS));
        }

        if (error) throw error;

        // Calculate summary. Prize pool rule (same as payout.js/eliminate.js):
        // collected = entries*buyin + rebuys*rebuy_amount + addons*addon_amount;
        // pool = actual_prizepool when set, else max(collected, guaranteed_pool).
        const nonCancelled = (entries || []).filter(e => e.status !== 'cancelled');
        const totalEntries = tournamentEntryTotal(prizePoolCounts(nonCancelled));
        const totalRebuys = nonCancelled.reduce((sum, e) => sum + (e.rebuy_count || 0), 0);
        const totalAddons = nonCancelled.filter(e => e.addon_taken).length;
        const buyinAmount = tournament?.buyin_amount || 0;
        const buyinFee = tournament?.buyin_fee || 0;
        const rebuyAmount = tournament?.rebuy_amount || 0;
        const addonAmount = tournament?.addon_amount || 0;
        let totalBuyins = 0;
        let houseFees = recordedRebuyFees(nonCancelled);
        const paymentBreakdown = {};
        for (const e of nonCancelled) {
            const due = entryMoneyDue(e, tournament);
            const settlement = settlementOfEntry(e, tournament);
            const entryLegs = Array.isArray(settlement?.legs)
                ? settlement.legs.filter((leg) => leg && leg.kind === 'entry')
                : [];
            totalBuyins = Math.round((totalBuyins + due) * 100) / 100;
            if (entryLegs.length > 0) {
                for (const leg of entryLegs) {
                    const legFee = Number(leg.fee) || 0;
                    const legAmt = Number(leg.amount) || 0;
                    const method = leg.payment_method || e.payment_method || 'unrecorded';
                    houseFees = Math.round((houseFees + legFee) * 100) / 100;
                    if (!paymentBreakdown[method]) paymentBreakdown[method] = { count: 0, amount: 0 };
                    paymentBreakdown[method].amount = Math.round((paymentBreakdown[method].amount + legAmt) * 100) / 100;
                }
                const primaryMethod = entryLegs[0]?.payment_method || e.payment_method || 'unrecorded';
                if (!paymentBreakdown[primaryMethod]) paymentBreakdown[primaryMethod] = { count: 0, amount: 0 };
                paymentBreakdown[primaryMethod].count += 1;
            } else {
                const feeEarned = due > 0 ? Math.min(buyinFee, due) : 0;
                houseFees = Math.round((houseFees + feeEarned) * 100) / 100;
                const method = due > 0
                    ? (e.payment_method || 'unrecorded')
                    : (settlement?.voucher_credit > 0 ? 'voucher' : 'no_cash_due');
                if (!paymentBreakdown[method]) paymentBreakdown[method] = { count: 0, amount: 0 };
                paymentBreakdown[method].count += 1;
                paymentBreakdown[method].amount = Math.round((paymentBreakdown[method].amount + due) * 100) / 100;
            }
        }
        const totalRebuyRevenue = Math.round((totalRebuys * rebuyAmount + recordedRebuyFees(nonCancelled)) * 100) / 100;
        const totalAddonRevenue = totalAddons * addonAmount;
        const totalRevenue = Math.round((totalBuyins + totalRebuyRevenue + totalAddonRevenue) * 100) / 100;
        // 2026-08-21 fix: the bounty slice of a bounty/PKO buy-in funds the
        // bounties, not the prize pool. It used to be counted as prize money,
        // so a $50 + $50 bounty event reported twice the prize pool it had.
        const poolCounts = prizePoolCounts(nonCancelled);
        const collectedPool = collectedPrizePool(tournament, poolCounts);
        const bountyPool = collectedBountyPool(tournament, poolCounts);
        const prizePool = effectivePrizePool(tournament, collectedPool);
        const overlay = Math.max(0, (Number(tournament?.guaranteed_pool) || 0) - collectedPool);

        // Bounty winnings per player, for the cage sheet. In a PKO this is the
        // cash half of every head that player knocked out; in a standard
        // bounty event it is knockouts * bounty_amount.
        const bountyLeaderboard = tournament.tournament_type === 'mystery_bounty'
            ? mysteryPayouts(nonCancelled).filter(r => r.bounty_winnings > 0 || r.knockouts > 0)
            : hasBounties(tournament)
            ? nonCancelled
                .map(e => ({
                    player_name: entryPlayerName(e),
                    player_id: e.player_id || null,
                    entry_id: e.id,
                    status: e.status || null,
                    finish_position: e.finish_position || null,
                    table_number: e.table_number || null,
                    seat_number: e.seat_number || null,
                    knockouts: Number(e.bounties_collected) || 0,
                    bounty_winnings: entryBountyWinnings(e),
                    bounty_value: entryBountyValue(tournament, e)
                }))
                .filter(r => r.knockouts > 0 || r.bounty_winnings > 0)
                .sort((a, b) => b.bounty_winnings - a.bounty_winnings || b.knockouts - a.knockouts)
            : [];
        // Compute the financial summary on the complete ledger, before display filtering.
        const listedEntries = (entries || []).filter(e => !e.commander_unlisted);
        const listedIds = new Set(listedEntries.map(e => e.id));
        const totalBountyWinnings = bountyLeaderboard.reduce((s, r) => s + r.bounty_winnings, 0);

        return res.status(200).json({
            success: true,
            data: {
                tournament_name: tournament?.name,
                tournament_date: tournament?.scheduled_start,
                entries: listedEntries,
                summary: {
                    total_entries: totalEntries,
                    total_rebuys: totalRebuys,
                    total_addons: totalAddons,
                    total_revenue: totalRevenue,
                    house_fees: houseFees,
                    prize_pool: prizePool,
                    collected_pool: collectedPool,
                    overlay,
                    buyin_amount: buyinAmount,
                    buyin_fee: buyinFee,
                    payment_breakdown: paymentBreakdown,
                    // Bounty accounting. bounty_pool is collected but held out
                    // of prize_pool; total_bounty_winnings is what has been
                    // paid out of it so far.
                    tournament_type: tournament?.tournament_type || null,
                    bounty_amount: tournament?.bounty_amount || 0,
                    bounty_per_entry: bountyPortionPerEntry(tournament),
                    bounty_pool: bountyPool,
                    total_bounty_winnings: totalBountyWinnings
                },
                bounty_leaderboard: bountyLeaderboard.filter(e => listedIds.has(e.entry_id))
            }
        });
    } catch (error) {
        console.warn('Registration report error:', error);
        return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
}

/**
 * Cashier Report - tournament cash reconciliation
 *
 * 2026-08-19: cashier_staff_id and payment_method ARE real columns on
 * commander_tournament_entries (verified against the live schema), and
 * registration writes both, so per-cashier attribution of entry buy-ins is
 * derivable and reported. Entries taken before the columns were populated
 * (or via self-registration) appear under the 'unattributed' bucket.
 */
async function cashierReport(req, res, tournamentId, staff) {
    try {
        const { data: tournament, error: tournamentErr } = await getSupabase()
            .from('commander_tournaments')
            .select('name, venue_id, buyin_amount, buyin_fee, rebuy_amount, addon_amount, scheduled_start')
            .eq('id', tournamentId)
            .maybeSingle();

        if (tournamentErr) {
            console.error('[reports] Cashier report tournament lookup error:', tournamentErr.message || tournamentErr);
            return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
        }

        if (!tournament) {
            return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
        }

        // Venue scope: this report carries player names, payment methods and
        // cashier attribution. See src/lib/commander/venueScope.js.
        if (denyCrossVenue(res, staff, tournament)) return;

        const { rows: rawCashierEntries } = await readAllPages(
            () => getSupabase()
                .from('commander_tournament_entries')
                .select(`
        id, player_name, registration_method, payment_method, cashier_staff_id, status,
        rebuy_count, rebuy_fees, addon_taken, registered_at, metadata,
        profiles (display_name)
      `)
                .eq('tournament_id', tournamentId),
            { maxRows: 50000 }
        );
        const entries = sortRows(rawCashierEntries, [['registered_at', 'asc']]);

        const buyinAmount = tournament?.buyin_amount || 0;
        const buyinFee = tournament?.buyin_fee || 0;

        const nonCancelled = (entries || []).filter(e => e.status !== 'cancelled');
        const entryCount = tournamentEntryTotal(prizePoolCounts(nonCancelled));
        const totalRebuys = nonCancelled.reduce((sum, e) => sum + (e.rebuy_count || 0), 0);
        const totalAddons = nonCancelled.filter(e => e.addon_taken).length;

        // Per-cashier split of authoritative ENTRY buy-ins collected (settlementOfEntry / entryMoneyDue)
        const byCashier = {};
        let totalCollected = 0;
        let totalFees = 0;
        for (const e of nonCancelled) {
            const key = e.cashier_staff_id || 'unattributed';
            if (!byCashier[key]) {
                byCashier[key] = {
                    cashier_staff_id: e.cashier_staff_id || null,
                    cashier_name: e.cashier_staff_id ? 'Staff Member' : 'Unattributed / Self-Reg',
                    entries: 0,
                    rebuys: 0,
                    addons: 0,
                    collected: 0,
                    fees: 0,
                    by_payment_method: {}
                };
            }
            const due = entryMoneyDue(e, tournament);
            const settlement = settlementOfEntry(e, tournament);
            const entryLegs = Array.isArray(settlement?.legs)
                ? settlement.legs.filter((leg) => leg && leg.kind === 'entry')
                : [];
            byCashier[key].entries += 1;
            byCashier[key].rebuys += Number(e.rebuy_count) || 0;
            byCashier[key].addons += e.addon_taken ? 1 : 0;
            byCashier[key].collected = Math.round((byCashier[key].collected + due) * 100) / 100;
            totalCollected = Math.round((totalCollected + due) * 100) / 100;

            if (entryLegs.length > 0) {
                for (const leg of entryLegs) {
                    const legFee = Number(leg.fee) || 0;
                    const legAmt = Number(leg.amount) || 0;
                    const method = leg.payment_method || e.payment_method || 'unrecorded';
                    byCashier[key].fees = Math.round((byCashier[key].fees + legFee) * 100) / 100;
                    totalFees = Math.round((totalFees + legFee) * 100) / 100;
                    byCashier[key].by_payment_method[method] = Math.round(((byCashier[key].by_payment_method[method] || 0) + legAmt) * 100) / 100;
                }
            } else {
                const feeEarned = due > 0 ? Math.min(buyinFee, due) : 0;
                byCashier[key].fees = Math.round((byCashier[key].fees + feeEarned) * 100) / 100;
                totalFees = Math.round((totalFees + feeEarned) * 100) / 100;
                if (due > 0) {
                    const method = e.payment_method || 'unrecorded';
                    byCashier[key].by_payment_method[method] = Math.round(((byCashier[key].by_payment_method[method] || 0) + due) * 100) / 100;
                }
            }
        }

        // Resolve cashier display names
        const cashierIds = Object.values(byCashier).map(c => c.cashier_staff_id).filter(Boolean);
        if (cashierIds.length > 0) {
            const { data: staffRows, error: staffRowsErr } = await getSupabase()
                .from('commander_staff')
                .select('id, display_name')
                .in('id', cashierIds);
            if (staffRowsErr) {
                console.error('[reports] Cashier staff names lookup error:', staffRowsErr.message || staffRowsErr);
            }
            for (const s of (staffRows || [])) {
                if (byCashier[s.id] && s.display_name) {
                    byCashier[s.id].cashier_name = s.display_name;
                }
            }
        }

        return res.status(200).json({
            success: true,
            data: {
                tournament_name: tournament?.name,
                tournament_date: tournament?.scheduled_start,
                cashiers: Object.values(byCashier),
                cashier_attribution_available: true,
                reconciliation_note: 'Cashier Attribution Covers Entry Buy-Ins Only. Rebuy And Add-On Cash Is Ledgered In commander_cash_transactions By The Rebuy/Add-On RPCs.',
                total_entries: entryCount,
                total_rebuys: totalRebuys,
                total_addons: totalAddons,
                buyin_amount: buyinAmount,
                buyin_fee: buyinFee,
                total_collected: totalCollected,
                total_fees: totalFees,
                // Rebuy and add-on cash is deliberately excluded from
                // total_collected so the number reconciles against the entry
                // drawer; the derivable side totals are exposed separately.
                rebuy_addon_cash_included: false,
                rebuy_fees: recordedRebuyFees(nonCancelled),
                rebuy_collected: Math.round((totalRebuys * (tournament?.rebuy_amount || 0) + recordedRebuyFees(nonCancelled)) * 100) / 100,
                addon_collected: totalAddons * (tournament?.addon_amount || 0)
            }
        });
    } catch (error) {
        console.warn('Cashier report error:', error);
        return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
}

/**
 * Activity Report - chronological event log
 * All registrations, eliminations, rebuys with timestamps
 */
async function activityReport(req, res, tournamentId, staff) {
    try {
        // This report read the entry list directly, with no tournament row and
        // therefore no way to tell whose event it was. The load exists solely
        // so the venue can be checked before any player name is returned.
        const { data: tournament, error: tournamentErr } = await getSupabase()
            .from('commander_tournaments')
            .select('id, venue_id, status, settings')
            .eq('id', tournamentId)
            .maybeSingle();

        if (tournamentErr) {
            console.error('[reports] Activity report tournament lookup error:', tournamentErr.message || tournamentErr);
            return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
        }

        if (!tournament) {
            return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
        }
        if (denyCrossVenue(res, staff, tournament)) return;

        const { rows: rawActivityEntries } = await readAllPages(
            () => getSupabase()
                .from('commander_tournament_entries')
                .select(`
        id, player_id, player_name, status, table_number, seat_number,
        rebuy_count, rebuy_fees, addon_taken, finish_position, payout_amount,
        registered_at, eliminated_at, current_chips,
        profiles (display_name, avatar_url)
      `)
                .eq('tournament_id', tournamentId),
            { maxRows: 50000 }
        );
        const entries = sortRows(rawActivityEntries, [['registered_at', 'asc']]);

        // Build activity timeline
        const activities = [];
        (entries || []).forEach(e => {
            const name = entryPlayerName(e, undefined, 'Unknown');

            // Registration event
            if (e.registered_at) {
                activities.push({
                    type: 'registration',
                    player_name: name,
                    player_id: e.player_id,
                    timestamp: e.registered_at,
                    details: `Registered At Table ${e.table_number || '?'}, Seat ${e.seat_number || '?'}`
                });
            }

            // Elimination event
            if (e.eliminated_at) {
                activities.push({
                    type: 'elimination',
                    player_name: name,
                    player_id: e.player_id,
                    timestamp: e.eliminated_at,
                    details: e.finish_position ? `Finished #${e.finish_position}` : 'Eliminated',
                    payout: e.payout_amount
                });
            }

            // Rebuy events (approximate - we only have count, not individual timestamps)
            if (e.rebuy_count > 0) {
                activities.push({
                    type: 'rebuy',
                    player_name: name,
                    player_id: e.player_id,
                    timestamp: e.registered_at, // Approximate
                    details: `${e.rebuy_count} Rebuy(s)`
                });
            }

            // Add-on event
            if (e.addon_taken) {
                activities.push({
                    type: 'addon',
                    player_name: name,
                    player_id: e.player_id,
                    timestamp: e.registered_at, // Approximate
                    details: 'Add-On Taken'
                });
            }
        });

        // Sort by timestamp descending
        activities.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

        const clockState = tournament?.settings?.clock_state || {};
        const pauseHistory = Array.isArray(clockState.pause_history) ? clockState.pause_history : [];
        const isPausedNow = tournament.status === 'paused';
        const totalPausedMs = computeTotalPausedMs(clockState, isPausedNow, Date.now());

        return res.status(200).json({
            success: true,
            data: {
                activities,
                total_events: activities.length,
                pause_history: pauseHistory,
                total_paused_ms: totalPausedMs,
                current_pause_reason: isPausedNow && typeof clockState.pause_reason === 'string' && clockState.pause_reason.trim()
                    ? clockState.pause_reason.trim()
                    : null,
            }
        });
    } catch (error) {
        try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
        console.warn('Activity report error:', error);
        return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
}

async function correctionReport(res, tournamentId, staff) {
    const db = getSupabase();
    const { data: event, error: eventError } = await db.from('commander_tournaments')
        .select('id, venue_id').eq('id', tournamentId).maybeSingle();
    if (eventError) throw eventError;
    if (!event) return res.status(404).json({ success: false, error: 'Tournament Not Found' });
    if (denyCrossVenue(res, staff, event)) return;

    const columns = 'id, action, staff_id, user_id, actor_name, created_at, changes, metadata';
    const query = () => db.from('commander_audit_logs').select(columns)
        .eq('venue_id', event.venue_id).eq('action_category', 'tournament')
        .order('created_at', { ascending: false }).limit(100);
    const [corrections, clock] = await Promise.all([
        query().in('action', TOURNAMENT_CORRECTION_ACTIONS).contains('metadata', { tournament_id: event.id }),
        query().eq('target_type', 'commander_tournaments').eq('target_id', event.id).like('action', 'clock_%')
    ]);
    if (corrections.error) throw corrections.error;
    if (clock.error) throw clock.error;

    const rows = [...(corrections.data || []), ...(clock.data || [])]
        .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at))
        .slice(0, 100)
        .map(row => ({
            id: row.id,
            action: row.action,
            at: row.created_at,
            actor: row.metadata?.staff_name || row.actor_name || row.staff_id || row.user_id || 'Staff',
            entry_id: row.metadata?.entry_id ?? null,
            player_name: row.metadata?.player_name ?? null,
            changes: row.changes,
            correction_id: row.metadata?.correction_id ?? null,
            move_id: row.metadata?.move_id ?? null,
            current_status: row.metadata?.current_status ?? null,
            can_restore_seat: Boolean(row.metadata?.current_status &&
                row.metadata.previous_status === row.metadata.current_status)
        }));
    return res.json({ success: true, data: { corrections: rows, can_correct: isTournamentDirector(staff) } });
}
