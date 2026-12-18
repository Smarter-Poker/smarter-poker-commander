import { describe, expect, it } from 'vitest';
import { createPinBurst } from '../../src/lib/commander/pinBurst';

/** Types keys; the detector reports a burst from the second rapid key on. */
function type(keys, { fast, start = '' }) {
  const pad = createPinBurst();
  let digits = start;
  [...keys].forEach((key, i) => { const next = pad.read(key, digits, fast && i >= 1); if (next !== null) digits = next; });
  return digits;
}
describe('the PIN pad tells fast typing from a card scan', () => {
  it('keeps every digit of a PIN, slow or fast', () => {
    expect(type('1234', { fast: false })).toBe('1234');
    expect(type('1234', { fast: true })).toBe('1234');
    expect(type('34', { fast: true, start: '12' })).toBe('1234');
  });
  it('takes back what a scan typed', () => {
    expect(type('MBR-1010', { fast: true })).toBe('');
    expect(type('0123456789', { fast: true })).toBe('');
    expect(type('12-99', { fast: true, start: '5' })).toBe('5');
    // The burst is only reported from the second key on.
    expect(type('M1010', { fast: true })).toBe('');
  });
  it('leaves Enter, Backspace and a fifth slow digit to the caller', () => {
    const pad = createPinBurst();
    expect(pad.read('Enter', '1234', false)).toBeNull();
    expect(pad.read('Enter', '1234', true)).toBeNull();
    expect(pad.read('Backspace', '12', false)).toBeNull();
    expect(pad.read('5', '1234', false)).toBeNull();
  });
});
