// @vitest-environment jsdom
/**
 * The member panel's staff PIN, through the real scan detector (2026-12-18):
 * typing with the PIN box unfocused keeps every digit; a scan never leaves any.
 */
import { createElement as h, act } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachWindowHardwareWedge, HARDWARE_SCAN_EVENT } from '../../src/lib/commander/hardwareWedge';
import { resetHardwareWedgeBurstStateForTests } from '../../src/lib/commander/hardwareWedgeState';
import MemberDetailPanel from '../../src/components/commander/members/MemberDetailPanel';

vi.mock('next/router', () => ({ useRouter: () => ({ push: vi.fn(), query: {}, pathname: '/commander/members', events: { on: vi.fn(), off: vi.fn() } }) }));
vi.mock('@smarter-poker/commander-shared/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn(async () => new Response('{}', { status: 200 })) }));

const member = { id: 'm-1', venue_id: 7, first_name: 'Alex', last_name: 'Rivera', member_number: 'M1010', membership_tier: 'gold', membership_status: 'active' };
const pin = () => screen.getByTestId('member-detail-pin-input').value;
let detach;
const type = (keys, gap, target = document.body) => {
  for (const key of keys) { act(() => { fireEvent.keyDown(target, { key }); }); act(() => { vi.advanceTimersByTime(gap); }); }
};
beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  resetHardwareWedgeBurstStateForTests();
  detach = attachWindowHardwareWedge({ onScan: (parsed) => { window.dispatchEvent(new CustomEvent(HARDWARE_SCAN_EVENT, { detail: parsed })); return true; } });
  render(h(MemberDetailPanel, { member, onClose: vi.fn(), onUpdate: vi.fn() }));
  fireEvent.click(screen.getByRole('button', { name: /^Edit/ }));
  fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
  expect(screen.getByTestId('member-detail-pin-modal')).toBeTruthy();
  document.activeElement?.blur?.();
});
afterEach(() => { cleanup(); detach(); vi.useRealTimers(); });

describe('staff PIN in the member panel', () => {
  it.each([20, 90, 400])('keeps every digit at %i ms between keys', (gap) => {
    type('1234', gap);
    expect(pin()).toBe('1234');
  });
  it('a member card scanned beside the box leaves nothing', () => {
    type('M1010', 12);
    act(() => { vi.advanceTimersByTime(400); });
    expect(pin()).toBe('');
  });
  it('a longer number scanned beside the box leaves nothing', () => {
    type('1010234567', 12);
    expect(pin()).toBe('');
  });
  it('a scan that typed into the focused box takes its digits back', () => {
    fireEvent.change(screen.getByTestId('member-detail-pin-input'), { target: { value: 'M1010' } });
    expect(pin()).toBe('1010');
    act(() => { window.dispatchEvent(new CustomEvent(HARDWARE_SCAN_EVENT, { detail: {} })); });
    expect(pin()).toBe('');
  });
  it('Enter on the digit tapped last submits, it does not press the digit', () => {
    type('123', 400);
    const key = screen.getByTestId('member-detail-pin-key-4');
    fireEvent.click(key);
    expect(pin()).toBe('1234');
    let native;
    act(() => { native = fireEvent.keyDown(key, { key: 'Enter' }); });
    expect(native).toBe(false);
  });
});
