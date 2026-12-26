// @vitest-environment jsdom
import { createElement as h, useEffect, useState } from 'react';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/compat/router', () => ({ useRouter: () => null }));
import CobaltCashierActions, { CashierMoreTools } from '../../src/components/commander/cashier/CobaltCashierActions';
import CashierOperationalAlerts from '../../src/components/commander/cashier/CashierOperationalAlerts';
import CashierStationShell from '../../src/components/commander/cashier/CashierStationShell';
import CashierSelectedPlayerCard from '../../src/components/commander/cashier/CashierSelectedPlayerCard';
import CageReconciliationBar from '../../src/components/commander/cashier/CageReconciliationBar';
import { readCashierWindow } from './helpers/cashierSource.js';
import CashierSecondaryModals, { CashierPlayerSearchModal } from '../../src/components/commander/cashier/CashierSecondaryModals';
import { findPendingSessionMoneyAttempt } from '../../src/components/commander/cashier/useCashierMoneyAttempts';
import { cashierPlayerAlerts, resolveCashierVenueMode } from '../../src/lib/commander/cashierVenueMode';
import { evaluateMemberScanAlerts } from '../../src/lib/commander/scanFeedback';

afterEach(() => { cleanup(); sessionStorage.clear(); });

describe('Cashier venue capabilities', () => {
  it.each(['casino', 'charity', 'home_game', 'home_games', 'home_group'])('omits paid club features for canonical %s even with stale Texas billing settings', venueType => {
    expect(resolveCashierVenueMode({ venue_profile: { venue_type: venueType }, venue_type: 'texas' })).toMatchObject({
      kind: 'standard', showClubFeatures: false, known: true,
    });
  });

  it('reads the canonical club type, falls back to established billing type, and fails closed while settings are unavailable', () => {
    expect(resolveCashierVenueMode({ venue_profile: { venue_type: 'private-club' }, venue_type: 'charity' }).showClubFeatures).toBe(true);
    expect(resolveCashierVenueMode({ venue_type: 'texas' }).showClubFeatures).toBe(true);
    expect(resolveCashierVenueMode({ subscription_tier: 'club' }).kind).toBe('unknown');
    expect(resolveCashierVenueMode(null).showClubFeatures).toBe(false);
    expect(resolveCashierVenueMode({ venue_profile: { venue_type: 'new-type' }, venue_type: 'texas' }).showClubFeatures).toBe(false);
  });

  it('keeps account restrictions and ID warnings while omitting time and paid membership badges', () => {
    const alerts = evaluateMemberScanAlerts({ membership_status: 'suspended', membership_tier: 'gold', time_balance_minutes: 0,
      id_expiry: '2020-01-01', self_excluded: true, comp_balance: 25 });
    const visible = cashierPlayerAlerts(alerts, false);
    expect(visible.some(alert => alert.code === 'SELF_EXCLUDED')).toBe(true);
    expect(visible.some(alert => alert.code === 'ID_EXPIRED')).toBe(true);
    expect(visible.some(alert => ['NO_TIME', 'LOW_TIME', 'VIP', 'MEMBERSHIP_EXPIRED'].includes(alert.code))).toBe(false);
    expect(cashierPlayerAlerts([{ code: 'SUSPENDED', label: 'Membership Suspended' }], false)[0].label).toBe('Player Suspended');
    expect(cashierPlayerAlerts(alerts, true)).toBe(alerts);
  });
});

