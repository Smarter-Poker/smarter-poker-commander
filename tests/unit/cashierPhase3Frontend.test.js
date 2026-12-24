/** @vitest-environment jsdom */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCashierWindow } from './helpers/cashierSource.js';

const commanderFetchMock = vi.fn();
const broadcastChangeMock = vi.fn();

vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: (...args) => commanderFetchMock(...args),
}));

vi.mock('../../src/lib/commander/useCommanderSync', () => ({
  useCommanderSync: vi.fn(),
  broadcastChange: (...args) => broadcastChangeMock(...args),
}));

vi.mock('../../src/lib/commander/clubConfirmation', () => ({
  CLUB_CHANGED: 'Club Changed',
  useConfirmationClub: () => ({ name: 'Test Poker Club', current: () => true }),
}));

vi.mock('next/router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), query: {}, isReady: true }),
}));

import CashierStationShell from '../../src/components/commander/cashier/CashierStationShell';
import CashierSelectedPlayerCard from '../../src/components/commander/cashier/CashierSelectedPlayerCard';
import { CashierBuyInModal } from '../../src/components/commander/cashier/CashierBuyInModal';
import CageOperationModal from '../../src/components/commander/cashier/CageOperationModal';
import CashierDrawersModal from '../../src/components/commander/cashier/CashierDrawersModal';
import CashierTournamentCashOutModal from '../../src/components/commander/cashier/CashierTournamentCashOutModal';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const h = React.createElement;

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

afterEach(() => {
  cleanup();
  commanderFetchMock.mockReset();
  broadcastChangeMock.mockReset();
});

