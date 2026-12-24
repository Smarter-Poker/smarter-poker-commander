// @vitest-environment jsdom
/**
 * "Retry Same Attempt" resends the request that lost its answer, exactly
 * (2026-12-23). It used to run the action again from the live form, with a new
 * key once the old one had been let go: a second cash-out, or the right amount
 * on the wrong player. And one settled sale cleared the key of another.
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ calls: [], answer: null }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: async (url, init = {}) => {
    server.calls.push({ url, method: init.method || 'GET', headers: { ...init.headers }, body: init.body });
    return server.answer(url, init);
  },
}));
vi.mock('../../src/lib/commander/useCommanderSync', () => ({ broadcastChange: () => {} }));
vi.mock('../../src/engine/EventBus', () => ({ busEmit: { celebration: () => {} } }));
const printed = vi.hoisted(() => []);
vi.mock('../../src/components/commander/cashier/cashierUtils', () => ({
  getTxDisplayMeta: () => ({ label: 'Cash-Out' }),
  autoPrintThermalReceipt: async (tx) => { printed.push(tx); return true; },
  signCashierReceiptUrl: async () => null,
}));

const retry = vi.hoisted(() => ({ broken: false }));
vi.mock('../../src/components/commander/cashier/cashierMoneyRequest', async (original) => {
  const real = await original();
  return { ...real, retryMoneyAttempt: (...args) => { if (retry.broken) throw new Error('Loading chunk failed'); return real.retryMoneyAttempt(...args); } };
});

const { useCashierMoneyAttempts } = await import('../../src/components/commander/cashier/useCashierMoneyAttempts');
const { recordBuyIn, recordCageOperation } = await import('../../src/components/commander/cashier/cashierChipActions');
const { sellMembership } = await import('../../src/components/commander/cashier/cashierMemberSales');

const reply = (status, body) => ({ ok: status < 400, status, headers: new Map(), json: async () => body, text: async () => JSON.stringify(body) });
const lost = () => { throw new TypeError('Failed to fetch'); };
const isPost = (call) => call.method === 'POST';
const STAFF = { id: 's1', sig: 'signed' };

function openCashier() {
  const messages = [];
  const { result } = renderHook(() => useCashierMoneyAttempts({
    venueId: 12, setMessage: (m) => messages.push(m), setShowBuyIn: () => {}, setCageOpMode: () => {}, setShowAddTime: () => {},
    setShowMembership: () => {}, setSelectedPlayer: () => {}, receiptOptions: {}, onPrintFailed: () => {}, fetchData: () => {},
  }));
  const shared = () => ({
    venueId: 12, receiptOptions: {}, setMessage: (m) => messages.push(m), actionLoading: false, setActionLoading: () => {}, emitCustomerDisplay: () => {},
    fetchData: () => {}, playSuccessSound: () => {}, showSuccessPopup: () => {}, moneyAttemptsRef: result.current.moneyAttemptsRef,
    trackAttempt: result.current.trackAttempt, onNetworkRetryAvailable: result.current.offerNetworkRetry,
  });
  return {
    messages,
    hook: result,
    cashOut: (player, amount) => act(() => recordCageOperation(
      { type: 'cash_out', player_name: player, member_id: null, amount, payment_method: 'cash' }, STAFF, { ...shared(), setCageOpMode: () => {} })),
    buyIn: (player, amount) => act(() => recordBuyIn(STAFF, {
      ...shared(), selectedPlayer: { player_name: player }, buyInAmount: String(amount), setBuyInAmount: () => {}, payMethod: 'card', setShowBuyIn: () => {},
    })),
    membership: (plan) => act(() => sellMembership(STAFF, {
      ...shared(), club: { current: () => true }, MEMBERSHIP_TIERS: ['p1', 'p2'].map((planId) => ({ tier: planId, planId, label: planId })), selectedTier: plan,
      selectedPlayer: { id: 'm1', player_name: 'Alex' }, setSelectedPlayer: () => {}, setShowMembership: () => {}, memberPayMethod: 'cash',
      membershipPromo: '', membershipQuote: { plan_id: plan, final_price: 50 }, membershipQuoteError: '',
    })),
  };
}

beforeEach(() => { server.calls.length = 0; printed.length = 0; sessionStorage.clear(); });

describe('Retry Same Attempt', () => {
  it('sends the same address, headers, key and body, whatever happened on the screen since', async () => {
    const desk = openCashier();
    server.answer = lost;
    await desk.cashOut('Alex', 300);
    const first = server.calls.filter(isPost)[0];
    // The key was let go in between, and another player's sale went through.
    desk.hook.current.moneyAttemptsRef.current.confirm(first.headers['X-Idempotency-Key']);
    server.answer = () => reply(201, { success: true, data: { id: 'tx-2' } });
    await desk.buyIn('Jordan', 100);
    expect(desk.hook.current.networkRetryAttempt?.label).toContain('Alex');

    server.answer = () => reply(200, { success: true, replayed: true, data: { id: 'tx-1', player_name: 'Alex' } });
    server.calls.length = 0;
    await act(() => desk.hook.current.retryNetworkAttempt());
    expect(server.calls.filter(isPost)).toEqual([first]);
    expect(printed.at(-1)).toMatchObject({ id: 'tx-1', type: 'cash_out', amount: 300, player_name: 'Alex' });
    expect(desk.hook.current.networkRetryAttempt).toBeNull();
    expect(desk.hook.current.unconfirmed).toBeNull();
  });

  it('a retry that could not finish keeps the attempt and its key, so it can be pressed again', async () => {
    const desk = openCashier();
    server.answer = lost;
    await desk.cashOut('Alex', 300);
    const { key } = desk.hook.current.networkRetryAttempt;
    retry.broken = true;
    try { await act(() => desk.hook.current.retryNetworkAttempt()); } finally { retry.broken = false; }
    expect(desk.messages.at(-1).type).toBe('error');
    expect(desk.hook.current.networkRetryAttempt?.key).toBe(key);
    expect(desk.hook.current.moneyAttemptsRef.current.isOpen(key)).toBe(true);
    expect(desk.hook.current.retryingNetworkAttempt).toBe(false);
  });

  it('is withdrawn when the server says the first one was recorded, and when the notice is dismissed', async () => {
    const desk = openCashier();
    server.answer = lost;
    await desk.cashOut('Alex', 300);
    act(() => desk.hook.current.attemptRecorded(desk.hook.current.unconfirmed));
    expect(desk.hook.current.networkRetryAttempt).toBeNull();
    await desk.cashOut('Alex', 200);
    act(() => desk.hook.current.clearAttempt(desk.hook.current.unconfirmed.key));
    expect(desk.hook.current.networkRetryAttempt).toBeNull();
  });

  it('a refused retry asks whether the first send landed before letting it go', async () => {
    const desk = openCashier();
    server.answer = lost;
    await desk.cashOut('Alex', 300);
    const refuse = (recorded) => (url) => (url.includes('attempt_key=')
      ? reply(200, { success: true, data: { recorded } }) : reply(403, { success: false, error: 'Invalid Or Expired Staff Override Session' }));
    server.answer = refuse(true);
    await act(() => desk.hook.current.retryNetworkAttempt());
    expect(desk.messages.at(-1)).toMatchObject({ type: 'success' });
    server.answer = lost;
    await desk.cashOut('Alex', 400);
    server.answer = refuse(false);
    await act(() => desk.hook.current.retryNetworkAttempt());
    expect(desk.messages.at(-1).text).toBe('Invalid Or Expired Staff Override Session');
    expect(desk.hook.current.networkRetryAttempt).toBeNull();
  });
});

describe('one sale never settles another', () => {
  const SLOT = 'commander.membership.[12,"m1"]';

  it('a buy-in leaves the pending membership key, and pressing the lost cash-out again keeps its key', async () => {
    sessionStorage.setItem(SLOT, JSON.stringify({ intent: 'x', operation: 'op-1', price: 50 }));
    const desk = openCashier();
    expect(desk.hook.current.unconfirmed.key).toBe('membership_op-1');
    server.answer = lost;
    await desk.cashOut('Alex', 300);
    server.answer = () => reply(201, { success: true, data: { id: 'tx-2' } });
    await desk.buyIn('Jordan', 100);
    expect(sessionStorage.getItem(SLOT)).not.toBeNull();
    await desk.cashOut('Alex', 300);
    const keys = server.calls.filter((c) => isPost(c) && c.body.includes('cash_out')).map((c) => c.headers['X-Idempotency-Key']);
    expect(keys[0]).toBe(keys[1]);
    // Its own notice is settled; the membership is the one still owed an answer.
    expect(desk.hook.current.unconfirmed.key).toBe('membership_op-1');
  });

  it('a membership refused before it was posted frees the choice; one with no answer does not', async () => {
    const desk = openCashier();
    server.answer = () => reply(403, { success: false, not_posted: true, error: 'Daily Spending Limit Reached For This Member' });
    await desk.membership('p1');
    expect(sessionStorage.getItem(SLOT)).toBeNull();

    server.answer = () => reply(403, { success: false, error: 'Refused By Something Else' });
    await desk.membership('p1');
    expect(sessionStorage.getItem(SLOT)).not.toBeNull();
    sessionStorage.clear();

    server.answer = lost;
    await desk.membership('p1');
    // The retry is refused, but the first send is on the ledger: the key stays.
    server.answer = (url) => (url.includes('attempt_key=') ? reply(200, { success: true, data: { recorded: true } }) : reply(409, { success: false, not_posted: true, error: 'Business Day Closed' }));
    await desk.membership('p1');
    expect(sessionStorage.getItem(SLOT)).not.toBeNull();
    server.calls.length = 0;
    await desk.membership('p2');
    expect(server.calls.filter(isPost)).toEqual([]);
  });
});
