import {
  TOURNAMENT_RECEIPT_TEMPLATES, buildBuyinThermalPayload, buildSampleTournamentReceipt,
  buildCageZReportThermalPayload, buildThermalReceiptsForJob, buildVoidThermalPayload,
} from './receiptTemplates';
import { buildCashierThermalPayload } from '../../components/commander/cashier/cashierUtils';
import { buildCompReceiptPayload, buildRedemptionVoucherPayload } from '../../components/commander/comps/tabs/compsPrint';

import { buildTimeBillingThermalPayload } from './timeBillingReceipt';
import { buildPromoPayoutSlip } from './promoPayoutSlip';
import { buildFillReceiptConfig } from '../../components/commander/cashier/chipFillReceipt';
import { buildTournamentPayoutDueReceipt, buildTournamentPaidReceipt } from './tournamentPayoutReceipts';

const sampleNotice = 'SAMPLE ONLY - NO CASH VALUE';
const cashierTypes = ['buy_in', 'add_on', 'cash_out', 'time_purchase', 'membership', 'chip_fill', 'table_credit', 'promo_payout', 'void'];
const tournamentActions = [
  ['rebuy', 'rebuy'], ['addon', 'addon'], ['bounty', 'custom'], ['chop', 'payout'],
  ['chip_race', 'chip_race'], ['chip_race_summary', 'chip_race'],
];

