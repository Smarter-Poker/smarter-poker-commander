// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { autoPrintReceipt } from '../../src/lib/commander/receiptTemplates';
import ThermalReceiptModal from '../../src/components/commander/cashier/ThermalReceiptModal';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));
vi.mock('../../src/lib/commander/receiptTemplates', async (importOriginal) => ({
  ...await importOriginal(),
  autoPrintReceipt: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  localStorage.clear();
});

it('reprints selected copies of the authoritative transaction and suppresses a repeated click while sending', async () => {
  localStorage.setItem('commander_pos_print_settings', JSON.stringify({ receiptCopyCount: { cashier: 3 } }));
  vi.mocked(commanderFetch).mockResolvedValue(new Response(JSON.stringify({
    success: true,
    data: {
      venue_name: 'Fixture Club',
      transaction: { id: 'saved-cashout', type: 'cash_out', amount: 243.50, timestamp: '2026-12-13T13:00:00Z' },
    },
  })));
  let finishPrint;
  vi.mocked(autoPrintReceipt).mockImplementation(() => new Promise((resolve) => { finishPrint = resolve; }));

  render(React.createElement(ThermalReceiptModal, {
    transaction: { id: 'saved-cashout', type: 'cash_out', amount: 999 },
    onClose: vi.fn(),
  }));
  const reprint = await screen.findByRole('button', { name: 'Reprint Receipt' });
  await waitFor(() => expect(reprint.disabled).toBe(false));
  expect(commanderFetch).toHaveBeenCalledOnce();
  expect(screen.getByText('$243.50')).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: 'PLAYER COPY' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'DEALER COPY' }));

  fireEvent.click(reprint);
  fireEvent.click(screen.getByRole('button', { name: 'Sending To Printer' }));
  expect(autoPrintReceipt).toHaveBeenCalledOnce();
  expect(vi.mocked(autoPrintReceipt).mock.calls[0][0]).toMatchObject({
    isReprint: true,
    thermalReceipts: [{ copyLabel: 'CASHIER / CASINO COPY', total: '$243.50' }],
  });
  await act(async () => finishPrint({ printed: true }));
  expect(screen.getByRole('button', { name: 'Reprint Receipt' }).disabled).toBe(false);
});

it('keeps reprinting disabled when the original receipt cannot be verified', async () => {
  vi.mocked(commanderFetch).mockResolvedValue(new Response(null, { status: 503 }));
  render(React.createElement(ThermalReceiptModal, {
    transaction: { id: 'saved-refund', type: 'void', amount: 20 },
    onClose: vi.fn(),
  }));

  expect((await screen.findByRole('status')).textContent).toMatch(/Original Receipt Could Not Be Loaded/);
  const reprint = screen.getByRole('button', { name: 'Reprint Receipt' });
  expect(reprint.disabled).toBe(true);
  fireEvent.click(reprint);
  expect(autoPrintReceipt).not.toHaveBeenCalled();
});