describe('Phase 3 Cashier Station Frontend Hardening & Money-Integrity Guards', () => {
  it('1. Multi-terminal realtime sync subscribes useCashierLedger to cashier/tournaments/floor_calls and emits broadcastChange("cashier") across writers', () => {
    const ledger = read('src/components/commander/cashier/useCashierLedger.js');
    for (const entity of ['cashier', 'members', 'tables', 'games', 'tournaments', 'floor_calls', 'settings']) {
      expect(ledger).toContain(`'${entity}'`);
    }
    for (const writer of [
      'src/components/commander/cashier/cashierChipActions.js',
      'src/components/commander/cashier/cashierMemberSales.js',
      'src/components/commander/cashier/cashierVoidAction.js',
      'src/components/commander/cashier/CashierDrawersModal.jsx',
      'src/components/commander/cashier/CashierTournamentCashOutModal.jsx',
    ]) {
      expect(read(writer), writer).toContain("broadcastChange('cashier')");
    }
  });

  it('2. Modal chunk splitting & runtime effects defer non-first-paint hooks while keeping split files well under line ceilings', () => {
    const pageSrc = read('pages/commander/cashier.js');
    expect(pageSrc).toContain("import('../../src/components/commander/cashier/CashierRuntimeEffects')");
    expect(pageSrc).toContain("import('../../src/components/commander/cashier/CashierTransactionLogPanel')");
    const secondaryLines = read('src/components/commander/cashier/CashierSecondaryModals.jsx').trimEnd().split('\n').length;
    const regLines = read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx').trimEnd().split('\n').length;
    expect(secondaryLines).toBeLessThan(450);
    expect(regLines).toBeLessThan(1000);
  });

  it('3. 6-tool customer display mirroring & signed receiptVerificationUrl projection cover Add Time, Membership, Buy-In, Cash-Out, Tournament Reg & Tournament Cash-Out', () => {
    const mirror = read('src/components/commander/cashier/useCustomerDisplayMirror.js');
    for (const previewTitle of [
      'Buy-In Preview',
      'Table Time Preview',
      'Membership Preview',
      'Chip Cash-Out Preview',
      'Tournament Registration',
      'Tournament Payout Review',
      'Receipt Preview',
    ]) {
      expect(mirror).toContain(previewTitle);
    }
    expect(mirror).toContain('signCashierReceiptUrl');
    const memberSales = read('src/components/commander/cashier/cashierMemberSales.js');
    expect(memberSales.match(/signCashierReceiptUrl\(/g)?.length).toBeGreaterThanOrEqual(2);
    expect(read('src/components/commander/cashier/CashierTournamentCashOutModal.jsx')).toContain('signCashierReceiptUrl');
  });

  it('4. CashierDrawersModal expands denomination bill/chip calculator and auto-sums into opening/counted cash', async () => {
    commanderFetchMock.mockResolvedValueOnce(jsonResponse({
      success: true,
      data: { drawers: [], room: { expected_cash: 500, main_bank: 500 } },
    }));
    render(h(CashierDrawersModal, { venueId: 'v1', onClose: vi.fn(), onNotify: vi.fn(), onChanged: vi.fn() }));
    await waitFor(() => expect(screen.getByText('Open My Drawer')).toBeTruthy());
    fireEvent.click(screen.getByText('Open My Drawer'));

    const toggle = screen.getByTestId('cashier-drawer-denom-toggle');
    fireEvent.click(toggle);
    expect(screen.getByTestId('cashier-drawer-denom-grid')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('$100 Bills'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('$20 Bills'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Coins ($)'), { target: { value: '2.50' } });

    const amountInput = document.getElementById('cashier-drawer-amount');
    expect(amountInput.value).toBe('402.5');
  });

  it('5 & 11. CashierBuyInModal enforces Comp member/balance guards and computes balanced two-leg Split Tender', async () => {
    commanderFetchMock.mockResolvedValue(jsonResponse({ success: true, data: { member_id: 'm-1', cash_in: 0, cash_out: 0 } }));
    const onSplitTenderChange = vi.fn();

    const { rerender } = render(h(CashierBuyInModal, {
      venueId: 'v1',
      businessDate: '2026-12-19',
      selectedPlayer: null,
      quickAmounts: [50, 100, 200],
      buyInAmount: '100',
      setBuyInAmount: vi.fn(),
      payMethod: 'comp',
      setPayMethod: vi.fn(),
      onSplitTenderChange,
      formatCurrency: (n) => `$${Number(n).toFixed(0)}`,
      onClose: vi.fn(),
      onFindPlayer: vi.fn(),
      pinCached: true,
      verifiedStaff: { display_name: 'Alice' },
      actionLoading: false,
      onLockPin: vi.fn(),
      onRequestPin: vi.fn(),
    }));

    expect(screen.getByTestId('cashier-comp-member-required')).toBeTruthy();

    // Select a member with $35 comp balance -> $100 pure comp is refused, Split Tender ($35 Comp + $65 Cash) succeeds
    rerender(h(CashierBuyInModal, {
      venueId: 'v1',
      businessDate: '2026-12-19',
      selectedPlayer: {
        id: '11111111-1111-4111-8111-111111111111',
        member_id: '11111111-1111-4111-8111-111111111111',
        player_name: 'Dan Player',
        comp_balance: 35,
      },
      activeSession: { table_number: 4, seat_number: 7 },
      quickAmounts: [50, 100, 200],
      buyInAmount: '100',
      setBuyInAmount: vi.fn(),
      payMethod: 'comp',
      setPayMethod: vi.fn(),
      onSplitTenderChange,
      formatCurrency: (n) => `$${Number(n).toFixed(0)}`,
      onClose: vi.fn(),
      onFindPlayer: vi.fn(),
      pinCached: true,
      verifiedStaff: { display_name: 'Alice' },
      actionLoading: false,
      onLockPin: vi.fn(),
      onRequestPin: vi.fn(),
    }));

    expect(screen.getByTestId('cashier-buyin-active-seat').textContent).toContain('Table #4 · Seat #7');
    expect(screen.getByTestId('cashier-comp-insufficient')).toBeTruthy();

    // Enable Split Tender -> auto-prefills $35 Comp + $65 Cash!
    fireEvent.click(screen.getByTestId('cashier-split-tender-toggle'));
    await waitFor(() => {
      expect(onSplitTenderChange).toHaveBeenLastCalledWith([
        { method: 'comp', amount: 35 },
        { method: 'cash', amount: 65 },
      ]);
    });
    expect(screen.getByTestId('cashier-split-tender-summary').textContent).toContain('$35');
    expect(screen.getByTestId('cashier-split-tender-summary').textContent).toContain('$65');
  });

  it('6 & 12. Pre-transaction Title 31 Cash Guard blocks $10,000+ CTR with missing/expired ID and surfaces Dual-Custody on $5,000+ Cash-Out', async () => {
    commanderFetchMock.mockResolvedValue(jsonResponse({ success: true, data: { tables: [] } }));
    const onSubmit = vi.fn();

    render(h(CageOperationModal, {
      mode: 'cash_out',
      venueId: 'v1',
      businessDate: '2026-12-19',
      selectedPlayer: {
        id: '22222222-2222-4222-8222-222222222222',
        member_id: '22222222-2222-4222-8222-222222222222',
        player_name: 'High Roller',
        id_expired: true,
      },
      activeSession: { session_id: 's-9', table_number: 3, seat_number: 2, total_bought_in: 4000 },
      payoutDualCustodyThreshold: 5000,
      onFindPlayer: vi.fn(),
      onClose: vi.fn(),
      onSubmit,
    }));

    expect(screen.getByTestId('cashier-cashout-active-seat').textContent).toContain('Table #3 · Seat #2');
    expect(document.getElementById('cashout-table-num').value).toBe('3');

    // $5,000 triggers MTL ($3,000+) warning and Dual-Custody notice, but NOT CTR ($10,000+) block
    fireEvent.change(screen.getByLabelText('Custom Amount'), { target: { value: '5000' } });
    expect(screen.getByTestId('cashier-mtl-warning')).toBeTruthy();
    expect(screen.getByTestId('cashier-payout-dual-custody-notice')).toBeTruthy();

    // $10,000 triggers CTR expired-ID block and disables payout submission
    fireEvent.change(screen.getByLabelText('Custom Amount'), { target: { value: '10000' } });
    expect(screen.getByTestId('cashier-ctr-id-block').textContent).toContain('Member Government ID Is Expired');
    const submitBtn = screen.getByRole('button', { name: /Record Cash-Out/i });
    expect(submitBtn.disabled).toBe(true);
  });

  it('7. CashierTournamentCashOutModal enforces IRS Form W-2G ($5,000+ Net Winnings) tax hold until W-9 / TIN clearance is confirmed', async () => {
    commanderFetchMock
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        data: { tournaments: [{ id: 't-1', venue_id: 'v1', name: 'Main Event', buyin_amount: 500, buyin_fee: 60, status: 'completed' }] },
      }))
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        data: { tournament: { id: 't-1', venue_id: 'v1', name: 'Main Event', buyin_amount: 500, buyin_fee: 60 } },
      }))
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        data: {
          entries: [
            { id: 'e-1', player_name: 'Champion Pat', finish_position: 1, payout_amount: 7560, total_invested: 560, payout_status: null, paid_at: null },
          ],
        },
      }));

    render(h(CashierTournamentCashOutModal, {
      venueId: 'v1',
      selectedPlayer: null,
      onClose: vi.fn(),
      onNotify: vi.fn(),
      onPaid: vi.fn(),
    }));

    await waitFor(() => expect(document.getElementById('cashier-payout-tournament')).toBeTruthy());
    fireEvent.change(document.getElementById('cashier-payout-tournament'), { target: { value: 't-1' } });

    await waitFor(() => expect(screen.getByTestId('cashier-w2g-tax-hold-banner')).toBeTruthy());
    // Net = $7,560 - $560 = $7,000 >= $5,000 -> held as "Not Final" until W-9/TIN clearance confirmed
    expect(screen.getByText('Not Final')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Pay$/i })).toBeNull();

    // Confirm W-9 / TIN -> unlocks Pay button!
    fireEvent.click(screen.getByTestId('cashier-w2g-confirm-toggle'));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Pay$/i })).toBeTruthy());
  });

  it('8, 13 & 17. CashierStationShell & CashierSelectedPlayerCard render printer status, Reprint Last Receipt, Retry Same Attempt, and active Table/Seat session totals', () => {
    const onReprint = vi.fn();
    const onRetry = vi.fn();

    render(h(
      CashierStationShell,
      {
        stationName: 'Cage 1',
        thermalConnected: true,
        isOffline: false,
        failedPrintTx: { id: 'tx-9', player_name: 'Maria Gomez' },
        onReprintLastReceipt: onReprint,
        networkRetryAttempt: { key: 'cashier_abc', label: 'Buy-In $200, Maria Gomez' },
        onRetryNetworkAttempt: onRetry,
      },
      h(CashierSelectedPlayerCard, {
        selectedPlayer: { id: 'm-9', player_name: 'Maria Gomez', member_number: '1042', comp_balance: 22 },
        activeSession: { table_number: 6, seat_number: 9, total_bought_in: 500, total_cashed_out: 0 },
        showClubFeatures: true,
        onLoadHistory: vi.fn(),
        onPrintCard: vi.fn(),
        onSwitchPlayer: vi.fn(),
        onClearPlayer: vi.fn(),
      }),
    ));

    expect(screen.getByTestId('cashier-printer-status-pill').textContent).toContain('Printer Ready');
    expect(screen.getByTestId('cashier-reprint-recovery-banner')).toBeTruthy();
    expect(screen.getByTestId('cashier-network-recovery-banner')).toBeTruthy();
    expect(screen.getByTestId('cashier-player-active-session').textContent).toContain('Table #6 · Seat #9');
    expect(screen.getByTestId('cashier-player-active-session').textContent).toContain('$500');

    fireEvent.click(screen.getByTestId('cashier-reprint-last-btn'));
    expect(onReprint).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('cashier-retry-same-attempt-btn'));
    expect(onRetry).toHaveBeenCalledTimes(1);

    // Dual-custody cash_out check in page window
    const pageWindow = readCashierWindow('page');
    expect(pageWindow).toContain("if (opType === 'cash_out')");
    expect(pageWindow).toContain('>= payoutThreshold');
  });
});
