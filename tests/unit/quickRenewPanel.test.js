// @vitest-environment jsdom
/**
 * Quick Renew never sells twice. Its key used to follow the PIN and the payment
 * method, so changing either after a lost answer minted a new key and the
 * member paid for a second membership.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));
vi.mock('../../src/components/commander/cashier/cashierUtils', async (original) => ({ ...await original(), autoPrintThermalReceipt: vi.fn(async () => true) }));

const { commanderFetch } = await import('../../src/lib/commander/commanderFetch');
const { default: QuickRenewPanel } = await import('../../src/components/commander/members/QuickRenewPanel.jsx');

const PLAN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', first_name: 'Rita', last_name: 'Return', membership_tier: 'monthly' };
const answer = (status, body) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => 'application/json' } });
let sends; let next; let box; let root;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  sends = []; next = [];
  commanderFetch.mockImplementation(async (url, options = {}) => {
    if (url.includes('/membership-plans')) return answer(200, { success: true, data: { plans: [{ id: PLAN, tier: 'monthly', name: 'Monthly', price_monthly: 25, is_active: true }] } });
    if (url.includes('/memberships/lifecycle')) return answer(200, { success: true, data: { quote: { plan_id: PLAN, final_price: 21.5, upgrade_credit: 3.5 } } });
    const body = JSON.parse(options.body);
    if (body.action === 'check') return answer(200, { success: true, data: { needs_rescan: false } });
    sends.push(body);
    const step = next.shift();
    if (step === 'lost') throw new Error('network');
    return step;
  });
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(async () => { await act(async () => root.unmount()); box.remove(); });

const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => { setTimeout(r, 0); }); });
const open = async () => { root = createRoot(box); await act(async () => root.render(React.createElement(QuickRenewPanel, { venueId: 1, member: MEMBER, onClose: () => {} }))); await settle(); };
const typePin = (value) => act(async () => {
  const input = box.querySelector('input[aria-label="Employee PIN"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const press = async () => { await act(async () => box.querySelector('[data-testid="quick-renew-submit"]').click()); await settle(); };
const card = () => [...box.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Card');
const sold = answer(200, { success: true, replayed: true, data: { transaction: { id: 't1', amount: 21.5, type: 'membership' }, plan_name: 'Monthly', expires_at: '2027-01-12T00:00:00Z' } });

describe('Quick Renew panel', () => {
  it('collects the quoted price, not the list price', async () => {
    next = [sold];
    await open();
    expect(box.textContent).toContain('Unused Time Credit: $3.50');
    await typePin('4321'); await press();
    expect(sends[0]).toMatchObject({ price: 21.5, amount_collected: 21.5, plan_id: PLAN, payment_method: 'cash' });
    expect(box.querySelector('[data-testid="quick-renew-done"]')).toBeTruthy();
    expect(sessionStorage.length).toBe(0);
  });

  it('after a lost answer every retry carries the first key, method and price, even with another PIN or a reopened window', async () => {
    next = ['lost', answer(500, { success: false, error: 'Unconfirmed' }), sold];
    await open();
    await typePin('4321'); await press();
    expect(box.querySelector('[data-testid="quick-renew-pending"]')).toBeTruthy();
    expect(card().disabled).toBe(true);
    await typePin('8765'); await press();
    await act(async () => root.unmount());
    await open();
    await typePin('4321'); await press();
    expect(sends).toHaveLength(3);
    for (const key of ['operation_id', 'payment_method', 'price', 'plan_id']) expect(new Set(sends.map((s) => s[key])).size, key).toBe(1);
    expect(sessionStorage.length).toBe(0);
  });

  it('a refusal the server says charged nothing frees the choice; a key conflict does not', async () => {
    next = [answer(401, { success: false, error: 'Invalid Employee PIN', not_posted: true }), answer(409, { success: false, code: 'RECEIPT_KEY_CONFLICT', error: 'Conflict' })];
    await open();
    await typePin('4321'); await press();
    expect(sessionStorage.length).toBe(0);
    expect(card().disabled).toBe(false);
    await typePin('4322'); await press();
    expect(sends[1].operation_id).not.toBe(sends[0].operation_id);
    expect(card().disabled).toBe(true);
  });
});
