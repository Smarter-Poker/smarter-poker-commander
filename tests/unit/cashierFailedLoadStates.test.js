// @vitest-environment jsdom
/**
 * A failed load is not an empty list, and a failed quote is not a price
 * (2026-12-17, the three open sites the hardening guard exposed).
 *   1. Find Player: a refused or failed search shows "Could Not Search
 *      Players" with Retry, never "No Players Found".
 *   2. Print Member Card search: the same.
 *   3. Membership: with no server quote for the member, plan and promo the
 *      dialog shows the error with Retry, no list price as due, and the
 *      collect button cannot be pressed.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement as h } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readCashierWindow } from './helpers/cashierSource.js';

const fetchMock = vi.fn();
vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: (...args) => fetchMock(...args),
}));
vi.mock('../../src/lib/commander/escposPrinter', () => ({
  getConnectedPrinterInfo: () => ({ connected: false }),
  tryReconnectThermalPrinter: async () => ({ connected: false }),
  getSavedBrotherQlHost: () => '',
  printBrotherQlViaDesktop: vi.fn(),
}));

import { CashierPlayerSearchModal, CashierMembershipModal } from '../../src/components/commander/cashier/CashierSecondaryModals';
import PrintMemberCardModal from '../../src/components/commander/cashier/PrintMemberCardModal';

const read = (file) => readFileSync(resolve(process.cwd(), file), 'utf8');
const answer = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => body, text: async () => JSON.stringify(body),
  headers: { get: () => 'application/json' },
});

const MEMBER_ID = '11111111-1111-4111-8111-111111111111';
const PLAN = '99999999-9999-4999-8999-999999999999';

afterEach(() => { cleanup(); fetchMock.mockReset(); localStorage.clear(); });

describe('1. Find Player: a failed search is an error with a retry', () => {
  const open = (props) => render(h(CashierPlayerSearchModal, {
    searchQuery: 'smith', setSearchQuery: vi.fn(), searchResults: [], searchLoading: false, searchLoadedOnce: true,
    onClose: vi.fn(), onStartScan: vi.fn(), onScanResult: vi.fn(), onSelectMember: vi.fn(), ...props,
  }));

  it('shows the error and Retry, and never the empty line', () => {
    const onRetrySearch = vi.fn();
    open({ searchError: true, onRetrySearch });
    expect(screen.getByTestId('cashier-player-search-error').textContent).toContain('Could Not Search Players');
    expect(screen.queryByText(/No Players Found/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetrySearch).toHaveBeenCalledTimes(1);
  });

  it('the recent-members view does not say "No Recent Members Found" on a failure either', () => {
    open({ searchQuery: '', searchError: true, onRetrySearch: vi.fn() });
    expect(screen.getByTestId('cashier-player-search-error')).toBeTruthy();
    expect(screen.queryByText('No Recent Members Found')).toBeNull();
  });

  it('a search that really found nobody still says so', () => {
    open({ searchError: false });
    expect(screen.getByText(/No Players Found/)).toBeTruthy();
    expect(screen.queryByTestId('cashier-player-search-error')).toBeNull();
  });

  it('the page raises the flag on a refused answer and on a thrown request, and passes it down', () => {
    const page = readCashierWindow('page');
    expect(page).toMatch(/if \(apiFailed\(res, json\)\) \{\s*setSearchResults\(\[\]\);\s*setSearchError\(true\);\s*return;/);
    expect(page).toMatch(/setSearchResults\(asArray\(json\?\.data\)\);\s*setSearchError\(false\);/);
    expect(page).toContain('searchError={searchError}');
    expect(page).toContain('onRetrySearch={() => executeSearch(debouncedSearchQuery)}');
  });
});

describe('2. Print Member Card: a failed search is an error with a retry', () => {
  const open = () => render(h(PrintMemberCardModal, {
    venueId: 12, venueName: 'Fixture Room', staffRole: 'owner', showClubFeatures: false, onNotify: vi.fn(), onClose: vi.fn(),
  }));
  const type = (text) => fireEvent.change(screen.getByLabelText('Search For Player'), { target: { value: text } });
  const searches = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('/members/search'));

  beforeEach(() => {
    fetchMock.mockImplementation(async () => answer({ success: true, data: {} }));
  });

  it('a refused search shows the error, Retry asks again, and a good answer clears it', async () => {
    let fail = true;
    fetchMock.mockImplementation(async (url) => {
      if (!String(url).includes('/members/search')) return answer({ success: true, data: {} });
      return fail ? answer({ success: false, error: 'Forbidden' }, 403) : answer({ success: true, data: [] });
    });
    open();
    type('smith');
    await waitFor(() => expect(screen.getByTestId('print-card-search-error').textContent).toContain('Could Not Search Players'));
    expect(screen.queryByText(/No Players Found/)).toBeNull();
    const before = searches().length;
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText(/No Players Found/)).toBeTruthy());
    expect(searches().length).toBe(before + 1);
    expect(screen.queryByTestId('print-card-search-error')).toBeNull();
  });

  it('a request that throws is the same error, not an empty list', async () => {
    fetchMock.mockImplementation(async (url) => {
      if (String(url).includes('/members/search')) throw new Error('offline');
      return answer({ success: true, data: {} });
    });
    open();
    type('smith');
    await waitFor(() => expect(screen.getByTestId('print-card-search-error')).toBeTruthy());
    expect(screen.queryByText(/No Players Found/)).toBeNull();
  });
});

describe('3. Membership: no quote, no price to collect', () => {
  const tiers = [{ planId: PLAN, label: 'Monthly', price: 100 }];
  const open = (props) => render(h(CashierMembershipModal, {
    selectedPlayer: { id: MEMBER_ID, player_name: 'Ada Lovelace' },
    membershipTiers: tiers, selectedTier: PLAN, setSelectedTier: vi.fn(),
    memberPayMethod: 'cash', setMemberPayMethod: vi.fn(),
    membershipPricingUnavailable: false, pricingLoading: false,
    recentMembershipTxs: [], showRecentMembership: false, setShowRecentMembership: vi.fn(),
    formatCurrency: (n) => `$${Number(n).toFixed(2)}`,
    onClose: vi.fn(), onFindPlayer: vi.fn(), onLoadHistory: vi.fn(), onRetryPricing: vi.fn(),
    onVoidTransaction: vi.fn(), onPrintNewCard: vi.fn(),
    pinCached: true, verifiedStaff: { id: 's-1', display_name: 'Cage' }, actionLoading: false,
    onLockPin: vi.fn(), onRequestPin: vi.fn(), ...props,
  }));
  const collect = () => screen.getAllByRole('button').find((b) => /Collect|Price Unavailable|Checking Price/.test(b.textContent));

  it('a failed quote: the error and Retry are shown, the list price is not due, collect is disabled', () => {
    const onRetryMembershipQuote = vi.fn();
    open({ membershipQuote: null, membershipQuoteError: 'Could Not Load Membership Price', onRetryMembershipQuote });
    expect(screen.getByTestId('membership-quote-error').textContent).toContain('Could Not Load Membership Price');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetryMembershipQuote).toHaveBeenCalledTimes(1);
    expect(collect().textContent).toContain('Price Unavailable');
    expect(collect().disabled).toBe(true);
    expect(collect().textContent).not.toContain('$100.00');
    expect(screen.getByTestId('membership-price-breakdown').textContent).toContain('Unavailable');
  });

  it('a quote for another plan is no quote', () => {
    open({ membershipQuote: { plan_id: 'another-plan', final_price: 1 }, membershipQuoteError: '' });
    expect(collect().disabled).toBe(true);
  });

  it('while the quote loads the button waits and offers no Retry', () => {
    open({ membershipQuote: null, membershipQuoteLoading: true, membershipQuoteError: '', onRetryMembershipQuote: vi.fn() });
    expect(collect().textContent).toContain('Checking Price...');
    expect(collect().disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('with the server quote the quoted price is what is collected', () => {
    open({ membershipQuote: { plan_id: PLAN, list_price: 100, upgrade_credit: 40, final_price: 60 }, membershipQuoteError: '' });
    expect(collect().textContent).toContain('Collect $60.00');
    expect(collect().disabled).toBe(false);
    expect(screen.queryByTestId('membership-quote-error')).toBeNull();
  });

  it('the page never sends a sale without a quote for this plan and promo, and never falls back to the list price', () => {
    const page = readCashierWindow('page');
    const sales = read('src/components/commander/cashier/cashierMemberSales.js');
    const sale = sales.slice(sales.indexOf('export async function sellMembership('));
    expect(sale.length).toBeGreaterThan(1000);
    const guard = sale.indexOf('if (!quoteUsable) {');
    expect(guard).toBeGreaterThan(-1);
    expect(sale.indexOf("url: '/api/commander/cashier/membership'")).toBeGreaterThan(guard);
    expect(guard).toBeLessThan(sale.indexOf('commanderFetch(request.url'));
    expect(sale).toMatch(/membershipQuote\.plan_id === tierInfo\.planId/);
    expect(sale).toMatch(/\(membershipQuote\.promo_code \|\| ''\) === \(membershipPromo \|\| ''\)/);
    expect(sale).toContain('priceAtConfirmation = pending?.price ?? Number(membershipQuote.final_price);');
    expect(sale).not.toContain('tierInfo.price');
    // The quote read: a refused answer, an answer with no quote and a thrown request all end in the error state.
    expect(page).toMatch(/if \(apiFailed\(res, json\)\) \{ quoteFailed\(apiMessage\(json, MEMBERSHIP_QUOTE_FAILED\)\); return; \}/);
    expect(page).toMatch(/if \(!data\?\.quote\) \{ quoteFailed\(data\?\.quote_error\); return; \}/);
    expect(page).toContain('onRetryMembershipQuote={() => setMembershipQuoteAttempt((n) => n + 1)}');
    // The server prices the sale itself and refuses any other amount.
    const sql = read('supabase/migrations/20261214034243_commander_membership_credit_from_sale.sql');
    expect(sql).toMatch(/if \(q->>'final_price'\)::numeric is distinct from p_price then/);
  });
});
