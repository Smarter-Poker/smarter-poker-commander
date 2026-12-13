import { describe, it, expect, vi } from 'vitest';
import { toggleNfcTap, buildToolbarReceiptLines, extractQrCodeValue } from '../../src/components/commander/cashier/cashierDeviceActions';

describe('cashier device actions', () => {
  it.each([
    ['', ''], [null, ''], ['  MEMBER-123  ', 'MEMBER-123'],
    ['https://local.invalid/check-in/QR%20CODE?source=card#scan', 'QR CODE'],
    ['/CHECK-IN/MEMBER-123', 'MEMBER-123'],
    ['/check-in/%E0%A4%A', '%E0%A4%A'],
  ])('card parsing preserves its original input contract for %j', (raw, expected) => {
    expect(extractQrCodeValue(raw)).toBe(expected);
  });
  it('a second NFC tap stops the reader', async () => {
    const stop = vi.fn();
    const stopNfcRef = { current: stop };
    const setNfcListening = vi.fn();
    await toggleNfcTap({ nfcListening: true, stopNfcRef, setNfcListening, setMessage: vi.fn(), setShowPlayerSearch: vi.fn(), handleScanResult: vi.fn() });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stopNfcRef.current).toBeNull();
    expect(setNfcListening).toHaveBeenCalledWith(false);
  });

  it('without NFC support it says so and opens player search', async () => {
    const setMessage = vi.fn();
    const setShowPlayerSearch = vi.fn();
    await toggleNfcTap({ nfcListening: false, stopNfcRef: { current: null }, setNfcListening: vi.fn(), setMessage, setShowPlayerSearch, handleScanResult: vi.fn() });
    expect(setMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }));
    expect(setShowPlayerSearch).toHaveBeenCalledWith(true);
  });

  it('prints the latest transaction, or a test slip when there is none', () => {
    const lines = buildToolbarReceiptLines({ id: 'abcdef1234', player_name: 'Ava Stone', type: 'buy_in', payment_method: 'cash', created_at: '2026-12-06T20:00:00Z' }, null);
    expect(lines[0]).toEqual({ label: 'Receipt', value: 'abcdef1234' });
    expect(lines[2].value).toBe('BUY IN');
    const slip = buildToolbarReceiptLines(null, { player_name: 'Sam Oak' });
    expect(slip[0].value).toBe('Cashier Cage');
    expect(slip[1].value).toBe('Sam Oak');
  });
});
