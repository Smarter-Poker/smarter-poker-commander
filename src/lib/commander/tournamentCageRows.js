import { isEntryPaid, entryPayoutStatus } from './payoutPayments';
import { entryTotalInvested } from './taxEvents';

// Mystery prizes remain a cage liability. Table-paid bounties do not.
export function tournamentJournalPool(event, collected, bountyPool) {
    const amount = (Number(collected) || 0) + (event?.tournament_type === 'mystery_bounty' ? Number(bountyPool) || 0 : 0);
    return Math.round((amount + Number.EPSILON) * 100) / 100;
}

// Keep the ladder separate from cash handed over at the cage. Fixed/PKO
// knockouts were already paid at the table and are never added here.
export function tournamentCageGross(event, entry, placePrize = entry?.payout_amount) {
    const credit = event?.tournament_type === 'mystery_bounty'
        ? Math.max(0, Number(entry?.bounty_winnings ?? entry?.metadata?.bounty_winnings) || 0) : 0;
    return Math.round(((Number(placePrize) || 0) + credit + Number.EPSILON) * 100) / 100;
}

// Re-entry clears a previous finish position, not that entry's earned draw.
// Results and Payouts must use the same recorded entries for cage settlement.
export function tournamentCageRows(tournamentInfo, entries) {
    const mystery = tournamentInfo?.tournament_type === 'mystery_bounty';
    return (entries || [])
        .filter(e => !mystery || ['winner','eliminated','cashed'].includes(e.status))
        .map(e => mystery ? { ...e, payout_amount: tournamentCageGross(tournamentInfo,e) } : e)
        .filter(e => e.status !== 'cancelled' && Number(e.payout_amount) > 0)
        .map(e => ({
            entry_id: e.id,
            player_id: e.player_id || null,
            member_id: e.member_id || null,
            tournament_name: tournamentInfo?.name || 'Tournament',
            player_name: e.profiles?.display_name || e.player_name || 'Player',
            position: Number(e.payout_position) || Number(e.finish_position) || null,
            amount: Number(e.payout_amount) || 0,
            invested: entryTotalInvested(tournamentInfo, e),
            paid: isEntryPaid(e),
            paid_at: e.paid_at || null,
            payout_status: entryPayoutStatus(e),
            projected: false
        }))
        .sort((a, b) => (a.position || 9999) - (b.position || 9999));
}
