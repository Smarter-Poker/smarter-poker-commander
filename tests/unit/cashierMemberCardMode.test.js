// @vitest-environment jsdom
import { createElement as h } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PrintMemberCardModal from '../../src/components/commander/cashier/PrintMemberCardModal';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { autoPrintReceipt } from '../../src/lib/commander/receiptTemplates';
import { getSavedBrotherQlHost, printBrotherQlViaDesktop } from '../../src/lib/commander/escposPrinter';
import { CARD_PRINT_PREFS_KEY } from '../../src/lib/commander/memberCardPrint';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));
vi.mock('../../src/lib/commander/receiptTemplates', async importOriginal => ({ ...await importOriginal(), autoPrintReceipt: vi.fn() }));
vi.mock('../../src/lib/commander/escposPrinter', () => ({
  getConnectedPrinterInfo: () => ({ connected: false }),
  tryReconnectThermalPrinter: async () => ({ connected: false }),
  getSavedBrotherQlHost: vi.fn(),
  printBrotherQlViaDesktop: vi.fn(),
}));

const member = {
  id: 'cashier-card-player', first_name: 'Alex', last_name: 'Rivera',
  member_number: 'M1010', qr_code: 'MBR-1010', membership_tier: 'monthly',
  earned_tier_label: null, effective_photo_url: null,
};

beforeEach(() => {
  commanderFetch.mockImplementation(async () => new Response(JSON.stringify({ success: true, data: {} })));
  autoPrintReceipt.mockResolvedValue({ printed: true, method: 'fixture' });
  getSavedBrotherQlHost.mockReturnValue('');
  printBrotherQlViaDesktop.mockResolvedValue({ printed: true, host: '192.0.2.1' });
});
afterEach(() => { cleanup(); localStorage.clear(); vi.resetAllMocks(); });

async function printCard({ mode, format = '80mm', earned = null, showClubFeatures = false, brother = false }) {
  localStorage.setItem(CARD_PRINT_PREFS_KEY, JSON.stringify({ mode, format, copies: 1, theme: 'light' }));
  if (brother) getSavedBrotherQlHost.mockReturnValue('192.0.2.1');
  const onNotify = vi.fn();
  render(h(PrintMemberCardModal, {
    venueId: 12, venueName: 'Fixture Room', staffRole: 'owner', showClubFeatures,
    initialPlayer: { ...member, earned_tier_label: earned }, onNotify, onClose: vi.fn(),
  }));
  const expected = showClubFeatures ? 'MONTHLY' : earned?.trim().replace(/_/g, ' ').toUpperCase() || 'PLAYER';
  expect(screen.getByText(expected, { exact: true })).toBeTruthy();
  if (!showClubFeatures) expect(screen.queryByText('MONTHLY', { exact: true })).toBeNull();
  const print = screen.getByRole('button', { name: 'Print Member Card', exact: true });
  await waitFor(() => expect(print.disabled).toBe(false));
  fireEvent.click(print);
  await waitFor(() => expect(onNotify).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' })));
  return expected;
}

describe('Cashier card preview and all existing printer routes agree on venue capabilities', () => {
  for (const earned of [null, '  Diamond  ', 'Elite_Level']) {
    it.each([
      { name: 'direct thermal and HTML fallback', mode: 'auto', format: '80mm' },
      { name: 'browser sticker', mode: 'browser', format: '80mm' },
      { name: 'CR80 card', mode: 'auto', format: 'cr80' },
    ])(`omits a legacy monthly tier from $name with earned badge ${earned || 'none'}`, async ({ mode, format }) => {
      const expected = await printCard({ mode, format, earned });
      expect(autoPrintReceipt).toHaveBeenCalledOnce();
      const output = autoPrintReceipt.mock.calls[0][0];
      expect(output.html).toContain(`<div class="tier">${expected}</div>`);
      expect(output.html).not.toContain('MONTHLY');
      if (mode === 'auto' && format === '80mm') {
        expect(output.thermalReceipts).toHaveLength(1);
        expect(output.thermalReceipts[0]).toMatchObject({ subtitle: expected, qrCode: 'MBR-1010' });
      }
    });

    it(`omits a legacy monthly tier from queued Print Station cards with earned badge ${earned || 'none'}`, async () => {
      const expected = await printCard({ mode: 'print_station', earned });
      const queue = commanderFetch.mock.calls.find(([url]) => url === '/api/commander/print-jobs');
      expect(queue).toBeTruthy();
      expect(JSON.parse(queue[1].body).receipts[0]).toMatchObject({ receipt_kind: 'member_card', membership_tier: expected, qr_code: 'MBR-1010' });
      expect(autoPrintReceipt).not.toHaveBeenCalled();
    });

    it(`omits a legacy monthly tier from native Brother cards with earned badge ${earned || 'none'}`, async () => {
      const expected = await printCard({ mode: 'auto', earned, brother: true });
      expect(printBrotherQlViaDesktop).toHaveBeenCalledOnce();
      expect(printBrotherQlViaDesktop).toHaveBeenCalledWith(expect.objectContaining({ tier: expected, qrCode: 'MBR-1010' }));
      expect(autoPrintReceipt).not.toHaveBeenCalled();
    });
  }

  it('retains the real paid membership badge when printing a club card', async () => {
    const expected = await printCard({ mode: 'auto', showClubFeatures: true });
    expect(autoPrintReceipt.mock.calls[0][0].thermalReceipts[0].subtitle).toBe(expected);
  });
});
