/**
 * Cashier messages that stay (2026-12-17).
 *
 * The Cashier showed one message for five seconds and every new message
 * replaced the last, so a refusal (day closed, manager approval required,
 * banned card) vanished on its own or was wiped by the next "Selected: ..."
 * before the cashier read it. Errors and warnings now stay until dismissed.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MESSAGE_STACK_CAP, SUCCESS_MESSAGE_MS, dismissCashierMessage, isStickyMessage, pushCashierMessage } from '../../src/lib/commander/cashierFlow';
import { expireCashierMessages, nextCashierMessageExpiry } from '../../src/lib/commander/cashierFlowDeferred';
import { readCashierWindow } from './helpers/cashierSource.js';

const push = (stack, type, text, id, now = 1000) => pushCashierMessage(stack, { type, text }, { id, now });

describe('cashier message stack', () => {
  it('an error has no expiry and a success expires after five seconds', () => {
    const stack = push(push([], 'error', 'Day Is Closed', 'a'), 'success', 'Selected: Ada', 'b', 2000);
    expect(SUCCESS_MESSAGE_MS).toBe(5000);
    expect(stack.map((m) => [m.id, m.type, m.expiresAt])).toEqual([['b', 'success', 7000], ['a', 'error', null]]);
    expect(isStickyMessage(stack[1])).toBe(true);
    expect(isStickyMessage(stack[0])).toBe(false);
    expect(isStickyMessage({ type: 'warning' })).toBe(true);
  });

  it('a later success does not wipe an unread error, and time passing clears only the success', () => {
    let stack = push([], 'error', 'Manager Approval Required', 'a', 1000);
    stack = push(stack, 'success', 'Selected: Ada', 'b', 1500);
    expect(stack.map((m) => m.text)).toEqual(['Selected: Ada', 'Manager Approval Required']);
    expect(nextCashierMessageExpiry(stack)).toBe(6500);
    expect(expireCashierMessages(stack, 6499)).toBe(stack);
    stack = expireCashierMessages(stack, 6500);
    expect(stack.map((m) => m.text)).toEqual(['Manager Approval Required']);
    expect(nextCashierMessageExpiry(stack)).toBeNull();
    // However long it sits, the error is still there.
    expect(expireCashierMessages(stack, 10 ** 12)).toBe(stack);
  });

  it('a warning stays like an error', () => {
    const stack = push([], 'warning', 'Buy-In Recorded, Check Print Station Before Reprinting', 'a');
    expect(stack[0].expiresAt).toBeNull();
    expect(expireCashierMessages(stack, 10 ** 12)).toHaveLength(1);
  });

  it('only a dismissal removes an error, and it removes just that one', () => {
    let stack = push(push([], 'error', 'First', 'a'), 'error', 'Second', 'b');
    stack = dismissCashierMessage(stack, 'a');
    expect(stack.map((m) => m.id)).toEqual(['b']);
    expect(dismissCashierMessage(stack, 'missing')).toHaveLength(1);
  });

  it('is newest first, a new success replaces the old one, and a repeated error moves to the top once', () => {
    let stack = push([], 'success', 'One', 'a');
    stack = push(stack, 'success', 'Two', 'b');
    expect(stack.map((m) => m.text)).toEqual(['Two']);
    stack = push(stack, 'error', 'Card Refused', 'c');
    stack = push(stack, 'error', 'Other', 'd');
    stack = push(stack, 'error', 'Card Refused', 'e');
    expect(stack.map((m) => m.text)).toEqual(['Card Refused', 'Other', 'Two']);
  });

  it('caps at three: the oldest success goes before any error, then the oldest error', () => {
    expect(MESSAGE_STACK_CAP).toBe(3);
    let stack = push([], 'success', 'Done', 's');
    stack = push(stack, 'error', 'E1', 'e1');
    stack = push(stack, 'error', 'E2', 'e2');
    stack = push(stack, 'error', 'E3', 'e3');
    expect(stack.map((m) => m.text)).toEqual(['E3', 'E2', 'E1']);
    stack = push(stack, 'error', 'E4', 'e4');
    expect(stack.map((m) => m.text)).toEqual(['E4', 'E3', 'E2']);
    // A success arriving on a full stack of errors is shown; the oldest error makes room.
    stack = push(stack, 'success', 'Paid', 's2');
    expect(stack.map((m) => m.text)).toEqual(['Paid', 'E4', 'E3']);
  });

  it('always yields a string and a known type', () => {
    expect(push([], 'error', { nested: true }, 'a')[0].text).toBe('An Error Occurred');
    expect(push([], 'mystery', 'Hello', 'a')[0].type).toBe('error');
    expect(pushCashierMessage([{ id: 'x' }], null)).toEqual([{ id: 'x' }]);
    expect(pushCashierMessage(undefined, { type: 'error', text: 'A' }, { id: 'a' })).toHaveLength(1);
  });
});

describe('cashier page toast (source contract)', () => {
  const page = readCashierWindow('page');
  const toast = readFileSync(resolve(__dirname, '../../src/components/commander/cashier/CashierMessages.jsx'), 'utf8');

  it('routes every message through the stack and has no blanket five second clear', () => {
    expect(page).toContain('setMessages((stack) => pushCashierMessage(stack, next, { id, now: Date.now() }));');
    expect(page).not.toContain('setTimeout(() => setMessage(null), 5000)');
    expect(page).toContain('setMessages((stack) => expireCashierMessages(stack, Date.now()))');
    expect(page).not.toMatch(/setInterval\(/);
  });

  it('the stack does not take the pointer; only the dismiss control does, and only on errors and warnings', () => {
    expect(toast).toContain('pointer-events-none" data-testid="cashier-toast"');
    expect(toast.match(/pointer-events-auto/g)).toHaveLength(1);
    expect(toast).toMatch(/\{item\.type !== 'success' && \(\s*<SatinButton[\s\S]*?onClick=\{\(\) => dismissMessage\(item\.id\)\}[\s\S]*?aria-label="Dismiss Message"[\s\S]*?data-testid="cashier-toast-dismiss"[\s\S]*?pointer-events-auto/);
    expect(toast).toContain("role={item.type === 'success' ? 'status' : 'alert'}");
  });

  it('a finished sale clears the warning its first try left, and no other', () => {
    let stack = pushCashierMessage([], { type: 'error', text: 'Unconfirmed', about: 'op-1' }, { id: 'a' });
    stack = pushCashierMessage(stack, { type: 'error', text: 'Another Sale', about: 'op-2' }, { id: 'b' });
    stack = pushCashierMessage(stack, { type: 'success', text: 'Unrelated' }, { id: 'c' });
    expect(stack.map((m) => m.id)).toEqual(['c', 'b', 'a']);
    expect(pushCashierMessage(stack, { type: 'success', text: 'Done', about: 'op-1' }, { id: 'd' }).map((m) => m.id)).toEqual(['d', 'b']);
  });
});
