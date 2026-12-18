// @vitest-environment jsdom
/**
 * Every PIN pad's keyboard, through the real scan detector: a PIN typed at
 * number-pad speed keeps its digits, and a scan never leaves digits or submits.
 */
import { createElement, useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachWindowHardwareWedge, resetHardwareWedgeBurstStateForTests } from '../../src/lib/commander/hardwareWedge';
import { PIN_PAD_KEYS, PIN_SETTLE_MS, submitOnPadEnter, usePinPadKeys } from '../../src/lib/commander/usePinPadKeys';

const h = createElement;
let detach;
let onSubmit;
let onCancel;

function Pad({ autoSubmit = false, restart = false, length = 4, busy = false, start = '' }) {
  const [digits, setDigits] = useState(start);
  usePinPadKeys({ active: true, busy, digits, onDigits: setDigits, onSubmit, length, autoSubmit, restart });
  return h('div', null,
    h('output', { 'data-testid': 'digits' }, digits),
    h('div', PIN_PAD_KEYS, h('button', { type: 'button', onClick: () => setDigits((p) => `${p}7`) }, '7')),
    h('button', { type: 'button', onClick: onCancel }, 'Cancel'),
    h('input', { 'aria-label': 'Notes' }));
}
/** True when the page let the key keep its native effect. */
const press = (key, target = document.body) => {
  let native;
  act(() => { native = fireEvent.keyDown(target, { key }); });
  return native;
};
const type = (keys, gap) => { for (const key of keys) { press(key); act(() => vi.advanceTimersByTime(gap)); } };
const wait = (ms) => act(() => vi.advanceTimersByTime(ms));
const digits = () => screen.getByTestId('digits').textContent;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  resetHardwareWedgeBurstStateForTests();
  onSubmit = vi.fn();
  onCancel = vi.fn();
  detach = attachWindowHardwareWedge({ onScan: () => true });
});
afterEach(() => { cleanup(); detach(); vi.useRealTimers(); });

describe('a PIN typed on a keyboard', () => {
  it.each([20, 90, 170, 400])('keeps every digit at %i ms between keys', (gap) => {
    render(h(Pad));
    type('1234', gap);
    expect(digits()).toBe('1234');
    expect(onSubmit).not.toHaveBeenCalled();
    press('Enter');
    expect(onSubmit.mock.calls).toEqual([['1234']]);
  });
  it('reads six digit pads', () => {
    render(h(Pad, { length: 6 }));
    type('123456', 90);
    expect(digits()).toBe('123456');
  });
  it('is ignored while a PIN is being checked and inside a real input', () => {
    const { rerender } = render(h(Pad, { busy: true }));
    type('12', 90);
    rerender(h(Pad));
    press('3', screen.getByLabelText('Notes'));
    expect(digits()).toBe('');
  });
});

describe('a pad that submits on the last digit', () => {
  it.each([90, 400])('submits once, when no further key follows (%i ms)', (gap) => {
    render(h(Pad, { autoSubmit: true }));
    type('1234', gap);
    wait(PIN_SETTLE_MS);
    expect(onSubmit.mock.calls).toEqual([['1234']]);
  });
  it('submits at once on Enter, and only once', () => {
    render(h(Pad, { autoSubmit: true }));
    type('1234', 90);
    press('Enter');
    wait(1000);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
  it('still submits when Enter lands on another focused control', () => {
    render(h(Pad, { autoSubmit: true }));
    type('1234', 90);
    expect(press('Enter', screen.getByText('Cancel'))).toBe(true);
    wait(PIN_SETTLE_MS);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
  it('does not resubmit digits kept after a failed check; a new digit starts over', () => {
    render(h(Pad, { autoSubmit: true, restart: true, start: '1234' }));
    press('Shift');
    wait(1000);
    expect(onSubmit).not.toHaveBeenCalled();
    type('5678', 90);
    wait(PIN_SETTLE_MS);
    expect(onSubmit.mock.calls).toEqual([['5678']]);
  });
});

describe('a card or badge scan', () => {
  const scans = ['STAFF-990001-ab12', 'DLR-1234', 'EMP-204-9981', 'M1010', '0123456789', '12345', '9123-4567', 'https://x.test/check-in/CMD-1-2345'];
  for (const enter of ['', 'Enter']) {
    it.each(scans)(`leaves no digits and submits nothing: %s ${enter}`, (code) => {
      render(h(Pad, { autoSubmit: true, start: '9' }));
      type([...code, ...(enter ? [enter] : [])], 12);
      wait(1000);
      expect(digits()).toBe('9');
      expect(onSubmit).not.toHaveBeenCalled();
    });
  }
});

describe('Enter', () => {
  it('never presses a digit key, and submits a complete PIN from one', () => {
    render(h(Pad));
    const seven = screen.getByText('7');
    type('12', 90);
    expect(press('Enter', seven)).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
    type('34', 90);
    expect(press('Enter', seven)).toBe(false);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
  it('is left to Cancel', () => {
    render(h(Pad, { start: '1234' }));
    expect(press('Enter', screen.getByText('Cancel'))).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
  });
  it('submits the form from a keypad beside a real input', () => {
    const submitted = vi.fn((e) => e.preventDefault());
    render(h('form', { onSubmit: submitted }, h('div', { onKeyDown: submitOnPadEnter }, h('button', { type: 'button' }, '5'))));
    expect(press('Enter', screen.getByText('5'))).toBe(false);
    expect(submitted).toHaveBeenCalledTimes(1);
  });
});
