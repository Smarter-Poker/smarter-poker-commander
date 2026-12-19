// @vitest-environment jsdom
import { createElement as h, useEffect, useState } from 'react';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CobaltCashierActions, { CashierMoreTools } from '../../src/components/commander/cashier/CobaltCashierActions';
import CashierStationShell from '../../src/components/commander/cashier/CashierStationShell';
import CageReconciliationBar from '../../src/components/commander/cashier/CageReconciliationBar';
import CashierSecondaryModals, { CashierPlayerSearchModal } from '../../src/components/commander/cashier/CashierSecondaryModals';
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
  it('has the exact club order, wires every tile, and reflows with consecutive numbers when the venue mode changes', () => {
    const onAction = vi.fn();
    const onScan = vi.fn();
    const props = { showClubFeatures: true, onAction, onScan };
    const { container, rerender } = render(h(CobaltCashierActions, props));
    const controls = () => [...container.querySelectorAll('[data-cashier-action]')];
    expect(controls().map(button => button.getAttribute('aria-label'))).toEqual([
      'Scan Player Card', 'Add Time', 'Tournament Registration', 'Update Membership', 'Cash Game Buy In', 'Cash Out Chips', 'Tournament Cash Out',
    ]);
    expect(controls().map(button => button.dataset.priority)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    controls().forEach(button => fireEvent.click(button));
    expect(onScan).toHaveBeenCalledOnce();
    expect(onAction.mock.calls.map(([action]) => action)).toEqual(['addtime', 'register_tournament', 'membership', 'buyin', 'cash_out', 'tournament_cash_out']);
    rerender(h(CobaltCashierActions, { ...props, showClubFeatures: false }));
    expect(controls().map(button => button.dataset.cashierAction)).toEqual(['scan', 'register_tournament', 'buyin', 'cash_out', 'tournament_cash_out']);
    expect(controls().map(button => button.dataset.priority)).toEqual(['1', '2', '3', '4', '5']);
    expect(screen.queryByRole('button', { name: 'Add Time' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Update Membership' })).toBeNull();
  });

  it('stops the active scanner from the same primary control', () => {
    const onScan = vi.fn();
    render(h(CobaltCashierActions, { scanning: true, onScan, onAction: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop Scanning' }));
    expect(onScan).toHaveBeenCalledOnce();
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

  it('removes time and membership metrics while retaining the recorded drawer and its opening bank draft', () => {
    const props = { transactions: [], summary: { opening_bank: 1000 }, venueId: 12, businessDate: '2026-12-14' };
    const { rerender } = render(h(CageReconciliationBar, { ...props, showClubFeatures: true }));
    expect(screen.getByText('Memberships')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Daily Cage Drawer' }));
    fireEvent.change(screen.getByLabelText('Opening Bank'), { target: { value: '1250' } });
    rerender(h(CageReconciliationBar, { ...props, showClubFeatures: false }));
    expect(screen.queryByText('Memberships')).toBeNull();
    expect(screen.queryByText('Time')).toBeNull();
    expect(screen.getByLabelText('Opening Bank').value).toBe('1250');
    expect(screen.getByText('$1,250')).toBeTruthy();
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

  it('renders the Cashier Station hero, wires Close Cashier Station outside practice, and ships all station WebP artworks', () => {
    const onClose = vi.fn();
    const { rerender } = render(h(CashierStationShell, { onClose, practice: false }, h('div', null, 'Body')));
    expect(screen.getByRole('heading', { level: 1, name: 'Cashier Station' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close Cashier Station' }));
    expect(onClose).toHaveBeenCalledOnce();
    rerender(h(CashierStationShell, { onClose, practice: true }, h('div', null, 'Body')));
    expect(screen.queryByRole('button', { name: 'Close Cashier Station' })).toBeNull();

    for (const asset of [
      'hero-cage-desk.webp',
      'hero-cage-desk-640.webp',
      'scan-player-card.webp',
      'tool-add-time.webp',
      'tool-tournament-registration.webp',
      'tool-update-membership.webp',
      'tool-cash-buyin.webp',
      'tool-cash-out-chips.webp',
      'tool-tournament-cash-out.webp',
      'daily-cage-drawer.webp',
    ]) {
      expect(existsSync(resolve(process.cwd(), 'public/images/commander/cashier-station', asset)), asset).toBe(true);
    }
  });
});