export function buildCompleteReceiptSamples({ venueName, venueLogoUrl, timestamp = new Date().toISOString() }) {
  const identity = { venueName, venueLogoUrl, venue_name: venueName, venue_logo_url: venueLogoUrl, timestamp };
  const player = { ...identity, player_name: 'Sample Player', tournament_name: 'Sample Deepstack', table_number: 12, seat_number: 3 };
  const queue = (type, receipt, options) => buildThermalReceiptsForJob({
    job_type: type, payload: { receipts: [{ ...player, ...receipt }] },
  }, options);
  const buyin = {
    ...buildSampleTournamentReceipt({ venueName, staffName: 'Sample Cage' }),
    ...player,
    scheduled_start: timestamp,
    member_number: 'SAMPLE-01',
  };
  const staff = { staff_name: 'Sample Cashier', authorized_by: 'Sample Supervisor' };
  const comp = { ...identity, memberName: player.player_name, amount: 25, newBalance: 42,
    authorizedBy: 'Sample Supervisor', authorizedPin: true, compLogId: 'SAMPLE-COMP', reason: 'Guest Appreciation' };
  const samples = [
    ...TOURNAMENT_RECEIPT_TEMPLATES.map(({ id }, index) => buildBuyinThermalPayload(
      buyin, ['PLAYER COPY', 'DEALER COPY', 'CASHIER / CASINO COPY'][index], { templateId: id },
    )),
    buildBuyinThermalPayload({ ...buyin, is_alternate: true, alternate_number: 17 }, 'PLAYER COPY'),
    buildBuyinThermalPayload(buyin, 'PLAYER COPY', { isReprint: true }),
    ...cashierTypes.map((type, index) => buildCashierThermalPayload({
      ...identity, id: `SAMPLE-${index + 1}`, type, created_at: timestamp, amount: 40,
      ...staff, player_name: player.player_name, payment_method: 'cash',
      ...(type === 'membership' ? { amount_collected: 50, change_due: 10 } : {}),
      ...(type === 'table_credit' ? { previous_dealer_name: 'Sample Previous Dealer' } : {}),
      ...(type === 'void' ? { void_reason: 'Duplicate Payment' } : {}),
    }, { venueName, venueLogoUrl, copyLabel: 'PLAYER COPY' })),
    ...tournamentActions.flatMap(([actionType, type]) => queue(type, {
      actionType, amount: 75, chips: 1500, lines: [{ label: 'Finish', value: '4th' }],
    })),
    ...[false, true].flatMap((isReprint) => queue('payout', buildTournamentPaidReceipt({
      ...identity,
      payment: {
        tournament_name: player.tournament_name, player_name: player.player_name, amount: 75, position: 4,
        transaction_id: 'SAMPLE-PAYMENT', payment_method: 'cash', paid_at: timestamp,
        total_invested: 125, staff_name: 'Sample Cashier',
      },
      reprint: isReprint,
    })).map((receipt) => ({ ...receipt, isReprint }))),
    ...queue('payout', buildTournamentPayoutDueReceipt({
      ...identity, tournamentName: player.tournament_name, playerName: player.player_name,
      position: 4, amount: 75, recordedAt: timestamp, reference: 'SAMPLE-CAGE-REFERENCE', totalInvested: 125,
    })),
    ...queue('seat_change', { from_table: 4, from_seat: 6, to_table: 12, to_seat: 3, chips: 25000 }, { copies: ["Player's Copy"] }),
    ...queue('table_break', { from_table: 4, from_seat: 6, to_table: 12, to_seat: 3, chips: 25000 }),
    ...queue('custom', { receipt_kind: 'cash_seat', game_type: 'NLH', stakes: '$1/$2', buyin_amount: 100 }),
    ...queue('custom', { receipt_kind: 'seat_transfer', from_table: 4, to_table: 12, to_seat: 3, game_label: '$1/$2 NLH' }),
    ...queue('custom', { receipt_kind: 'bag_tag', chips: 25000, flight_label: 'Day 1A' }),
    ...buildCompReceiptPayload({ ...comp, category: 'Food And Beverage' }).thermalReceipts,
    ...buildCompReceiptPayload({ ...comp, category: 'Membership Comp', isMembership: true, durationLabel: '30 Days' }).thermalReceipts,
    ...buildRedemptionVoucherPayload({
      ...identity, member_name: player.player_name, amount: 25, new_balance: 12,
      voucher_code: 'SAMPLE', redemption_label: 'Table Time', time_minutes_added: 60, created_at: timestamp,
    }).thermalReceipts,
    ...['time_payment', 'session_summary'].map((type) => buildTimeBillingThermalPayload({
      ...identity, receipt: { ...player, ...staff, type, transaction_id: 'SAMPLE-TIME' },
      durationText: '1h 15m', rate: 20, amount: 25, methodLabel: 'Cash',
    })),
    ...['Promotion Payout Slip', 'High Hand Payout Slip', 'Jackpot Payout Slip', 'Drawing Payout Slip'].flatMap((title) =>
      buildPromoPayoutSlip({
        ...identity, title, playerName: player.player_name, amount: 25, tableNumber: 12,
        promotionName: 'Sample Promotion', referenceId: 'SAMPLE-PROMO', paidAt: timestamp,
        paidBy: 'Sample Cashier', approverName: 'Sample Supervisor', approverMethod: 'pin',
      }).thermalReceipts
    ),
    ...['Table Fill', 'Table Credit', 'Chip Runner'].map((type) => buildFillReceiptConfig({
      ...player, ticket_number: 'SAMPLE-RUNNER', amount: 150, requested_by: 'Sample Staff', updated_at: timestamp,
    }, venueName, type, 'Requested')),
    ...queue('custom', { receipt_kind: 'comp_voucher', voucher_code: 'SAMPLE', amount: 25, new_balance: 12, member_name: player.player_name }),
    ...queue('payout', { receipt_kind: 'tournament_results', results: [{ position: 1, player_name: player.player_name, amount: 200 }], total_paid: 200 }),
    ...queue('payout', { receipt_kind: 'reconciliation', counts: { entries: 12 }, balanced: true }),
    ...queue('custom', { receipt_kind: 'w2g', winner_name: player.player_name, gross_proceeds: 6000, wager: 100 }),
    ...queue('custom', { receipt_kind: 'test_slip', stationName: 'Sample Print Station' }),
    buildCageZReportThermalPayload(identity),
    buildVoidThermalPayload({ ...identity, ...staff, player_name: player.player_name, amount: 40, reason: 'Duplicate Payment',
      originalReceiptNumber: 'SAMPLE-ORIGINAL', transactionNumber: 'SAMPLE-VOID' }),
  ];
  return samples.map((receipt, index) => ({
    ...receipt,
    venueName,
    venueLogoUrl,
    subtitle: `SAMPLE ${String(index + 1).padStart(2, '0')}/${samples.length}`,
    footer: [...(Array.isArray(receipt.footer) ? receipt.footer : receipt.footer ? [receipt.footer] : []), sampleNotice],
  }));
}