describe('Cobalt cashier action deck', () => {
  it('has the exact club order, wires every tile, ships 256w Retina srcSets & hotkey hints, and reflows with consecutive numbers when the venue mode changes', () => {
    const onAction = vi.fn();
    const onFindPlayer = vi.fn();
    const props = { showClubFeatures: true, onAction, onFindPlayer };
    const { container, rerender } = render(h(CobaltCashierActions, props));
    const controls = () => [...container.querySelectorAll('[data-cashier-action]')];
    expect(controls().map(button => button.getAttribute('aria-label'))).toEqual([
      'Find Player', 'Add Time', 'Tournament Registration', 'Update Membership', 'Cash Game Buy In', 'Cash Out Chips', 'Tournament Cash Out',
    ]);
    expect(controls().map(button => button.dataset.priority)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    const hotkeys = [...container.querySelectorAll('kbd')].map((node) => node.textContent);
    expect(hotkeys).toEqual(['/', 'T', 'R', 'M', 'B', 'O', 'P']);
    const imgs = [...container.querySelectorAll('img')];
    expect(imgs.every((img) => (img.getAttribute('srcset') || '').includes('256w'))).toBe(true);
    controls().forEach(button => fireEvent.click(button));
    expect(onFindPlayer).toHaveBeenCalledOnce();
    expect(onAction.mock.calls.map(([action]) => action)).toEqual(['addtime', 'register_tournament', 'membership', 'buyin', 'cash_out', 'tournament_cash_out']);
    rerender(h(CobaltCashierActions, { ...props, showClubFeatures: false }));
    expect(controls().map(button => button.dataset.cashierAction)).toEqual(['scan', 'register_tournament', 'buyin', 'cash_out', 'tournament_cash_out']);
    expect(controls().map(button => button.dataset.priority)).toEqual(['1', '2', '3', '4', '5']);
    expect(screen.queryByRole('button', { name: 'Add Time' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Update Membership' })).toBeNull();
  });

  it('offers a player search, never a camera: the cashier is a computer (owner, 2026-12-24)', () => {
    const { rerender } = render(h(CobaltCashierActions, { onFindPlayer: vi.fn(), onAction: vi.fn() }));
    expect(screen.getByRole('button', { name: 'Find Player' })).toBeTruthy();
    rerender(h(CobaltCashierActions, { hasPlayer: true, onFindPlayer: vi.fn(), onAction: vi.fn() }));
    expect(screen.getByRole('button', { name: 'Switch Player' })).toBeTruthy();
    const files = ['pages/commander/cashier.js', ...readdirSync('src/components/commander/cashier').filter((f) => /\.(jsx?|css)$/.test(f)).map((f) => `src/components/commander/cashier/${f}`)];
    for (const file of files) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/getUserMedia|startCardCamera|<video|Scan With Camera|Open Scanner|BarcodeDetector/);
    }
  });

  it('surfaces above-the-fold operational alert pills only while More Cashier Tools is collapsed and counts are positive', () => {
    const onOpenPreorders = vi.fn();
    const onOpenRunnerFills = vi.fn();
    const onOpenTitle31 = vi.fn();
    const { rerender } = render(h(CashierOperationalAlerts, {
      visible: true, preorderCount: 0, runnerFillCount: 0, title31AlertCount: 0,
      onOpenPreorders, onOpenRunnerFills, onOpenTitle31,
    }));
    expect(screen.queryByTestId('cashier-operational-alerts')).toBeNull();

    rerender(h(CashierOperationalAlerts, {
      visible: true, preorderCount: 2, runnerFillCount: 1, title31AlertCount: 3,
      onOpenPreorders, onOpenRunnerFills, onOpenTitle31,
    }));
    fireEvent.click(screen.getByRole('button', { name: '2 Chip Pre-Orders Waiting' }));
    fireEvent.click(screen.getByRole('button', { name: '1 Active Chip Fill' }));
    fireEvent.click(screen.getByRole('button', { name: '3 Title 31 Alerts' }));
    expect(onOpenPreorders).toHaveBeenCalledOnce();
    expect(onOpenRunnerFills).toHaveBeenCalledOnce();
    expect(onOpenTitle31).toHaveBeenCalledOnce();

    rerender(h(CashierOperationalAlerts, {
      visible: false, preorderCount: 2, runnerFillCount: 1, title31AlertCount: 3,
      onOpenPreorders, onOpenRunnerFills, onOpenTitle31,
    }));
    expect(screen.queryByTestId('cashier-operational-alerts')).toBeNull();
  });

  it('keeps real child state mounted when More is folded and unfolded', () => {
    const mounted = vi.fn();
    const unmounted = vi.fn();
    function QueueDraft() {
      const [note, setNote] = useState('');
      useEffect(() => { mounted(); return unmounted; }, []);
      return h('input', { 'aria-label': 'Queue Draft', value: note, onChange: event => setNote(event.target.value) });
    }
    function Tools() {
      const [expanded, setExpanded] = useState(false);
      return h(CashierMoreTools, { expanded, onToggle: () => setExpanded(value => !value) }, h(QueueDraft));
    }
    const { container } = render(h(Tools));
    const toggle = screen.getByRole('button', { name: 'More Cashier Tools' });
    expect(screen.queryByRole('textbox', { name: 'Queue Draft' })).toBeNull();
    fireEvent.click(toggle);
    fireEvent.change(screen.getByRole('textbox', { name: 'Queue Draft' }), { target: { value: 'Table 4 Pickup' } });
    fireEvent.click(toggle);
    expect(container.querySelector('#cashier-more-tools').hidden).toBe(true);
    expect(screen.queryByRole('textbox', { name: 'Queue Draft' })).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole('textbox', { name: 'Queue Draft' }).value).toBe('Table 4 Pickup');
    expect(mounted).toHaveBeenCalledOnce();
    expect(unmounted).not.toHaveBeenCalled();
  });

  it('removes time and membership metrics while retaining the recorded drawer, personal drawer badge, Shift Handoff, and manager Save Opening Bank', async () => {
    const onOpenDrawers = vi.fn();
    const onNavigateShiftHandoff = vi.fn();
    const onSaveOpeningBank = vi.fn(async (_amount, clearDraft) => { clearDraft(); return true; });
    const props = {
      transactions: [],
      summary: { opening_bank: 1000 },
      venueId: 12,
      businessDate: '2026-12-14',
      onOpenDrawers,
      onNavigateShiftHandoff,
      onSaveOpeningBank,
      drawerOverview: { openCount: 1, drawers: [{ id: 'd1', staff_id: 's1', staff_name: 'Maya', status: 'open', mine: true, expected_cash: 640 }], mainBank: 360 },
    };
    const { rerender } = render(h(CageReconciliationBar, { ...props, showClubFeatures: true }));
    expect(screen.getByText('Memberships')).toBeTruthy();
    expect(screen.getByTestId('cashier-drawer-custody-btn').textContent).toContain('My Drawer · $640');
    fireEvent.click(screen.getByRole('button', { name: 'Open Drawers' }));
    expect(onOpenDrawers).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Daily Cage Drawer' }));
    expect(screen.getByText('Active Custody: Maya Drawer')).toBeTruthy();
    expect(screen.getByText('Main Bank Balance: $360')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Shift Handoff' }));
    expect(onNavigateShiftHandoff).toHaveBeenCalledOnce();

    fireEvent.change(screen.getByLabelText('Opening Bank'), { target: { value: '1250' } });
    rerender(h(CageReconciliationBar, { ...props, showClubFeatures: false }));
    expect(screen.queryByText('Memberships')).toBeNull();
    expect(screen.queryByText('Time')).toBeNull();
    expect(screen.getByLabelText('Opening Bank').value).toBe('1250');
    expect(screen.getByText('$1,250')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save Opening Bank' }));
    expect(onSaveOpeningBank).toHaveBeenCalledWith(1250, expect.any(Function));
  });

  it('discovers unconfirmed prepaid time and membership attempts left in sessionStorage for the active venue only', () => {
    sessionStorage.setItem('commander.prepaid.[99,"m-other",60,12,"cash","s1"]', 'op-other-venue');
    expect(findPendingSessionMoneyAttempt(12)).toBeNull();

    sessionStorage.setItem('commander.prepaid.[12,"m-1",60,12,"cash","s1"]', 'op-time-12');
    expect(findPendingSessionMoneyAttempt(12)).toEqual({
      key: 'prepaid_op-time-12',
      label: 'Table Time Purchase',
      slotKey: 'commander.prepaid.[12,"m-1",60,12,"cash","s1"]',
    });

    sessionStorage.clear();
    sessionStorage.setItem('commander.membership.[12,"m-1"]', JSON.stringify({ intent: 'x', operation: 'op-mem-12', price: 25 }));
    expect(findPendingSessionMoneyAttempt(12)).toEqual({
      key: 'membership_op-mem-12',
      label: 'Membership Update',
      slotKey: 'commander.membership.[12,"m-1"]',
    });
  });

  it('displays live USB/HID scanner feedback inside Walk-Up Mode without shifting Selected Player controls', () => {
    const { rerender } = render(h(CashierSelectedPlayerCard, { selectedPlayer: null, showClubFeatures: true, scanFeedback: null }));
    expect(screen.getByText(/No Player Selected/)).toBeTruthy();
    rerender(h(CashierSelectedPlayerCard, { selectedPlayer: null, showClubFeatures: true, scanFeedback: { tone: 'scanning', text: 'Reading Card...' } }));
    expect(screen.getByTestId('cashier-scan-feedback').textContent).toBe('Reading Card...');
  });

  it('keeps player search identity and hides membership copy in the non-club search and dialogs', () => {
    const onSelectMember = vi.fn();
    const props = { showClubFeatures: false, searchQuery: '', setSearchQuery: vi.fn(), searchResults: [
      { id: 'alex', first_name: 'Alex', last_name: 'Rivera', member_number: '123', membership_tier: 'gold' },
    ], searchLoadedOnce: true, onSelectMember, onClose: vi.fn() };
    const { unmount } = render(h(CashierPlayerSearchModal, props));
    expect(screen.queryByText(/Gold Member/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Alex Rivera/ }));
    expect(onSelectMember).toHaveBeenCalledWith(props.searchResults[0]);
    unmount();
    const { container } = render(h(CashierSecondaryModals, { showClubFeatures: false, showAddTime: true, showMembership: true }));
    expect(container.textContent).toBe('');
  });

  it('renders the Cashier Station hero, live shift/station/PIN-lock controls, single PageHelp outside practice, and ships all 1x + 3x Retina WebPs', async () => {
    const onClose = vi.fn();
    const onLockPin = vi.fn();
    const { rerender } = render(h(CashierStationShell, {
      onClose,
      practice: false,
      stationName: 'Cage Window 2',
      shiftLabel: 'Day Closed',
      shiftTone: 'closed',
      drawerLabel: 'My Drawer',
      pinCached: true,
      verifiedStaff: { display_name: 'Jordan' },
      onLockPin,
    }, h('div', null, 'Body')));
    expect(screen.getByRole('heading', { level: 1, name: 'Cashier Station' })).toBeTruthy();
    expect(screen.getByTestId('cashier-station-shift').textContent).toBe('Cage Window 2 · Day Closed · My Drawer');
    expect(screen.getByTestId('cashier-pin-cached-banner').textContent).toContain('PIN Active: Jordan');
    expect(await screen.findByRole('button', { name: 'Help For Cashier Station' }, { timeout: 5000 })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lock Cached Staff PIN' }));
    expect(onLockPin).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Close Cashier Station' }));
    expect(onClose).toHaveBeenCalledOnce();

    rerender(h(CashierStationShell, { onClose, practice: true }, h('div', null, 'Body')));
    expect(screen.queryByRole('button', { name: 'Close Cashier Station' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Help For Cashier Station' })).toBeNull();
    expect(screen.getByTestId('cashier-station-shift').textContent).toBe('Station 01 · Practice Shift');

    for (const asset of [
      'hero-cage-desk.webp',
      'hero-cage-desk-640.webp',
      'scan-player-card.webp',
      'scan-player-card-256.webp',
      'tool-add-time.webp',
      'tool-add-time-256.webp',
      'tool-tournament-registration.webp',
      'tool-tournament-registration-256.webp',
      'tool-update-membership.webp',
      'tool-update-membership-256.webp',
      'tool-cash-buyin.webp',
      'tool-cash-buyin-256.webp',
      'tool-cash-out-chips.webp',
      'tool-cash-out-chips-256.webp',
      'tool-tournament-cash-out.webp',
      'tool-tournament-cash-out-256.webp',
      'daily-cage-drawer.webp',
      'daily-cage-drawer-320.webp',
    ]) {
      expect(existsSync(resolve(process.cwd(), 'public/images/commander/cashier-station', asset)), asset).toBe(true);
    }
    expect(existsSync(resolve(process.cwd(), 'public/images/commander/poker-tools/cashier.webp'))).toBe(true);
    expect(existsSync(resolve(process.cwd(), 'public/images/commander/cobalt-dashboard-tools/cashier.webp'))).toBe(true);
    expect(existsSync(resolve(process.cwd(), 'public/images/commander/cashier-panel.jpg'))).toBe(false);
    expect(existsSync(resolve(process.cwd(), 'public/images/commander/cashier-panel.png'))).toBe(false);
  });

  it('hardens walk-away PIN auto-lock, zero-CLS CageDrawerLoadingShell, and lowercase fetchpriority across all cashier sources', () => {
    const pageSrc = readCashierWindow('page');
    expect(pageSrc).toContain('PIN_WALKAWAY_IDLE_MS = 3 * 60 * 1000');
    expect(pageSrc).toContain("document.visibilityState === 'hidden'");
    expect(pageSrc).toContain('loading: () => <CageDrawerLoadingShell />');

    const cashierFiles = [
      'pages/commander/cashier.js',
      ...readdirSync(resolve(process.cwd(), 'src/components/commander/cashier'))
        .filter((f) => /\.(jsx?|tsx?)$/.test(f))
        .map((f) => `src/components/commander/cashier/${f}`),
    ];
    for (const rel of cashierFiles) {
      expect(readFileSync(resolve(process.cwd(), rel), 'utf8'), rel).not.toContain('fetchPriority=');
    }
  });
});
